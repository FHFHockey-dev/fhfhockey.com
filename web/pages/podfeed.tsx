/* eslint-disable @next/next/no-img-element */
import React from "react";
import type { GetStaticProps } from "next";
import { NextSeo } from "next-seo";

import { TextBanner } from "../components/Banner/Banner";
import Container from "components/Layout/Container";

import styles from "styles/Podfeed.module.scss";

const PODCAST_FEED_URL = "https://feed.podbean.com/fhfhradio/feed.xml";
const YOUTUBE_FEED_URL =
  "https://www.youtube.com/feeds/videos.xml?channel_id=UCkOupTrhM1Ob_xzdSPuwJdQ";
const MAX_EPISODES = 30;
const FEED_TIMEOUT_MS = 10_000;
const REVALIDATE_SECONDS = 60 * 60;
// A page built while a feed was down is replaced within minutes, not an hour.
const RETRY_SECONDS = 5 * 60;

type YoutubeVideo = {
  episodeNumber: string | null;
  title: string;
  url: string;
  thumbnailUrl: string | null;
  publishedLabel: string;
};

type PodcastEpisode = {
  id: string;
  episodeNumber: string | null;
  title: string;
  description: string;
  publishedLabel: string;
  durationLabel: string | null;
  audioUrl: string;
  episodeUrl: string;
  youtubeVideo: YoutubeVideo | null;
};

type PodfeedProps = {
  episodes: PodcastEpisode[];
  /** Shown in place of episodes, and only sent, when the podcast feed is down. */
  videos: YoutubeVideo[];
  podcastAvailable: boolean;
  youtubeAvailable: boolean;
};

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#8216;/g, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"');
}

function stripCdata(value: string): string {
  return value.replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "");
}

function extractTag(block: string, tagName: string): string | null {
  const escapedTagName = tagName.replace(":", "\\:");
  const match = block.match(
    new RegExp(`<${escapedTagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapedTagName}>`)
  );

  return match ? decodeXml(stripCdata(match[1].trim())) : null;
}

function extractAttribute(
  block: string,
  tagName: string,
  attributeName: string
): string | null {
  const escapedTagName = tagName.replace(":", "\\:");
  const tagMatch = block.match(new RegExp(`<${escapedTagName}[^>]*>`));
  if (!tagMatch) return null;

  const attrMatch = tagMatch[0].match(
    new RegExp(`${attributeName}=["']([^"']+)["']`)
  );

  return attrMatch ? decodeXml(attrMatch[1]) : null;
}

function stripHtml(value: string): string {
  return decodeXml(
    value
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/p>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function formatDate(value: string | null): string {
  if (!value) return "Date unavailable";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(date);
}

function formatDuration(value: string | null): string | null {
  if (!value) return null;

  const trimmed = value.trim();
  if (/^\d+:\d{2}(?::\d{2})?$/.test(trimmed)) return trimmed;

  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(
      remainingSeconds
    ).padStart(2, "0")}`;
  }

  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function extractEpisodeNumber(title: string): string | null {
  const match = title.match(/\bFHFH\s+(\d{2,4})\b/i);
  return match ? match[1] : null;
}

function splitXmlItems(xml: string, itemTag: "item" | "entry"): string[] {
  return xml.split(
    new RegExp(`<${itemTag}[\\s>][\\s\\S]*?<\\/${itemTag}>`, "g")
  ).length > 1
    ? (xml.match(
        new RegExp(`<${itemTag}[\\s>][\\s\\S]*?<\\/${itemTag}>`, "g")
      ) ?? [])
    : [];
}

function parseYoutubeFeed(xml: string): YoutubeVideo[] {
  const videos = splitXmlItems(xml, "entry").map((entry) => {
    const title = extractTag(entry, "title") ?? "Untitled video";
    const videoId = extractTag(entry, "yt:videoId");
    const url =
      extractAttribute(entry, "link", "href") ??
      (videoId ? `https://www.youtube.com/watch?v=${videoId}` : "");

    return {
      episodeNumber: extractEpisodeNumber(title),
      title,
      url,
      thumbnailUrl: extractAttribute(entry, "media:thumbnail", "url"),
      publishedLabel: formatDate(extractTag(entry, "published"))
    };
  });

  return videos.filter((video) => video.url);
}

function matchVideos(
  episodes: PodcastEpisode[],
  youtubeVideos: YoutubeVideo[]
): PodcastEpisode[] {
  const youtubeByEpisode = new Map(
    youtubeVideos
      .filter((video) => video.episodeNumber)
      .map((video) => [video.episodeNumber, video])
  );

  return episodes.map((episode) => ({
    ...episode,
    youtubeVideo: episode.episodeNumber
      ? (youtubeByEpisode.get(episode.episodeNumber) ?? null)
      : null
  }));
}

