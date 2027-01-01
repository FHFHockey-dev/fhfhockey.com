import { DAILY_COVERAGE_SQL } from "./dailySourceCoverageSql";
import { assessDailyCoverage, dayValid } from "./dailySourceCoverage";
import { Client, type ClientConfig } from "pg";
import { parse as parsePgConnectionString } from "pg-connection-string";
import { assessGapAlarm, formatTotalsAlarm, unavailableSkaterAlarms, type SkaterReportAlarms } from "./skaterReportAlarms";

export type SkaterAlarmScope = { seasonId: number; firstDate: string; today: string; nowIso: string;
  dailyReceipt: string | null; totalsReceipt: string | null; dailyCutoff: string | null };
type AlarmClient = {
  on(event: "error", listener: (error: Error) => void): unknown;
  connect(): Promise<unknown>;
  query(sql: string, values?: any[]): Promise<{ rows: unknown[] }>;
  end(): Promise<unknown>;
};
const MAX_REPORT_DELAY_MS = 12_000;
const MAX_STATEMENT_MS = 8_000;
const MAX_CONNECTION_MS = 3_000;

// Retained public Supabase root, 2021-04-28 to 2031-04-26. Exact SHA-256 of
// certificate file 700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7.
// No runtime file, certificate service, or trusted-root substitution.
export const SUPABASE_PUBLIC_ROOT_CA = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

// The deployed H10 route uses pg's connection-string parser for its pooler
// address. Keep that parser's credential decoding, but discard the whole query
// before parsing: query parameters must never override a host or credential,
// request certificate files, change session settings or weaken strict TLS.
// Construct only explicit separate fields; pg never reparses our result.
export function buildSkaterAlarmClientConfig(address: string): ClientConfig {
  if (!address.startsWith("postgresql://") && !address.startsWith("postgres://")) {
    throw new Error("invalid database protocol");
  }
  const bareAddress = address.split("?", 1)[0];
  if (bareAddress.includes("#")) throw new Error("invalid database address");
  try {
    const { user, password, host, port: rawPort, database } = parsePgConnectionString(bareAddress);
    const port = Number(rawPort);
    if (!user || !password || !host || !/^[a-z0-9.-]+$/i.test(host) || !database ||
        !rawPort || !/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("invalid database address");
    }
    return { user, password, database, host, port,
      ssl: { rejectUnauthorized: true, ca: SUPABASE_PUBLIC_ROOT_CA },
      connectionTimeoutMillis: MAX_CONNECTION_MS, query_timeout: MAX_STATEMENT_MS };
  } catch {
    // Do not expose the address, credentials or any parser diagnostic.
    throw new Error("invalid database address");
  }
}

// REC H448: four 5v5 tables and four ordinary strength counts. Other strength
// rates/on-ice, goalie and team tables are deliberately not covered. No SQL
// names or expressions originate outside this fixed list.
export const GAP_TABLES = [
  "nst_gamelog_5v5_counts", "nst_gamelog_5v5_rates",
  "nst_gamelog_5v5_counts_oi", "nst_gamelog_5v5_rates_oi",
  "nst_gamelog_as_counts", "nst_gamelog_es_counts",
  "nst_gamelog_pp_counts", "nst_gamelog_pk_counts",
] as const;
export const GAP_SQL = `/* skater_gap_alarm_v1 */
WITH game_days AS MATERIALIZED (
  SELECT date,
    count(*) FILTER (WHERE game_state IN ('FINAL','OFF')
      AND game_state_observed_at IS NOT NULL AND game_state_observed_at <= $4::timestamptz
      AND coalesce(game_schedule_state,'') NOT IN ('PPD','CNCL','SUSP','TBD')) AS finished,
    count(*) FILTER (WHERE coalesce(game_schedule_state,'') NOT IN ('PPD','CNCL')
      AND NOT coalesce(game_state IN ('FINAL','OFF') AND game_state_observed_at IS NOT NULL
        AND game_state_observed_at <= $4::timestamptz
        AND coalesce(game_schedule_state,'') NOT IN ('SUSP','TBD'), false)) AS unknown
  FROM public.games
  WHERE "seasonId"=$1::bigint AND type=2 AND date >= $2::date AND date<$3::date
  GROUP BY date
), days AS MATERIALIZED (
  SELECT date FROM game_days WHERE finished>0 AND unknown=0
), occupied AS (
  ${GAP_TABLES.map(table => `SELECT '${table}'::text AS table_name, date_scraped AS date
    FROM public.${table}
    WHERE season=$1::integer AND date_scraped >= $2::date AND date_scraped<$3::date
    GROUP BY date_scraped`).join("\n UNION ALL ")}
), tables(table_name) AS (
  VALUES ${GAP_TABLES.map(table => `('${table}'::text)`).join(",")}
), missing AS (
  SELECT t.table_name,d.date FROM days d CROSS JOIN tables t
  LEFT JOIN occupied o ON o.table_name=t.table_name AND o.date=d.date
  WHERE o.date IS NULL
)
SELECT (SELECT count(*)::integer FROM days) AS checked_days,
  (SELECT count(*)::integer FROM game_days WHERE unknown>0) AS unchecked_days,
  coalesce((SELECT jsonb_agg(jsonb_build_object('table_name',table_name,'date',date::text)
    ORDER BY table_name,date) FROM missing), '[]'::jsonb) AS missing`;
