import type { SupabaseClient } from "@supabase/supabase-js";
import { playerForecastSourcePayloadHash } from "lib/player-forecasts/sourceSnapshot";
import type { PlanningData, PlanningGame, PlanningPlayer, SourceEvidence } from "lib/rosterScheduleOptimizer/planningTypes";
import { planningScheduleStatus } from "./normalize";

export type PlanningDataQuery = { seasonId: number; startDate: string; endDate: string; timeZone?: string };
type Row = Record<string, any>;
const position = (value: string) => ({ L: "LW", R: "RW" }[value] ?? value);
function evidence(source: string, asOf: string | null, seasonId: number | null, limitations: string[] = []): SourceEvidence {
  return { source, asOf, seasonId, completeness: limitations.length ? "partial" : "complete", limitations };
}

export function normalizePlanningGames(rows: Row[], timeZone?: string): PlanningGame[] {
  const result = new Map<string, PlanningGame>();
  for (const row of rows) {
    const id = String(row.source_game_id);
    const key = `${id}:${row.team_abbreviation}`;
    // Yahoo week mapping is not a prerequisite for a manual/custom-date NHL schedule.
    if (row.game_type !== 2 || !row.team_abbreviation || !row.game_date) continue;
    const status = String(row.game_status ?? "").toUpperCase();
    const schedule = String(row.schedule_status ?? "").toUpperCase();
    const planningStatus = planningScheduleStatus(status, schedule);
    if (!planningStatus) throw new Error("Planning schedule status could not be verified.");
    const instant = Date.parse(row.start_time ?? "");
    const date = timeZone && Number.isFinite(instant)
      ? new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(instant)) : row.game_date;
    result.set(key, {
      scheduleRevision: playerForecastSourcePayloadHash({ id, start: Number.isFinite(instant) ? new Date(instant).toISOString() : row.start_time,
        team: row.team_abbreviation, opponent: row.opponent_abbreviation, status, schedule }),
      id, date, startsAt: Number.isFinite(instant) ? new Date(instant).toISOString() : null,
      teamAbbreviation: row.team_abbreviation, opponent: row.opponent_abbreviation ?? "?", home: row.home_away === "home",
      status: planningStatus,
    });
  }
  return [...result.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id) || a.teamAbbreviation.localeCompare(b.teamAbbreviation));
}

export class PlanningReadDeadlineError extends Error {
  /** How long after the deadline it was raised, when known. A timer that runs far past its deadline means the event loop
   * was blocked (synchronous work in this process), not that a read was slow. */
  readonly lateMs: number | null;
  constructor(lateMs: number | null = null) { super("Planning read deadline exceeded"); this.lateMs = lateMs; }
}

export async function withinDeadline<T>(deadline: number, work: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const remaining = deadline - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) throw new PlanningReadDeadlineError(Number.isFinite(remaining) ? -remaining : null);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([Promise.resolve().then(() => work(controller.signal)), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new PlanningReadDeadlineError(Math.max(0, Date.now() - deadline))); }, remaining);
    })]);
    // A blocked event loop delays the timer, so a result can settle first though the deadline has passed: refuse it.
    const late = Date.now() - deadline;
    if (late > 0) throw new PlanningReadDeadlineError(late);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

/** For a reader that takes a client but no signal: every query built through this client carries `signal`, so the deadline
 * that aborts it cancels the reader's in-flight and later requests too. Reads only; writes are not exposed. */
export function abortableReads(db: SupabaseClient<any>, signal: AbortSignal): SupabaseClient<any> {
  return { from: (table: string) => ({
    select: (columns?: string, options?: { count?: "exact" | "planned" | "estimated"; head?: boolean }) =>
      db.from(table).select(columns, options).abortSignal(signal),
  }) } as unknown as SupabaseClient<any>;
}

export async function pages(build: () => any, deadline: number, maximum = 15000,
  key: (row: Row) => unknown = row => row.id): Promise<Row[]> {
  return withinDeadline(deadline, async signal => {
    const rows: Row[] = [], seen = new Set<string>();
    let count: number | null = null;
    do {
      if (signal.aborted) throw new PlanningReadDeadlineError();
      const result = await build().range(rows.length, rows.length + 999).abortSignal(signal);
      if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)
        || result.count < 0 || result.count > maximum || count !== null && count !== result.count
        || result.data.length > result.count - rows.length || !result.data.length && result.count > rows.length) {
        throw new Error("Planning source read is incomplete");
      }
      count = result.count;
      for (const row of result.data) {
        const value = key(row), parts = Array.isArray(value) ? value : [value];
        if (parts.some(part => part === undefined || part === null || part === "")) throw new Error("Planning source identity is missing");
        const identity = JSON.stringify(value);
        if (seen.has(identity)) throw new Error("Planning source read contains duplicate rows");
        seen.add(identity);
        rows.push(row);
      }
    } while (rows.length < count!);
    return rows;
  });
}