function parsePodcastFeed(xml: string): PodcastEpisode[] {
  return splitXmlItems(xml, "item")
    .slice(0, MAX_EPISODES)
    .map((item) => {
      const title = extractTag(item, "title") ?? "Untitled episode";
      const episodeNumber =
        extractTag(item, "itunes:episode") ?? extractEpisodeNumber(title);
      const description = stripHtml(
        extractTag(item, "itunes:summary") ??
          extractTag(item, "description") ??
          ""
      );

      return {
        id: extractTag(item, "guid") ?? title,
        episodeNumber,
        title,
        description,
        publishedLabel: formatDate(extractTag(item, "pubDate")),
        durationLabel: formatDuration(extractTag(item, "itunes:duration")),
        audioUrl: extractAttribute(item, "enclosure", "url") ?? "",
        episodeUrl: extractTag(item, "link") ?? "https://fhfhradio.podbean.com",
        youtubeVideo: null
      };
    })
    .filter((episode) => episode.audioUrl);
}

/** One feed's items, or null when it can't be read. A feed with no items counts as unreadable. */
async function loadFeed<T>(
  name: string,
  url: string,
  parse: (xml: string) => T[]
): Promise<T[] | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    const items = parse(await response.text());
    if (items.length === 0) throw new Error("had no readable items");
    return items;
  } catch (error) {
    console.error(`${name} feed unavailable:`, error);
    return null;
  }
}

export const getStaticProps: GetStaticProps<PodfeedProps> = async () => {
  const [episodes, videos] = await Promise.all([
    loadFeed("Podcast", PODCAST_FEED_URL, parsePodcastFeed),
    loadFeed("YouTube", YOUTUBE_FEED_URL, parseYoutubeFeed)
  ]);

  return {
    props: {
      episodes: matchVideos(episodes ?? [], videos ?? []),
      videos: episodes ? [] : (videos ?? []),
      podcastAvailable: episodes !== null,
      youtubeAvailable: videos !== null
    },
    revalidate: episodes && videos ? REVALIDATE_SECONDS : RETRY_SECONDS
  };
};

function getFeedNote({ podcastAvailable, youtubeAvailable }: PodfeedProps) {
  if (podcastAvailable && youtubeAvailable) return null;
  if (podcastAvailable) {
    return "YouTube links can't be loaded right now. Audio episodes still play here.";
  }
  if (youtubeAvailable) {
    return "Audio episodes can't be loaded right now. You can still watch recent videos on YouTube.";
  }
  return "Neither audio episodes nor YouTube videos can be loaded right now. Try again in a few minutes, or use the links above.";
}

function VideoPreview({ video }: { video: YoutubeVideo }) {
  return (
    <a
      className={styles.youtubePreview}
      href={video.url}
      aria-label={`Watch ${video.title} on YouTube`}
    >
      <img src={video.thumbnailUrl ?? undefined} alt="" loading="lazy" />
      <span>{video.title}</span>
    </a>
  );
}

function Podfeed(props: PodfeedProps) {
  const { episodes, videos, youtubeAvailable } = props;
  const feedNote = getFeedNote(props);

  return (
    <Container>
      <NextSeo
        title="FHFH | Podcast"
        description="Listen to recent Five Hole Fantasy Hockey podcast episodes."
      />

      <TextBanner text="" />

      <section className={styles.pageIntro}>
        <p>FHFH Podcast Library</p>
        <div className={styles.feedLinks}>
          <a href={PODCAST_FEED_URL}>RSS Feed</a>
          <a href="https://fhfhradio.podbean.com">Podbean</a>
          <a href="https://www.youtube.com/c/FiveHoleFantasyHockey">YouTube</a>
        </div>
      </section>

      {feedNote && <p className={styles.feedError}>{feedNote}</p>}

      <section className={styles.episodeList} aria-label={videos.length > 0 ? "Recent videos" : "Podcast episodes"}>
        {episodes.map((episode) => (
          <article key={episode.id} className={styles.episodeCard}>
            <div className={styles.episodeContent}>
              <div className={styles.episodeMeta}>
                <span>{episode.publishedLabel}</span>
                {episode.durationLabel && <span>{episode.durationLabel}</span>}
                {episode.episodeNumber && (
                  <span>Episode {episode.episodeNumber}</span>
                )}
              </div>

              <h2>{episode.title}</h2>

              {episode.description && <p>{episode.description}</p>}

              <audio
                className={styles.audioPlayer}
                controls
                preload="none"
                src={episode.audioUrl}
              >
                <a href={episode.audioUrl}>Download audio</a>
              </audio>

              <div className={styles.episodeActions}>
                <a href={episode.episodeUrl}>Open episode</a>
                {episode.youtubeVideo ? (
                  <a href={episode.youtubeVideo.url}>Watch on YouTube</a>
                ) : youtubeAvailable ? (
                  <span>No matched YouTube upload</span>
                ) : null}
              </div>
            </div>

            {episode.youtubeVideo?.thumbnailUrl && (
              <VideoPreview video={episode.youtubeVideo} />
            )}
          </article>
        ))}

        {videos.map((video) => (
          <article key={video.url} className={styles.episodeCard}>
            <div className={styles.episodeContent}>
              <div className={styles.episodeMeta}>
                <span>{video.publishedLabel}</span>
                {video.episodeNumber && (
                  <span>Episode {video.episodeNumber}</span>
                )}
              </div>

              <h2>{video.title}</h2>

              <div className={styles.episodeActions}>
                <a href={video.url}>Watch on YouTube</a>
              </div>
            </div>

            {video.thumbnailUrl && <VideoPreview video={video} />}
          </article>
        ))}
      </section>
    </Container>
  );
}

export default Podfeed;
