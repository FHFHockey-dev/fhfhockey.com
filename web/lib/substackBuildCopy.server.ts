import { z } from "zod";

import { isBuilding, readBuildCopy, saveBuildCopy, type SourceStatus } from "./buildCopy.server";
import { getSubstackPosts } from "./substack";

const previewSchema = z.object({
  slug: z.string().min(1),
  title: z.string().min(1),
  summary: z.string(),
  publishedAt: z.string().datetime(),
  author: z.string(),
  imageUrl: z.string(),
});
export type SubstackPreview = z.infer<typeof previewSchema>;

/**
 * During a build, a failed feed falls back to the last build's copy so the deploy can finish.
 * On the live site a failure still throws, so Next keeps the last good page.
 */
export async function loadSubstackPreviews(): Promise<{ posts: SubstackPreview[]; status: SourceStatus }> {
  let posts: SubstackPreview[];
  try {
    posts = await getSubstackPosts();
  } catch (error) {
    if (!isBuilding()) throw error;
    console.warn("Substack feed unavailable during the build:", error);
    const copy = await readBuildCopy("substack-posts", previewSchema);
    return copy
      ? { posts: copy.posts, status: { state: "stale", asOf: copy.savedAt } }
      : { posts: [], status: { state: "unavailable" } };
  }
  // An empty feed is a real answer, but it must not erase the last copy that had posts.
  if (isBuilding() && posts.length) await saveBuildCopy("substack-posts", previewSchema, posts);
  return { posts, status: { state: "fresh" } };
}
