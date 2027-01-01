import { withNstJobLifecycle } from "lib/nst/jobLifecycle.server";
import { createHash } from "node:crypto";
import { NstExecutionLimitError, type NstRequestControl } from "lib/nst/requestBudget";
import { readLateGoalieCoverage, readLastNightGoalieProof, latePageMatches, goalieLateTable, type LateGoalieDay } from "lib/nst/goalieLateCoverage.server";
import { completedGoalieDate, type GoalieDataset } from "lib/nst/goalieCatchup";
import { runGoalieCatchupStep, type GoalieSourceResult } from "lib/nst/goalieCatchup.server";
import { prepareGoalieCatchup } from "lib/nst/goaliePreparation.server";
// /Users/tim/Desktop/FHFH/fhfhockey.com/web/pages/api/v1/db/update-nst-goalies.ts

/**
 * This API route is responsible for scraping and updating goalie game log data from Natural Stat Trick (NST).
 * It supports several modes of operation, controlled by query parameters.
 *
 * --- Query Parameters ---
 *
 * 1. `runMode` (optional): Specifies the operation mode for the data fetch.
 *    - `incremental` (default): Fetches data from the last successfully scraped date up to the current date.
 *      This is the most common mode for daily updates.
 *      Example: /api/v1/db/update-nst-goalies
 *      Example: /api/v1/db/update-nst-goalies?runMode=incremental
 *
 *    - `forward`: Performs a full refresh of the current season's data from its start date to the current date.
 *      Useful for correcting widespread data issues within the current season.
 *      Example: /api/v1/db/update-nst-goalies?runMode=forward
 *
 *    - `reverse`: Fetches all historical data for all past seasons, starting from the most recent season and going
 *      backward in time. This is a heavy operation intended for initial data backfills or major historical updates.
 *      It can be combined with the `startDate` parameter to begin the process from a specific point in the past.
 *      Example: /api/v1/db/update-nst-goalies?runMode=reverse
 *
 * 2. `startDate` (optional): Used exclusively with `runMode=reverse` or `runMode=incremental`.
 *    - In `reverse` mode: Defines the starting date for the historical data fetch. The script will identify the season
 *      corresponding to this date and begin its reverse chronological fetch from there.
 *    - In `incremental` mode: Defines the starting date for the forward fetch. The script will fetch data from this date
 *      up to the current date.
 *    The format must be YYYY-MM-DD.
 *
 *    Example: /api/v1/db/update-nst-goalies?runMode=reverse&startDate=2024-02-05
 *    Example: /api/v1/db/update-nst-goalies?runMode=incremental&startDate=2025-10-01
 *
 * 3. `overwrite` (optional): Controls whether to re-fetch and overwrite existing dates.
 *    - Accepted: `yes` | `no` (also `true` | `false`, `1` | `0`)
 *    - Defaults preserve current behavior:
 *      - reverse/forward: overwrite defaults to yes (full-refresh)
 *      - incremental: overwrite defaults to no (skip complete dates)
 *    Example: /api/v1/db/update-nst-goalies?runMode=reverse&overwrite=no
 *
 *    /api/v1/db/update-nst-goalies?runMode=incremental&overwrite=yes&startDate=2026-03-01
 *
 * 4. `datasetType` (optional): Filters the operation to a specific dataset type.
 *    Useful for debugging or targeting a specific table.
 *    Example: /api/v1/db/update-nst-goalies?runMode=forward&datasetType=ppRates
 *
 * 5. `season` (optional): Refills specific dates of a completed season, resolved from the
 *    `seasons` table. Requires `startDate` (inside that season's startDate..regularSeasonEndDate)
 *    and `maxDays` (at most 14); `maxUrls` defaults to and may not exceed 6. Only
 *    `runMode=incremental` (or no runMode) is accepted, and the current or a future season is
 *    rejected. Dates after the regular-season end are dropped, never clamped into range.
 *    Example: /api/v1/db/update-nst-goalies?season=20252026&startDate=2026-04-11&maxDays=6&maxUrls=6
 *
 * 6. `catchupScope`: Runs one bounded step of a previously persisted checkpoint
 *    cohort. May only be combined with the runner's `deadlineAt`. Requires the
 *    checkpoint SQL, final-day evidence and exclusive NST clearance; disabled
 *    control or missing prerequisites never fall back to legacy provider work.
 *
 * --- How It Works ---
 *
 * - The script initiates a connection to a Supabase database to store the scraped data.
 * - It constructs URLs for the Natural Stat Trick website based on the date range and game situations (e.g., even strength, power play).
 * - A rate limiter is used to avoid sending too many requests to the NST server in a short period.
 * - It uses `axios` to fetch the HTML content and `cheerio` to parse the data tables.
 * - Goalie names are normalized and mapped to corresponding player IDs in the database.
 * - The parsed and cleaned data is then "upserted" into the appropriate Supabase tables.
 * - The entire process is logged in a `cron_job_audit` table for monitoring and debugging.
 */

import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { withNhlOffSeasonSkip } from "lib/cron/nhlOffSeason";
import adminOnly, { invokedByCron } from "utils/adminOnlyMiddleware";
import {
  DEFAULT_MAX_PENDING_URLS_PER_RUN,
  NST_GOALIES_REQUEST_INTERVAL_MS,
  NST_STRICT_MAX_URLS_PER_RUN,
  resolveGoalieNstRequestPlan
} from "lib/cron/nstBurstPlans";
import type { NextApiRequest, NextApiResponse } from "next";
import * as cheerio from "cheerio";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import {
  fetchNstTextByUrl,
  isNstAuthError,
  isNstConfigError,
  isNstRateLimitError
} from "lib/nst/client";
import { fetchCurrentSeason } from "utils/fetchCurrentSeason";
import { parseISO } from "date-fns";

dotenv.config({ path: "./../../../.env.local" });

const supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error("Supabase URL or Service Role Key is missing.");
  process.exit(1);
}

const supabase: SupabaseClient = createClient(supabaseUrl, supabaseKey);

// Delay interval between requests in milliseconds
const BASE_URL = "https://data.naturalstattrick.com/playerteams.php";

// --- Header Mappings for Goalie Data ---
const goalieCountsHeaderMap: Record<string, string> = {
  GP: "gp",
  TOI: "toi",
  "Shots Against": "shots_against",
  Saves: "saves",
  "Goals Against": "goals_against",
  "SV%": "sv_percentage",
  GAA: "gaa",
  GSAA: "gsaa",
  "xG Against": "xg_against",
  "HD Shots Against": "hd_shots_against",
  "HD Saves": "hd_saves",
  "HDSV%": "hd_sv_percentage",
  HDGAA: "hd_gaa",
  HDGSAA: "hd_gsaa",
  "MD Shots Against": "md_shots_against",
  "MD Saves": "md_saves",
  "MD Goals Against": "md_goals_against",
  "MDSV%": "md_sv_percentage",
  MDGAA: "md_gaa",
  MDGSAA: "md_gsaa",
  "LD Shots Against": "ld_shots_against",
  "LDSV%": "ld_sv_percentage",
  LDGAA: "ld_gaa",
  LDGSAA: "ld_gsaa",
  "Rush Attempts Against": "rush_attempts_against",
  "Rebound Attempts Against": "rebound_attempts_against",
  "Avg. Shot Distance": "avg_shot_distance",
  "Avg. Goal Distance": "avg_goal_distance"
};

