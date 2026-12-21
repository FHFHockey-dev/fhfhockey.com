/**
 * Recovery proofs for the Daily Cron Report.
 *
 * A later successful run is not proof that failed work was redone. A failed game is
 * "recovered" only when durable evidence for the same game and the same work shows
 * completion after its latest failure:
 * - transactional stats: a later update-stats-cron receipt's `completedGames` entry
 *   (the validated manifest's committed completion time), or the game's
 *   `statsUpdateStatus` row (outcome complete, contract 1, observed = expected);
 * - underlying stats: the game's `underlying_stats_summary_status` row built from its
 *   current, complete normalization, whose play-by-play and shift snapshot heads still
 *   point at the normalized payloads. Its stamp is shared by the whole batch upsert.
 * Any other job is never recovered. Receipts come first; at most two batched,
 * read-only lookups run, only for games that receipts cannot settle, and any lookup
 * error, timeout or cap leaves the game unverified.
 */

type Family = "stats" | "underlying";

export const RECOVERY_FAMILY_ROUTES: Readonly<Record<string, Family>> = {
  "/api/v1/db/cron/update-stats-cron": "stats",
  "/api/v1/db/update-player-underlying-stats": "underlying",
};
export const MAX_RECOVERY_LOOKUP_IDS = 50;
export const RECOVERY_LOOKUP_TIMEOUT_MS = 5_000;

export type RecoveryAuditInput = {
  groupName: string;
  time: string;
  failed: boolean;
  routePath: string | null;
  url: string | null;
  /** Parsed response when it is complete JSON; otherwise null. */
  response: unknown;
  /** The raw stored preview, read only when the response is incomplete. */
  preview: string | null;
};

export type RecoveryVerdict = "verified" | "batch" | "receipt" | "unverified";
export type RecoveryScope = { gameId: number; label: string | null; verdict: RecoveryVerdict; at: string | null };
export type RecoveryProof = { jobName: string; scopes: RecoveryScope[]; unrecordedFailures: number };
export type RecoveryProofResult = { proofs: RecoveryProof[]; lookups: number; lookupErrors: string[] };

type Expected = { team: number; skater: number; goalie: number };
type LookupClient = { from: (table: string) => any };

/** A top-level array or object value read whole from a truncated JSON preview, or undefined. */
export function previewField(preview: string, key: string): unknown {
  const marker = `"${key}":`;
  const start = preview.indexOf(marker);
  if (start < 0) return undefined;
  const open = start + marker.length;
  if (preview[open] !== "[" && preview[open] !== "{") return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = open; index < preview.length; index++) {
    const char = preview[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") inString = true;
    else if (char === "[" || char === "{") depth++;
    else if (char === "]" || char === "}") {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(preview.slice(open, index + 1)); } catch { return undefined; }
      }
    }
  }
  return undefined;
}

function field(input: RecoveryAuditInput, key: string): unknown {
  if (input.response && typeof input.response === "object" && !Array.isArray(input.response)) {
    return (input.response as Record<string, unknown>)[key];
  }
  return input.preview ? previewField(input.preview, key) : undefined;
}

const gameIdOf = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const ids = (value: unknown) => Array.isArray(value) ? value.map(gameIdOf).filter((id): id is number => id != null) : [];
const records = (value: unknown) => Array.isArray(value)
  ? value.filter((item): item is Record<string, any> => Boolean(item) && typeof item === "object" && !Array.isArray(item)) : [];
const timeOf = (value: unknown) => typeof value === "string" ? Date.parse(value) : Number.NaN;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function failedScope(family: Family, input: RecoveryAuditInput): { ids: number[]; expected: Map<number, Expected> } {
  const expected = new Map<number, Expected>();
  const failures = records(field(input, "failures"));
  for (const failure of failures) {
    const gameId = gameIdOf(failure.gameId);
    const team = count(failure.expectedTeamRows), skater = count(failure.expectedSkaterRows), goalie = count(failure.expectedGoalieRows);
    if (gameId && team != null && skater != null && goalie != null) expected.set(gameId, { team, skater, goalie });
  }
  const scope = new Set<number>();
  if (family === "stats") {
    const pending = ids(field(input, "pendingRetryGameIds"));
    for (const id of pending.length > 0 ? pending : ids(field(input, "failedGameIds"))) scope.add(id);
  } else {
    for (const id of ids(field(input, "failedGameIds"))) scope.add(id);
    const summaryFailure = field(input, "summaryFailure");
    if (summaryFailure && typeof summaryFailure === "object") for (const id of ids((summaryFailure as any).gameIds)) scope.add(id);
    const query = input.url?.split("?")[1];
    const urlGameId = query ? Number(new URLSearchParams(query).get("gameId")) : Number.NaN;
    if (gameIdOf(urlGameId)) scope.add(urlGameId);
  }
  for (const failure of failures) { const id = gameIdOf(failure.gameId); if (id) scope.add(id); }
  return { ids: Array.from(scope), expected };
}