// Both daily and cumulative sources are existing stored NHL statistics; the
// report never requests the NHL. A finality/cutoff ambiguity invalidates all
// comparisons. Observation refreshes after the imports are allowed; the last
// game of yesterday must have a known start and both imports and totals rows
// must be at least four elapsed hours later. A missing/extra player,
// nonmatching GP or incomplete metric
// invalidates that player's comparison. No player identifiers leave the query.
export const TOTAL_SQL = `/* skater_totals_alarm_v1 */
WITH scope_games AS MATERIALIZED (
  SELECT id, date, game_state, game_schedule_state, game_state_observed_at, "startTime" AS start_time
  FROM public.games
  WHERE "seasonId" = $1::bigint AND type = 2
    AND date >= $2::date AND date <= $3::date
), final_games AS MATERIALIZED (
  SELECT id, date, start_time FROM scope_games
  WHERE date < $3::date AND game_state IN ('FINAL','OFF')
    AND game_state_observed_at IS NOT NULL AND game_state_observed_at <= $4::timestamptz
    AND coalesce(game_schedule_state, '') NOT IN ('PPD','CNCL','SUSP','TBD')
), last_day AS (
  SELECT CASE WHEN count(*)>0 AND bool_and(start_time IS NOT NULL)
    THEN max(start_time) + interval '4 hours' END AS ready_at
  FROM final_games WHERE date=$3::date-1
), cutoff AS (
  SELECT count(*) > 0
    AND max(date)=$7::date
    AND $5::timestamptz >= (SELECT ready_at FROM last_day)
    AND $6::timestamptz >= (SELECT ready_at FROM last_day)
    AND $5::timestamptz >= $3::date::timestamp AT TIME ZONE 'America/New_York'
    AND $6::timestamptz >= $3::date::timestamp AT TIME ZONE 'America/New_York'
    AND $5::timestamptz <= $4::timestamptz AND $6::timestamptz <= $4::timestamptz
    AND NOT EXISTS (
      SELECT 1 FROM scope_games g WHERE
        coalesce(g.game_schedule_state,'') NOT IN ('PPD','CNCL')
        AND (g.date < $3::date AND NOT EXISTS (SELECT 1 FROM final_games f WHERE f.id=g.id)
         OR g.date=$3::date AND (g.game_state IN ('LIVE','CRIT','FINAL','OFF') OR g.start_time <= $4::timestamptz))
    ) AS comparable,
    (SELECT ready_at FROM last_day) AS ready_at
  FROM final_games
), daily AS MATERIALIZED (
  SELECT d.player_id, count(*)::integer AS gp,
    count(*)=count(DISTINCT d.game_id)
      AND bool_and(f.id IS NOT NULL AND d.games_played IS NOT DISTINCT FROM 1
        AND d.points IS NOT NULL AND d.goals IS NOT NULL AND d.assists IS NOT NULL
        AND d.shots IS NOT NULL AND d.pp_points IS NOT NULL AND d.hits IS NOT NULL
        AND d.blocked_shots IS NOT NULL) AS complete,
    sum(d.points) AS points, sum(d.goals) AS goals, sum(d.assists) AS assists,
    sum(d.shots) AS shots, sum(d.pp_points) AS pp_points, sum(d.hits) AS hits,
    sum(d.blocked_shots) AS blocked_shots
  FROM public.wgo_skater_stats d
  LEFT JOIN final_games f ON f.id=d.game_id AND f.date=d.date
  WHERE d.season_id=$1::integer AND d.date >= $2::date AND d.date<$3::date
  GROUP BY d.player_id
), cumulative AS MATERIALIZED (
  SELECT player_id, count(*)::integer AS row_count, max(games_played) AS gp,
    max(updated_at) AS updated_at,
    max(points) AS points, max(goals) AS goals, max(assists) AS assists, max(shots) AS shots,
    max(pp_points) AS pp_points, max(hits) AS hits, max(blocked_shots) AS blocked_shots
  FROM public.wgo_skater_stats_totals WHERE season=$1::text GROUP BY player_id
), compared AS (
  SELECT (cutoff.comparable IS TRUE AND d.player_id IS NOT NULL AND t.player_id IS NOT NULL
    AND d.complete IS TRUE AND t.row_count=1 AND d.gp=t.gp AND t.gp>0
    AND t.updated_at >= cutoff.ready_at AND t.updated_at <= $4::timestamptz
    AND t.points IS NOT NULL AND t.goals IS NOT NULL AND t.assists IS NOT NULL
    AND t.shots IS NOT NULL AND t.pp_points IS NOT NULL AND t.hits IS NOT NULL
    AND t.blocked_shots IS NOT NULL) IS TRUE AS eligible,
    (ROW(d.points,d.goals,d.assists,d.shots,d.pp_points,d.hits,d.blocked_shots)
      IS DISTINCT FROM ROW(t.points,t.goals,t.assists,t.shots,t.pp_points,t.hits,t.blocked_shots)) AS different
  FROM daily d FULL OUTER JOIN cumulative t ON d.player_id=t.player_id
  CROSS JOIN cutoff
)
SELECT count(*) FILTER (WHERE eligible)::integer AS compared,
  count(*) FILTER (WHERE eligible AND different)::integer AS differences,
  count(*) FILTER (WHERE NOT eligible)::integer AS not_comparable
FROM compared`;