const goalieRatesHeaderMap: Record<string, string> = {
  GP: "gp",
  TOI: "toi",
  "TOI/GP": "toi_per_gp",
  "Shots Against/60": "shots_against_per_60",
  "Saves/60": "saves_per_60",
  "SV%": "sv_percentage",
  GAA: "gaa",
  "GSAA/60": "gsaa_per_60",
  "xG Against/60": "xg_against_per_60",
  "HD Shots Against/60": "hd_shots_against_per_60",
  "HD Saves/60": "hd_saves_per_60",
  "HDSV%": "hd_sv_percentage",
  HDGAA: "hd_gaa",
  "HDGSAA/60": "hd_gsaa_per_60",
  "MD Shots Against/60": "md_shots_against_per_60",
  "MD Saves/60": "md_saves_per_60",
  "MDSV%": "md_sv_percentage",
  MDGAA: "md_gaa",
  "MDGSAA/60": "md_gsaa_per_60",
  "LD Shots Against/60": "ld_shots_against_per_60",
  "LD Saves/60": "ld_saves_per_60",
  "LDSV%": "ld_sv_percentage",
  LDGAA: "ld_gaa",
  "LDGSAA/60": "ld_gsaa_per_60",
  "Rush Attempts Against/60": "rush_attempts_against_per_60",
  "Rebound Attempts Against/60": "rebound_attempts_against_per_60",
  "Avg. Shot Distance": "avg_shot_distance",
  "Avg. Goal Distance": "avg_goal_distance"
};

function mapGoalieHeaderToColumn(
  header: string,
  datasetType: string
): string | null {
  // 'Player' and 'Team' are handled separately.
  if (header === "Player" || header === "Team") return null;
  if (datasetType.endsWith("Counts")) {
    return goalieCountsHeaderMap[header] || null;
  } else if (datasetType.endsWith("Rates")) {
    return goalieRatesHeaderMap[header] || null;
  }
  return null;
}

// --- Table Name Mapping ---
const goalieTableMapping: Record<string, string> = {
  "5v5Counts": "nst_gamelog_goalie_5v5_counts",
  "5v5Rates": "nst_gamelog_goalie_5v5_rates",
  evCounts: "nst_gamelog_goalie_ev_counts",
  evRates: "nst_gamelog_goalie_ev_rates",
  allCounts: "nst_gamelog_goalie_all_counts",
  allRates: "nst_gamelog_goalie_all_rates",
  ppCounts: "nst_gamelog_goalie_pp_counts",
  ppRates: "nst_gamelog_goalie_pp_rates",
  pkCounts: "nst_gamelog_goalie_pk_counts",
  pkRates: "nst_gamelog_goalie_pk_rates"
};

function getGoalieTableName(datasetType: string): string {
  const tableName = goalieTableMapping[datasetType] || "unknown_goalie_table";
  if (tableName === "unknown_goalie_table") {
    console.warn(
      `Warning: datasetType "${datasetType}" is not mapped to a valid goalie table.`
    );
  }
  return tableName;
}

// --- Utility Functions ---
function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parsePositiveIntParam(
  value: string | string[] | undefined
): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

type RunMode = "incremental" | "forward" | "reverse";

const PAST_SEASON_MAX_DAYS = 14;

class PastSeasonRequestError extends Error {}

type PastSeasonQuery = { season: number; startDate: string; maxDays: number; maxPendingUrls: number };

// Validates a `season=` refill request before any database or provider work.
function parsePastSeasonQuery(query: NextApiRequest["query"]): PastSeasonQuery | string {
  const { season, startDate, maxDays, maxUrls, runMode } = query;
  const seasonMatch = typeof season === "string" ? /^(\d{4})(\d{4})$/.exec(season) : null;
  if (!seasonMatch || Number(seasonMatch[2]) !== Number(seasonMatch[1]) + 1) {
    return "season must be an 8-digit season id such as 20252026.";
  }
  if (typeof startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
      Number.isNaN(Date.parse(`${startDate}T00:00:00Z`)) ||
      new Date(Date.parse(`${startDate}T00:00:00Z`)).toISOString().slice(0, 10) !== startDate) {
    return "season requires an explicit startDate (YYYY-MM-DD).";
  }
  if (typeof maxDays !== "string" || !/^\d+$/.test(maxDays) || Number(maxDays) < 1 || Number(maxDays) > PAST_SEASON_MAX_DAYS) {
    return `season requires maxDays between 1 and ${PAST_SEASON_MAX_DAYS}.`;
  }
  if (maxUrls !== undefined && (typeof maxUrls !== "string" || !/^\d+$/.test(maxUrls) ||
      Number(maxUrls) < 1 || Number(maxUrls) > NST_STRICT_MAX_URLS_PER_RUN)) {
    return `season allows maxUrls between 1 and ${NST_STRICT_MAX_URLS_PER_RUN}.`;
  }
  if (runMode !== undefined && runMode !== "incremental") {
    return "season supports only runMode=incremental.";
  }
  return { season: Number(season), startDate, maxDays: Number(maxDays),
    maxPendingUrls: maxUrls === undefined ? NST_STRICT_MAX_URLS_PER_RUN : Number(maxUrls) };
}

async function fetchPastSeason(seasonId: number, deadlineAt: number) {
  const current = await boundedGoalieQuery(fetchCurrentSeason(), deadlineAt);
  if (!(seasonId < current.id)) {
    throw new PastSeasonRequestError(`season ${seasonId} is not a completed season (current is ${current.id}).`);
  }
  const { data, error } = await boundedGoalieQuery(supabase
    .from("seasons")
    .select("id,startDate,regularSeasonEndDate,endDate")
    .eq("id", seasonId)
    .maybeSingle(), deadlineAt);
  if (error) throw new Error("Season lookup failed; no provider request started.");
  if (!data?.startDate || !data.regularSeasonEndDate) {
    throw new PastSeasonRequestError(`season ${seasonId} is not in the seasons table.`);
  }
  return data as { id: number; startDate: string; regularSeasonEndDate: string; endDate: string };
}

function parseRunMode(value: string | string[] | undefined): RunMode {
  const raw = (Array.isArray(value) ? value[0] : value)?.toLowerCase();
  if (raw === "forward" || raw === "reverse" || raw === "incremental") {
    return raw;
  }
  return "incremental";
}

function parseBooleanParam(
  value: string | string[] | undefined
): boolean | undefined {
  const raw = (Array.isArray(value) ? value[0] : value)?.toLowerCase();
  if (!raw) return undefined;
  if (["yes", "true", "1"].includes(raw)) return true;
  if (["no", "false", "0"].includes(raw)) return false;
  return undefined;
}

function getDatesBetween(start: Date, end: Date): string[] {
  const dates: string[] = [];
  const current = new Date(start);
  while (current <= end) {
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    dates.push(`${yyyy}-${mm}-${dd}`);
    current.setDate(current.getDate() + 1);
  }
  return dates;
}

// --- Name Mapping for Goalies ---
const goalieNameMapping: Record<string, { fullName: string }> = {
  "Jacob Markstrom": { fullName: "Jacob Markstrom" },
  "Sam Montembeault": { fullName: "Samuel Montembeault" }
  // Add additional goalie mappings here if needed.
};

const troublesomePlayers: string[] = [];

async function boundedGoalieQuery<T>(query: PromiseLike<T>, deadlineAt: number, timeoutMs = 5_000): Promise<T> {
  const controller = new AbortController();
  const remaining = Math.min(timeoutMs, deadlineAt - Date.now());
  if (remaining <= 0) throw new Error("Goalie database deadline exhausted.");
  const abortable = query as PromiseLike<T> & { abortSignal?: (signal: AbortSignal) => PromiseLike<T> };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      abortable.abortSignal ? abortable.abortSignal(controller.signal) : query,
      new Promise<never>((_, reject) => { timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Goalie database acknowledgement timed out."));
      }, remaining); }),
    ]);
  } finally { clearTimeout(timer); }
}

