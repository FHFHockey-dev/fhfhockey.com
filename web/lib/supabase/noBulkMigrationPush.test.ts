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

// Numbers other work has claimed. A file may use one only under the name given here.
// Two unrelated files shared 20261211120000, and two nearly shared 20261222150000.
const RESERVED: Record<string, string> = {
  "20261222100000": "rolling_catchup_change_capture",
  "20261222110000": "rolling_catchup_queue",
  "20261222160000": "x_timeline_watchdog_one_hour_rule",
  "20261223100000": "cron_report_watchdog",
  "20261223110000": "cron_report_slot_new_york",
  "20261225100000": "rolling_catchup_rates_columns",
};

export function migrationNumberProblems(names: string[]) {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const name of names) {
    const match = /^(\d{14})_([a-z0-9_]+)\.sql$/.exec(name);
    if (!match) {
      problems.push(`${name}: not <14 digits>_<name>.sql`);
      continue;
    }
    const [, version, label] = match;
    const other = seen.get(version);
    if (other) problems.push(`${version}: used by ${other} and ${name}`);
    seen.set(version, name);
    if (RESERVED[version] && RESERVED[version] !== label)
      problems.push(`${version}: reserved for ${RESERVED[version]}, used by ${name}`);
  }
  return problems;
}

describe("migration numbers", () => {
  it("catches a shared number, a taken reservation and a malformed name", () => {
    expect(
      migrationNumberProblems([
        "20261211120000_a.sql",
        "20261211120000_b.sql",
        "20261223100000_something_else.sql",
        "2026_short.sql",
      ]),
    ).toEqual([
      "20261211120000: used by 20261211120000_a.sql and 20261211120000_b.sql",
      "20261223100000: reserved for cron_report_watchdog, used by 20261223100000_something_else.sql",
      "2026_short.sql: not <14 digits>_<name>.sql",
    ]);
    expect(migrationNumberProblems(["20261223100000_cron_report_watchdog.sql"])).toEqual([]);
  });

  it("are unique, and never reuse a retired file's number", () => {
    const sql = (dir: string) =>
      readdirSync(path.join(repoRoot, "supabase", dir)).filter((name) => name.endsWith(".sql"));
    const active = sql("migrations");
    expect(active.length).toBeGreaterThan(200);
    expect(migrationNumberProblems([...active, ...sql("migration-archive/retired-20261222")])).toEqual([]);
  });
});
