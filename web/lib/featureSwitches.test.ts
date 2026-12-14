// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };

const { responder, getServiceRoleClient } = vi.hoisted(() => {
  const responder = vi.fn<(key: string) => Result | Promise<Result>>();
  const getServiceRoleClient = vi.fn(() => ({
    from: (table: string) => {
      if (table !== "feature_switches") throw new Error(`unexpected table ${table}`);
      let key = "";
      const query = {
        select: () => query,
        eq: (_column: string, value: string) => {
          key = value;
          return query;
        },
        abortSignal: () => query,
        maybeSingle: () => Promise.resolve().then(() => responder(key)),
      };
      return query;
    },
  }));
  return { responder, getServiceRoleClient };
});

vi.mock("lib/supabase/server", () => ({ getServiceRoleClient }));

async function load() {
  return import("./featureSwitches");
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetModules();
  responder.mockReset();
  getServiceRoleClient.mockClear();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  warn.mockRestore();
});

describe("getSwitch", () => {
  it("reads ON with its payload from a well-formed row", async () => {
    responder.mockReturnValue({ data: { value: { on: true, payload: { cohort: 5 } } }, error: null });
    const { getSwitch } = await load();

    await expect(getSwitch("wigo.placeholder")).resolves.toEqual({ on: true, payload: { cohort: 5 } });
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads OFF when the row is missing, logging once", async () => {
    vi.useFakeTimers();
    responder.mockReturnValue({ data: null, error: null });
    const { getSwitch, SWITCH_CACHE_TTL_MS } = await load();

    await expect(getSwitch("alias.placeholder")).resolves.toEqual({ on: false, payload: null });
    vi.advanceTimersByTime(SWITCH_CACHE_TTL_MS + 1);
    await expect(getSwitch("alias.placeholder")).resolves.toMatchObject({ on: false });

    expect(responder).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("reads OFF on a database error, a thrown client and a timeout", async () => {
    vi.useFakeTimers();
    responder.mockReturnValue({ data: null, error: { message: "permission denied" } });
    const { getSwitch, SWITCH_CACHE_TTL_MS, SWITCH_READ_TIMEOUT_MS } = await load();

    await expect(getSwitch("p6.placeholder")).resolves.toMatchObject({ on: false });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("read error"),
      "permission denied"
    );

    vi.advanceTimersByTime(SWITCH_CACHE_TTL_MS + 1);
    getServiceRoleClient.mockImplementationOnce(() => {
      throw new Error("missing env");
    });
    await expect(getSwitch("p6.placeholder")).resolves.toMatchObject({ on: false });

    vi.advanceTimersByTime(SWITCH_CACHE_TTL_MS + 1);
    responder.mockImplementation(() => new Promise<Result>(() => {}));
    const pending = getSwitch("p6.placeholder");
    await vi.advanceTimersByTimeAsync(SWITCH_READ_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({ on: false });
  });

  it.each([
    ["a string", "true"],
    ["a number", 1],
    ["null", null],
    ["an array", [true]],
    ["an object without on", { enabled: true }],
    ["a string on", { on: "true" }],
  ])("reads OFF for a malformed value (%s)", async (_label, value) => {
    responder.mockReturnValue({ data: { value }, error: null });
    const { getSwitch } = await load();

    await expect(getSwitch("wigo.placeholder")).resolves.toEqual({ on: false, payload: null });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("malformed value"), "");
  });

  it("caches within the TTL, sees a flip after it, and never serves an expired ON", async () => {
    vi.useFakeTimers();
    responder.mockReturnValue({ data: { value: { on: true } }, error: null });
    const { getSwitch, SWITCH_CACHE_TTL_MS } = await load();

    await expect(getSwitch("alias.placeholder")).resolves.toMatchObject({ on: true });
    responder.mockReturnValue({ data: { value: { on: false } }, error: null });
    vi.advanceTimersByTime(SWITCH_CACHE_TTL_MS - 1);
    await expect(getSwitch("alias.placeholder")).resolves.toMatchObject({ on: true });
    expect(responder).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2);
    await expect(getSwitch("alias.placeholder")).resolves.toMatchObject({ on: false });
    expect(responder).toHaveBeenCalledTimes(2);

    responder.mockReturnValue({ data: { value: { on: true } }, error: null });
    vi.advanceTimersByTime(SWITCH_CACHE_TTL_MS + 1);
    await expect(getSwitch("alias.placeholder")).resolves.toMatchObject({ on: true });
    responder.mockReturnValue({ data: null, error: { message: "down" } });
    vi.advanceTimersByTime(SWITCH_CACHE_TTL_MS + 1);
    await expect(getSwitch("alias.placeholder")).resolves.toMatchObject({ on: false });
  });

  it("shares one read between concurrent callers", async () => {
    responder.mockReturnValue({ data: { value: { on: true } }, error: null });
    const { getSwitch } = await load();

    const [a, b] = await Promise.all([getSwitch("wigo.placeholder"), getSwitch("wigo.placeholder")]);
    expect(a).toBe(b);
    expect(responder).toHaveBeenCalledTimes(1);
  });
});

describe("feature_switches migration", () => {
  const sql = readFileSync(
    resolve(process.cwd(), "../supabase/migrations/20261213120000_feature_switches.sql"),
    "utf8"
  );

  it("is service-role read-only with RLS on, no policies, roles or seed rows", () => {
    expect(sql).toContain("alter table public.feature_switches enable row level security");
    expect(sql).toContain(
      "revoke all on public.feature_switches from public, anon, authenticated, service_role"
    );
    expect(sql).toContain("grant select on public.feature_switches to service_role");
    expect(sql).not.toMatch(/create policy|create role|\binsert into\b|grant (insert|update|delete)/i);
    expect(sql).toMatch(/jsonb_typeof\(value -> 'on'\) = 'boolean'/);
  });
});