// Use the already persisted complete 32-club calendar receipt. A missing games
// row alone is never evidence of a day off. The latest receipt must be fresh,
// structurally complete and consistent with stored regular-season games.
// Unknown/failed evidence keeps the original NST request plan.
async function readProvenNoRegularSeasonGameDates(
  dates: readonly string[], seasonId: number, deadlineAt: number,
): Promise<Set<string>> {
  const none = new Set<string>();
  const now = Date.now();
  const freshnessMs = 36 * 60 * 60 * 1000;
  try {
    const receipt = await boundedGoalieQuery(supabase.from("cron_job_audit")
      .select("run_time,status,calendar:details->responseOutcome->rankingsCalendar")
      .eq("job_name", "/api/v1/db/update-games")
      .gte("run_time", new Date(now - freshnessMs).toISOString())
      .order("run_time", { ascending: false }).limit(2), deadlineAt);
    if (receipt.error || !Array.isArray(receipt.data) || !receipt.data.length) return none;
    const [row, previous] = receipt.data;
    const calendar = row?.calendar;
    if (!calendar || typeof calendar !== "object" || Array.isArray(calendar)) return none;
    const observedAt = typeof calendar.observedAt === "string" ? Date.parse(calendar.observedAt) : NaN;
    const runTime = typeof row?.run_time === "string" ? Date.parse(row.run_time) : NaN;
    if (row?.status !== "success" || calendar?.version !== 1 || calendar.status !== "complete" ||
        calendar.seasonId !== seasonId || !Number.isFinite(observedAt) || !Number.isFinite(runTime) ||
        observedAt < now - freshnessMs || observedAt > runTime || runTime > now ||
        (previous && !(Date.parse(previous.run_time) < runTime))) return none;

    // The version-1 producer emits precisely 15 consecutive Eastern dates and
    // regular-season NHL IDs, after both clubs agree and all 32 are present.
    const eastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit" }).format(observedAt);
    const latestDay = Date.parse(eastern + "T00:00:00Z");
    const days = calendar.days;
    if (!days || typeof days !== "object" || Array.isArray(days) || Object.keys(days).length !== 15) return none;
    const seen = new Set<number>();
    const seasonPrefix = String(Math.floor(seasonId / 10000)) + "02";
    for (let offset = 0; offset < 15; offset++) {
      const date = new Date(latestDay - offset * 86_400_000).toISOString().slice(0, 10);
      const ids = Object.hasOwn(days, date) ? days[date] : null;
      if (!Array.isArray(ids) || ids.length > 16) return none;
      for (const id of ids) {
        if (typeof id !== "number" || !Number.isSafeInteger(id) || String(id).length !== 10 ||
            !String(id).startsWith(seasonPrefix) || seen.has(id)) return none;
        seen.add(id);
      }
    }
    const candidates = dates.filter(date => {
      const ids = Object.hasOwn(days, date) ? days[date] : null;
      // A schedule observed during the candidate day cannot prove that no game
      // was added later that day. A later Eastern civil date is mandatory.
      return date < eastern && Array.isArray(ids) && ids.length === 0;
    });
    if (!candidates.length) return none;
    // A successful, exact count protects against a truncated read. A known
    // regular game on a candidate date contradicts the no-game receipt.
    const stored = await boundedGoalieQuery(supabase.from("games")
      .select("id,date", { count: "exact" }).eq("seasonId", seasonId).eq("type", 2)
      .in("date", candidates).limit(241), deadlineAt);
    if (stored.error || !Array.isArray(stored.data) || stored.count !== stored.data.length ||
        stored.data.some(game => !Number.isSafeInteger(game.id) || !candidates.includes(game.date))) return none;
    const contradicted = new Set(stored.data.map(game => game.date));
    return new Set(candidates.filter(date => !contradicted.has(date)));
  } catch {
    return none;
  }
}

// Resolves an NST goalie name to one players.id. Two goalies can share a name (two
// Matt Murrays), so several candidates are narrowed by who has a WGO row that date,
// then by current team; anything still ambiguous returns null and nothing is written.
async function getGoalieIdByName(
  fullName: string,
  team: string,
  date: string,
  deadlineAt: number,
  exactIdentity = false
): Promise<number | null> {
  const mappedName = goalieNameMapping[fullName]
    ? goalieNameMapping[fullName].fullName
    : fullName;

  const findCandidates = (exact: boolean) => {
    const query = supabase.from("players").select("id,team_id").eq("position", "G");
    return boundedGoalieQuery((exact ? query.eq("fullName", mappedName) : query.ilike("fullName", `%${mappedName}%`))
      .limit(5), deadlineAt);
  };
  let { data, error } = await findCandidates(true);
  if (!error && !exactIdentity && (data ?? []).length === 0) ({ data, error } = await findCandidates(false));
  const candidates = (data ?? []) as Array<{ id: number; team_id: number | null }>;

  if (error) return null;
  if (candidates.length === 1) return candidates[0].id;
  if (candidates.length === 0) {
    troublesomePlayers.push(`${fullName} (${team})`);
    return null;
  }

  const ids = candidates.map((candidate) => candidate.id);
  const wgo = await boundedGoalieQuery(supabase
    .from("wgo_goalie_stats")
    .select("goalie_id")
    .eq("date", date)
    .in("goalie_id", ids), deadlineAt);
  const playedThatDate = [...new Set(((wgo.data ?? []) as Array<{ goalie_id: number }>).map((row) => row.goalie_id))];
  if (!wgo.error && playedThatDate.length === 1) return playedThatDate[0];

  const teamRow = await boundedGoalieQuery(supabase
    .from("teams")
    .select("id")
    .eq("abbreviation", team)
    .maybeSingle(), deadlineAt);
  const teamId: number | undefined = teamRow.data?.id;
  const onTeam = teamId === undefined ? [] : candidates.filter((candidate) => candidate.team_id === teamId);
  if (!teamRow.error && onTeam.length === 1) return onTeam[0].id;

  troublesomePlayers.push(`${fullName} (${team}, ${date}: ambiguous)`);
  return null;
}

function constructGoalieUrlsForDate(
  date: string,
  seasonId: string
): Record<string, string> {
  const fromSeason = seasonId;
  const thruSeason = seasonId;
  const commonParams = `fromseason=${fromSeason}&thruseason=${thruSeason}&stype=2&score=all&stdoi=g&team=ALL&pos=S&loc=B&toi=0&gpfilt=gpdate&fd=${date}&td=${date}&tgp=410&lines=single&draftteam=ALL`;

  const situations = [
    { sit: "5v5", label: "5v5" },
    { sit: "ev", label: "ev" },
    { sit: "all", label: "all" },
    { sit: "pp", label: "pp" },
    { sit: "pk", label: "pk" }
  ];

  const urls: Record<string, string> = {};

  situations.forEach(({ sit, label }) => {
    // Counts
    const datasetTypeCounts = `${label}Counts`;
    const urlCounts = `${BASE_URL}?${commonParams}&sit=${sit}&rate=n`;
    urls[datasetTypeCounts] = urlCounts;
    // Rates
    const datasetTypeRates = `${label}Rates`;
    const urlRates = `${BASE_URL}?${commonParams}&sit=${sit}&rate=y`;
    urls[datasetTypeRates] = urlRates;
  });

  return urls;
}

class NstGoaliePageFormatError extends Error {}