export async function readSkaterAlarmsWithClient(
  client: AlarmClient, scope: SkaterAlarmScope, deadlineAt = Date.now() + MAX_REPORT_DELAY_MS
): Promise<SkaterReportAlarms> {
  const result = unavailableSkaterAlarms();
  const deadline = Math.min(deadlineAt, Date.now() + MAX_REPORT_DELAY_MS);
  let closed = false;
  let faulted = false;
  let interrupt: (() => void) | undefined;
  // pg can emit an asynchronous connection failure outside the query promise.
  // Attach synchronously before connect and keep the listener even during/after
  // close; never log raw connection errors or start a new query after a fault.
  client.on("error", () => {
    faulted = true;
    interrupt?.();
  });
  const close = () => {
    if (closed) return;
    closed = true;
    try { void client.end().catch(() => undefined); } catch { /* never log connection data */ }
  };
  async function within<T>(make: () => Promise<T>, limit = deadline - Date.now()): Promise<T> {
    const ms = Math.min(limit, deadline - Date.now());
    if (ms <= 0 || closed || faulted) throw new Error("alarm unavailable");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connectionFault = new Promise<never>((_, reject) => {
      interrupt = () => reject(new Error("alarm connection failed"));
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("alarm timeout")), ms);
    });
    try {
      // Set the interruption handler before calling make(), including errors
      // emitted synchronously by the client during a request.
      const value = await Promise.race([connectionFault, timeout, Promise.resolve().then(() => {
        if (faulted || closed) throw new Error("alarm connection failed");
        return make();
      })]);
      if (faulted) throw new Error("alarm connection failed");
      return value;
    } finally {
      interrupt = undefined;
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  const select = async (sql: string, values: any[]) => {
    const ms = Math.min(MAX_STATEMENT_MS, Math.floor(deadline - Date.now()));
    if (ms <= 0) throw new Error("alarm deadline");
    await within(() => client.query(`SET LOCAL statement_timeout = '${ms}ms'`));
    return within(() => client.query(sql, values), ms);
  };
  try {
    await within(() => client.connect(), MAX_CONNECTION_MS);
    await within(() => client.query("BEGIN READ ONLY"));
    await within(() => client.query("SET LOCAL lock_timeout = '2s'"));
    Object.assign(result, assessGapAlarm(
      (await select(GAP_SQL, [scope.seasonId, scope.firstDate, scope.today, scope.nowIso])).rows,
      scope.today
    ));
    result.totals = formatTotalsAlarm((await select(TOTAL_SQL, [scope.seasonId, scope.firstDate, scope.today, scope.nowIso,
      scope.dailyReceipt, scope.totalsReceipt, scope.dailyCutoff])).rows);
    // One additional counts-only SELECT, on the same read-only connection and
    // residual 12-second budget. No retry, new connection or extra scan of the
    // existing skater-gap family. Keep both old lines on a late failure.
    if (dayValid(scope.firstDate) && dayValid(scope.today) && scope.firstDate < scope.today &&
        Date.parse(scope.today) - Date.parse(scope.firstDate) <= 366 * 86_400_000) {
      Object.assign(result, assessDailyCoverage(
        (await select(DAILY_COVERAGE_SQL, [scope.seasonId, scope.firstDate, scope.today])).rows,
        scope.firstDate, scope.today));
    }
    await within(() => client.query("ROLLBACK")); // SELECT-only transaction; close also rolls back if interrupted.
  } catch {
    // Preserve a completed earlier line; do not retry an uncertain query or disclose raw PG messages.
  } finally { close(); }
  return result;
}

export async function readSkaterReportAlarms(scope: SkaterAlarmScope, deadlineAt: number): Promise<SkaterReportAlarms> {
  const unavailable = unavailableSkaterAlarms();
  if (process.env.NODE_ENV !== "production" || deadlineAt <= Date.now()) return unavailable;
  const url = process.env.SUPABASE_DB_POOLER_URL;
  if (!url) return unavailable;
  try {
    const client = new Client(buildSkaterAlarmClientConfig(url));
    return await readSkaterAlarmsWithClient(client, scope, deadlineAt);
  } catch { return unavailable; }
}
