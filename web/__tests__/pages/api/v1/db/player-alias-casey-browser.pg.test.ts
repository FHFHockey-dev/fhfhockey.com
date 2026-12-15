// @vitest-environment node
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Route } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fetchNewsFeedItems } from "lib/newsFeed";
import { runAliasDecisionJob } from "lib/sources/aliasReview/worker";
import { caseyOriginals, CASEY_ID, fixtureAliasOriginal, fixtureIdentityPlayers } from "lib/sources/fixtures/groupedAliasIdentityFixture";
import handler from "pages/api/v1/db/player-name-aliases";
import { aliasFixtureAdapter, connectAliasFixture } from "../../../../fixtures/playerAliasGrouped/postgres";
import { seedAliasNewsReader } from "../../../../fixtures/playerAliasGrouped/seedAliasNewsReader";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const auth = vi.hoisted(() => ({ token: "casey-fixture-admin", db: null as unknown }));
vi.mock("lib/supabase/server", () => ({ get default() { return auth.db; } }));
vi.mock("lib/supabase", () => ({ createClientWithToken: (token: string) => ({
  auth: { getUser: async () => ({ data: { user: token === auth.token ? { id: auth.token } : null } }) },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: "admin" } }) }) }) }),
}) }));

const base = process.env.FHFH_A2_BROWSER_BASE_URL;
const syntheticAuthOrigin = "https://alias-fixture.invalid";

