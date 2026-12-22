/** The fields of a FORGE run record that public replies return. The query selects each one by name. */
export const PUBLIC_RUN_METRICS = ["as_of_date", "horizon_games", "input_provenance", "decision_as_of", "board_lease", "analytics_sidecar", "execution_scope", "publication_holds",
  "publication", "started_at", "finished_at", "timed_out", "error", "skater_rollout", "games", "games_processed", "player_rows", "team_rows", "goalie_rows", "learning", "data_quality",
  "warnings", "preflight", "gates", "producer_identity", "daily_board_evidence", "resume"] as const;
const PREFIX = "metric_", COLUMNS = ["run_id", "as_of_date", "status", "created_at", "updated_at", "git_sha", "notes"] as const;
export const PUBLIC_RUN_COLUMNS: string = [...COLUMNS, ...PUBLIC_RUN_METRICS.map(name => `${PREFIX}${name}:metrics->${name}`)].join(",");

/** Puts a row read with PUBLIC_RUN_COLUMNS back into the usual shape. */
export function publicRunRecord(row: Record<string, any>) {
  const stored = row.metrics && typeof row.metrics === "object" ? row.metrics : {};
  const metrics = Object.fromEntries(PUBLIC_RUN_METRICS.map(name => [name, row[`${PREFIX}${name}`] ?? stored[name]]).filter(([, value]) => value !== undefined && value !== null));
  return { ...Object.fromEntries(COLUMNS.filter(name => row[name] !== undefined).map(name => [name, row[name]])), metrics } as Record<string, any> & { metrics: Record<string, any> };
}