/** A safe, fixed failure code from `concurrentPages`: never raw database text. */
export class PlanningPageReadError extends Error {
  constructor(readonly code: string) { super("Planning source read is incomplete"); }
}

/**
 * Opt-in concurrent pager for one bounded snapshot. The first page fixes the exact count and the server's page size;
 * the remaining pages are read `concurrency` at a time. Every page still asks for the exact count and must see the
 * first page's, every page must be exactly full, and every identity must be present and unique, so rows are never
 * deduplicated, skipped or merged across two states. A changed count or a duplicate (offset drift while the table is
 * written) retries the whole read once from scratch inside the same deadline; any other failure does not retry.
 */
export async function concurrentPages(build: () => any, deadline: number, maximum: number, key: (row: Row) => unknown,
  { concurrency = 4, retries = 1 } = {}): Promise<Row[]> {
  return withinDeadline(deadline, async signal => {
    for (let attempt = 0; ; attempt++) {
      try { return await snapshot(build, signal, maximum, key, concurrency); } catch (error) {
        if (signal.aborted) throw new PlanningReadDeadlineError();
        const drift = error instanceof PlanningPageReadError && ["count_changed", "duplicate_rows"].includes(error.code);
        if (!drift || attempt >= retries) throw error;
      }
    }
  });
}

async function snapshot(build: () => any, outer: AbortSignal, maximum: number, key: (row: Row) => unknown, concurrency: number) {
  const local = new AbortController(), abort = () => local.abort();
  outer.addEventListener("abort", abort, { once: true });
  const page = async (offset: number, size: number, expected: number | null) => {
    if (local.signal.aborted) throw new PlanningReadDeadlineError();
    const result = await build().range(offset, offset + size - 1).abortSignal(local.signal);
    const code = typeof result.error?.code === "string" && /^[A-Z0-9]{5,8}$/.test(result.error.code) ? result.error.code : "page_error";
    if (result.error) throw new PlanningPageReadError(code);
    if (!Array.isArray(result.data)) throw new PlanningPageReadError("bad_data");
    if (!Number.isSafeInteger(result.count) || result.count < 0) throw new PlanningPageReadError("missing_count");
    if (result.count > maximum) throw new PlanningPageReadError("cap_exceeded");
    if (expected !== null && result.count !== expected) throw new PlanningPageReadError("count_changed");
    return { count: result.count as number, data: result.data as Row[] };
  };
  try {
    const first = await page(0, 1000, null);
    // A server row cap below 1000 sets the page size; every later page must then be exactly that full.
    const size = first.data.length, total = first.count;
    if (size > total || !size && total || size < Math.min(1000, total) && Math.ceil(total / Math.max(size, 1)) > 64) {
      throw new PlanningPageReadError("incomplete_page");
    }
    const offsets: number[] = [];
    for (let offset = size; offset < total; offset += size) offsets.push(offset);
    const rest: Row[][] = new Array(offsets.length);
    let next = 0;
    const worker = async () => {
      while (next < offsets.length) {
        const index = next++, offset = offsets[index], result = await page(offset, size, total);
        if (result.data.length !== Math.min(size, total - offset)) throw new PlanningPageReadError("incomplete_page");
        rest[index] = result.data;
      }
    };
    // The first failure rejects at once; `finally` then aborts the sibling requests still in flight.
    await Promise.all(Array.from({ length: Math.min(concurrency, offsets.length) }, worker));
    const rows: Row[] = [], seen = new Set<string>();
    for (const row of [first.data, ...rest].flat()) {
      const value = key(row), parts = Array.isArray(value) ? value : [value];
      if (parts.some(part => part === undefined || part === null || part === "")) throw new PlanningPageReadError("missing_identity");
      const identity = JSON.stringify(value);
      if (seen.has(identity)) throw new PlanningPageReadError("duplicate_rows");
      seen.add(identity);
      rows.push(row);
    }
    if (rows.length !== total) throw new PlanningPageReadError("incomplete_page");
    return rows;
  } finally { outer.removeEventListener("abort", abort); local.abort(); }
}