type ScopeState = {
  family: Family;
  gameId: number;
  latestFailureAt: number;
  expected: Expected | null;
  exact: string | null;
  receiptAt: string | null;
  /** Game counts of the underlying-stats receipt batches by their stored stamp (ms). */
  batchSizes: Map<number, number>;
};

const one = (value: unknown) => Array.isArray(value) ? (value.length === 1 ? value[0] : null) : value ?? null;
const abbreviation = (team: unknown) => {
  const value = (one(team) as any)?.abbreviation;
  return typeof value === "string" && /^[A-Z]{2,3}$/.test(value) ? value : null;
};

// The normalization row plus, through its raw-payload FKs, the snapshot heads that still point at those exact payloads
// (the heads' composite FK covers id, game_id, endpoint and payload_hash). A head that moved on returns no row.
const HEADS = "heads:nhl_api_game_payload_snapshot_heads!nhl_raw_snapshot_head_exact_payload_fkey(endpoint,snapshot_version)";
export const NORMALIZATION_SELECT = "game_id,status,normalization_fingerprint,normalization_version," +
  "expected_roster_rows,observed_roster_rows,expected_event_rows,observed_event_rows,expected_shift_rows,observed_shift_rows," +
  "pbp_raw_snapshot_version,shift_raw_snapshot_version," +
  `pbp:nhl_api_game_payloads_raw!nhl_api_game_normalization_status_pbp_raw_payload_id_fkey(id,${HEADS}),` +
  `shift:nhl_api_game_payloads_raw!nhl_api_game_normalization_status_shift_raw_payload_id_fkey(id,${HEADS})`;
const headIsCurrent = (payload: unknown, endpoint: string, version: unknown) => {
  const heads = (one(payload) as any)?.heads;
  return Array.isArray(heads) && heads.some((head: any) => head?.endpoint === endpoint && head?.snapshot_version === version);
};

async function lookup(client: LookupClient, table: string, select: string, key: string, gameIds: number[], timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { data, error } = await client.from(table).select(select).in(key, gameIds).abortSignal(controller.signal);
    if (error || !Array.isArray(data)) throw new Error(`${table} lookup unavailable`);
    return new Map<number, any>(data.flatMap((row: any) => gameIdOf(row?.[key]) ? [[row[key] as number, row]] : []));
  } finally {
    clearTimeout(timer);
  }
}

