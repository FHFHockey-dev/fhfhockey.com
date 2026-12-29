// @vitest-environment node
// What Preview adds to the check of a move (TJ, Dec 28, 2026): who would be dropped next. Made-up players.
import { describe, expect, it, vi } from "vitest";
import type * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import type * as reads from "./currentPlanningRead";
import { addsLeftAfter, chosenFor } from "./movePreview";
import { executePlanCheck, type PlanCheckRequest } from "./planCheck";
import { checkPlanSteps, evaluatePlan } from "./planning";
import type { PlanIntent, PlanningSnapshot, PlanStep } from "./planningTypes";
import { policy, WEEK, week, type Row } from "./syntheticWeek.fixture";
import { defaultIntent } from "./workspace";

vi.mock("../player-forecasts/rsoUsePolicy", async original => ({ ...await original<typeof rsoPolicy>(), currentRsoUsePolicy: () => policy }));
let failed: string | null = null;
vi.mock("./currentPlanningRead", async original => ({ ...await original<typeof reads>(), withCurrentPlanningRead: async (snapshot: PlanningSnapshot, _options: unknown, _revision: unknown, _signal: unknown, read: (input: PlanningSnapshot, data: unknown, error: string | null, expired: boolean) => unknown) => read(snapshot, null, failed, false) }));

const intent: PlanIntent = { ...defaultIntent(), objective: "outcome" };
const step = (playerId: string, dropPlayerId?: string, day = 1): PlanStep => { const at = `${WEEK[day]}T10:00:00Z`; return { id: `${playerId}-${day}`, type: "add", playerId, ...(dropPlayerId ? { dropPlayerId } : {}), at, effectiveAt: at, conditional: true, dependsOn: [] }; };
const rows: Row[] = [{ id: "low", own: true, on: [2, 4], value: 1 }, { id: "mid", own: true, on: [2, 4], value: 2 }, { id: "high", own: true, on: [2, 4], value: 3 }, { id: "new", on: [3, 5], value: 5 }, { id: "weak", on: [3, 5], value: .5 }, { id: "other", on: [3], value: 4 }];
const league = (adds = 3) => week(rows, { C: 3, G: 0 }, 1, adds), run = (snapshot: PlanningSnapshot, request: Partial<PlanCheckRequest> & { steps: PlanStep[] }) => executePlanCheck(snapshot, intent, {}, { objective: "outcome", ...request }, new AbortController().signal, {} as never);
const none = { weekPlan: null, chosen: [] };

describe("the check of a previewed move", () => {
  it("names the next drop: fewest points left, or the week plan's own next one for a move of that plan", async () => {
    expect((await run(league(), { steps: [step("new", "low")], preview: none }))!.next).toEqual({ playerId: "mid", pointsLeft: 4, source: "fewest" });
    const weekPlan = [step("new", "low"), step("other", "high", 2)];
    expect((await run(league(), { steps: [step("new", "low")], preview: { weekPlan, chosen: [] } }))!.next).toMatchObject({ playerId: "high", source: "plan" });
    expect((await run(league(), { steps: [step("new", "mid")], preview: { weekPlan, chosen: [] } }))!.next).toMatchObject({ playerId: "low", source: "fewest" });
  });
  it("changes nothing else of the check, and a check that isn't a preview is exactly today's", async () => {
    const snapshot = league(), steps = [step("new", "low")], today = checkPlanSteps(snapshot, intent, evaluatePlan(snapshot, intent, "outcome", [], false), steps), before = JSON.stringify([snapshot, intent, steps]);
    expect(await run(snapshot, { steps })).toEqual(today); const { next, ...rest } = (await run(snapshot, { steps, preview: none }))!; expect(rest).toEqual(today); expect(next).toBeDefined(); expect(JSON.stringify([snapshot, intent, steps])).toBe(before);
  });
  it("names nobody for a move that can't be made, or when the read is gone", async () => {
    const refused = (await run(league(), { steps: [step("new"), step("other")], preview: none }))!; expect(refused.usable).toBe(false); expect(refused).not.toHaveProperty("next");
    failed = "gone"; try { expect(await run(league(), { steps: [step("new", "low")], preview: none })).toBeNull(); } finally { failed = null; }
  });
  it("shows the week although the adds left are unknown, and says that this is what is missing", async () => {
    const steps = [step("new", "low")], unknown = league(); unknown.rules.periods[0].remaining = null; const known = (await run(league(), { steps, preview: none }))!, seen = (await run(unknown, { steps, preview: none }))!;
    expect(seen).toMatchObject({ usable: false, budgetUnknown: true, netPoints: known.netPoints, next: known.next }); expect(seen.facts!.days).toEqual(known.facts!.days); expect(seen.facts!.assignments).toEqual(known.facts!.assignments); expect(known).not.toHaveProperty("budgetUnknown");
    const today = (await run(unknown, { steps }))!; expect(today).not.toHaveProperty("facts"); expect(today).not.toHaveProperty("budgetUnknown");
  });
  it("shows the week where the league's add periods aren't known yet, as Best Fit does, and still counts the ones it knows", async () => {
    const steps = [step("new", "low")], open = league(); open.rules.periods = []; const known = (await run(league(), { steps, preview: none }))!, seen = (await run(open, { steps, preview: none }))!;
    expect(seen).toMatchObject({ usable: false, budgetUnknown: true, netPoints: known.netPoints, next: known.next }); expect(seen.facts!.assignments).toEqual(known.facts!.assignments);
    expect((await run(open, { steps }))!).not.toHaveProperty("facts"); expect(open.rules.periods).toEqual([]);
  });
  it("says that no adds are left after the last one", async () => { expect((await run(league(1), { steps: [step("new", "low")], preview: none }))!.next).toEqual({ playerId: null, reason: "no_adds" }); });
  it("takes confirmed absences from the forecasts, for that game alone", async () => {
    const out = (...games: string[]) => { const snapshot = league(); snapshot.forecasts = snapshot.forecasts!.map(row => games.includes(row.gameId) ? { ...row, appearanceProbability: 0 } : row); return snapshot; }, steps = [step("weak", "low")];
    expect((await run(out(), { steps, preview: none }))!.next).toMatchObject({ playerId: "mid", spared: { playerId: "weak", until: { gameId: "weak-3" } } });
    expect((await run(out("weak-3"), { steps, preview: none }))!.next).toMatchObject({ playerId: "mid", spared: { until: { gameId: "weak-5" } } });
    expect((await run(out("weak-3", "weak-5"), { steps, preview: none }))!.next).toEqual({ playerId: "weak", pointsLeft: 0, source: "fewest", because: "out_of_every_game" });
  });
  it("knows a pickup by the chosen moves", async () => {
    const snapshot = week(rows.map(row => row.id === "weak" ? { ...row, own: true } : row), { C: 3, G: 0 }, 2, 3), steps = [step("new", "low")];
    expect((await run(snapshot, { steps, preview: none }))!.next).toMatchObject({ playerId: "weak" });
    expect((await run(snapshot, { steps, preview: { weekPlan: null, chosen: [step("weak", undefined, 0)] } }))!.next).toMatchObject({ playerId: "mid", spared: { playerId: "weak" } });
  });
});