export function hasScheduleCoverage(rows: Row[], query: PlanningDataQuery, now: Date): boolean {
  const validDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
  const fresh = (row: Row) => typeof row.fetched_at === "string" && Number.isFinite(Date.parse(row.fetched_at))
    && Date.parse(row.fetched_at) <= now.getTime() && now.getTime() - Date.parse(row.fetched_at) <= 36 * 3600000;
  const days = new Map<string, Row[]>();
  for (const row of rows) if (row.game_type === 2) days.set(row.game_date, [...(days.get(row.game_date) ?? []), row]);
  const covered = new Set<string>(), empty = new Set<string>();
  for (const [date, sides] of days) {
    const witness = sides[0].source_metadata?.scheduleCoverage;
    if (!validDate(date) || witness?.version !== "nhl-source-days-v1" || witness.date !== date
      || !Array.isArray(witness.gameIds) || !witness.gameIds.length || witness.gameIds.length > 500
      || witness.gameIds.some((id: unknown) => !Number.isSafeInteger(id) || Number(id) <= 0)
      || new Set(witness.gameIds).size !== witness.gameIds.length
      || !Array.isArray(witness.emptyDates) || witness.emptyDates.length > 31 || !witness.emptyDates.every(validDate)
      || sides.length !== witness.gameIds.length * 2
      || sides.some(row => !fresh(row) || row.fetched_at !== sides[0].fetched_at
        || JSON.stringify(row.source_metadata?.scheduleCoverage) !== JSON.stringify(witness))) continue;
    const paired = witness.gameIds.every((id: number) => {
      const pair = sides.filter(row => row.source_game_id === id);
      return pair.length === 2 && pair[0].team_abbreviation && pair[1].team_abbreviation
        && pair[0].team_abbreviation !== pair[1].team_abbreviation
        && pair[0].opponent_abbreviation === pair[1].team_abbreviation && pair[1].opponent_abbreviation === pair[0].team_abbreviation
        && pair[0].home_away !== pair[1].home_away && [pair[0].home_away, pair[1].home_away].every(side => ["home", "away"].includes(side))
        && pair[0].start_time === pair[1].start_time && pair[0].game_status === pair[1].game_status
        && pair[0].schedule_status === pair[1].schedule_status;
    });
    if (paired) { covered.add(date); for (const date of witness.emptyDates) empty.add(date); }
  }
  // Local scoring dates can cross either source-day boundary. Require both
  // padding days when translating timestamps into a league timezone.
  const padding = query.timeZone ? 1 : 0;
  const first = Date.parse(`${query.startDate}T12:00:00Z`) - padding * 86400000;
  const last = Date.parse(`${query.endDate}T12:00:00Z`) + padding * 86400000;
  for (let time = first; time <= last; time += 86400000) {
    const date = new Date(time).toISOString().slice(0, 10);
    if (empty.has(date) && days.has(date) || !covered.has(date) && !empty.has(date)) return false;
  }
  return true;
}