async function fetchAndParseData(
  url: string,
  datasetType: string,
  date: string,
  seasonId: string,
  retries: number = 1,
  requestControl?: NstRequestControl,
  proof?: { sourceFingerprint?: string }
): Promise<any[]> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      console.log(`Fetching data from URL: ${url} (Attempt ${attempt})`);
      const { text } = await fetchNstTextByUrl(url, { timeoutMs: 30000, requestControl });
      if (!text) {
        throw new Error("NST returned no response body.");
      }
      const $ = cheerio.load(text);
      const table = $("table").first();
      if (table.length === 0) {
        throw proof ? new NstGoaliePageFormatError("NST response did not contain a goalie table.") : new Error("NST response did not contain a goalie table.");
      }
      const headers: string[] = [];
      table.find("thead tr th").each((_, th) => {
        headers.push($(th).text().trim());
      });

      if (!headers.includes("Player") || !headers.includes("Team")) throw proof ? new NstGoaliePageFormatError("NST goalie table headers are invalid.") : new Error("NST goalie table headers are invalid.");
      const mappedHeaders = headers.map((header) =>
        mapGoalieHeaderToColumn(header, datasetType)
      );
      const required = datasetType.endsWith("Counts")
          ? ["gp", "toi", "shots_against", "saves", "goals_against", "xg_against", "hd_shots_against", "hd_saves"]
          : ["gp", "toi", "toi_per_gp", "shots_against_per_60", "saves_per_60", "gaa", "xg_against_per_60", "hd_shots_against_per_60", "hd_saves_per_60"];
      if (proof) {
        if (required.some(field => !mappedHeaders.includes(field)) || new Set(headers).size !== headers.length) {
          throw new NstGoaliePageFormatError("NST checkpoint headers are incomplete or ambiguous.");
        }
        proof.sourceFingerprint = createHash("sha256").update(text).digest("hex");
      }

      const dataRowsCollected: any[] = [];
      table.find("tbody tr").each((_, tr) => {
        const rowData: any = {};
        let playerName: string | null = null;
        let team: string | null = null;
        $(tr)
          .find("td")
          .each((i, td) => {
            const column = mappedHeaders[i];
            if (column === null) {
              const originalHeader = headers[i];
              if (originalHeader === "Player") {
                playerName = $(td).text().trim();
              } else if (originalHeader === "Team") {
                team = $(td).text().trim();
              }
              return;
            }
            let cellText: string | null = $(td).text().trim();
            if (proof && cellText === "") cellText = null;
            if (cellText === "-" || cellText === "\\-") {
              cellText = null;
            }
            if (cellText !== null) {
              if (proof && !/^-?(?:[\d,]+(?:\.\d+)?|\.\d+)%?$/.test(cellText)) throw new NstGoaliePageFormatError("NST checkpoint numeric cell is invalid.");
              const num = Number(cellText.replace(/[^0-9.-]+/g, ""));
              rowData[column] = isNaN(num) ? cellText : num;
            } else {
              rowData[column] = null;
            }
          });

        if(proof && required.some(field=>rowData[field]!==null&&(typeof rowData[field]!=="number"||!Number.isFinite(rowData[field]))))throw new NstGoaliePageFormatError("NST checkpoint required cell is missing or invalid.");
        if (playerName && team && Object.keys(rowData).length > 0) {
          rowData["player_name"] = playerName;
          rowData["team"] = team;
          rowData["date_scraped"] = date;
          rowData["season"] = parseInt(seasonId, 10);
          dataRowsCollected.push(rowData);
        } else {
          console.warn(`Incomplete data row skipped for URL: ${url}`);
        }
      });

      if (dataRowsCollected.length !== table.find("tbody tr").length) throw proof ? new NstGoaliePageFormatError("NST goalie rows could not be completely parsed.") : new Error("NST goalie rows could not be completely parsed.");
      if(proof&&dataRowsCollected.length&&required.some(field=>dataRowsCollected.every(row=>row[field]===null)))throw new NstGoaliePageFormatError("NST checkpoint required column is empty.");
      // Every URL covers one date, so a goalie can have at most one game. NST answers a
      // no-game date after the season's last game with season totals (2026-04-17 rows).
      if (dataRowsCollected.some(row => typeof row.gp === "number" && row.gp > 1)) {
        throw new Error("NST returned multi-game totals for a single-date goalie request; nothing written.");
      }
      console.log(
        `Parsed ${dataRowsCollected.length} rows for datasetType "${datasetType}".`
      );
      return dataRowsCollected;
    } catch (error: any) {
      if (
        error instanceof NstExecutionLimitError ||
        isNstAuthError(error) ||
        isNstConfigError(error) ||
        isNstRateLimitError(error)
      ) {
        throw error;
      }
      console.error(
        `Attempt ${attempt} - Error fetching ${url}:`,
        error.message
      );
      if (attempt === retries) {
        console.error(
          `Failed to fetch data from ${url} after ${retries} attempts.`
        );
        throw error;
      }
      await delay(5000);
    }
  }
  return [];
}

async function upsertData(datasetType: string, dataRows: any[], deadlineAt = Date.now() + 20_000) {
  if (dataRows.length === 0) {
    console.warn(`No data rows to upsert for datasetType "${datasetType}".`);
    return;
  }
  const tableName = getGoalieTableName(datasetType);
  if (tableName === "unknown_goalie_table") {
    throw new Error("Unknown goalie output table.");
  }

  const dataRowsWithPlayerIds: any[] = [];
  for (const row of dataRows) {
    const goalieId = await getGoalieIdByName(row["player_name"], row["team"], row["date_scraped"], deadlineAt);
    if (!goalieId) {
      console.warn(
        `Player ID not found for ${row["player_name"]} (${row["team"]})`
      );
      continue;
    }
    row["player_id"] = goalieId;
    dataRowsWithPlayerIds.push(row);
  }

  if (dataRowsWithPlayerIds.length !== dataRows.length) throw new Error("Goalie identities are unresolved; no output write started.");
  console.log(
    `Upserting ${dataRowsWithPlayerIds.length} rows into table "${tableName}".`
  );
  const receipt = await boundedGoalieQuery(supabase
    .from(tableName)
    .upsert(dataRowsWithPlayerIds, { onConflict: "player_id,date_scraped" }), deadlineAt, 15_000);
  if (!receipt || receipt.error !== null) throw new Error("Goalie output persistence was not acknowledged; inspect before replaying.");
  console.log(`Successfully acknowledged goalie upsert into "${tableName}".`);
}

async function checkDataExists(
  datasetType: string,
  date: string,
  deadlineAt = Date.now() + 5_000
): Promise<boolean> {
  const tableName = getGoalieTableName(datasetType);
  if (tableName === "unknown_goalie_table") {
    console.warn(
      `Skipping data existence check for unknown table for datasetType "${datasetType}".`
    );
    return false;
  }
  const { data, error } = await boundedGoalieQuery(supabase
    .from(tableName)
    .select("player_id")
    .eq("date_scraped", date)
    .limit(1), deadlineAt);
  if (error) {
    throw new Error(`Goalie coverage read failed for ${tableName}; no missing-work assumption is safe.`);
  }
  const exists = data && data.length > 0;
  console.log(`Data existence check for "${tableName}" on ${date}: ${exists}`);
  return exists;
}

// New helper to process a single URL (used for concurrent fetching)
async function processSingleUrl({
  datasetType,
  url,
  date,
  seasonId
}: {
  datasetType: string;
  url: string;
  date: string;
  seasonId: string;
}) {
  console.log(`Processing URL for ${datasetType} on ${date}`);
  const dataExists = await checkDataExists(datasetType, date);
  if (!dataExists) {
    const dataRows = await fetchAndParseData(url, datasetType, date, seasonId);
    if (dataRows.length > 0) {
      await upsertData(datasetType, dataRows);
    }
  } else {
    console.log(`Data already exists for ${datasetType} on ${date}. Skipping.`);
  }
}

