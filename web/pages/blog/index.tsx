////////////////////////////////////////////////////////////////////////////////////////
// C:\Users\timbr\OneDrive\Desktop\fhfhockey.com-3\web\pages\blog\index.tsx

import { GetStaticProps, NextPage } from "next";
import { NextSeo } from "next-seo";
import Image from "next/image";
import Link from "next/link";
import { ChangeEvent, MouseEvent, useMemo, useRef, useState } from "react";
import { urlFor } from "lib/sanity/sanity";

import Container from "components/Layout/Container";
import ArticleNewsletter from "components/ArticleNewsletter/ArticleNewsletter";
import styles from "styles/Blog.module.scss";
import type { SourceStatus } from "lib/buildCopy.server";
import { loadSanityArticles } from "lib/sanityArticles.server";
import { savedCopyDate } from "lib/savedCopyDate";
import { loadSubstackPreviews } from "lib/substackBuildCopy.server";

export type PostPreviewData = {
  slug: string;
  title: string;
  /** LocaleDateString retained for existing preview consumers. */
  createdAt: string;
  /** Source timestamp retained for stable sorting and display formatting. */
  publishedAt?: string;
  summary: string;
  /**
   * Preview image url.
   */
  imageUrl: string;
  unoptimizedImage?: boolean;
  author?: string;
  topics?: string[];
};

const formatDate = (publishedAt: string) =>
  new Date(publishedAt).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

const fallbackImage = "/android-chrome-512x512.png";

export const getStaticProps: GetStaticProps = async () => {
  const [{ posts: sanityPosts, status: sanity }, { posts: substackPosts, status: substack }] =
    await Promise.all([loadSanityArticles(), loadSubstackPreviews()]);
  const posts: PostPreviewData[] = sanityPosts.flatMap(
    ({
      slug,
      title,
      summary,
      publishedAt,
      mainImage,
      author,
      topics,
    }) => {
      const preview: PostPreviewData = {
        slug,
        title,
        summary: typeof summary === "string" ? summary : "",
        publishedAt,
        createdAt: formatDate(publishedAt),
        imageUrl: mainImage && typeof mainImage === "object" && "asset" in mainImage ? urlFor(mainImage).url() : fallbackImage,
      };
      if (typeof author?.name === "string") preview.author = author.name;
      if (Array.isArray(topics)) {
        const validTopics = topics.filter(
          (entry): entry is string => typeof entry === "string",
        );
        if (validTopics.length) preview.topics = validTopics;
      }
      return [preview];
    },
  );

  posts.push(
    ...substackPosts.map((post) => {
      const preview: PostPreviewData = {
        slug: `substack/${post.slug}`,
        title: post.title,
        summary: post.summary,
        publishedAt: post.publishedAt,
        createdAt: formatDate(post.publishedAt),
        imageUrl: post.imageUrl || fallbackImage,
        unoptimizedImage: true,
      };
      if (post.author) preview.author = post.author;
      return preview;
    }),
  );
  posts.sort(
    (a, b) =>
      new Date(b.publishedAt || b.createdAt).getTime() -
      new Date(a.publishedAt || a.createdAt).getTime(),
  );

  return {
    props: {
      posts,
      sanity,
      substack,
    },
    revalidate: sanity.state === "fresh" && substack.state === "fresh" ? 300 : 60,
  };
};

function SourceNotice({ label, status }: { label: string; status?: SourceStatus }) {
  if (!status || status.state === "fresh") return null;
  return (
    <p className={styles.feedNotice}>
      {status.state === "stale"
        ? `${label} as of ${savedCopyDate(status.asOf)}.`
        : `${label} couldn't be loaded right now.`}
    </p>
  );
}

