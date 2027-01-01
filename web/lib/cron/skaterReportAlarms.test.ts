import { EventEmitter } from "node:events";
import { createHash, X509Certificate } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { assessGapAlarm, formatGapAlarm, formatTotalsAlarm, unavailableSkaterAlarms } from "./skaterReportAlarms";
import { buildSkaterAlarmClientConfig, readSkaterAlarmsWithClient, readSkaterReportAlarms, SUPABASE_PUBLIC_ROOT_CA } from "./skaterReportAlarms.server";

// Only the outer factory test uses this mock. The existing read/close/error
// tests continue to use their own EventEmitter fixture, never a real client.
vi.mock("pg", () => ({ Client: vi.fn() }));

const gapRows = [{ checked_days: 3, unchecked_days: 0, missing: [
  { table_name: "nst_gamelog_5v5_counts", date: "2026-10-04" },
  { table_name: "nst_gamelog_5v5_counts", date: "2026-10-05" },
  { table_name: "nst_gamelog_5v5_counts", date: "2026-10-06" },
] }];
const totalRows = [{ compared: 10, differences: 2, not_comparable: 3 }];
const scope = { seasonId: 20262027, firstDate: "2026-09-01", today: "2026-10-08",
  nowIso: "2026-10-08T12:00:00Z", dailyCutoff: "2026-10-06", dailyReceipt: "2026-10-08T11:00:00Z", totalsReceipt: "2026-10-08T11:05:00Z" };
function fixtureClient(options: { hang?: "connect" | "gap" | "totals" | "coverage"; fail?: "connect" | "gap" | "totals" | "coverage"; gapResult?: typeof gapRows } = {}) {
  const forever = new Promise<never>(() => {});
  const connect = vi.fn(async () => {
    if (options.hang === "connect") return forever;
    if (options.fail === "connect") throw new Error("fake failure");
  });
  const query = vi.fn(async (sql: string) => {
    const type = sql.includes("skater_gap_alarm_v1") ? "gap" :
      sql.includes("skater_totals_alarm_v1") ? "totals" : sql.includes("daily_source_coverage_v1") ? "coverage" : "control";
    if (type === options.hang) return forever;
    if (type === options.fail) throw new Error("fake failure");
    return { rows: type === "gap" ? options.gapResult ?? gapRows : type === "totals" ? totalRows : [] };
  });
  const end = vi.fn(async () => {});
  return Object.assign(new EventEmitter(), { connect, query, end });
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.mocked(Client).mockReset();
});

