// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageChannel } from "node:worker_threads";
const yahooAuth = vi.hoisted(() => ({ session: vi.fn(), onAuth: vi.fn() }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: yahooAuth.session, onAuthStateChange: yahooAuth.onAuth } } }));
import { createRosterPlanningSession, requestRosterPlanning } from "../../hooks/rosterPlanningExecution";
import { executeRosterPlanning } from "./executionAdapter";
import { currentBridgeIsAuthorized, currentPlanningTime, PLANNING_READ_TIMEOUT_MS, planningMonotonicNow, withCurrentPlanningRead } from "./currentPlanningRead";
import * as policyModule from "../player-forecasts/rsoUsePolicy";
import * as candidates from "./candidatePlanMetrics";
import { defaultWorkspace } from "./workspace";
import { currentRsoUsePolicy, restrictRsoForecast } from "../player-forecasts/rsoUsePolicy";
import { expandBridgeForecasts, packPlanningSnapshots, PLANNING_RESPONSE_BYTE_BUDGET, PLANNING_STREAM_BYTE_LIMIT, unpackPlanningSnapshots } from "../rosterScheduleData/bridgeForecastWire";
import type { GameForecast, PlanningData, PlanningSnapshot } from "./planningTypes";

const now = "2026-10-22T12:00:00.000Z";
function fixture() {
  const workspace = defaultWorkspace(), revision = "forge-daily-bridge-v1:synthetic-run";
  const player = { id: "7", nhlId: 77, nhlTeamId: 1, rosterRevision: "roster-a", name: "Synthetic player",
    teamAbbreviation: "MIN", eligiblePositions: ["C"], playerClass: "skater" as const, eligibilityVerified: true,
    availability: "rostered" as const, ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] };
  const game = { id: "30", date: "2026-10-23", startsAt: "2026-10-23T20:00:00Z", teamAbbreviation: "MIN",
    opponent: "TOR", home: true, status: "scheduled" as const, scheduleRevision: "schedule-a" };
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Synthetic approved bridge fixture"],
    runs: [[revision, revision, "forge-daily-bridge-v1:fixture", now, now]],
    rows: [["7", "30", 0, "2026-10-24T00:00:00Z", { GOALS: 2 }, null, false, null]] };
  const data: PlanningData = { players: [player], games: [game], forecasts: [], baselineSources: [], participationSources: [],
    evidence: { schedule: { source: "synthetic complete schedule", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] },
      forecasts: { source: "synthetic bridge", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] } },
    forecastManifest: { version: "planning-forecasts-v1", id: "current-read", seasonId: 20262027, asOf: now,
      scheduleRevision: "schedule-a", rosterRevision: "roster-a", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: 1, forecastedOpportunities: 1, exclusionCounts: {},
      rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } };
  const forecasts = expandBridgeForecasts(wire, data);
  const snapshot: PlanningSnapshot = { id: "private-saved-work", context: { provider: "manual", seasonId: 20262027,
    leagueId: "private-league", teamId: "private-team", startDate: game.date, endDate: game.date, timeZone: "UTC", asOf: now },
    players: [player], games: [game], forecasts, roster: [{ playerId: "7", position: "active" }],
    rules: { ...workspace.rules, lineupMode: "daily", rosterSlots: { C: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "p", start: now, end: "2026-10-25T00:00:00Z", remaining: 2, source: "manager" }],
      scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } },
    realized: { GOALS: 5 }, opponent: { roster: [], realized: { GOALS: 3 }, remaining: { GOALS: 1 } },
    lockedAssignments: [{ date: game.date, playerId: "7", slotId: "C#1", source: "manager" }],
    evidence: data.evidence, forecastManifest: data.forecastManifest };
  const body = { success: true, data, bridgeForecasts: wire };
  return { snapshot: structuredClone(snapshot), body, intent: workspace.intent };
}
function respond(body: unknown, readOverride?: unknown) {
  return { ok: true, json: async () => ({ ...structuredClone(body as object), read: readOverride === undefined ? {
    nonce: (vi.mocked(fetch).mock.lastCall?.[1]?.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now,
  } : readOverride }) } as Response;
}
beforeEach(() => { vi.useFakeTimers({now:new Date(now)}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// RSO cancellation contract v2 (TJ wording, Chef #251, 2026-12-20). Test-only. Expected to FAIL at 06c04dee6.
// "Capture an immutable input snapshot on entry, including nested mutable data. Bind the run to the workspace/input
//  revision; if the caller changes that revision before publication, cancel or discard the outdated result. Test both
//  in-place mutation isolation and superseded-run rejection, including the late fallback window. No stale result may
//  overwrite a newer selection."
// Revision today = input snapshot identity (requestRosterPlanning keys executions by snapshot object). A fix may add an explicit revision.
// I1  In-place edits to caller input (nested arrays/objects) after entry never change what the run delivers: the
//     delivery equals the entry-state answer (7 points, C eligibility, C#1 assignment, 7 under GOALS weight 1).
// I2  Edits to caller input after delivery never change the delivered object (no shared mutable references).
// R1  A superseded run whose last user released it while still pending rejects with AbortError (late window included).
// R2  No stale overwrite: a consumer publishing through request.isCurrent() never publishes the superseded run after the
//     newer revision was requested (every offset); a raw consumer never sees it when the run was pending at the change.
const sweep = Array.from({ length: 14 }, (_, delay) => delay);
type Path = "session" | "standalone";
async function gatedRequest(path: Path) {
  const f = fixture(); f.snapshot.lockedAssignments = [];
  let finish!: () => void, opened!: () => void;
  const gate = new Promise<void>(r => finish = r), entered = new Promise<void>(r => opened = r);
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => ({ ok: true, json: async () => {
    const nonce = (init.headers as Record<string, string>)["X-RSO-Read-Nonce"];
    opened(); await gate; return { ...structuredClone(f.body), read: { nonce, evaluatedAt: now } };
  } }) as Response));
  const scope = path === "session" ? createRosterPlanningSession() : undefined; scope?.retain();
  const req = requestRosterPlanning(f.snapshot, f.intent, {}, [], undefined, scope);
  let settled = false;
  const outcome = req.promise.then(v => { settled = true; return { state: "fulfilled" as const, value: v }; },
    e => { settled = true; return { state: (e as Error).name, value: null }; });
  return { f, req, scope, outcome, entered, open: () => finish(), settledNow: () => settled };
}
const view = (v: any) => ({ points: v.result.selected.projectedValue, positions: v.displaySnapshot.players[0].eligiblePositions.slice(),
  assigned: v.result.selected.assignments.map((a: any) => a.slotId) });
const entryAnswer = { points: 7, positions: ["C"], assigned: ["C#1"] };
const pendingAt = (p: Promise<unknown>) => { const marker = Symbol("pending");
  return Promise.race([p, Promise.resolve(marker)]).then(v => v === marker, () => false); };
const edits = {
  eligibility: (s: PlanningSnapshot) => { s.players[0].eligiblePositions[0] = "D"; },          // nested array
  scoring: (s: PlanningSnapshot) => { s.rules.scoring.weights.GOALS = 0; },                     // nested object
};

describe("RSO cancellation contract v2: no-Worker fallback", () => {
  beforeEach(() => { vi.stubGlobal("Worker", undefined); });
  for (const path of ["session", "standalone"] as const) {
    for (const [name, edit] of Object.entries(edits)) {
      it.each(sweep)(`I1 ${path} ${name}: edit after entry never reaches the delivery (offset %i)`, async delay => {
        const r = await gatedRequest(path);
        try {
          await r.entered; r.open();
          for (let i = 0; i < delay; i++) await Promise.resolve();
          let callerStopped = false;
          try { edit(r.f.snapshot); } catch { callerStopped = true; }   // deep-frozen input is an allowed way to comply
          const out = await r.outcome;
          if (callerStopped) return;
          expect(out.state, `offset ${delay}`).toBe("fulfilled");
          expect(view(out.value), `offset ${delay}`).toEqual(entryAnswer);
        } finally { r.req.release(); r.scope?.release(); await Promise.resolve(); }
      });
    }
    it(`I2 ${path}: edits after delivery never change the delivered object`, async () => {
      const r = await gatedRequest(path);
      try {
        await r.entered; r.open();
        const out = await r.outcome; expect(out.state).toBe("fulfilled");
        const before = JSON.stringify(out.value!.displaySnapshot.players);
        try { edits.eligibility(r.f.snapshot); } catch { return; }
        expect(JSON.stringify(out.value!.displaySnapshot.players)).toBe(before);
      } finally { r.req.release(); r.scope?.release(); await Promise.resolve(); }
    });
    it.each(sweep)(`R1 ${path}: superseded run released while pending rejects (offset %i)`, async delay => {
      const r = await gatedRequest(path);
      let next: ReturnType<typeof requestRosterPlanning> | undefined;
      try {
        await r.entered; r.open();
        for (let i = 0; i < delay; i++) await Promise.resolve();
        if (r.settledNow()) return;
        const revised = structuredClone(r.f.snapshot); revised.players[0].eligiblePositions = ["D"];
        const atRelease = pendingAt(r.req.promise);
        next = requestRosterPlanning(revised, r.f.intent, {}, [], undefined, r.scope);
        r.req.release();
        const pending = await atRelease, out = await r.outcome;
        if (pending) expect(out.state, `offset ${delay}`).toBe("AbortError");
        const fresh = await next.promise;
        expect(view(fresh)).toEqual({ points: 5, positions: ["D"], assigned: [] });
      } finally { next?.release(); r.req.release(); r.scope?.release(); await Promise.resolve(); }
    });
    it.each(sweep)(`R2 ${path}: no stale overwrite of the newer selection (offset %i)`, async delay => {
      // Two consumers: "raw" applies every fulfilled delivery; "guarded" publishes only while request.isCurrent().
      // A promise that settled before the revision change cannot be retracted, so the raw consumer is held to R2 only
      // when the superseded run was still pending at the change; the guarded consumer is held to it at every offset.
      const r = await gatedRequest(path);
      let next: ReturnType<typeof requestRosterPlanning> | undefined;
      const raw: string[] = [], guarded: string[] = []; let selection: any = null; let newerRequested = false;
      const req = r.req as typeof r.req & { isCurrent?: () => boolean };
      r.req.promise.then(v => { raw.push(newerRequested ? "old@after-newer" : "old");
        if (req.isCurrent!()) { guarded.push(newerRequested ? "old@after-newer" : "old"); selection = { tag: "old", ...view(v) }; } }, () => {});
      try {
        await r.entered; r.open();
        for (let i = 0; i < delay; i++) await Promise.resolve();
        if (r.settledNow()) return;
        const atChange = pendingAt(r.req.promise);
        const revised = structuredClone(r.f.snapshot); revised.players[0].eligiblePositions = ["D"];
        newerRequested = true;
        next = requestRosterPlanning(revised, r.f.intent, {}, [], undefined, r.scope);
        r.req.release();
        const pending = await atChange;
        const fresh = await next.promise; selection = { tag: "new", ...view(fresh) };
        await r.outcome; await Promise.resolve(); await Promise.resolve();
        if (pending) expect(raw, `raw offset ${delay}`).not.toContain("old@after-newer");
        expect(guarded, `guarded offset ${delay}`).not.toContain("old@after-newer");
        expect(selection).toEqual({ tag: "new", points: 5, positions: ["D"], assigned: [] });
      } finally { next?.release(); r.req.release(); r.scope?.release(); await Promise.resolve(); }
    });
  }
});