describe("chosen moves that count in these dates", () => {
  it("takes last week's Sunday-night pickup along, and nothing from other days", () => {
    const at = (effectiveAt: string, id: string): PlanStep => ({ ...step("weak"), id, at: "2026-10-26T01:00:00Z", effectiveAt }), plan = (...steps: PlanStep[]) => ({ intent: { steps } }), dates = { startDate: WEEK[0], endDate: WEEK[6] };
    // The planning day turns at 3 a.m. New York time: 07:00Z, and 08:00Z after the clocks change.
    const last = plan(at("2026-10-26T06:59:00Z", "still Sunday"), at("2026-10-26T07:00:00Z", "Monday")), mine = plan(at("2026-11-02T07:59:00Z", "Sunday"), at("2026-11-02T08:00:00Z", "next Monday"));
    expect(chosenFor(dates, last, mine).map(row => row.id)).toEqual(["Monday", "Sunday"]); expect(chosenFor(dates, null, undefined)).toEqual([]);
  });
});

describe("adds left after a move", () => {
  const rules = (periods: Array<Partial<PlanningSnapshot["rules"]["periods"][number]>>, acquisitionCost: number | null = 1) => ({ acquisitionCost, periods: periods.map((row, index) => ({ id: `p${index}`, start: `${WEEK[0]}T07:00:00Z`, end: "2026-11-02T08:00:00Z", remaining: 3, source: "provider" as const, ...row })) });
  it("counts the moves on show, by what an add costs", () => {
    expect(addsLeftAfter(rules([{}]), [step("new", "low")], WEEK[6])).toBe(2); expect(addsLeftAfter(rules([{ remaining: 5 }], 2), [step("new", "low")], WEEK[6])).toBe(1); expect(addsLeftAfter(rules([{}]), [{ ...step("low"), type: "drop" }], WEEK[6])).toBe(3);
  });
  it("is unknown without a number, and without a limit", () => {
    for (const period of [{ remaining: null }, { unlimited: true as const }]) expect(addsLeftAfter(rules([period]), [step("new", "low")], WEEK[6])).toBeNull(); expect(addsLeftAfter(rules([]), [step("new", "low")], WEEK[6])).toBeNull(); expect(addsLeftAfter(rules([{}], null), [step("new", "low")], WEEK[6])).toBeNull();
  });
  it("counts a later period of these dates, not one that is over by then or starts after them", () => {
    const middle = `${WEEK[3]}T07:00:00Z`, end = "2026-11-02T08:00:00Z", early = { end: middle, remaining: 1 }, late = { start: middle, remaining: 2 };
    expect(addsLeftAfter(rules([early, late]), [step("new", "low")], WEEK[6])).toBe(2); expect(addsLeftAfter(rules([early, late]), [step("new", "low", 4)], WEEK[6])).toBe(1); expect(addsLeftAfter(rules([{ remaining: 1 }, { start: end, end: "2026-11-09T08:00:00Z", remaining: 4 }]), [step("new", "low")], WEEK[6])).toBe(0);
  });
});
