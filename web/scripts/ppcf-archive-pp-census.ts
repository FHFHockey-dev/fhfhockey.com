/**
 * DRAFT (2026-12-06), not runnable as is. The dry-run result in tasks/TASKS/lines-pp-carry-forward is stale:
 * 7b9493a91 added a time-bound no-cue path. No backfill is decided. Do not run it without a new approved plan: it
 * reads the PRODUCTION database with the service-role key.
 *
 * PPCF season census of numbered PP reports (read-only). Reuses the frozen Luna archive (six retained source tables,
 * retention clock <= 2026-11-21T20:04Z) and adds only rows retained after that cutoff, read with paged SELECTs (<= 1,000
 * rows, sequential, paused). No NHL or NST reads.
 *
 * Per distinct original post: numbered-PP text test, the live hasPenaltyCuePhrase, the original post's clock (decoded from
 * the original's own ID, never the embedded quote's), team/game coverage from retained snapshots + the games table, and
 * late arrival (first retained after the archive cutoff although published before it).
 *
 * Run from web/:
 *   NODE_PATH=. npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' \
 *     scripts/ppcf-archive-pp-census.ts --archive <luna-backlog/inventory> --out <file.json> [--through 2026-11-25]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { hasPenaltyCuePhrase } from "lib/lines/ppClue";

config({ path: ".env.local" });
const arg = (name: string, fallback?: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const ARCHIVE = arg("archive")!, OUT = arg("out")!, THROUGH = arg("through", "2026-11-25")!;
const CUTOFF = "2026-11-21T20:04:00Z";
const SEASON_START = "2026-09-29T21:00:00Z"; // game 2026020001
if (!ARCHIVE || !OUT) throw new Error("--archive and --out are required");

const raw = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const supabase = { from: (table: string) => ({ select: (columns: string) => raw.from(table).select(columns) }) }; // SELECT only
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const queryLog: { label: string; page: number; rows: number }[] = [];
async function pages<T>(label: string, build: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let page = 0; ; page++) {
    const { data, error } = await build(page * 1000, page * 1000 + 999);
    if (error) throw new Error(`${label}: ${error.message}`);
    queryLog.push({ label, page, rows: data?.length ?? 0 });
    out.push(...(data ?? []));
    await sleep(750);
    if (!data || data.length < 1000) return out;
  }
}

/** X snowflake → publication instant of that post. */
const snowflakeTime = (id: string | null | undefined) => id && /^\d{15,20}$/.test(id) ? new Date(Number((BigInt(id) >> BigInt(22)) + BigInt("1288834974657"))).toISOString() : null;
const NUMBERED_PP = /\bPP\s*-?\s*[12]\b|\b(?:first|second|1st|2nd)\s+(?:power[- ]?play|PP)\s+unit\b|\bpower[- ]?play\s+unit\s*(?:#\s*)?(?:[12]|one|two)\b/i;
type Row = { table: string; locator: string; provider: string | null; account: string | null; postId: string | null; original: string | null; wrapper: string | null;
  text: string; retained: string | null; quoteId: string | null; teamIds: number[]; gameIds: number[]; fromArchive: boolean };
/** Snapshot/CCC capture keys: `<source>:<date>:<teamId>:<gameId|no-game>:<tweet>:...`. */
function locatorScope(locator: string): { teamIds: number[]; gameIds: number[] } {
  const parts = locator.split(":");
  const team = Number(parts[2]), game = Number(parts[3]);
  return { teamIds: Number.isSafeInteger(team) && team > 0 && team < 100 ? [team] : [], gameIds: Number.isSafeInteger(game) && game > 2026000000 ? [game] : [] };
}

async function main() {
  // A. Frozen archive: raw rows (text) joined to the index (original / wrapper identity).
  const tables = ["lines_ccc_ifttt_events", "line_source_ifttt_events", "x_timeline_shadow_posts", "social_share_x_posts", "lines_ccc", "line_source_snapshots"];
  const rows: Row[] = [];
  for (const table of tables) {
    const index = new Map<string, any>();
    for (const line of readFileSync(join(ARCHIVE, `${table}.index.jsonl`), "utf8").split("\n")) if (line) { const item = JSON.parse(line); index.set(`${item.locator}|${item.raw_hash}`, item); }
    for (const line of readFileSync(join(ARCHIVE, `${table}.jsonl`), "utf8").split("\n")) {
      if (!line) continue;
      const item = JSON.parse(line), ref = index.get(`${item.locator}|${item.raw_hash}`);
      const scope = table === "line_source_snapshots" || table === "lines_ccc" ? locatorScope(item.locator) : { teamIds: [], gameIds: [] };
      rows.push({ table, locator: item.locator, provider: item.provider, account: item.account, postId: item.tweet_id, original: ref?.original ?? null, wrapper: ref?.wrapper ?? null,
        text: item.original_text ?? item.text ?? "", retained: item.observed, quoteId: item.quote_id, ...scope, fromArchive: true });
    }
  }
  const archiveRows = rows.length;

  // B. Rows retained after the archive cutoff (same six tables and retention clocks as the archive).
  const end = new Date(Date.parse(`${THROUGH}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10) + "T09:00:00Z";
  const fxCols = (path: string) => `fx_id:${path}->>id,fx_author:${path}->author->>screen_name,fx_wrapper:${path}->>repost_wrapper_id,fx_text:${path}->raw_text->>text,quote_id:${path}->quote->>id`;
  const specs: { table: string; clock: string; key: string; text: string; extra: string; filter?: (q: any) => any }[] = [
    { table: "lines_ccc_ifttt_events", clock: "received_at", key: "id", text: "text", extra: `tweet_id,provider:source,account:source_account,${fxCols("raw_payload->fx")}` },
    { table: "line_source_ifttt_events", clock: "received_at", key: "id", text: "text", extra: `tweet_id,provider:source,account:source_account,${fxCols("raw_payload->fx")}` },
    { table: "x_timeline_shadow_posts", clock: "first_seen_at", key: "id", text: "text", extra: `tweet_id,account:source_account,${fxCols("raw_payload")}` },
    { table: "social_share_x_posts", clock: "received_at", key: "tweet_id", text: "post_text", extra: `tweet_id,account:username,${fxCols("raw_payload->fx")}` },
    { table: "lines_ccc", clock: "observed_at", key: "capture_key", text: "raw_text", extra: `tweet_id,team_id,game_id,${fxCols("raw_payload->fx")}` },
    { table: "line_source_snapshots", clock: "observed_at", key: "capture_key", text: "raw_text", extra: `tweet_id,team_id,game_id,account:source_account,source,${fxCols("raw_payload->fx")}`,
      filter: (q) => q.neq("source", "tweet_projection") },
  ];
  for (const spec of specs) {
    const fresh = await pages<any>(`${spec.table}:retained>${CUTOFF}`, (from, to) => {
      let q = supabase.from(spec.table).select(`locator:${spec.key},body:${spec.text},retained:${spec.clock},${spec.extra}`).gt(spec.clock, CUTOFF).lt(spec.clock, end);
      if (spec.filter) q = spec.filter(q);
      return q.order(spec.clock).order(spec.key).range(from, to);
    });
    for (const item of fresh) {
      const isRelay = !!item.fx_wrapper || /^\s*RT\s+@/i.test(item.body ?? "");
      const original = item.fx_id ?? (isRelay ? null : item.tweet_id);
      rows.push({ table: spec.table, locator: String(item.locator), provider: item.provider ?? (item.fx_id ? "fxtwitter" : null), account: item.account ?? null, postId: item.tweet_id,
        original, wrapper: isRelay ? item.fx_wrapper ?? item.tweet_id : null, text: item.fx_text ?? item.body ?? "", retained: item.retained, quoteId: item.quote_id ?? null,
        teamIds: item.team_id ? [item.team_id] : [], gameIds: item.game_id ? [item.game_id] : [], fromArchive: false });
    }
  }

  // C. Season games, for team/game coverage at the original clock.
  const games = await pages<any>("games:2026-27_regular", (from, to) => supabase.from("games").select("id,date,startTime,homeTeamId,awayTeamId")
    .gte("id", 2026020001).lte("id", 2026021312).order("id").range(from, to));

  // D. Group by original post (or, for an unproven relay, by its own wrapper/post id); keep the PP-numbered ones.
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.original ? `original:${row.original}` : `unverified:${row.wrapper ?? row.postId ?? row.locator}`;
    groups.set(key, [...groups.get(key) ?? [], row]);
  }
  const counts: Record<string, number> = {};
  const tally = (key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
  const reports: any[] = [];
  for (const [key, group] of groups) {
    const texts = [...new Set(group.map((row) => row.text).filter((text) => NUMBERED_PP.test(text)))];
    if (!texts.length) continue;
    const original = group[0]!.original;
    const publishedAt = snowflakeTime(original); // the original's own clock; never quote_clock
    if (publishedAt && publishedAt < SEASON_START) { tally("excluded:before_season_opener"); continue; }
    if (publishedAt && Date.parse(publishedAt) >= Date.parse(end)) { tally("excluded:after_through"); continue; }
    const retained = group.map((row) => row.retained).filter((value): value is string => !!value).sort();
    const firstRetained = retained[0] ?? null;
    const archived = group.some((row) => row.fromArchive);
    const teamIds = [...new Set(group.flatMap((row) => row.teamIds))];
    const gameIds = [...new Set(group.flatMap((row) => row.gameIds))];
    const cue = texts.some(hasPenaltyCuePhrase);
    // Schedule coverage: the team's game on the original's Eastern date (screening only; binding uses live evidence).
    const etDate = publishedAt ? new Date(Date.parse(publishedAt) - 5 * 3_600_000).toISOString().slice(0, 10) : null;
    const teamGames = etDate ? games.filter((game) => game.date === etDate && teamIds.some((team) => [game.homeTeamId, game.awayTeamId].includes(team))) : [];
    const inGameWindow = publishedAt ? teamGames.filter((game) => Date.parse(game.startTime) <= Date.parse(publishedAt) && Date.parse(publishedAt) <= Date.parse(game.startTime) + 4 * 3_600_000) : [];
    const lateArrival = !!publishedAt && publishedAt <= CUTOFF && !archived;
    const coverage = !original ? "original_unverified" : !teamIds.length ? "missing_team" : !teamGames.length ? "missing_game_that_day" : "covered";
    tally(`numbered_pp_reports`);
    tally(`origin:${archived ? "archive" : "since_cutoff"}`);
    tally(`coverage:${coverage}`);
    if (lateArrival) tally("late_arrival:published_before_cutoff_retained_after");
    if (cue) tally(`cue_phrase:${coverage}`);
    if (coverage === "covered") tally(`covered:${inGameWindow.length ? "inside_game_window" : "outside_game_window"}${cue ? "+cue" : ""}`);
    reports.push({ key, original, publishedAt, firstRetained, archived, lateArrival, coverage, teamIds, gameIds, teamGames: teamGames.map((game) => game.id),
      inGameWindow: inGameWindow.map((game) => game.id), cue, accounts: [...new Set(group.map((row) => row.account))], tables: [...new Set(group.map((row) => row.table))],
      rows: group.length, quoteIds: [...new Set(group.map((row) => row.quoteId).filter(Boolean))], text: texts[0] });
  }
  reports.sort((a, b) => String(a.publishedAt).localeCompare(String(b.publishedAt)));
  const out = { generatedAt: new Date().toISOString(), cutoff: CUTOFF, seasonStart: SEASON_START, through: THROUGH, archiveRows, sinceCutoffRows: rows.length - archiveRows,
    distinctPosts: groups.size, counts, reports, queryLog };
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ ...out, reports: reports.filter((report) => report.cue).map(({ text, ...rest }) => ({ ...rest, text: text.slice(0, 160) })), queryLog: queryLog.length }, null, 2));
}
main().catch((error) => { console.error(error); process.exit(1); });
