import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-seo", () => ({ NextSeo: () => null }));
vi.mock("components/Layout/Container", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("../../components/Banner/Banner", () => ({ TextBanner: () => null }));

import Podfeed, { getStaticProps } from "../../pages/podfeed";

const PODCAST = `<rss><channel>
  <item><title>FHFH 301 Fixture show</title><guid>ep-301</guid><itunes:episode>301</itunes:episode><itunes:duration>3600</itunes:duration>
    <pubDate>Mon, 14 Dec 2026 12:00:00 GMT</pubDate><link>https://example.test/301</link><description>About the show</description><enclosure url="https://example.test/301.mp3" /></item>
  <item><title>FHFH 300 Older show</title><guid>ep-300</guid><enclosure url="https://example.test/300.mp3" /></item></channel></rss>`;
const YOUTUBE = `<feed>
  <entry><yt:videoId>v301</yt:videoId><title>FHFH 301 on video</title><link rel="alternate" href="https://www.youtube.com/watch?v=v301"/><published>2026-12-14T13:00:00Z</published><media:thumbnail url="https://example.test/301.jpg"/></entry>
  <entry><yt:videoId>vx</yt:videoId><title>Trade deadline special</title><link rel="alternate" href="https://www.youtube.com/watch?v=vx"/><published>2026-12-10T13:00:00Z</published></entry></feed>`;

const ok = (body: string) => async () => new Response(body);
const failures: Array<[string, () => Promise<Response>]> = [
  ["answers with an error", async () => new Response("no", { status: 503 })],
  ["can't be reached", async () => { throw new Error("offline"); }],
  ["answers with a page that is not a feed", ok("<html><body>Maintenance</body></html>")],
];
const down = failures[0][1];

const load = async (podcast: () => Promise<Response>, youtube: () => Promise<Response>) => {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) => (url.includes("podbean") ? podcast() : youtube()));
  vi.stubGlobal("fetch", fetchMock);
  const result = (await getStaticProps({} as any)) as any;
  const view = render(<Podfeed {...result.props} />);
  return { result, fetchMock, ...view };
};
const audioCount = (container: HTMLElement) => container.querySelectorAll("audio").length;
const watchLinks = () => screen.queryAllByRole("link", { name: "Watch on YouTube" }).map((link) => link.getAttribute("href"));

// jsdom has no AbortSignal.timeout; Node, where getStaticProps runs, does.
AbortSignal.timeout ??= () => new AbortController().signal;

describe("/podfeed", () => {
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("shows audio with its matching video, and caches for an hour, when both feeds work", async () => {
    const { result, container } = await load(ok(PODCAST), ok(YOUTUBE));
    expect(result.revalidate).toBe(3600);
    expect(audioCount(container)).toBe(2);
    expect(watchLinks()).toEqual(["https://www.youtube.com/watch?v=v301"]);
    expect(screen.getByText("No matched YouTube upload")).toBeTruthy();
    expect(screen.queryByText(/can.t be loaded/)).toBeNull();
    expect(screen.queryByText("Trade deadline special")).toBeNull();
  });

  const episode = "<itunes:episode>301</itunes:episode>";
  const type = "<itunes:episodeType>full</itunes:episodeType>";
  const alternate = "<itunes:episode-alt>999</itunes:episode-alt>";
  const withTags = (tags: string) => PODCAST.replace("FHFH 301 Fixture show", "Fixture show").replace(episode, tags);

  it.each([
    ["type first", type + episode],
    ["number first", episode + type],
    ["attributes and CDATA", type + '<itunes:episode source="rss"><![CDATA[301]]></itunes:episode>'],
    ["a hyphenated tag first", alternate + episode],
  ])("keeps the episode label and watch link with %s", async (_, tags) => {
    await load(ok(withTags(tags)), ok(YOUTUBE));
    const card = within(screen.getAllByRole("article")[0]);
    expect(card.getByText("Episode 301")).toBeTruthy();
    expect(card.getByRole("link", { name: "Watch on YouTube" }).getAttribute("href")).toBe("https://www.youtube.com/watch?v=v301");
  });

  it("does not use an episode type or an alternate tag as a number", async () => {
    await load(ok(withTags(type + alternate)), ok(YOUTUBE));
    expect(within(screen.getAllByRole("article")[0]).queryByText(/^Episode /)).toBeNull();
    expect(watchLinks()).toEqual([]);
  });

  it.each(failures)("keeps the videos, with no audio control, when the podcast feed %s", async (_, podcast) => {
    const { result, container } = await load(podcast, ok(YOUTUBE));
    expect(audioCount(container)).toBe(0);
    expect(watchLinks()).toEqual(["https://www.youtube.com/watch?v=v301", "https://www.youtube.com/watch?v=vx"]);
    const cards = screen.getAllByRole("article");
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText("Dec 14, 2026")).toBeTruthy();
    expect(within(cards[0]).getByText("Episode 301")).toBeTruthy();
    expect(screen.getByText(/Audio episodes can.t be loaded right now/)).toBeTruthy();
    expect(screen.queryByText("Open episode")).toBeNull();
    expect(result.revalidate).toBe(300);
  });

  it.each(failures)("keeps the audio, and claims nothing about uploads, when YouTube %s", async (_, youtube) => {
    const { result, container } = await load(ok(PODCAST), youtube);
    expect(audioCount(container)).toBe(2);
    expect(watchLinks()).toEqual([]);
    expect(screen.getByText(/YouTube links can.t be loaded right now/)).toBeTruthy();
    expect(screen.queryByText("No matched YouTube upload")).toBeNull();
    expect(result.revalidate).toBe(300);
  });

  it("says so when both are down, and tries again within minutes", async () => {
    const { result, container } = await load(down, failures[1][1]);
    expect(audioCount(container)).toBe(0);
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(screen.getByText(/Neither audio episodes nor YouTube videos can be loaded right now/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Podbean" })).toBeTruthy();
    expect(result.revalidate).toBe(300);
  });

  it("gives each feed a time limit, so one that hangs can't hold the other", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { fetchMock } = await load(ok(PODCAST), ok(YOUTUBE));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(timeout.mock.calls).toEqual([[10_000], [10_000]]);
    fetchMock.mock.calls.forEach(([, init], index) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal).toBe(timeout.mock.results[index].value);
    });
  });

  it("returns props Next.js can serialise in every state", async () => {
    for (const [podcast, youtube] of [[ok(PODCAST), ok(YOUTUBE)], [down, ok(YOUTUBE)], [ok(PODCAST), down], [down, down]]) {
      const { result } = await load(podcast, youtube);
      expect(JSON.parse(JSON.stringify(result.props))).toEqual(result.props);
      cleanup();
    }
  });
});
