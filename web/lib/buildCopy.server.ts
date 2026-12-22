import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { z } from "zod";

/** Whether a source's posts are current, come from an older saved copy, or are missing. */
export type SourceStatus = { state: "fresh" } | { state: "stale"; asOf: string } | { state: "unavailable" };

export const isBuilding = () => process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD;

// Vercel keeps .next/cache after a successful build and restores it for the next one.
const copyPath = (name: string) => path.join(process.cwd(), ".next/cache/fhfh", `${name}.json`);
const copyOf = <T extends z.ZodTypeAny>(post: T) => z.object({ savedAt: z.string().datetime(), posts: z.array(post).min(1) });

/** Keeps the last good posts for the next build. Returns whether it worked; never throws. */
export async function saveBuildCopy<T extends z.ZodTypeAny>(name: string, post: T, posts: unknown[]): Promise<boolean> {
  try {
    const file = copyPath(name);
    const temporary = `${file}.${process.pid}`;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(temporary, JSON.stringify(copyOf(post).parse({ savedAt: new Date().toISOString(), posts })));
    await rename(temporary, file);
    return true;
  } catch (error) {
    console.warn(`Could not save ${name} for the next build:`, error);
    return false;
  }
}

/** The last good posts, or null when there is no usable copy. */
export async function readBuildCopy<T extends z.ZodTypeAny>(name: string, post: T): Promise<{ savedAt: string; posts: z.output<T>[] } | null> {
  try {
    const copy = copyOf(post).parse(JSON.parse(await readFile(copyPath(name), "utf8")));
    if (Date.parse(copy.savedAt) > Date.now()) throw new Error("The copy is dated in the future");
    return copy;
  } catch (error) {
    console.warn(`No usable saved copy of ${name}:`, error);
    return null;
  }
}