// Existing sequential processing function (kept for cases with more than 2 days of data)
async function processUrlsSequentially(
  urlsQueue: { datasetType: string; url: string; date: string; seasonId: string }[],
  options: { requestIntervalMs: number; maxPendingUrls?: number; overwrite: boolean;
    requestControl: NstRequestControl; startIndex: number; existing: readonly boolean[] }
) {
  let pendingProcessedCount = 0;
  let nextCursor = options.startIndex;
  let acknowledgedWriteUrls = 0;
  let emptyValidUrls = 0;
  let failed = false;
  let requiresReview = false;
  const urlProgress: Array<{ datasetType: string; date: string;
    status: "processed" | "skipped" | "empty_valid" | "deferred" | "failed";
    startedAt: string; finishedAt: string; durationMs: number; rowCount: number; reason?: string }> = [];
  for (let i = options.startIndex; i < urlsQueue.length; i++) {
    const { datasetType, url, date, seasonId } = urlsQueue[i];
    const startedAt = Date.now();
    let writeStarted = false;
    try {
      const exists = options.existing[i];
      let rows: any[] = [];
      if (!exists) {
        if (Date.now() + options.requestIntervalMs + 35_000 >= options.requestControl.deadlineAt) {
          throw new NstExecutionLimitError("NST goalie admission cannot fit provider and persistence headroom.");
        }
        if (options.requestIntervalMs > 0) await delay(options.requestIntervalMs);
        rows = await fetchAndParseData(url, datasetType, date, seasonId, 1, options.requestControl);
        if (rows.length) { writeStarted = true; await upsertData(datasetType, rows, options.requestControl.deadlineAt); acknowledgedWriteUrls++; }
        else emptyValidUrls++;
        pendingProcessedCount++;
      }
      urlProgress.push({ datasetType, date, status: exists ? "skipped" : rows.length ? "processed" : "empty_valid",
        startedAt: new Date(startedAt).toISOString(), finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt, rowCount: rows.length });
      nextCursor = i + 1;
    } catch (error) {
      const deferred = !writeStarted && error instanceof NstExecutionLimitError && !error.dispatchStarted;
      failed = !deferred;
      requiresReview = writeStarted || (error instanceof NstExecutionLimitError && error.dispatchStarted);
      urlProgress.push({ datasetType, date, status: deferred ? "deferred" : "failed",
        startedAt: new Date(startedAt).toISOString(), finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt, rowCount: 0,
        reason: error instanceof Error ? error.message : "Unresolved goalie source or output." });
      break;
    }
    if (options.maxPendingUrls !== undefined && pendingProcessedCount >= options.maxPendingUrls) break;
  }
  return { pendingProcessedCount, nextCursor, acknowledgedWriteUrls, emptyValidUrls, failed, requiresReview,
    stoppedEarly: nextCursor < urlsQueue.length, unattemptedUrls: urlsQueue.length - nextCursor - (failed ? 1 : 0), urlProgress };
}

type LatePair = {date:string; dataset:GoalieDataset; goalies:Set<number>};
type LateReceipt = {date:string; table:string; result:string; rows:number|null; at:string};
// Strict acknowledgement for late-only absence. Keep ordinary checkDataExists
// unchanged: malformed or null success body is NOT proof of a missing pair.
async function checkLateDataExists(dataset:GoalieDataset,date:string,deadlineAt:number):Promise<boolean|null> {
  try {
    const {data,error}=await boundedGoalieQuery(supabase.from(goalieLateTable(dataset)).select("player_id").eq("date_scraped",date).limit(1),deadlineAt);
    if(error||!Array.isArray(data)||data.length>1||data.some(row=>!row||!Number.isSafeInteger(row.player_id)||row.player_id<=0))return null;
    return data.length>0;
  }catch{return null;}
}
async function processLatePairs(pairs:LatePair[],seasonId:string,control:NstRequestControl):Promise<{receipts:LateReceipt[]; uncertain:boolean}> {
  const receipts:LateReceipt[]=[];
  for(const pair of pairs) {
    const table=goalieLateTable(pair.dataset);
    const record=(result:string,rows:number|null=0)=>receipts.push({date:pair.date,table,result,rows,at:new Date().toISOString()});
    let writeStarted=false;
    try {
      if(Date.now()+control.minIntervalMs+35_000>=control.deadlineAt){record("deadline");break;}
      const before=await checkLateDataExists(pair.dataset,pair.date,control.deadlineAt);
      if(before===null){record("coverage_unknown");continue;}
      if(before){record("already_filled");continue;}
      if(control.minIntervalMs>0)await delay(control.minIntervalMs);
      const proof:{sourceFingerprint?:string}={};
      const rows=await fetchAndParseData(constructGoalieUrlsForDate(pair.date,seasonId)[pair.dataset],pair.dataset,pair.date,seasonId,1,control,proof);
      for(const row of rows){
        const id=await getGoalieIdByName(row.player_name,row.team,pair.date,control.deadlineAt-20_000,true);
        if(!id)throw Error("late goalie identity unverified");
        row.player_id=id;
      }
      if(!latePageMatches(pair.dataset,pair.goalies,rows.map(row=>row.player_id))){record(!rows.length&&!/^(pp|pk)/.test(pair.dataset)?"empty_core":"page_incomplete");continue;}
      if(!rows.length){record("empty_valid");continue;}
      const after=await checkLateDataExists(pair.dataset,pair.date,control.deadlineAt);
      if(after===null){record("coverage_unknown");continue;}
      if(after){record("already_filled");continue;}
      if(Date.now()+20_000>=control.deadlineAt){record("deadline");break;}
      writeStarted=true;
      const {data,error}=await boundedGoalieQuery(supabase.from(table).upsert(rows,{onConflict:"player_id,date_scraped",ignoreDuplicates:true}).select("player_id"),control.deadlineAt,15000);
      if(error||!Array.isArray(data)||new Set(data.map(row=>row.player_id)).size!==data.length||data.some(row=>!rows.some(sent=>sent.player_id===row.player_id)))throw Error("late insert acknowledgement unknown");
      record(data.length===rows.length?"inserted":"race",data.length);
    } catch(error){
      if(writeStarted){record("write_unknown",null);return {receipts,uncertain:true};}
      if(isNstRateLimitError(error)){record("rate_limited");break;}
      if(error instanceof NstExecutionLimitError){record("admission_refused");break;}
      if(isNstAuthError(error)||isNstConfigError(error)){record("source_unavailable");break;}
      record(error instanceof NstGoaliePageFormatError?"page_format":"page_unavailable");
    }
  }
  return {receipts,uncertain:false};
}

