import { groq } from "next-sanity";
import { z } from "zod";

import { isBuilding, readBuildCopy, saveBuildCopy, type SourceStatus } from "./buildCopy.server";
import { getClient } from "./sanity/sanity.server";

const COPY = "sanity-articles";
const TIME_LIMIT_MS = 10_000;
/** An older copy still lists the articles, but is too old to publish them in full. */
const FULL_ARTICLE_LIMIT_MS = 14 * 24 * 60 * 60 * 1000;

const published = groq`_type == "post" && !(_id in path("drafts.**")) && defined(slug.current) && defined(publishedAt) && dateTime(publishedAt) <= dateTime(now())`;
const listFields = `
  title,
  summary,
  mainImage,
  "topics": categories[]->title,
  "slug": slug.current,
  publishedAt,
  author -> { _id, name, bio, image }`;
const listQuery = groq`*[${published}] | order(publishedAt desc) {${listFields}}`;
const fullArticlesQuery = groq`*[${published}] | order(publishedAt desc) {${listFields}, _id, body}`;
const articleQuery = groq`*[${published} && slug.current == $slug][0] {${listFields}, _id, body}`;

const articleSchema = z.object({
  slug: z.string().min(1),
  title: z.string().min(1),
  publishedAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
}).passthrough();
export type SanityArticle = { slug: string; title: string; publishedAt: string; [field: string]: any };

/** Set once Sanity stops answering during a build. Each build runs in new processes, so it never outlives one. */
let notAnswering: Error | null = null;

/**
 * The Sanity client can wait five minutes; a build page gets one. After the first request in a build that times
 * out or can't connect, later ones fail at once instead of each waiting again. Live requests always ask.
 */
export async function fetchSanity(query: string, params?: Record<string, string>): Promise<unknown> {
  if (notAnswering && isBuilding()) throw notAnswering;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      params ? getClient().fetch(query, params) : getClient().fetch(query),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Sanity took too long to answer")), TIME_LIMIT_MS);
      }),
    ]);
  } catch (error) {
    // An error with a status came from Sanity itself, so it is answering.
    if (isBuilding() && !notAnswering && !(error as { statusCode?: number })?.statusCode) {
      notAnswering = error instanceof Error ? error : new Error(String(error));
      console.warn("Sanity stopped answering. Using saved copies for the rest of this build:", notAnswering.message);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchArticles(query: string): Promise<SanityArticle[]> {
  const answer = await fetchSanity(query);
  if (!Array.isArray(answer)) throw new Error("Sanity did not return a list of articles");
  const articles = answer.filter((entry) => articleSchema.safeParse(entry).success);
  if (answer.length && !articles.length) throw new Error("Sanity returned no usable articles");
  return articles;
}

const readArticleCopy = async () => {
  const copy = await readBuildCopy(COPY, articleSchema);
  return copy && Date.now() - Date.parse(copy.savedAt) <= FULL_ARTICLE_LIMIT_MS ? copy : null;
};

/** The list for /blog. Fails on the live site so Next keeps the last good page. */
export async function loadSanityArticles(): Promise<{ posts: SanityArticle[]; status: SourceStatus }> {
  try {
    return { posts: await fetchArticles(listQuery), status: { state: "fresh" } };
  } catch (error) {
    if (!isBuilding()) throw error;
    console.warn("Sanity unavailable during the build:", error);
    const copy = await readBuildCopy(COPY, articleSchema);
    return copy
      ? { posts: copy.posts, status: { state: "stale", asOf: copy.savedAt } }
      : { posts: [], status: { state: "unavailable" } };
  }
}

/** Articles to build ahead: only those with a saved copy, so a later failure can't stop the build. */
export async function loadArticleSlugs(): Promise<string[]> {
  let articles: SanityArticle[];
  try {
    articles = await fetchArticles(fullArticlesQuery);
  } catch (error) {
    if (!isBuilding()) throw error;
    console.warn("Sanity unavailable during the build:", error);
    articles = (await readArticleCopy())?.posts ?? [];
    return articles.map((article) => article.slug);
  }
  if (isBuilding() && articles.length && !(await saveBuildCopy(COPY, articleSchema, articles))) return [];
  return articles.map((article) => article.slug);
}

/** One article; null only when Sanity answers that it doesn't exist. */
export async function loadArticle(slug: string): Promise<{ article: SanityArticle; savedAt?: string } | null> {
  try {
    const answer = await fetchSanity(articleQuery, { slug });
    if (answer === null) return null;
    if (!articleSchema.safeParse(answer).success) throw new Error("Sanity returned an unusable article");
    return { article: answer as SanityArticle };
  } catch (error) {
    if (!isBuilding()) throw error;
    const copy = await readArticleCopy();
    const article = copy?.posts.find((entry) => entry.slug === slug);
    if (!copy || !article) throw error;
    console.warn(`Using the saved copy of ${slug}:`, error);
    return { article, savedAt: copy.savedAt };
  }
}
