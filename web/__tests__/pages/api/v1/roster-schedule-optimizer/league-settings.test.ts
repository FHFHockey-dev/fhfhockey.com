import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  userId: "user-a" as string | null, rows: [] as any[], error: null as null | { code: string }, inserts: 0, updates: 0,
  accessChecked: vi.fn(),
}));
vi.mock("lib/api/requireApiUser", () => ({
  requireApiUser: async (_req: unknown, _res: unknown, options: { onUnauthorized: (message: string) => void }) => {
    if (!state.userId) { options.onUnauthorized("Authentication required."); return null; }
    return { id: state.userId };
  },
}));
// League settings are for every signed-in user: the paid capability loader must never be reached.
vi.mock("lib/in-season/server", () => ({ loadInSeasonAccess: state.accessChecked, requireInSeasonCapability: state.accessChecked }));
vi.mock("lib/supabase/server", () => ({ default: {
  from: (table: string) => {
    expect(table).toBe("rso_league_settings");
    const filters: Record<string, unknown> = {};
    let action: "select" | "insert" | "update" = "select", values: any, head = false;
    const matches = (row: any) => Object.entries(filters).every(([key, value]) => row[key] === value);
    const run = () => {
      if (state.error) return { data: null, error: state.error };
      if (action === "insert") {
        state.inserts += 1;
        const unique = ["user_id", "provider", "season_id", "league_id", "team_id"];
        if (state.rows.some(row => unique.every(part => row[part] === values[part]))) return { data: null, error: { code: "23505" } };
        const row = { ...values, updated_at: "2026-12-07T03:00:00Z" };
        state.rows.push(row);
        return { data: row, error: null };
      }
      const row = state.rows.find(matches);
      if (action === "update" && row) { state.updates += 1; Object.assign(row, values, { updated_at: "2026-12-07T04:00:00Z" }); }
      return { data: row ?? null, error: null };
    };
    const query: any = {
      select(_columns: string, options?: { head?: boolean }) { head = options?.head === true; return query; },
      eq(key: string, value: unknown) { filters[key] = value; return query; },
      insert(input: any) { action = "insert"; values = input; return query; },
      update(input: any) { action = "update"; values = input; return query; },
      async maybeSingle() { return run(); },
      async single() { return run(); },
      then(resolve: (value: unknown) => void) {
        // The row-count read (select head) awaits the query itself.
        if (!head) throw new Error("Unexpected await");
        resolve(state.error ? { count: null, error: state.error } : { count: state.rows.filter(matches).length, error: null });
      },
    };
    return query;
  },
} }));

import handler, { LEAGUE_SETTINGS_ROW_LIMIT } from "../../../../../pages/api/v1/roster-schedule-optimizer/league-settings";

const team = { provider: "yahoo", seasonId: 20262027, leagueId: "league-1", teamId: "team-1" };
const settings = { version: 1, confirmedRuleNotes: ["rso-input:add-timing:same_day"], timeZone: "America/New_York", goalieCounts: "starts",
  setup: { goalieCoverage: "cover", goalieWindow: "late", goalieSplit: "mon_wed" } };
const row = (overrides: Record<string, unknown> = {}) => ({ user_id: "user-a", provider: "yahoo", season_id: 20262027, league_id: "league-1", team_id: "team-1",
  lock_version: 2, settings, updated_at: "2026-12-06T12:00:00Z", ...overrides });

async function call(method: string, input: { query?: Record<string, unknown>; body?: unknown } = {}) {
  const res: any = { statusCode: 200, headers: {} as Record<string, string>, body: undefined as any,
    setHeader(name: string, value: string) { this.headers[name] = value; },
    status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; return this; } };
  await handler({ method, query: input.query ?? {}, body: input.body, headers: {} } as any, res);
  return res;
}
const getQuery = (extra: Record<string, unknown> = {}) => ({ ...team, seasonId: String(team.seasonId), ...extra });

