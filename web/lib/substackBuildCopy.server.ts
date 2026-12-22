import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { z } from "zod";

import { getSubstackPosts } from "./substack";

/** Whether the listed Substack posts come from the feed, an older saved copy, or are missing. */
export type SubstackStatus = { state: "fresh" } | { state: "stale"; asOf: string } | { state: "unavailable" };

const previewSchema = z.object({
  slug: z.string().min(1),
  title: z.string().min(1),
  summary: z.string(),
  publishedAt: z.string().datetime(),
  author: z.string(),
  imageUrl: z.string(),
});
const copySchema = z.object({ savedAt: z.string().datetime(), posts: z.array(previewSchema).min(1) });
export type SubstackPreview = z.infer<typeof previewSchema>;

// Vercel keeps .next/cache after a successful build and restores it for the next one.
const copyPath = () => path.join(process.cwd(), ".next/cache/fhfh/substack-posts.json");

async function saveCopy(posts: SubstackPreview[]) {
  const file = copyPath();
  const temporary = `${file}.${process.pid}`;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(temporary, JSON.stringify(copySchema.parse({ savedAt: new Date().toISOString(), posts })));
  await rename(temporary, file);
}

async function readCopy() {
  const copy = copySchema.parse(JSON.parse(await readFile(copyPath(), "utf8")));
  if (Date.parse(copy.savedAt) > Date.now()) throw new Error("The saved Substack copy is dated in the future");
  return copy;
}

/**
 * During a build, a failed feed falls back to the last build's copy so the deploy can finish.
 * On the live site a failure still throws, so Next keeps the last good page.
 */
export async function loadSubstackPreviews(): Promise<{ posts: SubstackPreview[]; status: SubstackStatus }> {
  const building = process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD;
  let posts: SubstackPreview[];
  try {
    posts = await getSubstackPosts();
  } catch (error) {
    if (!building) throw error;
    console.warn("Substack feed unavailable during the build:", error);
    try {
      const copy = await readCopy();
      return { posts: copy.posts, status: { state: "stale", asOf: copy.savedAt } };
    } catch (copyError) {
      console.warn("No usable saved copy of the Substack posts:", copyError);
      return { posts: [], status: { state: "unavailable" } };
    }
  }
  // An empty feed is a real answer, but it must not erase the last copy that had posts.
  if (building && posts.length) {
    await saveCopy(posts).catch((error) => console.warn("Could not save the Substack posts for the next build:", error));
  }
  return { posts, status: { state: "fresh" } };
}