async function main(
  options: {
    maxPendingUrls?: number;
    requestIntervalMs?: number;
    startDate?: string;
    maxDays?: number;
    runMode?: RunMode;
    overwrite?: boolean;
    datasetType?: string;
    cursor?: number;
    resumeScope?: string;
    plannedUrls?: number;
    deadlineAt?: number;
    season?: number;
    lateNightly?: boolean;
  } = {}
) {
  const startedAt = Date.now();
  const deadlineAt = Math.min(startedAt + 220_000, options.deadlineAt ?? Infinity);
  try {
    const runMode = options.runMode ?? "incremental";
    const overwrite =
      options.overwrite ?? (runMode === "incremental" ? false : true);

    const pastSeason = options.season !== undefined;
    const seasonInfo = pastSeason
      ? await fetchPastSeason(options.season!, deadlineAt)
      : await boundedGoalieQuery(fetchCurrentSeason(), deadlineAt);
    const seasonId = seasonInfo.id.toString();
    const seasonStartDate = parseISO(seasonInfo.startDate);
    const regularSeasonEndDateIso =
      seasonInfo.regularSeasonEndDate ?? seasonInfo.endDate;
    if (!regularSeasonEndDateIso) {
      throw new Error("Current season is missing a regular-season end date.");
    }
    const regularSeasonEndDate = parseISO(regularSeasonEndDateIso);
    const lastCompletedDate = parseISO(completedGoalieDate(new Date()));
    const scrapingEndDate =
      lastCompletedDate < regularSeasonEndDate ? lastCompletedDate : regularSeasonEndDate;

    let startDate = seasonStartDate;
    if (options.startDate) {
      startDate = parseISO(options.startDate);
      console.log(`Using explicit startDate ${options.startDate}.`);
    } else if (runMode === "incremental") {
      const latestDateStr = await getLatestDateSupabase(deadlineAt);
      if (latestDateStr) {
        startDate = parseISO(latestDateStr);
        console.log(
          `Latest date in Supabase is ${latestDateStr}. Resuming from that date to catch partial/incomplete datasets.`
        );
      } else {
        console.log(
          `No existing data in Supabase. Starting from season start date ${
            startDate.toISOString().split("T")[0]
          }.`
        );
      }
    }

    if (pastSeason && (startDate < seasonStartDate || startDate > regularSeasonEndDate)) {
      throw new PastSeasonRequestError(
        `startDate must fall inside season ${seasonId} (${seasonInfo.startDate}..${regularSeasonEndDateIso}).`
      );
    }

    if (startDate < seasonStartDate) {
      startDate = seasonStartDate;
    }

    if (startDate > regularSeasonEndDate) {
      console.log(
        `Start date ${startDate.toISOString().split("T")[0]} is after regular season end ${regularSeasonEndDateIso}. No regular-season NST goalie dates to scrape.`
      );
      if(options.lateNightly)console.warn("Late goalie repair: no_regular_season_dates");
      return {
        ...(options.lateNightly ? {lateGoaliePairs:[],lateGoalieStatus:"no_eligible_capacity",lateGoalieReason:"no_regular_season_dates",lateGoaliePlannedUrls:0}:{}),
        success: true, complete: true, operationStatus: "complete", requiresReview: false,
        message: "No regular-season NST goalie dates to scrape.",
        pendingUrlsProcessed: 0,
        totalQueuedUrls: 0,
        stoppedEarly: false,
        datesQueued: 0,
        requestIntervalMs:
          options.requestIntervalMs ?? NST_GOALIES_REQUEST_INTERVAL_MS,
        maxPendingUrls: options.maxPendingUrls ?? null,
        runMode,
        overwrite,
        datasetType: options.datasetType ?? null,
        nextStartDate: null,
        nstRequestPlan: resolveGoalieNstRequestPlan({
          queuedDates: 0,
          totalQueuedUrls: 0,
          maxPendingUrls:
            options.maxPendingUrls ?? DEFAULT_MAX_PENDING_URLS_PER_RUN,
          explicitRequestIntervalMs: options.requestIntervalMs
        })
      };
    }

    if (runMode === "reverse") {
      console.warn(
        "runMode=reverse currently runs as full forward season sweep in this endpoint."
      );
    }

    let datesToScrape = getDatesBetween(startDate, scrapingEndDate);
    datesToScrape = datesToScrape.filter((date) => {
      const current = parseISO(date);
      return current >= seasonStartDate && current <= regularSeasonEndDate;
    });
    if (options.maxDays && options.maxDays > 0) {
      datesToScrape = datesToScrape.slice(0, options.maxDays);
    }
    if (datesToScrape.length === 0) {
      console.log("No new dates to scrape.");
      if(options.lateNightly)console.warn("Late goalie repair: no_regular_season_dates");
      return {
        ...(options.lateNightly ? {lateGoaliePairs:[],lateGoalieStatus:"no_eligible_capacity",lateGoalieReason:"no_regular_season_dates",lateGoaliePlannedUrls:0}:{}),
        success: true, complete: true, operationStatus: "complete", requiresReview: false,
        message: "No new dates to scrape.",
        pendingUrlsProcessed: 0,
        totalQueuedUrls: 0,
        stoppedEarly: false
      };
    }

    const noGameDates = await readProvenNoRegularSeasonGameDates(datesToScrape, Number(seasonId), deadlineAt);
    const queuedDates = datesToScrape.filter(date => !noGameDates.has(date));
    const urlsQueue: {
      datasetType: string;
      url: string;
      date: string;
      seasonId: string;
    }[] = [];
    queuedDates.forEach((date) => {
      const urls = constructGoalieUrlsForDate(date, seasonId);
      for (const [datasetType, url] of Object.entries(urls)) {
        if (options.datasetType && datasetType !== options.datasetType) {
          continue;
        }
        urlsQueue.push({ datasetType, url, date, seasonId });
      }
    });

    const startIndex = options.cursor ?? 0;
    if (!Number.isSafeInteger(startIndex) || startIndex < 0 || startIndex > urlsQueue.length ||
        (startIndex > 0 && !options.resumeScope) ||
        (options.resumeScope !== undefined && options.plannedUrls === undefined) ||
        (options.resumeScope === undefined && options.plannedUrls !== undefined)) {
      throw new Error("Goalie continuation needs its acknowledged whole-job request plan; reconcile legacy progress before resuming.");
    }
    const existing: boolean[] = Array(urlsQueue.length).fill(false);
    for (let index = startIndex; index < urlsQueue.length; index++) {
      if (Date.now() + 35_000 >= deadlineAt) throw new Error("Goalie coverage preflight exceeded its read budget; no provider request started.");
      existing[index] = !overwrite && await checkDataExists(urlsQueue[index].datasetType, urlsQueue[index].date, deadlineAt);
    }
    const pendingUrlsAtStart = existing.slice(startIndex).filter(value => !value).length;
    const plannedUrls = options.plannedUrls ?? pendingUrlsAtStart;
    if (!Number.isSafeInteger(plannedUrls) || plannedUrls < pendingUrlsAtStart || plannedUrls > urlsQueue.length) {
      throw new Error("Goalie pending work no longer fits its acknowledged whole-job plan.");
    }
    const scope = createHash("sha256").update(JSON.stringify({ runMode, overwrite, plannedUrls,
      queue: urlsQueue.map(({date,datasetType})=>[date,datasetType]),
      ...(pastSeason ? { season: seasonId } : {}) })).digest("hex");
    if (options.resumeScope !== undefined && options.resumeScope !== scope) {
      throw new Error("Goalie resume cursor/scope does not match the complete queue and request plan.");
    }
    const requestedMaxPendingUrls =
      options.maxPendingUrls ??
      (runMode === "forward" ? undefined : DEFAULT_MAX_PENDING_URLS_PER_RUN);
    const preliminaryNstRequestPlan = resolveGoalieNstRequestPlan({
      queuedDates: queuedDates.length,
      totalQueuedUrls: urlsQueue.length,
      plannedRequestCount: plannedUrls,
      maxPendingUrls: requestedMaxPendingUrls ?? urlsQueue.length,
      explicitRequestIntervalMs: options.requestIntervalMs
    });
    const maxPendingUrls = preliminaryNstRequestPlan.burstAllowed
      ? requestedMaxPendingUrls
      : Math.min(
          requestedMaxPendingUrls ?? urlsQueue.length,
          NST_STRICT_MAX_URLS_PER_RUN
        );
    const nstRequestPlan = resolveGoalieNstRequestPlan({
      queuedDates: queuedDates.length,
      totalQueuedUrls: urlsQueue.length,
      plannedRequestCount: plannedUrls,
      maxPendingUrls: maxPendingUrls ?? urlsQueue.length,
      explicitRequestIntervalMs: options.requestIntervalMs
    });
    let lateDays:LateGoalieDay[]=[];
    let latePairs:LatePair[]=[];
    let lateStatus = options.lateNightly ? "ordinary_or_time_capacity" : undefined;
    let lateReason = options.lateNightly ? "ordinary_plan_or_time_capacity" : undefined;
    const cutoff = new Date(startedAt); cutoff.setUTCHours(8,45,0,0);
    const lateDeadlineAt=Math.min(deadlineAt,cutoff.getTime());
    let combinedRequestPlan=nstRequestPlan;
    if(options.lateNightly && plannedUrls===pendingUrlsAtStart && plannedUrls<=20 && Date.now()+50_000<lateDeadlineAt){
      lateDays=await readLateGoalieCoverage(supabase,Number(seasonId),seasonInfo.startDate,regularSeasonEndDateIso,new Date(startedAt),3,8,Math.min(lateDeadlineAt-35_000,Date.now()+15_000));
      const old=lateDays.filter(day=>day.age>=3&&day.state==="played").flatMap(day=>day.pairs.filter(p=>p.state==="missing"&&!urlsQueue.some(u=>u.date===day.date&&u.datasetType===p.dataset)).map(p=>({date:day.date,dataset:p.dataset,goalies:day.goalies})));
      latePairs=old.slice(0,Math.min(10,Math.max(0,(maxPendingUrls??20)-plannedUrls),20-plannedUrls));
      if(latePairs.length){
        const combined=resolveGoalieNstRequestPlan({queuedDates:queuedDates.length+new Set(latePairs.map(p=>p.date)).size,totalQueuedUrls:urlsQueue.length+latePairs.length,plannedRequestCount:plannedUrls+latePairs.length,maxPendingUrls:maxPendingUrls??20,explicitRequestIntervalMs:options.requestIntervalMs});
        if(combined.burstAllowed || plannedUrls+latePairs.length<=NST_STRICT_MAX_URLS_PER_RUN)combinedRequestPlan=combined;
        else latePairs=[];
      }
      lateStatus=latePairs.length?"reserved":lateDays.some(day=>day.age>=3&&day.state==="unknown"||day.age>=3&&day.pairs.some(p=>p.state==="unknown")&&day.state==="played")?"old_coverage_unknown":"no_eligible_capacity";
      lateReason=latePairs.length?"old_pairs_reserved":lateStatus==="old_coverage_unknown"?"old_day_coverage_unknown":old.length?"no_capacity":"nothing_to_repair";
    }
    const requestIntervalMs = nstRequestPlan.requestIntervalMs;
    const control:NstRequestControl={deadlineAt,maxAttempts:Math.max(1,combinedRequestPlan.plannedRequestCount*3),attemptsStarted:0,minIntervalMs:combinedRequestPlan.requestIntervalMs,plannedRequestCount:combinedRequestPlan.plannedRequestCount};
    const result = await processUrlsSequentially(urlsQueue, {
      requestIntervalMs,
      maxPendingUrls,
      overwrite,
      startIndex,
      existing,
      requestControl: control
    });
    let lateReceipts:LateReceipt[]=[];
    if(latePairs.length){
      const yesterday=completedGoalieDate(new Date(startedAt));
      const ordinarySettled=!result.failed&&!result.stoppedEarly&&!result.requiresReview;
      const post=ordinarySettled && Date.now()+35_000<lateDeadlineAt
        ? await readLastNightGoalieProof(supabase,Number(seasonId),yesterday,new Date(startedAt),Math.min(lateDeadlineAt-35_000,Date.now()+15_000),result.urlProgress.filter(p=>p.date===yesterday),noGameDates.has(yesterday))
        : undefined;
      if(ordinarySettled&&(post?.state==="played"||post?.state==="no_games")){
        control.deadlineAt=lateDeadlineAt;
        const late=await processLatePairs(latePairs,seasonId,control);
        lateReceipts=late.receipts;lateStatus=late.uncertain?"write_unknown":late.receipts.some(r=>["deadline","rate_limited","admission_refused","source_unavailable"].includes(r.result))?"stopped":"finished";
        lateReason=late.uncertain?"late_write_unknown":lateStatus==="stopped"?late.receipts.at(-1)?.result:"eligible_pairs_attempted";
      }else {
        lateStatus=!ordinarySettled?"ordinary_not_complete":(!post||post.state==="unknown")?"last_night_coverage_unknown":"last_night_incomplete";
        lateReason=!ordinarySettled?"ordinary_not_complete":post?.reason??"last_night_proof_time_budget";
      }
    }
    if(options.lateNightly && lateStatus!=="finished")console.warn("Late goalie repair:",lateStatus,lateReason);

    if (troublesomePlayers.length > 0) {
      const uniqueTroublesomePlayers = [...new Set(troublesomePlayers)];
      console.log(
        "Troublesome Players (require manual mapping):",
        uniqueTroublesomePlayers
      );
    }

    const canResume = result.stoppedEarly && !result.failed;
    const resumeQuery: Record<string,string> = { runMode, overwrite: String(overwrite),
      startDate: datesToScrape[0], maxDays: String(datesToScrape.length), cursor: String(result.nextCursor), resumeScope: scope,
      plannedUrls: String(plannedUrls),
      ...(pastSeason ? { season: seasonId } : {}),
      ...(options.datasetType ? {datasetType:options.datasetType}:{}),
      ...(options.maxPendingUrls !== undefined ? {maxUrls:String(options.maxPendingUrls)}:{}),
      ...(options.requestIntervalMs !== undefined ? {requestIntervalMs:String(options.requestIntervalMs)}:{}) };

    return {
      ...(options.lateNightly ? {lateGoaliePairs:lateReceipts,lateGoalieStatus:lateStatus,lateGoalieReason:lateReason,lateGoaliePlannedUrls:combinedRequestPlan.plannedRequestCount-plannedUrls} : {}),
      success: !result.stoppedEarly && !result.failed,
      complete: !result.stoppedEarly && !result.failed,
      operationStatus: result.failed ? "failed" : canResume ? "partial" : "complete",
      message: result.failed ? "Goalie work failed or remains uncertain; inspect source and output evidence."
        : canResume ? "Goalie work is incomplete; resume the first unacknowledged URL with the bounded query."
        : "Goalie queued execution completed; source coverage remains unverified.",
      nextCursor: result.nextCursor,
      acknowledgedWriteUrls: result.acknowledgedWriteUrls,
      emptyValidUrls: result.emptyValidUrls,
      unattemptedUrls: result.unattemptedUrls,
      rowsUpserted: null,
      sourceCoverage: "not_verified",
      requiresReview: result.requiresReview,
      retrySafe: canResume,
      ...(canResume ? { resume: { required: true, request: { query: resumeQuery } } } : {}),
      pendingUrlsProcessed: result.pendingProcessedCount,
      totalQueuedUrls: urlsQueue.length,
      plannedUrls,
      pendingUrlsAtStart,
      stoppedEarly: result.stoppedEarly,
      datesQueued: datesToScrape.length,
      noRegularSeasonGameDates: [...noGameDates],
      requestIntervalMs,
      maxPendingUrls: maxPendingUrls ?? null,
      runMode,
      ...(pastSeason ? { season: Number(seasonId) } : {}),
      seasonStartDate: seasonInfo.startDate,
      regularSeasonEndDate: regularSeasonEndDateIso,
      overwrite,
      datasetType: options.datasetType ?? null,
      nextStartDate: result.stoppedEarly
        ? (urlsQueue[result.nextCursor]?.date ?? null)
        : null,
      urlProgress: result.urlProgress,
      nstRequestPlan
    };
  } catch (error: any) {
    console.error("An error occurred:", error.message);
    throw error;
  }
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ message: "Method Not Allowed" });
    return;
  }
  try {
    if (req.query.prepareCatchup !== undefined) {
      if (req.query.prepareCatchup !== "true" || Object.keys(req.query).some(key => !["prepareCatchup", "deadlineAt"].includes(key))) {
        res.status(400).json({ error: "Invalid preparation request or mixed writer query." });
        return;
      }
      const result = await prepareGoalieCatchup({ client: supabase,
        deadlineAt: Math.min(Date.now() + 180_000, typeof req.query.deadlineAt === "string" && Number.isFinite(Number(req.query.deadlineAt))
          ? Number(req.query.deadlineAt) : Infinity) });
      const success = ["prepared", "existing", "not_due", "disabled"].includes(result.status);
      res.status(result.requiresReview ? 409 : success ? 200 : 503).json({ ...result, success,
        operationStatus: result.status === "disabled" || result.status === "not_due" ? "skipped" : success ? "success" : "failed" });
      return;
    }
    if (req.query.catchupScope !== undefined) {
      const scope = req.query.catchupScope;
      if (typeof scope !== "string" || !/^[a-f0-9]{64}$/.test(scope) ||
          Object.keys(req.query).some(key => !["catchupScope", "deadlineAt"].includes(key))) {
        res.status(400).json({ error: "Invalid checkpoint scope or mixed legacy query." });
        return;
      }
      const deadlineAt = Math.min(Date.now() + 220_000,
        typeof req.query.deadlineAt === "string" && Number.isFinite(Number(req.query.deadlineAt))
          ? Number(req.query.deadlineAt) : Infinity);
      const result = await runGoalieCatchupStep({ client: supabase, scope, deadlineAt,
        source: async (unit, control, signal): Promise<GoalieSourceResult> => {
          if (signal.aborted) throw new NstExecutionLimitError("Checkpoint source deadline elapsed.");
          const season = unit.key.split("/")[0];
          const proof: { sourceFingerprint?: string } = {};
          const rows = await fetchAndParseData(constructGoalieUrlsForDate(unit.date, season)[unit.dataset],
            unit.dataset, unit.date, season, 1, control, proof);
          for (const row of rows) {
            if (signal.aborted) throw new Error("Checkpoint source deadline elapsed after dispatch.");
            const id = await getGoalieIdByName(row.player_name, row.team, unit.date, control.deadlineAt - 20_000, true);
            if (!id) throw new Error("Goalie identity is missing or ambiguous; review required.");
            row.player_id = id;
          }
          return { rows, parsedRows: rows.length, mappedRows: rows.length, validatedEmpty: rows.length === 0,
            sourceFingerprint: proof.sourceFingerprint ?? "" };
        } });
      const complete = result.status === "complete";
      res.status(result.requiresReview ? 409 : complete ? 200 : 207).json({ ...result,
        checkpointVersion: 1, success: complete, complete, operationStatus: result.requiresReview ? "failed" : complete ? "success" : "partial",
        stoppedEarly: !complete, retrySafe: !result.requiresReview,
        resume: { required: !complete && !result.requiresReview, request: { query: { catchupScope: scope } } } });
      return;
    }
    let pastSeason: PastSeasonQuery | undefined;
    if (req.query.season !== undefined) {
      const parsed = parsePastSeasonQuery(req.query);
      if (typeof parsed === "string") {
        res.status(400).json({ error: parsed });
        return;
      }
      pastSeason = parsed;
    }
    const runMode = parseRunMode(req.query.runMode);
    const overwriteParam = parseBooleanParam(req.query.overwrite);
    const overwrite =
      overwriteParam ?? (runMode === "incremental" ? false : true);

    const now = new Date();
    const utcMinute = now.getUTCHours()*60+now.getUTCMinutes();
    const result = await main({
      lateNightly: Object.keys(req.query).length===0 && utcMinute>=8*60+30 && utcMinute<8*60+45 &&
        typeof req.headers.authorization === "string" && invokedByCron(req.headers.authorization),
      runMode,
      overwrite,
      ...(pastSeason ? { season: pastSeason.season } : {}),
      maxPendingUrls: pastSeason ? pastSeason.maxPendingUrls : parsePositiveIntParam(req.query.maxUrls),
      requestIntervalMs: parsePositiveIntParam(req.query.requestIntervalMs),
      maxDays: parsePositiveIntParam(req.query.maxDays),
      datasetType: Array.isArray(req.query.datasetType)
        ? req.query.datasetType[0]
        : req.query.datasetType,
      cursor: req.query.cursor === undefined ? undefined : Number(req.query.cursor),
      resumeScope: typeof req.query.resumeScope === "string" ? req.query.resumeScope : undefined,
      plannedUrls: req.query.plannedUrls === undefined ? undefined : Number(req.query.plannedUrls),
      deadlineAt: typeof req.query.deadlineAt === "string" && Number.isFinite(Number(req.query.deadlineAt))
        ? Number(req.query.deadlineAt) : undefined,
      startDate: Array.isArray(req.query.startDate)
        ? req.query.startDate[0]
        : req.query.startDate
    });
    res.status("operationStatus" in result && result.operationStatus === "failed" ? 500
      : result.stoppedEarly ? 207 : 200).json(result);
  } catch (error: any) {
    if (error instanceof PastSeasonRequestError) {
      res.status(400).json({ error: error.message });
      return;
    }
    console.error("Error in API handler:", error.message);
    res.status(500).json({ message: "Internal Server Error" });
  }
}

