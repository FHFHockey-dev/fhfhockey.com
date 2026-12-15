// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { groupedAliasApi } from "lib/sources/aliasReview/api";
import { aliasFixtureAdapter, connectAliasFixture } from "../../../../fixtures/playerAliasGrouped/postgres";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const admin = (id: string) => ({ kind: "admin" as const, id });
const A = "00000000-0000-4000-8000-000000000811";
const B = "00000000-0000-4000-8000-000000000812";
const C = "00000000-0000-4000-8000-000000000813";
const D = "00000000-0000-4000-8000-000000000814";
const day = "2026-12-04";
const at = (time: string) => `${day}T${time}Z`;

describe.skipIf(!process.env.FHFH_ALIAS_PG_FIXTURE)("A8 alias progress in disposable PostgreSQL", () => {
  let pool: ReturnType<typeof connectAliasFixture>;
  let db: ReturnType<typeof aliasFixtureAdapter>;
  beforeAll(() => {
    pool = connectAliasFixture();
    db = aliasFixtureAdapter(pool);
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
  });
  afterAll(async () => { await pool?.end(); vi.unstubAllEnvs(); });
  beforeEach(async () => {
    await pool.query(`truncate player_alias_review_queue_history,player_alias_review_events,player_alias_review_targets,
      player_alias_review_decisions,player_alias_review_previews restart identity cascade`);
    await pool.query("update player_alias_review_baseline set started_at='2000-01-01T00:00:00Z'");
  });

  async function progress(actor: string, time: string) {
    const response = await db.rpc("alias_review_progress", { p_actor: actor, p_at: time });
    expect(response.error).toBeNull();
    const result = response.data;
    return { ...result, windowStart: new Date(result.windowStart).toISOString(), windowEnd: new Date(result.windowEnd).toISOString() };
  }

  async function history(queueId: string, disposition: "open" | "verified" | "ignored" | "legacy_resolved", kind: string, time: string, name = "sample") {
    const open = disposition === "open";
    const row = { id: queueId, raw_name: name, normalized_name: name, updated_at: time, created_at: time, status: open ? "pending" : "resolved" };
    await pool.query(`insert into player_alias_review_queue_history(queue_id,spelling,published_at,open,disposition,kind,at,row_data)
      values($1,$2,$3,$4,$5,$6,$3,$7)`, [queueId, name, time, open, disposition, kind, JSON.stringify(row)]);
  }

  async function makeDecision(actor: { kind: "admin" | "link" | "system"; id: string }, mode: string, time: string) {
    const preview = randomUUID();
    const id = randomUUID();
    await pool.query("insert into player_alias_review_previews(id,actor,request,manifest) values($1,$2,'{}','{}')", [preview, JSON.stringify(actor)]);
    await pool.query(`insert into player_alias_review_decisions(id,preview_id,actor,scope,mode,idempotency_key,created_at)
      values($1,$2,$3,'pending',$4,$5,$6)`, [id, preview, JSON.stringify(actor), mode, randomUUID(), time]);
    await ledger(id, "recorded", null, time);
    return id;
  }

  async function ledger(decision: string, kind: string, queueId: string | null, time: string) {
    const key = [decision, kind, queueId ?? "decision"].join(":");
    return pool.query(`insert into player_alias_review_events(effect_key,decision_id,queue_id,kind,at)
      values($1,$2,$3,$4,$5) on conflict(effect_key) do nothing returning effect_key`, [key, decision, queueId, kind, time]);
  }

  it("credits the first signed-in clearer after a link or system closes and reopens the same mention", async () => {
    for (const id of [A, B]) await history(id, "open", "arrival", at("11:59:00"));
    for (const [id, kind] of [[A, "link"], [B, "system"]] as const) {
      const automatic = await makeDecision({ kind, id: "intake" }, "mention", at("12:01:00"));
      await ledger(automatic, "verified", id, at("12:01:00"));
      await history(id, "verified", "verified", at("12:01:00"));
      await history(id, "open", "reopened", at("12:02:00"));
      for (const [minute, reviewer] of [["03", "tj"], ["05", "other"]]) {
        const stamp = at("12:" + minute + ":00");
        const decision = await makeDecision(admin(reviewer!), "mention", stamp);
        await ledger(decision, "verified", id, stamp);
        await history(id, "verified", "verified", stamp);
        if (reviewer === "tj") await history(id, "open", "reopened", at("12:04:00"));
      }
    }
    expect(await progress("tj", at("12:06:00"))).toMatchObject({ decisions: 2, mentions: 2, opening: 2, closed: 2 });
    expect(await progress("other", at("12:06:00"))).toMatchObject({ decisions: 2, mentions: 0, opening: 2, closed: 2 });
    expect(await progress("intake", at("12:06:00"))).toMatchObject({ decisions: 0, mentions: 0 });
  });

  async function readApi(view: string, adapter = db) {
    let status = 200;
    let body: any;
    const request = { method: "GET", supabase: adapter, query: { view } };
    const response: any = { setHeader() {}, status(code: number) { status = code; return this; }, json(value: unknown) { body = value; } };
    await groupedAliasApi(request, response, admin("tj"));
    return { status, body };
  }

  it("matches each Dec. 3–4 oracle row, with one lifetime decision and stable receipts through reopen", async () => {
    await history(A, "open", "arrival", "2026-12-03T11:55:00Z");
    await history(B, "open", "arrival", "2026-12-03T11:56:00Z");
    const decision = await makeDecision(admin("tj"), "apply", at("11:58:00"));
    const expectedBefore = { opening: 2, closed: 0, cleared: 0, ignored: 0, liveMentions: 2, liveGroups: 1, arrivals: 0, reopens: 0, decisions: 0, mentions: 0 };
    expect(await progress("tj", at("11:58:00"))).toMatchObject({ ...expectedBefore, available: true, windowStart: "2026-12-03T12:00:00.000Z" });

    const first = await ledger(decision, "verified", A, at("11:59:00"));
    await history(A, "verified", "verified", at("11:59:00"));
    const expectedPriorClose = { ...expectedBefore, closed: 1, cleared: 1, liveMentions: 1, decisions: 1, mentions: 1 };
    expect(await progress("tj", at("11:59:00"))).toMatchObject(expectedPriorClose);
    const opening = { ...expectedBefore, opening: 1, liveMentions: 1, windowStart: "2026-12-04T12:00:00.000Z", windowEnd: "2026-12-05T12:00:00.000Z" };
    expect(await progress("tj", at("12:00:00"))).toMatchObject(opening);

    const second = await ledger(decision, "verified", B, at("12:02:00"));
    await history(B, "verified", "verified", at("12:02:00"));
    const closed = { ...opening, closed: 1, cleared: 1, liveMentions: 0, liveGroups: 0, mentions: 1 };
    expect(await progress("tj", at("12:02:00"))).toMatchObject(closed);
    expect((await ledger(decision, "verified", B, at("12:03:00"))).rowCount).toBe(0);
    expect(await progress("tj", at("12:03:00"))).toMatchObject(closed);

    await history(B, "open", "reopened", at("12:05:00"));
    expect(await progress("tj", at("12:05:00"))).toMatchObject({ ...opening, reopens: 1, mentions: 1 });
    expect(await progress("worker", at("12:05:00"))).toMatchObject({ ...opening, reopens: 1 });
    expect(await progress("tj", at("11:59:59.999999"))).toMatchObject(expectedPriorClose);
    const result = await pool.query("select effect_key from player_alias_review_events where decision_id=$1 and kind='verified' order by at", [decision]);
    expect(result.rows).toEqual([first.rows[0], second.rows[0]]);

    const [deviceOne, deviceTwo] = await Promise.all([progress("tj", at("12:05:00")), progress("tj", at("12:05:00"))]);
    expect(deviceOne).toEqual(deviceTwo);
  });

  it("assigns exact-cutoff arrivals to the new window and leaves a zero opening denominator fixed", async () => {
    await history(A, "open", "arrival", at("12:00:00"));
    expect(await progress("tj", at("11:59:59.999999"))).toMatchObject({ opening: 0, closed: 0, liveMentions: 0, arrivals: 0 });
    expect(await progress("tj", at("12:00:00"))).toMatchObject({ opening: 0, closed: 0, liveMentions: 1, liveGroups: 1, arrivals: 1 });
    const decision = await makeDecision(admin("tj"), "mention", at("12:00:00"));
    await ledger(decision, "verified", A, at("12:01:00"));
    await history(A, "verified", "verified", at("12:01:00"));
    expect(await progress("tj", at("12:01:00"))).toMatchObject({ opening: 0, closed: 0, cleared: 0, liveMentions: 0, decisions: 1, mentions: 1, arrivals: 1 });
  });

  it("counts another reviewer, ignores and standalone saves while link and system effects earn no personal credit", async () => {
    for (const id of [A, B, C, D]) await history(id, "open", "arrival", at("11:50:00"));
    const ignored = await makeDecision(admin("other"), "ignore", at("12:01:00"));
    await ledger(ignored, "ignored", A, at("12:01:00"));
    await history(A, "ignored", "ignored", at("12:01:00"));
    const noted = await makeDecision({ kind: "link", id: "tj" }, "mention", at("12:02:00"));
    await ledger(noted, "verified", B, at("12:02:00"));
    await history(B, "verified", "verified", at("12:02:00"));
    const system = await makeDecision({ kind: "system", id: "worker" }, "apply", at("12:03:00"));
    await ledger(system, "verified", C, at("12:03:00"));
    await history(C, "verified", "verified", at("12:03:00"));
    const alias = await makeDecision(admin("tj"), "save", at("12:04:00"));
    await ledger(alias, "rule_saved_alone", null, at("12:04:00"));
    const shared = { opening: 4, closed: 3, cleared: 2, ignored: 1, liveMentions: 1, liveGroups: 1 };
    expect(await progress("tj", at("12:04:00"))).toMatchObject({ ...shared, decisions: 1, mentions: 0 });
    expect(await progress("other", at("12:04:00"))).toMatchObject({ ...shared, decisions: 1, mentions: 0 });
    expect(await progress("worker", at("12:04:00"))).toMatchObject({ ...shared, decisions: 0, mentions: 0 });
    const apply = await makeDecision(admin("other"), "save_apply", at("12:05:00"));
    await ledger(apply, "rule_saved", null, at("12:05:00"));
    expect(await progress("other", at("12:05:00"))).toMatchObject({ ...shared, decisions: 1, mentions: 0 });
    await ledger(apply, "verified", D, at("12:06:00"));
    await history(D, "verified", "verified", at("12:06:00"));
    expect(await progress("other", at("12:06:00"))).toMatchObject({ opening: 4, closed: 4, cleared: 3, ignored: 1, liveMentions: 0, decisions: 2, mentions: 1 });
    expect(await progress("tj", at("12:06:00"))).toMatchObject({ opening: 4, closed: 4, liveMentions: 0, decisions: 1, mentions: 0 });
  });

  it.each([
    ["spring", "2026-03-07T12:00:00.000Z", "2026-03-08T11:00:00.000Z", 23],
    ["fall", "2026-10-31T11:00:00.000Z", "2026-11-01T12:00:00.000Z", 25],
  ])("uses consecutive Eastern 07:00 cutoffs across %s DST", async (_season, start, end, hours) => {
    const before = await progress("tj", new Date(Date.parse(end) - 1).toISOString());
    expect(before).toMatchObject({ windowStart: start, windowEnd: end, available: true });
    expect((Date.parse(before.windowEnd) - Date.parse(before.windowStart)) / 3_600_000).toBe(hours);
    const after = await progress("tj", end);
    expect(after.windowStart).toBe(end);
  });

  it("keeps the group query usable when the opening cohort or progress response is unavailable", async () => {
    await history(A, "open", "arrival", at("12:00:00"));
    await pool.query("update player_alias_review_baseline set started_at='9999-12-01T00:00:00Z'");
    expect(await progress("tj", at("12:01:00"))).toMatchObject({ available: false, liveMentions: 1 });
    expect(await readApi("progress")).toMatchObject({ status: 200, body: { success: true, progress: { available: false } } });
    const unavailable = { ...db, rpc: async (name: string, args: Record<string, unknown>) => name === "alias_review_progress"
      ? { data: null, error: { message: "fixture progress read failed" } } : db.rpc(name, args) };
    expect(await readApi("progress", unavailable)).toMatchObject({ status: 503, body: { success: false } });
    expect(await readApi("groups", unavailable)).toMatchObject({ status: 200, body: { success: true, total: 1, items: [{ spelling: "sample", mentions: 1 }] } });
  });
});