/** Shared current schedule and identity inputs; no forecast or account mutations. */
export async function loadPlanningInputs(db: SupabaseClient<any>, query: PlanningDataQuery, now: Date,
  inputDeadline = Date.now() + 8000) {
  const offsetDate = (value: string, days: number) => new Date(Date.parse(`${value}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const [scheduleRows, identities, teams, rosters] = await Promise.all([
    pages(() => db.from("roster_optimizer_team_games")
      .select("id,source_game_id,source_season_id,game_type,game_date,start_time,game_status,schedule_status,is_countable,team_abbreviation,opponent_abbreviation,home_away,fetched_at,source_metadata", { count: "exact" })
      .eq("source_season_id", query.seasonId).gte("game_date", offsetDate(query.startDate, -1)).lte("game_date", offsetDate(query.endDate, 1))
      .order("source_game_id").order("team_abbreviation").order("fetched_at").order("id"), inputDeadline),
    pages(() => db.from("fhfh_player_identities")
      .select("id,nhl_player_id,canonical_name,canonical_position,current_nhl_team_id,updated_at", { count: "exact" })
      .eq("verification_status", "verified").eq("lifecycle_status", "active_nhl").is("merged_into_id", null).not("nhl_player_id", "is", null).order("id"), inputDeadline),
    pages(() => db.from("teams").select("id,abbreviation", { count: "exact" }).order("id"), inputDeadline, 500),
    pages(() => db.from("rosters").select("playerId,teamId,created_at", { count: "exact" }).eq("seasonId", query.seasonId).eq("is_current", true)
      .order("playerId").order("teamId").order("created_at"), inputDeadline, 15000, row => [row.playerId, row.teamId, row.created_at]),
  ]);
  const teamNames = new Map(teams.map((row: Row) => [row.id, row.abbreviation as string]));
  const rosterTeams = new Map<number, Set<number>>();
  for (const row of rosters) rosterTeams.set(row.playerId, new Set([...(rosterTeams.get(row.playerId) ?? []), row.teamId]));
  const uniqueNhl = new Map<number, number>();
  for (const row of identities) uniqueNhl.set(row.nhl_player_id, (uniqueNhl.get(row.nhl_player_id) ?? 0) + 1);
  const players: PlanningPlayer[] = identities.filter((row) => uniqueNhl.get(row.nhl_player_id) === 1).map((row) => {
    const current = rosterTeams.get(row.nhl_player_id);
    const teamId = current?.size === 1 ? [...current][0] : null;
    return {
      ...(teamId !== null ? { nhlTeamId: teamId, rosterRevision: playerForecastSourcePayloadHash({ playerId: row.id, nhlId: row.nhl_player_id, seasonId: query.seasonId, teamId,
        membership: rosters.filter(roster => roster.playerId === row.nhl_player_id).map(roster => roster.created_at).sort() }) } : {}),
      id: String(row.id), nhlId: row.nhl_player_id, name: row.canonical_name,
      teamAbbreviation: teamId === null ? null : teamNames.get(teamId) ?? null,
      eligibilityVerified: false,
      eligiblePositions: row.canonical_position ? [position(row.canonical_position)] : [],
      playerClass: row.canonical_position === "G" ? "goalie" : "skater", availability: "unknown", ownership: null,
      canDrop: null, holdValue: null, reserveEligibility: [],
    };
  });
  const games = normalizePlanningGames(scheduleRows, query.timeZone).filter(game => game.date >= query.startDate && game.date <= query.endDate);
  // Padding supports league-local dates; unrelated padding must not stale the returned game scope.
  const gameKeys = new Set(games.map(game => `${game.id}:${game.teamAbbreviation}`));
  const scopedScheduleRows = scheduleRows.filter(row => row.game_type === 2 && gameKeys.has(`${row.source_game_id}:${row.team_abbreviation}`));
  const timestamps = scopedScheduleRows.map(row => row.fetched_at).filter((value): value is string => typeof value === "string"
    && Number.isFinite(Date.parse(value)) && Date.parse(value) <= now.getTime()).sort((a, b) => Date.parse(a) - Date.parse(b));
  const scheduleProblems = !games.length ? ["No countable schedule games were found for this range."] : [];
  if (!hasScheduleCoverage(scheduleRows, query, now)) scheduleProblems.push("Complete source-day coverage for the requested horizon is unverified; fresh cached rows alone do not establish every roster team's games or off days.");
  if (timestamps.length !== scopedScheduleRows.length || !timestamps[0] || now.getTime() - Date.parse(timestamps[0]) > 36 * 3600000) scheduleProblems.push("Schedule coverage may be stale or incomplete. Reloading this reader does not update the upstream cache.");
  const identityProblems = players.some((player) => !player.teamAbbreviation) ? ["Some canonical players lack unique current-season NHL roster membership; review their team before planning."] : [];
  if (uniqueNhl.size !== identities.length) identityProblems.push("Conflicting NHL identity mappings were excluded from the search catalog.");
  const sources: PlanningData["evidence"] = {
    schedule: evidence("roster_optimizer_team_games", timestamps[0] ?? null, query.seasonId, scheduleProblems),
    identities: evidence("fhfh_player_identities + current-season rosters", identities.map((row) => row.updated_at).filter(Boolean).sort()[0] ?? null, query.seasonId, identityProblems),
    availability: { source: "not_supplied", asOf: null, seasonId: query.seasonId, completeness: "unknown", limitations: ["League availability is unknown until verified by the manager or provider."] },
  };
  return { players, games, scheduleRows, scheduleProblems, evidence: sources, identityCounts: uniqueNhl };
}