describe.skipIf(!process.env.FHFH_ALIAS_PG_FIXTURE || !base)("A2 in Chromium, the full synthetic Casey decision", () => {
  let pool: ReturnType<typeof connectAliasFixture>;
  let db: ReturnType<typeof aliasFixtureAdapter>;
  beforeAll(async () => {
    pool = connectAliasFixture();
    db = aliasFixtureAdapter(pool);
    auth.db = db;
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubGlobal("fetch", vi.fn(async () => { throw Error("External requests are disabled in the A2 fixture."); }));
    await pool.query(`alter table public.fhfh_player_identities add column if not exists canonical_name text,
      add column if not exists last_name text, add column if not exists canonical_position text;`);
  });
  afterAll(async () => { await pool?.end(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  async function seed(body: string, literal: string, ordinal: number, news: boolean) {
    const { row, capture } = fixtureAliasOriginal(body, literal, ordinal);
    const source = `synthetic-casey-source-${ordinal}`;
    await pool.query(`insert into line_source_snapshots(capture_key,source,tweet_id,tweet_url,source_url,source_handle,
      primary_text_source,raw_text,enriched_text,nhl_filter_status,tweet_posted_at,observed_at,updated_at,metadata,raw_payload)
      values($1,$2,$3,$4,$4,$5,$6,$7,$7,$8,$9,$10,$11,'{}','{}')`,
      [capture.capture_key,source,capture.tweet_id,capture.tweet_url,capture.source_handle,capture.primary_text_source,
        body,capture.nhl_filter_status,capture.tweet_posted_at,capture.observed_at,capture.updated_at]);
    await pool.query(`insert into lineup_unresolved_player_names(id,dedupe_key,raw_name,normalized_name,source,source_url,tweet_id,
      context_text,metadata,created_at,updated_at) values($1::uuid,$1::uuid::text,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
      [row.id,row.raw_name,row.normalized_name,source,row.source_url,row.tweet_id,body,
        JSON.stringify({ ...row.metadata, sourcePublishedAt: capture.tweet_posted_at }),row.updated_at]);
    const card = news ? await seedAliasNewsReader(pool, { key: source, captureKey: capture.capture_key, originalId: capture.tweet_id,
      author: capture.source_handle, publishedAt: capture.tweet_posted_at!, body, literal, start: body.indexOf(literal) }) : null;
    return { row, capture, card, source };
  }

  it("records one decision, verifies both normal News readbacks and leaves the conflicting source open", async () => {
    const origin = new URL(base!);
    if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || !origin.port || origin.pathname !== "/") {
      throw Error("Use an exact loopback Next origin for the local Chromium harness.");
    }
    await pool.query(`insert into teams(id,abbreviation,name) values(6,'BOS','Boston Bruins'),(8,'MTL','Montréal Canadiens'),(1,'NJD','New Jersey Devils');
      insert into seasons values(20262027);`);
    for (const p of fixtureIdentityPlayers) {
      await pool.query(`insert into players(id,"fullName","lastName",position,team_id) values($1,$2,$3,$4,$5)`, [p.id,p.fullName,p.lastName,p.position,p.club]);
      await pool.query(`insert into rosters("playerId","teamId","seasonId",created_at,ended_at,is_current) values($1,$2,20262027,'2026-10-01',null,true)`, [p.id,p.club]);
    }
    const eligible = [];
    for (const [index, original] of caseyOriginals.entries()) eligible.push(await seed(original.body, original.literal, 501 + index, true));
    const held = await seed("Montréal's Mittelstadt may return tomorrow.", "Mittelstadt", 503, false);
    const before = await fetchNewsFeedItems({ supabase: db, status: "published" });
    expect(before).toHaveLength(2);
    expect(before.every(item => !item.players.some(player => player.player_id === CASEY_ID))).toBe(true);

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(8_000);
      const demoUser = { id: "00000000-0000-4000-8000-00000000e2a2", aud: "authenticated", role: "authenticated", email: "casey-review@example.invalid", app_metadata: {}, user_metadata: {} };
      const session = { access_token: auth.token, refresh_token: "fictional-casey-refresh", token_type: "bearer", expires_in: 86400,
        expires_at: Math.floor(Date.now() / 1000) + 86400, user: demoUser };
      await page.addInitScript(value => localStorage.setItem("sb-alias-fixture-auth-token", value), JSON.stringify(session));
      const responses = [] as Array<{ action: string; status: number; body: any }>;
      await page.context().route("**/*", route => {
        const url = new URL(route.request().url());
        return url.origin === origin.origin && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
      });
      await page.route(`${syntheticAuthOrigin}/**`, route => {
        const url = new URL(route.request().url());
        if (route.request().method() !== "GET") return route.abort();
        const row = (value: object) => route.fulfill({ json: /vnd\.pgrst\.object/.test(route.request().headers().accept ?? "") ? value : [value] });
        if (url.pathname === "/rest/v1/users") return row({ role: "admin" });
        if (url.pathname === "/rest/v1/user_profiles") return row({ user_id: demoUser.id, display_name: "Fixture reviewer" });
        if (url.pathname === "/rest/v1/user_settings") return row({ user_id: demoUser.id });
        if (url.pathname === "/auth/v1/user") return route.fulfill({ json: demoUser });
        return route.abort();
      });
      await page.route(`${origin.origin}/api/v1/db/player-name-aliases*`, async (route: Route) => {
        const request = route.request();
        const url = new URL(request.url());
        const payload = request.method() === "POST" ? request.postDataJSON() : undefined;
        const req: any = { method: request.method(), headers: request.headers(), query: Object.fromEntries(url.searchParams), body: payload };
        let status = 200;
        let body: any;
        const headers: Record<string, string> = {};
        const res: any = { setHeader(name: string, value: string) { headers[name] = value; }, status(code: number) { status = code; return this; }, json(value: unknown) { body = value; } };
        await handler(req, res);
        responses.push({ action: payload?.action ?? url.searchParams.get("view") ?? "legacy", status, body });
        await route.fulfill({ status, headers, json: body });
      });

      await page.goto(`${origin.origin}/db/player-aliases`);
      const queue = page.getByRole("complementary", { name: "Open queue" });
      await queue.getByText("3 open mentions", { exact: true }).waitFor();
      await expect.poll(() => responses.find(response => response.action === "players"), { timeout: 5_000 })
        .toMatchObject({ status: 200, body: { players: expect.arrayContaining([expect.objectContaining({ id: CASEY_ID })]) } });
      await page.getByLabel("Match player").selectOption(String(CASEY_ID));
      await page.getByRole("button", { name: "Apply to eligible pending mentions", exact: true }).click();
      const preview = page.getByRole("region", { name: "Frozen decision preview" });
      await preview.getByText(/3 mentions evaluated · 2 eligible · 1 held/).waitFor();
      const frozen = responses.find(response => response.action === "preview")!.body.preview;
      expect(frozen.counts).toEqual({ eligible: 2, held: 1, unchanged: 0, unavailable: 0 });
      const targets = frozen.targets.filter((target: any) => target.classification === "eligible");
      expect(targets.map((target: any) => [target.original.hash,target.original.start,target.original.end]).sort())
        .toEqual(caseyOriginals.map(original => [original.hash,original.start,original.end]).sort());
      expect(frozen.targets.find((target: any) => target.queueId === held.row.id)?.classification).toBe("held");
      await preview.getByRole("button", { name: "Apply to 2 eligible pending mentions" }).click();
      const decisionPanel = page.getByRole("region", { name: "Decision readback" });
      await decisionPanel.getByRole("heading", { name: "Decision recorded" }).waitFor();
      const confirmation = responses.find(response => response.action === "confirm")!;
      expect(confirmation.status).toBe(200);
      const decisionId: string = confirmation.body.decisionId;
      expect(new URL(page.url()).searchParams.get("decisionId")).toBe(decisionId);

      const runs = [];
      for (let i = 0; i < 4; i++) {
        const run = await runAliasDecisionJob(db);
        if (!run.claimed) break;
        runs.push(run);
        await pool.query("update tweet_pipeline_jobs set next_attempt_at=now() where status='pending'");
      }
      expect(runs.reduce((total, run) => total + (run.verifiedClears ?? 0), 0), JSON.stringify(runs)).toBe(2);
      await decisionPanel.getByRole("button", { name: "Refresh decision and queue" }).click();
      await queue.getByText("1 open mention", { exact: true }).waitFor();
      await decisionPanel.getByText("Verified clear", { exact: true }).first().waitFor();
      const readback = responses.filter(response => response.action === "decision").at(-1)!.body;
      expect(readback.decision.id).toBe(decisionId);
      expect(readback.targets.map((target: any) => target.state)).toEqual(["verified", "verified"]);
      const terminal = readback.events.filter((event: any) => event.kind === "verified");
      expect(terminal).toHaveLength(2);
      expect(new Set(terminal.map((event: any) => event.data.correctionId)).size).toBe(2);
      await queue.getByRole("button", { name: new RegExp(held.row.id) }).click();
      await page.getByRole("article", { name: "Selected mention evidence" }).getByText(held.row.id).waitFor();
      expect(await queue.getByRole("button", { name: new RegExp(eligible[0].row.id) }).count()).toBe(0);
      expect(await queue.getByRole("button", { name: new RegExp(eligible[1].row.id) }).count()).toBe(0);

      const after = await fetchNewsFeedItems({ supabase: db, status: "published" });
      expect(after).toHaveLength(2);
      for (const card of after) {
        const prior = before.find(item => item.id === card.id)!;
        expect(card.blurb).toBe(prior.blurb);
        expect(card.source_url).toBe(prior.source_url);
        expect(card.published_at).toBe(prior.published_at);
        expect(card.players.map(player => player.player_id).sort()).toEqual([CASEY_ID, 8477956, 8480280].sort());
        expect(card.alias_correction_ids).toHaveLength(1);
        const witness = terminal.find((event: any) => event.data.correctionId === card.alias_correction_ids?.[0]);
        expect(witness.data.readers).toEqual(expect.arrayContaining([expect.objectContaining({ surface: "news", state: "verified", changes: 1 })]));
        expect(JSON.stringify(witness.data.readers)).toContain("possible_return");
      }
      expect((await pool.query("select count(*)::int n from player_alias_review_decisions")).rows[0].n).toBe(1);
      expect((await pool.query("select count(*)::int n from lineup_player_name_aliases")).rows[0].n).toBe(0);
      expect(fetch).not.toHaveBeenCalled();

      const evidenceDirectory = process.env.FHFH_A2_BROWSER_EVIDENCE_DIR;
      if (evidenceDirectory) {
        await mkdir(evidenceDirectory, { recursive: true });
        await page.screenshot({ path: join(evidenceDirectory, "casey-real-path.png"), fullPage: true });
        await writeFile(join(evidenceDirectory, "casey-real-path.json"), JSON.stringify({ synthetic: true, decisionId,
          originals: targets.map((target: any) => ({ queueId: target.queueId, captureKey: target.original.captureKey,
            originalStatusId: target.original.originalId, carrierStatusId: target.original.carrierId, creditedAuthor: target.original.author,
            creditedRole: target.original.role, publishedAtUtc: new Date(target.original.publishedAt).toISOString(),
            receivedAtUtc: new Date(target.original.receivedAt).toISOString(), revision: target.original.revision,
            sha256: target.original.hash, utf16Span: [target.original.start,target.original.end] })),
          readerReceipts: terminal.map((event: any) => ({ queueId: event.queue_id, correctionId: event.data.correctionId,
            readers: event.data.readers.map((reader: any) => ({ surface: reader.surface, state: reader.state, revision: reader.revision, changes: reader.changes })) })),
          held: frozen.targets.filter((target: any) => target.classification === "held").map((target: any) => ({ queueId: target.queueId, reason: target.reason })),
          verifiedClears: 2, reusableAliasWrites: 0, externalRequests: 0 }, null, 2) + "\n");
      }
    } finally { await browser.close(); }
  }, 45_000);
});