export async function buildRecoveryProofs(args: {
  client: LookupClient;
  audits: RecoveryAuditInput[];
  groupNames: ReadonlySet<string>;
  auditComplete: boolean;
  timeoutMs?: number;
  /** The report's source deadline (epoch ms); no lookup starts without budget left before it. */
  deadlineAt?: number;
  now?: () => number;
}): Promise<RecoveryProofResult> {
  const scopes = new Map<string, ScopeState>();
  const groups = new Map<string, { keys: Set<string>; unrecorded: number }>();
  const familyOf = (input: RecoveryAuditInput) => input.routePath ? RECOVERY_FAMILY_ROUTES[input.routePath] ?? null : null;

  // Every failed receipt of a family counts toward a game's latest failure, whichever email group (or none) shows it.
  const latest = new Map<string, { at: number; expected: Expected | null }>();
  for (const input of args.audits) {
    const family = familyOf(input);
    const failedAt = Date.parse(input.time);
    if (!input.failed || !family || !Number.isFinite(failedAt)) continue;
    const scope = failedScope(family, input);
    for (const gameId of scope.ids) {
      const key = `${family}:${gameId}`;
      const current = latest.get(key);
      if (!current || failedAt >= current.at) latest.set(key, { at: failedAt, expected: scope.expected.get(gameId) ?? current?.expected ?? null });
    }
  }
  for (const input of args.audits) {
    const family = familyOf(input);
    if (!input.failed || !family || !args.groupNames.has(input.groupName)) continue;
    const group = groups.get(input.groupName) ?? { keys: new Set<string>(), unrecorded: 0 };
    groups.set(input.groupName, group);
    const scope = failedScope(family, input);
    if (scope.ids.length === 0 || !Number.isFinite(Date.parse(input.time))) { group.unrecorded++; continue; }
    for (const gameId of scope.ids) {
      const key = `${family}:${gameId}`;
      group.keys.add(key);
      const last = latest.get(key)!;
      if (!scopes.has(key)) scopes.set(key, { family, gameId, latestFailureAt: last.at, expected: last.expected,
        exact: null, receiptAt: null, batchSizes: new Map() });
    }
  }
  if (groups.size === 0) return { proofs: [], lookups: 0, lookupErrors: [] };

  // Receipt evidence: the earliest proof after the game's latest failure.
  const earliest = (current: string | null, candidate: string) =>
    current == null || timeOf(candidate) < timeOf(current) ? candidate : current;
  for (const input of args.audits) {
    const family = familyOf(input);
    if (!family || !args.auditComplete) continue;
    if (family === "stats") {
      for (const entry of records(field(input, "completedGames"))) {
        const state = scopes.get(`stats:${gameIdOf(entry.gameId)}`);
        if (!state || entry.contractVersion !== 1 || !(timeOf(entry.completedAt) > state.latestFailureAt)) continue;
        if (state.expected && (entry.teamRows !== state.expected.team || entry.skaterRows !== state.expected.skater ||
          entry.goalieRows !== state.expected.goalie)) continue;
        state.exact = earliest(state.exact, entry.completedAt);
      }
      for (const gameId of ids(field(input, "updatedGameIds"))) {
        const state = scopes.get(`stats:${gameId}`);
        if (state && Date.parse(input.time) > state.latestFailureAt) state.receiptAt = earliest(state.receiptAt, input.time);
      }
    }
    if (family === "underlying") {
      // The receipt names the stored stamp and how many games share it; only the stored rows can show the summaries
      // still match the game's current normalization, so this family is always settled by the lookup.
      for (const batch of records(field(input, "summaryBatches"))) {
        const stamp = timeOf(batch.completedAt);
        const batchIds = ids(batch.gameIds);
        if (!Number.isFinite(stamp)) continue;
        for (const gameId of batchIds) scopes.get(`underlying:${gameId}`)?.batchSizes.set(stamp, batchIds.length);
      }
    }
  }

  // Lookups: only when the audit window is complete; labels ride in the first one.
  const lookupErrors: string[] = [];
  let lookups = 0;
  let games: Map<number, any> | null = null;
  let normalization: Map<number, any> | null = null;
  const all = Array.from(scopes.values());
  const statsNeeds = all.filter((state) => state.family === "stats" && !state.exact);
  const underlyingNeeds = all.filter((state) => state.family === "underlying");
  const labelIds = Array.from(new Set(all.map((state) => state.gameId))).sort((a, b) => a - b);
  const budgetMs = args.deadlineAt == null ? Number.POSITIVE_INFINITY : args.deadlineAt - (args.now ?? Date.now)();
  const timeoutMs = Math.min(args.timeoutMs ?? RECOVERY_LOOKUP_TIMEOUT_MS, budgetMs);
  if (args.auditComplete && labelIds.length > 0 && !(timeoutMs > 0)) lookupErrors.push("no report time budget left for recovery lookups");
  if (args.auditComplete && labelIds.length > 0 && timeoutMs > 0) {
    const capped = labelIds.slice(0, MAX_RECOVERY_LOOKUP_IDS);
    const select = ["id", "home:teams!games_homeTeamId_fkey(abbreviation)", "away:teams!games_awayTeamId_fkey(abbreviation)",
      ...(statsNeeds.length > 0 ? ["statsUpdateStatus(outcome,contract_version,expected_team_rows,observed_team_rows," +
        "expected_skater_rows,observed_skater_rows,expected_goalie_rows,observed_goalie_rows,completed_at)"] : []),
      ...(underlyingNeeds.length > 0 ? ["underlying_stats_summary_status(normalization_fingerprint,normalization_version,summaries_completed_at)"] : []),
    ].join(",");
    const underlyingIds = Array.from(new Set(underlyingNeeds.map((state) => state.gameId))).filter((id) => capped.includes(id));
    lookups += 1 + (underlyingIds.length > 0 ? 1 : 0);
    const [gamesResult, normalizationResult] = await Promise.allSettled([
      lookup(args.client, "games", select, "id", capped, timeoutMs),
      underlyingIds.length > 0
        ? lookup(args.client, "nhl_api_game_normalization_status", NORMALIZATION_SELECT, "game_id", underlyingIds, timeoutMs)
        : Promise.resolve(null),
    ]);
    if (gamesResult.status === "fulfilled") games = gamesResult.value;
    else lookupErrors.push(String(gamesResult.reason?.message ?? gamesResult.reason));
    if (normalizationResult.status === "fulfilled") normalization = normalizationResult.value;
    else lookupErrors.push(String(normalizationResult.reason?.message ?? normalizationResult.reason));
  }

  const decide = (state: ScopeState): Pick<RecoveryScope, "verdict" | "at"> => {
    if (!args.auditComplete) return { verdict: "unverified", at: null };
    const game = games?.get(state.gameId);
    if (state.family === "stats") {
      if (state.exact) return { verdict: "verified", at: state.exact };
      const row = one(game?.statsUpdateStatus) as any;
      if (games && game && row) {
        const matches = row.outcome === "complete" && row.contract_version === 1 && timeOf(row.completed_at) > state.latestFailureAt &&
          row.observed_team_rows === row.expected_team_rows && row.observed_skater_rows === row.expected_skater_rows &&
          row.observed_goalie_rows === row.expected_goalie_rows && (!state.expected || (row.expected_team_rows === state.expected.team &&
            row.expected_skater_rows === state.expected.skater && row.expected_goalie_rows === state.expected.goalie));
        return matches ? { verdict: "verified", at: row.completed_at } : { verdict: "unverified", at: null };
      }
      // Receipt-only completion: the receipt time bounds it; it is not a recovery time.
      return games && game ? { verdict: "unverified", at: null }
        : state.receiptAt ? { verdict: "receipt", at: state.receiptAt } : { verdict: "unverified", at: null };
    }
    const summary = one(game?.underlying_stats_summary_status) as any;
    const normal = normalization?.get(state.gameId);
    const current = summary && normal && normal.status === "complete" &&
      summary.normalization_fingerprint === normal.normalization_fingerprint &&
      summary.normalization_version === normal.normalization_version &&
      normal.observed_roster_rows === normal.expected_roster_rows && normal.observed_event_rows === normal.expected_event_rows &&
      normal.observed_shift_rows === normal.expected_shift_rows && timeOf(summary.summaries_completed_at) > state.latestFailureAt &&
      headIsCurrent(normal.pbp, "play-by-play", normal.pbp_raw_snapshot_version) &&
      headIsCurrent(normal.shift, "shiftcharts", normal.shift_raw_snapshot_version);
    if (!current) return { verdict: "unverified", at: null };
    // A one-game batch stamp is that game's own completion; a shared or unknown batch is labelled as a batch time.
    const size = state.batchSizes.get(timeOf(summary.summaries_completed_at));
    return { verdict: size === 1 ? "verified" : "batch", at: summary.summaries_completed_at };
  };

  const proofs = Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([jobName, group]) => ({
    jobName,
    unrecordedFailures: group.unrecorded,
    scopes: Array.from(group.keys).map((key) => scopes.get(key)!).sort((a, b) => a.gameId - b.gameId).map((state) => {
      const game = games?.get(state.gameId);
      const away = abbreviation(game?.away), home = abbreviation(game?.home);
      return { gameId: state.gameId, label: away && home ? `${away}\u2013${home}` : null, ...decide(state) };
    }),
  }));
  return { proofs, lookups, lookupErrors };
}
