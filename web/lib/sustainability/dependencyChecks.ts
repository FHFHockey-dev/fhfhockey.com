import supabase from "lib/supabase/server";

export type SustainabilityDependencyCode =
  | "missing_player_stats_unified"
  | "missing_player_totals_unified"
  | "missing_player_baselines_snapshot"
  | "missing_sustainability_priors"
  | "missing_sustainability_window_z";

export type SustainabilityDependencyIssue = {
  code: SustainabilityDependencyCode;
  message: string;
  detail: string;
  action: string;
};

export class SustainabilityDependencyError extends Error {
  statusCode: number;
  issue: SustainabilityDependencyIssue;

  constructor(issue: SustainabilityDependencyIssue, statusCode = 424) {
    super(issue.message);
    this.name = "SustainabilityDependencyError";
    this.statusCode = statusCode;
    this.issue = issue;
  }
}

async function countRows(
  table: string,
  applyBuilder?: (query: any) => any
): Promise<number> {
  let query = (supabase as any)
    .from(table)
    .select("*", { count: "exact", head: true });
  if (applyBuilder) query = applyBuilder(query);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

// The three score-prerequisite reads, named so a failure receipt says which
// statement failed and how long each read took.
export type SustainabilityPrerequisiteRead =
  | "player_baselines"
  | "sustainability_priors"
  | "sustainability_window_z";
export type SustainabilityPrerequisiteTimings = Partial<
  Record<SustainabilityPrerequisiteRead, number>
>;

function labelFailure<T>(
  error: T,
  read: SustainabilityPrerequisiteRead,
  timings: SustainabilityPrerequisiteTimings
): T {
  if (typeof error !== "object" || error === null) return error;
  return Object.assign(error, {
    prerequisite_read: read,
    prerequisite_timings_ms: { ...timings }
  });
}

// Zero versus nonzero is all the callers need. A one-row read keeps the same
// filters without an exact count over every matching row. Database errors,
// including statement timeouts, still propagate unchanged.
async function rowExists(
  read: SustainabilityPrerequisiteRead,
  column: string,
  applyBuilder: (query: any) => any,
  timings: SustainabilityPrerequisiteTimings
): Promise<boolean> {
  const started = Date.now();
  let result: { data: unknown[] | null; error: any };
  try {
    result = await applyBuilder(
      (supabase as any).from(read).select(column)
    ).limit(1);
  } catch (error) {
    timings[read] = Date.now() - started;
    throw labelFailure(error, read, timings);
  }
  timings[read] = Date.now() - started;
  if (result.error) throw labelFailure(result.error, read, timings);
  return (result.data?.length ?? 0) > 0;
}

function throwMissing(
  issue: SustainabilityDependencyIssue,
  read?: SustainabilityPrerequisiteRead,
  timings?: SustainabilityPrerequisiteTimings
): never {
  const error = new SustainabilityDependencyError(issue);
  throw read && timings ? labelFailure(error, read, timings) : error;
}

export async function assertBaselinesPrerequisites(snapshotDate: string) {
  const sinceDate = new Date(
    new Date(snapshotDate).getTime() - 365 * 24 * 3600 * 1000
  )
    .toISOString()
    .slice(0, 10);

  const statsCount = await countRows("player_stats_unified", (query) =>
    query.gte("date", sinceDate).not("player_id", "is", null)
  );
  if (statsCount === 0) {
    throwMissing({
      code: "missing_player_stats_unified",
      message:
        "Missing prerequisite data in player_stats_unified for baseline rebuild.",
      detail: `No player_stats_unified rows were found on or after ${sinceDate}.`,
      action:
        "Refresh player_stats_unified before rebuilding sustainability baselines."
    });
  }

  const totalsCount = await countRows("player_totals_unified", (query) =>
    query.not("player_id", "is", null)
  );
  if (totalsCount === 0) {
    throwMissing({
      code: "missing_player_totals_unified",
      message:
        "Missing prerequisite data in player_totals_unified for baseline rebuild.",
      detail: "No player_totals_unified rows were found for any player.",
      action:
        "Refresh player_totals_unified before rebuilding sustainability baselines."
    });
  }
}

export async function assertPriorsPrerequisites(seasonId: number) {
  const totalsCount = await countRows("player_totals_unified", (query) =>
    query.eq("season_id", seasonId).not("player_id", "is", null)
  );
  if (totalsCount === 0) {
    throwMissing({
      code: "missing_player_totals_unified",
      message:
        "Missing prerequisite data in player_totals_unified for priors rebuild.",
      detail: `No player_totals_unified rows were found for season ${seasonId}.`,
      action:
        "Refresh player_totals_unified for the requested season before rebuilding priors."
    });
  }
}

export async function assertWindowZPrerequisites(
  seasonId: number,
  snapshotDate: string,
  timings: SustainabilityPrerequisiteTimings = {}
): Promise<SustainabilityPrerequisiteTimings> {
  const baselineExists = await rowExists(
    "player_baselines",
    "player_id",
    (query) => query.eq("snapshot_date", snapshotDate),
    timings
  );
  if (!baselineExists) {
    throwMissing({
      code: "missing_player_baselines_snapshot",
      message:
        "Missing player_baselines snapshot required for sustainability window-z rebuild.",
      detail: `No player_baselines rows were found for snapshot ${snapshotDate}.`,
      action:
        "Run /api/v1/db/sustainability/rebuild-baselines for the snapshot before rebuilding window-z."
    }, "player_baselines", timings);
  }

  const priorsExist = await rowExists(
    "sustainability_priors",
    "season_id",
    (query) => query.eq("season_id", seasonId),
    timings
  );
  if (!priorsExist) {
    throwMissing({
      code: "missing_sustainability_priors",
      message:
        "Missing sustainability_priors required for sustainability window-z rebuild.",
      detail: `No sustainability_priors rows were found for season ${seasonId}.`,
      action:
        "Run /api/v1/sustainability/rebuild-priors for the requested season before rebuilding window-z."
    }, "sustainability_priors", timings);
  }
  return timings;
}

export async function assertScorePrerequisites(
  seasonId: number,
  snapshotDate: string
): Promise<SustainabilityPrerequisiteTimings> {
  const timings = await assertWindowZPrerequisites(seasonId, snapshotDate);

  const windowZExists = await rowExists(
    "sustainability_window_z",
    "player_id",
    (query) => query.eq("season_id", seasonId).eq("snapshot_date", snapshotDate),
    timings
  );
  if (!windowZExists) {
    throwMissing({
      code: "missing_sustainability_window_z",
      message:
        "Missing sustainability_window_z rows required for sustainability score rebuild.",
      detail: `No sustainability_window_z rows were found for season ${seasonId} and snapshot ${snapshotDate}.`,
      action:
        "Run /api/v1/sustainability/rebuild-window-z for the requested season and snapshot before rebuilding scores."
    }, "sustainability_window_z", timings);
  }
  return timings;
}

export async function assertTrendBandPrerequisites() {
  const statsCount = await countRows("player_stats_unified", (query) =>
    query.not("player_id", "is", null)
  );
  if (statsCount === 0) {
    throwMissing({
      code: "missing_player_stats_unified",
      message:
        "Missing prerequisite data in player_stats_unified for trend-band rebuild.",
      detail: "No player_stats_unified rows were found for any player.",
      action:
        "Refresh player_stats_unified before rebuilding sustainability trend bands."
    });
  }

  const totalsCount = await countRows("player_totals_unified", (query) =>
    query.not("player_id", "is", null)
  );
  if (totalsCount === 0) {
    throwMissing({
      code: "missing_player_totals_unified",
      message:
        "Missing prerequisite data in player_totals_unified for trend-band rebuild.",
      detail: "No player_totals_unified rows were found for any player.",
      action:
        "Refresh player_totals_unified before rebuilding sustainability trend bands."
    });
  }
}

export function isSustainabilityDependencyError(
  error: unknown
): error is SustainabilityDependencyError {
  return error instanceof SustainabilityDependencyError;
}