async function getLatestDateSupabase(deadlineAt: number): Promise<string | null> {
  const tableNames = [
    "nst_gamelog_goalie_5v5_counts",
    "nst_gamelog_goalie_5v5_rates",
    "nst_gamelog_goalie_ev_counts",
    "nst_gamelog_goalie_ev_rates",
    "nst_gamelog_goalie_all_counts",
    "nst_gamelog_goalie_all_rates",
    "nst_gamelog_goalie_pp_counts",
    "nst_gamelog_goalie_pp_rates",
    "nst_gamelog_goalie_pk_counts",
    "nst_gamelog_goalie_pk_rates"
  ];
  let latestDate: string | null = null;
  for (const table of tableNames) {
    const { data, error } = await boundedGoalieQuery(supabase
      .from(table)
      .select("date_scraped")
      .order("date_scraped", { ascending: false })
      .limit(1)
      .maybeSingle(), deadlineAt);
    if (error) throw new Error("Goalie high-water read failed; no provider request started.");
    if (data && data.date_scraped) {
      if (!latestDate || parseISO(data.date_scraped) > parseISO(latestDate)) {
        latestDate = data.date_scraped;
      }
    }
  }
  return latestDate;
}

export default adminOnly(withNstJobLifecycle(
  withCronJobAudit(withNhlOffSeasonSkip(handler as any), { includeFinalAuditReceipt: true }),
  "update-nst-goalies",
  req => req.method !== "GET" || req.query.prepareCatchup === "true" || typeof req.query.catchupScope === "string",
  { auditUnadmitted: respond => withCronJobAudit(respond),
    settled: (body, status) => {
    if (body?.finalAudit?.owner !== "withCronJobAudit" || body.finalAudit.status !== "persisted") return false;
    if (body.success === true && body.skipped === true && body.reason === "nhl_off_season") return true;
    if (body.requiresReview !== false) return false;
    if (status === 200 && body.success === true && body.complete === true && body.operationStatus === "complete") return true;
    return status === 207 && body.success === false && body.complete === false && body.operationStatus === "partial" &&
      body.retrySafe === true && body.resume?.required === true && body.stoppedEarly === true &&
      Array.isArray(body.urlProgress) && body.urlProgress.every((url: { status: string }) =>
        ["processed", "skipped", "empty_valid", "deferred"].includes(url.status));
  } },
));