describe("RSO league settings route", () => {
  beforeEach(() => { state.userId = "user-a"; state.rows = []; state.error = null; state.inserts = 0; state.updates = 0; state.accessChecked.mockReset(); });

  it("requires a signed-in user and never checks the paid account-save capability", async () => {
    state.userId = null;
    const denied = await call("GET", { query: getQuery() });
    expect(denied.statusCode).toBe(401);
    expect(denied.body.error.code).toBe("authentication_required");
    state.userId = "user-a";
    const allowed = await call("PUT", { body: { team, settings, expectedVersion: null } });
    expect(allowed.statusCode).toBe(200);
    expect(state.accessChecked).not.toHaveBeenCalled();
    expect(allowed.headers["Cache-Control"]).toBe("private, no-store");
    expect((await call("DELETE")).statusCode).toBe(405);
  });

  it("reads the signed-in user's record for the team, or null when none is saved", async () => {
    state.rows = [row(), row({ user_id: "user-b", settings: { version: 1, confirmedRuleNotes: ["someone else's"] } })];
    const found = await call("GET", { query: getQuery() });
    expect(found.body).toEqual({ data: { settings, version: 2, updatedAt: "2026-12-06T12:00:00Z" } });
    expect((await call("GET", { query: getQuery({ teamId: "team-2" }) })).body).toEqual({ data: null });
  });

  it("takes the user only from the verified session, never from the query or body", async () => {
    state.rows = [row({ user_id: "user-b" })];
    expect((await call("GET", { query: getQuery({ user_id: "user-b", userId: "user-b" }) })).body).toEqual({ data: null });
    const smuggled = await call("PUT", { body: { team, settings, expectedVersion: null, user_id: "user-b" } });
    expect(smuggled.statusCode).toBe(400);
    expect((await call("PUT", { body: { team: { ...team, userId: "user-b" }, settings, expectedVersion: null } })).statusCode).toBe(400);
    const own = await call("PUT", { body: { team, settings: { ...settings, user_id: "user-b" }, expectedVersion: null } });
    expect(own.statusCode).toBe(200);
    expect(state.rows.map(saved => saved.user_id)).toEqual(["user-b", "user-a"]);
    expect(state.rows[1].settings).not.toHaveProperty("user_id");
  });

  it("refuses manual leagues and malformed teams", async () => {
    expect((await call("GET", { query: getQuery({ provider: "manual" }) })).statusCode).toBe(400);
    expect((await call("GET", { query: getQuery({ teamId: "manual" }) })).statusCode).toBe(400);
    expect((await call("GET", { query: getQuery({ seasonId: "20262028" }) })).statusCode).toBe(400);
    expect((await call("PUT", { body: { team: { ...team, provider: "manual" }, settings, expectedVersion: null } })).statusCode).toBe(400);
    expect(state.inserts).toBe(0);
  });

  it("stores only the supported league answers and setup, never week values", async () => {
    const posted = { ...settings, credited: 2, remaining: 3, periods: [{ id: "week" }], goaliePenalty: "huge", confirmedRuleNotes: ["ok", 7] };
    const result = await call("PUT", { body: { team, settings: posted, expectedVersion: null } });
    expect(result.statusCode).toBe(200);
    expect(state.rows[0].settings).toEqual({ version: 1, confirmedRuleNotes: ["ok"], timeZone: "America/New_York", goalieCounts: "starts", setup: settings.setup });
    expect((await call("PUT", { body: { team, settings: { version: 2 }, expectedVersion: null } })).statusCode).toBe(400);
    // The sanitiser bounds a record (20 notes of at most 2,000 characters), so the largest one still fits.
    const notes = Array.from({ length: 25 }, (_, i) => `${i}`.padEnd(2000, "x"));
    const largest = await call("PUT", { body: { team, settings: { version: 1, confirmedRuleNotes: [...notes, "y".repeat(2001)] }, expectedVersion: 1 } });
    expect(largest.statusCode).toBe(200);
    expect(largest.body.data.settings.confirmedRuleNotes).toEqual(notes.slice(-20));
  });

  it("writes with version compare-and-set, so a stale tab cannot overwrite a newer record", async () => {
    state.rows = [row()];
    const forgotten = { ...settings, timeZone: undefined };
    const saved = await call("PUT", { body: { team, settings: forgotten, expectedVersion: 2 } });
    expect(saved.body.data.version).toBe(3);
    expect(saved.body.data.settings.timeZone).toBeUndefined();
    const stale = await call("PUT", { body: { team, settings, expectedVersion: 2 } });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.error.code).toBe("version_conflict");
    expect(state.rows[0].settings.timeZone).toBeUndefined();
    // A second first-save for the same team loses to the one already there.
    expect((await call("PUT", { body: { team, settings, expectedVersion: null } })).statusCode).toBe(409);
  });

  it("caps rows per account and answers plainly before the table exists", async () => {
    state.rows = Array.from({ length: LEAGUE_SETTINGS_ROW_LIMIT }, (_, i) => row({ team_id: `team-${i + 10}` }));
    const full = await call("PUT", { body: { team, settings, expectedVersion: null } });
    expect(full.statusCode).toBe(409);
    expect(full.body.error.code).toBe("league_settings_limit");
    state.error = { code: "PGRST205" };
    expect((await call("GET", { query: getQuery() })).statusCode).toBe(503);
    expect((await call("PUT", { body: { team, settings, expectedVersion: null } })).statusCode).toBe(503);
    state.error = { code: "XX000" };
    const failed = await call("GET", { query: getQuery() });
    expect(failed.statusCode).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain("XX000");
  });
});