describe("skater report alarms", () => {
  it("names the three finished missing dates and table, not the day without games", () => {
    const line = formatGapAlarm(gapRows);
    expect(line).toContain("nst_gamelog_5v5_counts");
    for (const day of ["04", "05", "06"]) expect(line).toContain(`2026-10-${day}`);
    expect(line).not.toContain("2026-10-07");
    expect(line).toContain("3 finished");
  });
  it.each([
    ["2026-12-30", true], ["2026-12-24", true], ["2026-12-23", false],
    ["2026-10-04", false], ["2026-12-31", false], ["2027-01-01", false],
  ] as const)("recent ET gap %s is red only in the prior seven calendar days", (date, expected) => {
    const rows = [{ checked_days: 1, unchecked_days: 0,
      missing: [{ table_name: "nst_gamelog_5v5_counts", date }] }];
    const result = assessGapAlarm(rows, "2026-12-31");
    expect(result.gapsRecentAlarm).toBe(expected);
    expect(result.gaps).toBe(formatGapAlarm(rows));
  });

  it("keeps October-only and unavailable lines normal, but a known recent gap alarms even with an unconfirmed day", () => {
    expect(assessGapAlarm(gapRows, "2026-12-31").gapsRecentAlarm).toBe(false);
    expect(assessGapAlarm([], "2026-12-31").gapsRecentAlarm).toBe(false);
    expect(assessGapAlarm([{ checked_days: 0, unchecked_days: 1, missing: [] }], "2026-12-31").gapsRecentAlarm).toBe(false);
    const mixed = [...gapRows[0].missing, { table_name: "nst_gamelog_5v5_counts", date: "2026-12-24" }];
    expect(assessGapAlarm([{ checked_days: 4, unchecked_days: 1, missing: mixed }], "2026-12-31").gapsRecentAlarm).toBe(true);
    expect(unavailableSkaterAlarms().gapsRecentAlarm).toBe(false);
  });

  it("uses the ET calendar day supplied by the existing report scope, not the UTC instant", async () => {
    const client = fixtureClient({ gapResult: [{ checked_days: 1, unchecked_days: 0,
      missing: [{ table_name: "nst_gamelog_5v5_counts", date: "2026-12-24" }] }] });
    const result = await readSkaterAlarmsWithClient(client, { ...scope,
      today: "2026-12-31", nowIso: "2027-01-01T02:00:00Z" });
    expect(result.gapsRecentAlarm).toBe(true);
  });
  it("never calls absent, invalid, or unchecked gap evidence green", () => {
    for (const rows of [[], [{ checked_days: 0, unchecked_days: 0, missing: [] }],
      [{ checked_days: 3, unchecked_days: 1, missing: [] }], [{ checked_days: 3, unchecked_days: 0, missing: null }]]) {
      expect(formatGapAlarm(rows)).toContain("couldn't be checked");
    }
    expect(formatGapAlarm([{ checked_days: 3, unchecked_days: 0, missing: [] }])).toContain("no empty table-days");
  });
  it("counts comparable, different and unknown skaters separately; no false zero on bad return", () => {
    expect(formatTotalsAlarm(totalRows)).toContain("2 of 10 comparable skaters");
    expect(formatTotalsAlarm(totalRows)).toContain("3 not comparable");
    expect(formatTotalsAlarm([{ compared: 0, differences: 0, not_comparable: 3 }])).toContain("3 not comparable");
    expect(formatTotalsAlarm([{ compared: 1, differences: 2, not_comparable: 0 }])).toContain("couldn't be checked");
    expect(formatTotalsAlarm([])).toContain("couldn't be checked");
  });
  it("makes three bounded data SELECTs on one read-only transaction and closes; no extra reads", async () => {
    const client = fixtureClient();
    const result = await readSkaterAlarmsWithClient(client, scope);
    expect(result.gaps).toContain("2026-10-04");
    expect(result.totals).toContain("2 of 10");
    expect(client.connect).toHaveBeenCalledTimes(1);
    const sql = client.query.mock.calls.map(([text]) => text);
    expect(sql[0]).toBe("BEGIN READ ONLY");
    expect(sql).toContain("SET LOCAL lock_timeout = '2s'");
    expect(sql.filter(t => t.includes("skater_gap_alarm_v1"))).toHaveLength(1);
    expect(sql.filter(t => t.includes("skater_totals_alarm_v1"))).toHaveLength(1);
    expect(sql.filter(t => t.includes("daily_source_coverage_v1"))).toHaveLength(1);
    expect(result.coverage?.warning).toBe(true);
    expect(sql.filter(t => t.startsWith("SET LOCAL statement_timeout")).every(t => Number(t.match(/(\d+)ms/)?.[1]) <= 8000)).toBe(true);
    expect(client.end).toHaveBeenCalledTimes(1);
  });
  it("new morning coverage uses past schedule date, never stored game state or observation timestamp",async()=>{
    const client=fixtureClient();
    await readSkaterAlarmsWithClient(client,scope);
    const call=client.query.mock.calls.find(([text])=>text.includes("daily_source_coverage_v1"));
    expect(call?.[0]).not.toMatch(/\bgame_state\b/);
    expect(call?.[0]).not.toContain("game_state_observed_at");
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("daily_source_coverage_v1"),[scope.seasonId,scope.firstDate,scope.today]);
  });
  it("retains both old lines after new coverage read times out without a second connection or retry", async () => {
    vi.useFakeTimers();
    const client = fixtureClient({ hang: "coverage" });
    const pending = readSkaterAlarmsWithClient(client, scope);
    await vi.advanceTimersByTimeAsync(12000);
    const result = await pending;
    expect(result.gaps).toContain("2026-10-04");
    expect(result.totals).toContain("2 of 10");
    expect(result.coverage?.warning).toBe(true);
    expect(client.query.mock.calls.filter(([sql]) => sql.includes("daily_source_coverage_v1"))).toHaveLength(1);
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.end).toHaveBeenCalledTimes(1);
  });
  it.each(["connect", "gap", "totals"] as const)("closes and preserves verified preceding line when %s hangs, within 12s", async (phase) => {
    vi.useFakeTimers();
    const client = fixtureClient({ hang: phase });
    const start = Date.now();
    const promise = readSkaterAlarmsWithClient(client, scope);
    await vi.advanceTimersByTimeAsync(12000);
    const result = await promise;
    expect(Date.now() - start).toBeLessThanOrEqual(12000);
    expect(client.end).toHaveBeenCalledTimes(1);
    expect(result.totals).toContain("couldn't be checked");
    expect(result.gapsRecentAlarm).toBe(phase === "totals");
    if (phase === "totals") expect(result.gaps).toContain("2026-10-04");
    else expect(result.gaps).toContain("couldn't be checked");
  });
  it("spends one shared 12-second budget across a slow connection and both data reads", async () => {
    vi.useFakeTimers();
    const client = fixtureClient({ hang: "totals" });
    const normal = client.query.getMockImplementation()!;
    client.connect.mockImplementationOnce(() => new Promise(resolve => setTimeout(resolve, 2900)));
    client.query.mockImplementation(sql => sql.includes("skater_gap_alarm_v1")
      ? new Promise(resolve => setTimeout(() => resolve({ rows: gapRows }), 7900))
      : normal(sql));
    const start = Date.now();
    let finishedAt: number | null = null;
    const result = readSkaterAlarmsWithClient(client, scope).then(value => {
      finishedAt = Date.now(); return value;
    });
    await vi.advanceTimersByTimeAsync(11999);
    expect(finishedAt).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(finishedAt).toBe(start + 12000);
    expect((await result).gaps).toContain("2026-10-04");
    expect((await result).totals).toContain("couldn't be checked");
    expect(client.end).toHaveBeenCalledTimes(1);
  });
  it.each(["connect", "gap", "totals"] as const)("degrades a %s error without exposing raw errors or retrying", async (phase) => {
    const client = fixtureClient({ fail: phase });
    const result = await readSkaterAlarmsWithClient(client, scope);
    expect(JSON.stringify(result)).not.toContain("fake failure");
    expect(result.totals).toContain("couldn't be checked");
    if (phase === "totals") expect(result.gaps).toContain("2026-10-04");
    else expect(result.gaps).toContain("couldn't be checked");
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.end).toHaveBeenCalledTimes(1);
  });
  it.each(["connect", "gap", "totals"] as const)("absorbs async connection error during %s, preserves settled line, no further query", async phase => {
    vi.useFakeTimers();
    const client = fixtureClient({ hang: phase });
    const start = Date.now();
    const pending = readSkaterAlarmsWithClient(client, scope);
    await vi.advanceTimersByTimeAsync(0);
    const before = client.query.mock.calls.length;
    const uncaught = (() => {
      try { client.emit("error", new Error("invented raw connection detail")); return false; }
      catch { return true; }
    })();
    await vi.advanceTimersByTimeAsync(12000);
    const result = await pending;
    expect(uncaught).toBe(false);
    expect(client.query.mock.calls.length).toBe(before);
    expect(client.end).toHaveBeenCalledTimes(1);
    expect(Date.now() - start).toBeLessThanOrEqual(12000);
    expect(result.totals).toContain("couldn't be checked");
    if (phase === "totals") expect(result.gaps).toContain("2026-10-04");
    else expect(result.gaps).toContain("couldn't be checked");
    expect(JSON.stringify(result)).not.toContain("invented raw connection detail");
  });
  it("keeps the error listener through close and after completion", async () => {
    const client = fixtureClient();
    client.end.mockImplementationOnce(async () => {
      client.emit("error", new Error("invented close detail"));
    });
    const result = await readSkaterAlarmsWithClient(client, scope);
    const before = client.query.mock.calls.length;
    expect(() => client.emit("error", new Error("invented late connection detail"))).not.toThrow();
    expect(client.end).toHaveBeenCalledTimes(1);
    expect(client.query.mock.calls.length).toBe(before);
    expect(result.gaps).toContain("2026-10-04");
    expect(result.totals).toContain("2 of 10");
  });
  it("pins the exact public Supabase root fingerprint and expiration", () => {
    const cert = new X509Certificate(SUPABASE_PUBLIC_ROOT_CA);
    expect(createHash("sha256").update(SUPABASE_PUBLIC_ROOT_CA).digest("hex"))
      .toBe("700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7");
    expect(cert.fingerprint256).toBe("80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
    expect(new Date(cert.validTo).toISOString()).toBe("2031-04-26T10:56:53.000Z");
  });
  it("uses the pooler's URL decoding, drops every query option and keeps strict TLS", () => {
    const config = buildSkaterAlarmClientConfig("postgresql://postgres.ref:p%40ss%25literal@fixture.example:6543/fixture%2Ddb?sslmode=disable&host=wrong.invalid&port=9&user=wrong&password=wrong&options=-c%20statement_timeout%3D0&sslrootcert=/invented-file-never-read");
    expect(config).toMatchObject({ user: "postgres.ref", password: "p@ss%literal", host: "fixture.example",
      port: 6543, database: "fixture-db", ssl: { rejectUnauthorized: true, ca: SUPABASE_PUBLIC_ROOT_CA },
      connectionTimeoutMillis: 3000, query_timeout: 8000 });
    expect(config).not.toHaveProperty("connectionString");
    expect(config).not.toHaveProperty("options");
    expect(config).not.toHaveProperty("sslrootcert");
  });
  it("accepts postgres:// and decodes user/password exactly once (including literal percent escapes)", () => {
    const config = buildSkaterAlarmClientConfig("postgres://postgres%2Eref:p%2540%25@fixture.example:6543/fixture%2Ddb?sslmode=no-verify");
    expect(config).toMatchObject({ user: "postgres.ref", password: "p%40%",
      host: "fixture.example", port: 6543, database: "fixture-db", ssl: { rejectUnauthorized: true, ca: SUPABASE_PUBLIC_ROOT_CA } });
    const rawPercent = buildSkaterAlarmClientConfig("postgresql://postgres.ref:real%value@fixture.example:6543/db");
    expect(rawPercent.password).toBe("real%value");
  });
  it("uses only the pooler setting and does not connect when it is missing", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUPABASE_DB_POOLER_URL", "");
    vi.stubEnv("SUPABASE_DB_URL", "postgresql://fixture:invented@direct.example:5432/db");
    vi.stubEnv("POSTGRES_URL", "postgresql://fixture:invented@fallback.example:5432/db");
    expect(await readSkaterReportAlarms(scope, Date.now()+12000)).toEqual(unavailableSkaterAlarms());
    expect(Client).not.toHaveBeenCalled();
  });
  it("uses one pooler connection, one read-only transaction, SET LOCAL and unnamed SQL only", async () => {
    const client = fixtureClient();
    vi.mocked(Client).mockImplementation(function () { return client as unknown as Client; });
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUPABASE_DB_POOLER_URL", "postgres://postgres.ref:fake%40percent%25@pooler.example:6543/db?sslmode=disable");
    vi.stubEnv("SUPABASE_DB_URL", "postgresql://fixture:invented@direct.example:5432/db");
    vi.stubEnv("POSTGRES_URL", "postgresql://fixture:invented@fallback.example:5432/db");
    const result = await readSkaterReportAlarms(scope, Date.now()+12000);
    expect(result.gaps).toContain("2026-10-04");
    expect(result.totals).toContain("2 of 10");
    expect(Client).toHaveBeenCalledTimes(1);
    expect(Client).toHaveBeenCalledWith({ host: "pooler.example", port: 6543, user: "postgres.ref", password: "fake@percent%", database: "db",
      ssl: { rejectUnauthorized: true, ca: SUPABASE_PUBLIC_ROOT_CA }, connectionTimeoutMillis: 3000, query_timeout: 8000 });
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.end).toHaveBeenCalledTimes(1);
    const statements = client.query.mock.calls.map(([sql]) => sql);
    expect(statements).toHaveLength(9);
    expect(statements.every(sql => typeof sql === "string")).toBe(true);
    expect(statements[0]).toBe("BEGIN READ ONLY");
    expect(statements[1]).toBe("SET LOCAL lock_timeout = '2s'");
    expect(statements[2]).toMatch(/^SET LOCAL statement_timeout = '\d+ms'$/);
    expect(statements[3]).toContain("skater_gap_alarm_v1");
    expect(statements[4]).toMatch(/^SET LOCAL statement_timeout = '\d+ms'$/);
    expect(statements[5]).toContain("skater_totals_alarm_v1");
    expect(statements[6]).toMatch(/^SET LOCAL statement_timeout = '\d+ms'$/);
    expect(statements[7]).toContain("daily_source_coverage_v1");
    expect(statements[8]).toBe("ROLLBACK");
  });
  it("fails closed on addresses outside the established explicit host/port/database format", () => {
    for (const address of [
      "https://fixture:secret@fixture.example:5432/db",
      "postgresql://fixture:secret@fixture.example/db",
      "postgresql://fixture@fixture.example:5432/db",
      "postgresql://fixture:@fixture.example:5432/db",
      "postgresql://:secret@fixture.example:5432/db",
      "postgresql://fixture:secret@[::1]:5432/db",
      "postgresql://fixture:secret@fixture.example:0/db",
      "postgresql://fixture:secret@fixture.example:65536/db",
      "postgresql://fixture:secret@fixture.example:5432/",
      "postgresql://fixture:secret@fixture.example:6543/db#raw-fragment",
      "postgresql://fixture:secret@/db",
      "postgresql://fixture:secret@%2Ftmp:6543/db",
    ]) expect(() => buildSkaterAlarmClientConfig(address)).toThrow();
  });
  it("uses explicit unavailable messages", () => {
    expect(unavailableSkaterAlarms().gaps).toContain("couldn't be checked");
    expect(unavailableSkaterAlarms().totals).toContain("couldn't be checked");
  });
});