function PostImage({
  post,
  className,
  priority = false,
}: {
  post: PostPreviewData;
  className: string;
  priority?: boolean;
}) {
  return (
    <div className={className}>
      <Image
        alt=""
        src={post.imageUrl || fallbackImage}
        unoptimized={post.unoptimizedImage}
        fill
        priority={priority}
        sizes="(max-width: 767px) 100vw, (max-width: 1100px) 45vw, 560px"
        style={{ objectFit: "cover" }}
      />
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

const Blog: NextPage<{ posts: PostPreviewData[]; sanity?: SourceStatus; substack?: SourceStatus }> = ({ posts, sanity, substack }) => {
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const featured = posts[0];
  const hasArchive = posts.length > 1;
  const topics = useMemo(
    () =>
      Array.from(new Set(posts.slice(1).flatMap((post) => post.topics || []))).sort(),
    [posts],
  );
  const archive = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return posts.slice(1).filter((post) => {
      const matchesQuery =
        !normalizedQuery ||
        [post.title, post.summary, post.author, ...(post.topics || [])]
          .filter((value): value is string => Boolean(value))
          .some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
      return matchesQuery && (!topic || post.topics?.includes(topic));
    });
  }, [posts, query, topic]);
  const resetFilters = (event: MouseEvent<HTMLButtonElement>) => {
    setQuery("");
    setTopic("");
    // Keep keyboard focus in the archive without opening a touch keyboard.
    if (event.detail === 0) searchInput.current?.focus();
  };

  return (
    <Container contentVariant="full" className={styles.page}>
      <NextSeo
        title="Fantasy Hockey Articles & Analysis | FHFH"
        description="Read Five Hole Fantasy Hockey articles on player performance, draft strategy, and practical advice for managing your fantasy hockey team."
      />
      <div className={styles.content}>
        <header className={styles.intro}>
          <div>
            <p className={styles.eyebrow}>Five Hole Fantasy Hockey</p>
            <h1>
              FHFH <em>Articles</em>
            </h1>
          </div>
          <p className={styles.introCopy}>
            A deeper look at the game.
            <br />
            Analysis, insights, and practical fantasy hockey advice.
          </p>
        </header>
        <SourceNotice label="FHFH articles" status={sanity} />
        <SourceNotice label="Substack posts" status={substack} />
        {featured ? (
          <section className={styles.featured} aria-labelledby="latest-article">
            <div className={styles.featuredLabel}>
              <span id="latest-article">Latest article</span>
              {featured.topics?.[0] && <span>{featured.topics[0]}</span>}
            </div>
            <div className={styles.featuredContent}>
              <Link
                className={styles.featuredImageLink}
                aria-label={`Read ${featured.title}`}
                href={`/blog/${featured.slug}`}
              >
                <PostImage
                  post={featured}
                  className={styles.featuredImage}
                  priority
                />
              </Link>
              <div className={styles.featuredText}>
                <h2>
                  <Link href={`/blog/${featured.slug}`}>{featured.title}</Link>
                </h2>
                {featured.summary && (
                  <p className={styles.summary}>{featured.summary}</p>
                )}
                <p className={styles.byline}>
                  {featured.author && (
                    <>
                      <span className={styles.avatar} aria-hidden="true">
                        {initials(featured.author)}
                      </span>
                    </>
                  )}
                  <span className={styles.authorDetails}>
                    {featured.author}
                    <time dateTime={featured.publishedAt}>
                      {featured.createdAt}
                    </time>
                  </span>
                </p>
                <Link
                  className={styles.readButton}
                  href={`/blog/${featured.slug}`}
                >
                  Read article <span aria-hidden="true">→</span>
                </Link>
              </div>
            </div>
          </section>
        ) : sanity?.state === "unavailable" || substack?.state === "unavailable" ? null : (
          <section className={styles.emptyPublication}>
            <h2>No articles published yet.</h2>
            <p>Check back soon for the next FHFH article.</p>
          </section>
        )}
        <div className={styles.libraryGrid}>
          <section className={styles.archive} aria-labelledby="archive-heading">
            <div className={styles.archiveHeader}>
              <h2 id="archive-heading">
                From the <em>archive</em>
              </h2>
              <span>More from FHFH</span>
            </div>
            <div className={styles.filters}>
              <label className={styles.searchLabel}>
                <span>Search archive</span>
                <input
                  ref={searchInput}
                  disabled={!hasArchive}
                  value={query}
                  onChange={(event: ChangeEvent<HTMLInputElement>) =>
                    setQuery(event.target.value)
                  }
                  placeholder="Search archive"
                  type="search"
                />
              </label>
              {topics.length > 0 && (
                <label className={styles.topicLabel}>
                  <span>Topic</span>
                  <select
                    value={topic}
                    onChange={(event) => setTopic(event.target.value)}
                  >
                    <option value="">All topics</option>
                    {topics.map((entry) => (
                      <option value={entry} key={entry}>
                        {entry}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {(query || topic) && (
                <button
                  className={styles.resetButton}
                  onClick={resetFilters}
                  type="button"
                >
                  Reset
                </button>
              )}
            </div>
            <div className={styles.archiveRows}>
              {archive.map((post) => (
                <article className={styles.archiveRow} key={post.slug}>
                  <Link
                    aria-label={`Read ${post.title}`}
                    href={`/blog/${post.slug}`}
                  >
                    <PostImage post={post} className={styles.thumbnail} />
                  </Link>
                  <div>
                    {post.topics?.[0] && (
                      <span className={styles.topic}>{post.topics[0]}</span>
                    )}
                    <h3>
                      <Link href={`/blog/${post.slug}`}>{post.title}</Link>
                    </h3>
                    {post.summary && <p>{post.summary}</p>}
                    <time dateTime={post.publishedAt}>{post.createdAt}</time>
                  </div>
                  <Link
                    className={styles.rowLink}
                    aria-label={`Read ${post.title}`}
                    href={`/blog/${post.slug}`}
                  >
                    →
                  </Link>
                </article>
              ))}
              {featured && !hasArchive && (
                <p className={styles.noResults}>No other articles are available right now.</p>
              )}
              {hasArchive && archive.length === 0 && (
                <p className={styles.noResults}>
                  No articles match those filters.{" "}
                  <button type="button" onClick={resetFilters}>
                    Reset filters
                  </button>
                </p>
              )}
            </div>
          </section>
          <aside className={styles.newsletter}>
            <ArticleNewsletter variant="library" />
          </aside>
        </div>
      </div>
    </Container>
  );
};

export default Blog;
