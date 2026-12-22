import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// Production migrations are installed one at a time, each with its own approval.
// A bulk push would run every parked file, so no script or workflow may call it.
const repoRoot =
  path.basename(process.cwd()) === "web"
    ? path.resolve(process.cwd(), "..")
    : process.cwd();

// "db push", ["db", "push"] and 'db', 'push' all match; so does reset aimed at a remote.
const FORBIDDEN: [string, RegExp][] = [
  ["db push", /\bdb["'`]?[\s,]+["'`]?push\b/],
  ["--include-all", /--include-all\b/],
  ["migration up/repair", /\bmigration["'`]?[\s,]+["'`]?(?:up|repair)\b/],
  ["db reset --linked", /\bdb["'`]?[\s,]+["'`]?reset\b[^\n]*--(?:linked|db-url)/],
];

const RUNNABLE = /\.(?:sh|zsh|bash|command|ya?ml|m?[jt]sx?|c[jt]s|py|rb|mk)$|^(?:Makefile|Dockerfile|Procfile|justfile)$|^(?:package|vercel|deno)\.json$/;
const SKIPPED_DIRS = new Set(["node_modules", ".git", ".vercel", "public", "coverage"]);
// Evidence and past rehearsals, not part of any running script or workflow.
const SKIPPED_ROOTS = new Set(["tasks", "docs", "output"]);

export function findBulkPush(text: string) {
  return FORBIDDEN.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

function runnableFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name) || entry.name.startsWith(".next")) continue;
      if (dir === repoRoot && SKIPPED_ROOTS.has(entry.name)) continue;
      runnableFiles(full, files);
    } else if (RUNNABLE.test(entry.name)) files.push(full);
  }
  return files;
}

describe("bulk migration push", () => {
  it.each([
    ["npx supabase db push --linked", ["db push"]],
    ['spawn("supabase", ["db", "push"])', ["db push"]],
    ["supabase db push --include-all", ["db push", "--include-all"]],
    ["supabase migration repair --status applied 1", ["migration up/repair"]],
    ["supabase db reset --linked", ["db reset --linked"]],
    ["supabase db reset", []],
    ["pushing db rows; supabase gen types", []],
  ])("recognises %s", (text, expected) => {
    expect(findBulkPush(text)).toEqual(expected);
  });

  it("is not wired into any script or workflow", () => {
    const self = path.join("web", "lib", "supabase", "noBulkMigrationPush.test.ts");
    const files = runnableFiles(repoRoot).map((file) => path.relative(repoRoot, file));
    // Proves the walk reaches the places that matter before trusting an empty result.
    expect(files).toEqual(expect.arrayContaining(["web/package.json", self]));
    expect(files.some((file) => file.startsWith(".github/workflows/"))).toBe(true);
    expect(files.some((file) => file.startsWith("web/scripts/"))).toBe(true);

    const found = files
      .filter((file) => file !== self)
      .flatMap((file) =>
        findBulkPush(readFileSync(path.join(repoRoot, file), "utf8")).map(
          (name) => `${file}: ${name}`,
        ),
      );
    expect(found).toEqual([]);
  });
});
