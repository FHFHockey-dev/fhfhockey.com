// The next drop after a move (TJ, Dec 28, 2026). Made-up players; every number comes from the planner's own evaluator.
import { describe, expect, it, vi } from "vitest";
import type * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { contributionLedger } from "./contributionLedger";
import { nextDrop } from "./nextDrop";
import { evaluatePlan } from "./planning";
import type { PlanIntent, PlanningSnapshot, PlanStep } from "./planningTypes";
import { DROP_MARKS } from "./retention";
import { policy, WEEK, week, type Row } from "./syntheticWeek.fixture";
import { defaultIntent } from "./workspace";
vi.mock("../player-forecasts/rsoUsePolicy", async original => ({ ...await original<typeof rsoPolicy>(), currentRsoUsePolicy: () => policy }));

const intent: PlanIntent = { ...defaultIntent(), objective: "outcome" };
const at = `${WEEK[1]}T10:00:00Z`; // Tuesday
const step = (playerId: string, dropPlayerId?: string, effectiveAt = at): PlanStep => ({ id: `add-${playerId}`, type: "add", playerId, ...(dropPlayerId ? { dropPlayerId } : {}), at: effectiveAt, effectiveAt, conditional: true, dependsOn: [] });
/** Four of his own, worst first: Low 2, Mid 4, High 6, Star 20. Adds: New plays Thursday and Saturday, Weak only Saturday. */
const rows: Row[] = [{ id: "low", own: true, on: [2, 4], value: 1 }, { id: "mid", own: true, on: [2, 4], value: 2 }, { id: "high", own: true, on: [2, 4], value: 3 }, { id: "star", own: true, on: [2, 4], value: 10 },
  { id: "new", on: [3, 5], value: 5 }, { id: "weak", on: [5], value: .5 }, { id: "other", on: [3], value: 4 }];
const league = (change?: (snapshot: PlanningSnapshot) => void, list = rows, adds = 3) => { const snapshot = week(list, { C: 4, G: 0 }, 1, adds); change?.(snapshot); return snapshot; };
const after = (snapshot: PlanningSnapshot, steps: PlanStep[], wishes = intent) => evaluatePlan(snapshot, wishes, "outcome", steps, false);
const ask = (snapshot: PlanningSnapshot, steps: PlanStep[], more: Partial<Parameters<typeof nextDrop>[0]> = {}) => nextDrop({ snapshot, intent, evaluation: after(snapshot, steps), addsLeft: 2, ...more });
const withKept = (id: string): PlanIntent => ({ ...intent, protectedPlayerIds: [id] });
const player = (snapshot: PlanningSnapshot, id: string) => snapshot.players.find(row => row.id === id)!;

describe("who is named", () => {
  it("without a week plan: whoever has the fewest points left on the roster after the move", () => {
    expect(ask(league(), [step("new", "low")])).toEqual({ playerId: "mid", pointsLeft: 4, source: "fewest" });
  });
  it("P1: a move of the week plan names that plan's next drop, not the fewest points", () => {
    const weekPlan = [step("new", "low"), step("other", "high")];
    expect(ask(league(), [step("new", "low")], { weekPlan })).toMatchObject({ playerId: "high", pointsLeft: 6, source: "plan" });
  });
  it.each([["the same add with another drop", step("new", "mid"), "low"], ["another add with the same drop", step("other", "low"), "mid"]])("P1: %s isn't a move of that plan", (_, move, named) => {
    expect(ask(league(), [move], { weekPlan: [step("new", "low"), step("other", "high")] })).toMatchObject({ playerId: named, source: "fewest" });
  });
  it("P1: a plan without a further drop leaves it to the fewest points", () => {
    expect(ask(league(), [step("new", "low")], { weekPlan: [step("new", "low")] })).toMatchObject({ playerId: "mid", source: "fewest" });
  });
  it("before any move the plan's first drop is the next one, by time and not by order in the list", () => {
    expect(ask(league(), [], { weekPlan: [step("other", "high", `${WEEK[3]}T10:00:00Z`), step("new", "low")] })).toMatchObject({ playerId: "low", source: "plan" });
  });
  describe("the week plan can be older than the last tick, so its next drop has to be allowed now", () => {
    const weekPlan = [step("new", "low"), step("other", "high", `${WEEK[3]}T10:00:00Z`), step("weak", "mid", `${WEEK[4]}T10:00:00Z`)], first = [step("new", "low")];
    const named = (change: (snapshot: PlanningSnapshot) => void, wishes = intent, plan = weekPlan) => { const snapshot = league(change); return nextDrop({ snapshot, intent: wishes, evaluation: after(snapshot, first, wishes), addsLeft: 2, weekPlan: plan }); };
    it("kept, 50% owned or more, unknown share, undroppable, listed as out: the plan's next one after him is named", () => {
      expect(named(() => {})).toMatchObject({ playerId: "high", source: "plan" });
      expect(named(() => {}, { ...intent, protectedPlayerIds: ["high"] })).toMatchObject({ playerId: "mid", source: "plan" });
      for (const change of [{ ownership: 50 }, { ownership: null }, { canDrop: false }, { injury: { status: "O", label: "Out", note: null } }]) expect(named(snapshot => Object.assign(player(snapshot, "high"), change)), JSON.stringify(change)).toMatchObject({ playerId: "mid", source: "plan" });
    });
    it("with no other drop in the plan the fewest points decide", () => {
      expect(named(() => {}, { ...intent, protectedPlayerIds: ["high"] }, weekPlan.slice(0, 2))).toEqual({ playerId: "mid", pointsLeft: 4, source: "fewest" });
    });
    it("whoever is ticked under Drop is named whatever his share, and nobody not ticked", () => {
      const ticked = { ...intent, protectedPlayerIds: [DROP_MARKS, "mid", "star"] };
      expect(named(snapshot => { player(snapshot, "high").ownership = 90; }, ticked)).toMatchObject({ playerId: "high", source: "plan" });
      expect(named(() => {}, { ...intent, protectedPlayerIds: [DROP_MARKS, "high", "star"] })).toMatchObject({ playerId: "mid", source: "plan" });
    });
    it("a pickup of this plan whose droppability Yahoo doesn't state may be its next drop, once nothing protects him", () => {
      const plan = [step("new", "low"), step("other", "new", `${WEEK[4]}T10:00:00Z`)], misses = (id: string) => id === "new", snapshot = league(row => { player(row, "new").canDrop = null; });
      expect(nextDrop({ snapshot, intent, evaluation: after(snapshot, first), addsLeft: 2, weekPlan: plan, misses })).toMatchObject({ playerId: "new", source: "plan", because: "out_of_every_game" });
    });
  });
  it("P2: with no adds left nobody is named", () => {
    expect(ask(league(), [step("new", "low")], { addsLeft: 0 })).toEqual({ playerId: null, reason: "no_adds" });
    expect(ask(league(), [step("new", "low")], { addsLeft: null })).toMatchObject({ playerId: "mid" });
  });
  it("never names somebody the present rule protects: kept, 50% owned or more, unknown share, undroppable, in reserve", () => {
    const named = (change: (snapshot: PlanningSnapshot) => void, wishes = intent) => { const snapshot = league(change); return nextDrop({ snapshot, intent: wishes, evaluation: after(snapshot, [step("new", "low")], wishes), addsLeft: 2 }); };
    expect(named(() => {}, { ...intent, protectedPlayerIds: ["mid"] })).toMatchObject({ playerId: "high" });
    for (const change of [{ ownership: 50 }, { ownership: null }, { canDrop: false }]) expect(named(snapshot => Object.assign(player(snapshot, "mid"), change)), JSON.stringify(change)).toMatchObject({ playerId: "high" });
    expect(named(snapshot => { snapshot.rules.rosterSlots.IR = 1; player(snapshot, "mid").reserveEligibility = ["IR"]; snapshot.roster.find(row => row.playerId === "mid")!.position = "IR"; })).toMatchObject({ playerId: "high" });
  });
  it("leaves out a player without games left, as My Roster does today", () => {
    expect(ask(league(undefined, [...rows, { id: "idle", own: true, on: [], value: 0 }]), [step("new", "low")])).toMatchObject({ playerId: "mid" });
  });
  it("says so when nobody may be dropped", () => {
    expect(ask(league(snapshot => { for (const row of snapshot.players) row.ownership = 90; }), [step("new", "low")])).toEqual({ playerId: null, reason: "nobody" });
  });
});

describe("a just-added player is protected until the first game for you", () => {
  const weak = [step("weak", "low")];
  it("isn't named although he has the fewest points left, and the answer says why", () => {
    expect(ask(league(), weak)).toEqual({ playerId: "mid", pointsLeft: 4, source: "fewest", spared: { playerId: "weak", pointsLeft: .5, until: { gameId: "weak-5", date: WEEK[5] } } });
  });
  it("P4: with the first game on the last day he is protected to the end", () => {
    expect(ask(league(undefined, [...rows.slice(0, 5), { id: "weak", on: [6], value: .5 }]), weak)).toMatchObject({ playerId: "mid", spared: { until: { date: WEEK[6] } } });
  });
  it("a postponed game doesn't count: he waits for the next one, and without one nothing is left to wait for", () => {
    const off = (list: Row[]) => league(snapshot => { snapshot.games.find(game => game.id === "weak-3")!.status = "postponed"; }, list);
    expect(ask(off([...rows.slice(0, 5), { id: "weak", on: [3, 5], value: .5 }]), weak)).toMatchObject({ playerId: "mid", spared: { until: { date: WEEK[5] } } });
    expect(ask(off([...rows.slice(0, 5), { id: "weak", on: [3], value: .5 }]), weak)).toEqual({ playerId: "weak", pointsLeft: 0, source: "fewest" });
  });
  it("a game he is ruled out of wasn't a game for you", () => {
    const snapshot = league(undefined, [...rows.slice(0, 5), { id: "weak", on: [3, 5], value: .5 }]), misses = (_: string, gameId: string) => gameId === "weak-3";
    expect(ask(snapshot, weak)).toMatchObject({ spared: { until: { date: WEEK[3] } } });
    expect(ask(snapshot, weak, { misses })).toMatchObject({ playerId: "mid", spared: { until: { date: WEEK[5] } } });
  });
  it("waits for a game he is lined up for, not for one on your bench", () => {
    const list: Row[] = [{ id: "low", own: true, on: [2], value: 1 }, { id: "mid", own: true, on: [3], value: 2 }, { id: "weak", on: [3, 5], value: .5 }], snapshot = week(list, { C: 1, G: 0 }, 1, 3);
    expect(ask(snapshot, weak)).toMatchObject({ playerId: "mid", spared: { until: { gameId: "weak-5" } } });
  });
  it("the plan can't name him before that game", () => {
    const weekPlan = [step("new", "low"), step("other", "new", `${WEEK[6]}T10:00:00Z`)];
    expect(ask(league(), [step("new", "low")], { weekPlan })).toMatchObject({ playerId: "mid", source: "fewest" });
  });
  it("if nobody else can go, he is named, with the reason", () => {
    const snapshot = league(row => { for (const own of ["mid", "high", "star"]) player(row, own).ownership = 90; });
    expect(ask(snapshot, weak)).toEqual({ playerId: "weak", pointsLeft: .5, source: "only_one", until: { gameId: "weak-5", date: WEEK[5] } });
  });
  it("takes a free agent whose droppability Yahoo doesn't state, but never one it calls undroppable", () => {
    const only = (canDrop: boolean | null) => league(row => { for (const own of ["mid", "high", "star"]) player(row, own).ownership = 90; player(row, "weak").canDrop = canDrop; });
    expect(ask(only(null), weak)).toMatchObject({ playerId: "weak" }); expect(ask(only(false), weak)).toEqual({ playerId: null, reason: "nobody" });
  });
});

/** Once the move is made in the league's app the pickup is simply on the roster, and the plan holds no step for him. */
describe("the pickup is on the roster", () => {
  const own: Row[] = [{ id: "mid", own: true, on: [2, 4, 6], value: 2 }, { id: "high", own: true, on: [2, 4, 6], value: 3 }, { id: "weak", own: true, on: [3, 5, 6], value: .5 }];
  type Day = [day: number, ...players: Array<[id: string, slot: string | null]>];
  const recorded = (days: Day[]) => days.map(([day, ...players]) => ({ date: WEEK[day], source: "yahoo" as const, entries: players.map(([playerId, slotId]) => ({ playerId, name: `Synthetic ${playerId}`, position: slotId ? "C" : "BN", slotId })) }));
  const now = (time: string, days: Day[] = [], more: Partial<Parameters<typeof nextDrop>[0]> = {}, list = own) => { const snapshot = league(row => { row.context.asOf = time; row.evidence.schedule.asOf = time; row.pastLineups = recorded(days); }, list); return nextDrop({ snapshot, intent, evaluation: after(snapshot, []), addsLeft: 2, ...more }); };
  const chosen = [step("weak", "low")];
  it("P4: a chosen pickup is protected right before his first game, and no longer right after it", () => {
    const clock = (time: string, status: "scheduled" | "live" | "final") => { const snapshot = league(row => { row.context.asOf = time; row.evidence.schedule.asOf = time; row.games.find(game => game.id === "weak-3")!.status = status;
      if (status !== "scheduled") row.lockedAssignments = [{ playerId: "weak", date: WEEK[3], slotId: "C#1", source: "provider" }]; }, own); return nextDrop({ snapshot, intent, evaluation: after(snapshot, []), addsLeft: 2, chosen }); };
    expect(clock(`${WEEK[3]}T22:59:00Z`, "scheduled")).toMatchObject({ playerId: "mid", spared: { playerId: "weak", until: { date: WEEK[3] } } });
    // While it runs and for the rest of the night what he still brings isn't known, so the present rule names somebody else; protection plays no part.
    expect(clock(`${WEEK[3]}T23:00:00Z`, "live")).toEqual({ playerId: "mid", pointsLeft: 4, source: "fewest" });
    // The day turns at 3 a.m. New York time; from then on only his coming games count, and he is like everybody else.
    expect(clock(`${WEEK[4]}T07:01:00Z`, "final")).toEqual({ playerId: "weak", pointsLeft: 1, source: "fewest" });
  });
  it("P4: on the last day too", () => {
    const list: Row[] = [{ id: "mid", own: true, on: [2, 6], value: 2 }, { id: "weak", own: true, on: [6], value: .5 }];
    expect(now(`${WEEK[6]}T22:59:00Z`, [], { chosen }, list)).toMatchObject({ playerId: "mid", spared: { playerId: "weak" } });
  });
  it("a game he was ruled out of, or sat on your bench for, doesn't end it", () => {
    const friday = `${WEEK[4]}T12:00:00Z`;
    expect(now(friday, [], { chosen, misses: (_, gameId) => gameId === "weak-3" })).toMatchObject({ playerId: "mid", spared: { until: { date: WEEK[5] } } });
    expect(now(friday, [[3, ["mid", "C#1"], ["weak", null]]], { chosen })).toMatchObject({ playerId: "mid", spared: { until: { date: WEEK[5] } } });
    expect(now(friday, [[3, ["mid", "C#1"], ["weak", "C#2"]]], { chosen })).toMatchObject({ playerId: "weak", source: "fewest" });
  });
  it("a game before he was yours, or one that was called off, doesn't end it either", () => {
    const list: Row[] = [...own.slice(0, 2), { id: "weak", own: true, on: [1, 3, 5], value: .5 }], wednesday = `${WEEK[2]}T12:00:00Z`;
    expect(now(wednesday, [], { chosen: [step("weak", "low", wednesday)] }, list)).toMatchObject({ playerId: "mid", spared: { until: { date: WEEK[3] } } });
    const snapshot = league(row => { row.context.asOf = `${WEEK[4]}T12:00:00Z`; row.evidence.schedule.asOf = row.context.asOf; row.games.find(game => game.id === "weak-3")!.status = "postponed"; }, own);
    expect(nextDrop({ snapshot, intent, evaluation: after(snapshot, []), addsLeft: 2, chosen })).toMatchObject({ playerId: "mid", spared: { until: { date: WEEK[5] } } });
  });
  it("knows a pickup nobody chose here: he is missing from an earlier recorded lineup of the week", () => {
    const wednesday = `${WEEK[2]}T12:00:00Z`;
    expect(now(wednesday, [[0, ["mid", null], ["high", null]], [1, ["mid", null], ["high", null]]])).toMatchObject({ playerId: "mid", spared: { playerId: "weak" } });
    expect(now(`${WEEK[3]}T12:00:00Z`, [[1, ["mid", null]], [2, ["mid", "C#1"], ["weak", null]]])).toMatchObject({ playerId: "mid", spared: { playerId: "weak" } });
    expect(now(`${WEEK[4]}T12:00:00Z`, [[1, ["mid", null]], [2, ["mid", "C#1"], ["weak", null]], [3, ["mid", null], ["weak", "C#1"]]])).toMatchObject({ playerId: "weak" });
  });
  it("takes nobody for new who was there all along, or without any recorded lineup", () => {
    expect(now(`${WEEK[2]}T12:00:00Z`, [[0, ["mid", null], ["weak", null]], [1, ["mid", null], ["weak", null]]])).toMatchObject({ playerId: "weak", source: "fewest" });
    expect(now(`${WEEK[2]}T12:00:00Z`)).toMatchObject({ playerId: "weak", source: "fewest" });
  });
  it("the week plan may drop him once he has played for you", () => {
    const weekPlan = [step("other", "weak", `${WEEK[6]}T10:00:00Z`)], list: Row[] = [...own, { id: "other", on: [6], value: 4 }];
    expect(now(`${WEEK[3]}T12:00:00Z`, [], { chosen, weekPlan }, list)).toMatchObject({ playerId: "mid", source: "fewest" });
    expect(now(`${WEEK[4]}T12:00:00Z`, [], { chosen, weekPlan }, list)).toMatchObject({ playerId: "weak", source: "plan" });
  });
});

/** TJ, Dec 28, 2026: "Protect while a playable game is left." */
describe("a pickup who is confirmed out", () => {
  const list: Row[] = [...rows.slice(0, 5), { id: "weak", on: [1, 3], value: 5 }], early = [step("weak", "low", `${WEEK[0]}T15:00:00Z`)], out = (...games: string[]) => ({ misses: (_: string, gameId: string) => games.includes(gameId) });
  const named = (misses: ReturnType<typeof out>, on = [1, 3]) => ask(league(undefined, [...list.slice(0, 5), { id: "weak", on, value: 5 }]), early, misses), guarded = { playerId: "mid", source: "fewest" };
  it("out on Tuesday with Thursday open: protected", () => { expect(named(out("weak-1"))).toEqual({ ...guarded, pointsLeft: 4 }); });
  it("out of every game left: protection ends at once and he is named, with the reason", () => { expect(named(out("weak-1", "weak-3"))).toEqual({ playerId: "weak", pointsLeft: 0, source: "fewest", because: "out_of_every_game" }); });
  it("out on Tuesday without another game: the same", () => { expect(named(out("weak-1"), [1])).toMatchObject({ playerId: "weak", because: "out_of_every_game" }); });
  it("the news withdrawn before the game: protected again", () => { expect(named(out("weak-1", "weak-3"))).toMatchObject({ playerId: "weak" }); expect(named(out())).toMatchObject(guarded); });
  it("keeps the reason once the missed games are over", () => {
    const own = league(snapshot => { snapshot.context.asOf = `${WEEK[4]}T12:00:00Z`; snapshot.evidence.schedule.asOf = snapshot.context.asOf; }, [{ id: "mid", own: true, on: [2, 6], value: 2 }, { id: "weak", own: true, on: [1, 3], value: 5 }]);
    expect(nextDrop({ snapshot: own, intent, evaluation: after(own, []), addsLeft: 2, chosen: early, ...out("weak-1", "weak-3") })).toMatchObject({ playerId: "weak", because: "out_of_every_game" });
  });
  it("the week plan may name him then", () => {
    const weekPlan = [...early, step("other", "weak", `${WEEK[2]}T10:00:00Z`)], snapshot = league(undefined, [...list, { id: "other", on: [3], value: 4 }]);
    expect(ask(snapshot, early, { weekPlan })).toMatchObject(guarded); expect(ask(snapshot, early, { weekPlan, ...out("weak-1", "weak-3") })).toMatchObject({ playerId: "weak", source: "plan", because: "out_of_every_game" });
  });
  it("the reason stands only with him, and somebody widely owned still isn't suggested", () => {
    expect(ask(league(undefined, [...list.slice(0, 4), { id: "new", on: [3, 5], value: 5 }]), [step("new", "low")], out("mid-2", "mid-4"))).toEqual({ playerId: "mid", pointsLeft: 4, source: "fewest" });
    expect(ask(league(snapshot => { player(snapshot, "weak").ownership = 70; }, list), early, out("weak-1", "weak-3"))).toMatchObject(guarded);
  });
});

/** TJ, Dec 28, 2026: "Allow the exception only for a just-added player with a confirmed absence covering every remaining game in the
 * planning week. Never infer that from one scratch or a generic Yahoo injury designation alone. Explicit Keep protection and
 * league/roster restrictions still win. Suggest the drop; never execute it automatically." */
describe("a pickup whom Yahoo lists as out", () => {
  const list: Row[] = [...rows.slice(0, 5), { id: "weak", on: [1, 3], value: 5 }], early = [step("weak", "low", `${WEEK[0]}T15:00:00Z`)], both = (_: string, gameId: string) => ["weak-1", "weak-3"].includes(gameId);
  const listed = (status: string, change?: (snapshot: PlanningSnapshot) => void) => league(snapshot => { player(snapshot, "weak").injury = { status, label: status, note: null }; change?.(snapshot); }, list);
  const other = { playerId: "mid", source: "fewest" }, him = { playerId: "weak", pointsLeft: 0, source: "fewest", because: "out_of_every_game" };
  it.each(["O", "IR", "IR-LT", "IR-NR"])("1: listed %s and confirmed out of every game left: named, with the reason", status => { expect(ask(listed(status), early, { misses: both })).toEqual(him); });
  it("2: the label alone names nobody", () => { for (const status of ["O", "IR"]) expect(ask(listed(status), early)).toMatchObject(other); });
  it("2, 3: not even when nobody else can go", () => {
    const alone = listed("O", row => { for (const own of ["mid", "high", "star"]) player(row, own).ownership = 90; }), nobody = { playerId: null, reason: "nobody" };
    expect(ask(alone, early)).toEqual(nobody); expect(ask(alone, early, { misses: (_, id) => id === "weak-1" })).toEqual(nobody); expect(ask(alone, early, { misses: both })).toEqual(him);
  });
  it("3: one scratch with a game left: protected", () => { for (const game of ["weak-1", "weak-3"]) expect(ask(listed("O"), early, { misses: (_, id) => id === game })).toMatchObject(other); });
  it("4: Keep wins", () => {
    const wishes = withKept("weak"), snapshot = listed("O"); expect(nextDrop({ snapshot, intent: wishes, evaluation: after(snapshot, early, wishes), addsLeft: 2, misses: both })).toMatchObject(other);
  });
  it("5: so do the league's limits: undroppable, 50% owned or more, unknown share", () => {
    for (const change of [{ canDrop: false }, { ownership: 50 }, { ownership: null }]) expect(ask(listed("O", snapshot => Object.assign(player(snapshot, "weak"), change)), early, { misses: both }), JSON.stringify(change)).toMatchObject(other);
  });
  it("5: and a place in IR, where a drop frees no spot", () => {
    const mine = league(snapshot => { snapshot.rules.rosterSlots.IR = 1; Object.assign(player(snapshot, "weak"), { injury: { status: "IR", label: "IR", note: null }, reserveEligibility: ["IR"] }); snapshot.roster.find(row => row.playerId === "weak")!.position = "IR"; }, [...rows.slice(1, 5), { id: "weak", own: true, on: [1, 3], value: 5 }]);
    expect(nextDrop({ snapshot: mine, intent, evaluation: after(mine, []), addsLeft: 2, chosen: early, misses: both })).toMatchObject(other);
  });
  it("6: anybody else whom Yahoo lists as out is never named, whatever is confirmed", () => {
    const snapshot = listed("O", row => { player(row, "mid").injury = { status: "O", label: "Out", note: null }; }); expect(ask(snapshot, [step("new", "low")], { misses: (id, game) => id === "mid" || both(id, game) })).toMatchObject({ playerId: "high", source: "fewest" });
  });
  it("AC's Y7 and Y8: a confirmation taken back, or a game added this week, and he isn't named any more", () => {
    expect(ask(listed("O"), early, { misses: both })).toEqual(him); expect(ask(listed("O"), early, { misses: (_, id) => id === "weak-1" })).toMatchObject(other);
    const added = listed("O", snapshot => { snapshot.games.push({ ...snapshot.games.find(game => game.id === "weak-3")!, id: "weak-6", date: WEEK[6], startsAt: `${WEEK[6]}T23:00:00Z` }); }); expect(ask(added, early, { misses: both })).toMatchObject(other); expect(ask(added, early, { misses: (_, id) => id.startsWith("weak-") })).toEqual(him);
  });
  it("AC's Y9: with no game left this week there is no absence to confirm, so the exception ends", () => {
    const friday = (change?: (snapshot: PlanningSnapshot) => void, status: string | null = "O") => { const snapshot = league(row => { row.context.asOf = `${WEEK[4]}T12:00:00Z`; row.evidence.schedule.asOf = row.context.asOf; if (status) player(row, "weak").injury = { status, label: status, note: null }; change?.(row); }, [{ id: "mid", own: true, on: [2, 6], value: 2 }, { id: "weak", own: true, on: [1, 3], value: 5 }]);
      return nextDrop({ snapshot, intent, evaluation: after(snapshot, []), addsLeft: 2, chosen: early, misses: both }); };
    expect(friday()).toEqual({ playerId: "mid", pointsLeft: 2, source: "fewest" }); expect(friday(undefined, null)).toMatchObject({ playerId: "weak", because: "out_of_every_game" });
    const off = listed("O", snapshot => { for (const game of snapshot.games) if (game.id === "weak-3") game.status = "postponed"; }); expect(ask(off, early, { misses: (_, id) => id === "weak-1" })).toEqual(him);
    const allOff = listed("O", snapshot => { for (const game of snapshot.games) if (game.id.startsWith("weak-")) game.status = "cancelled"; }); expect(ask(allOff, early, { misses: both })).toMatchObject(other);
  });
  it("the week plan may name him then, too", () => {
    const weekPlan = [...early, step("other", "weak", `${WEEK[2]}T10:00:00Z`)], snapshot = league(row => { player(row, "weak").injury = { status: "O", label: "Out", note: null }; }, [...list, { id: "other", on: [3], value: 4 }]);
    expect(ask(snapshot, early, { weekPlan })).toMatchObject(other); expect(ask(snapshot, early, { weekPlan, misses: both })).toEqual({ ...him, source: "plan" });
  });
  it("an older week plan is no reason to name him while one game is open: the plan's next one, else nobody", () => {
    const weekPlan = [...early, step("other", "weak", `${WEEK[2]}T10:00:00Z`), step("new", "high", `${WEEK[3]}T10:00:00Z`)], made = (owned?: number) => league(row => { player(row, "weak").injury = { status: "O", label: "Out", note: null }; if (owned) for (const id of ["mid", "high", "star"]) player(row, id).ownership = owned; }, [...list, { id: "other", on: [3], value: 4 }]);
    for (const open of ["weak-1", "weak-3"]) { const misses = (_: string, id: string) => both(_, id) && id !== open; expect(ask(made(), early, { weekPlan, misses })).toMatchObject({ playerId: "high", source: "plan" }); expect(ask(made(90), early, { weekPlan, misses })).toEqual({ playerId: null, reason: "nobody" }); }
    expect(ask(made(), early, { weekPlan, misses: both })).toEqual({ ...him, source: "plan" });
  });
  it("7: it is a suggestion only: nothing it is given changes", () => {
    const snapshot = listed("O"), evaluation = after(snapshot, early), before = JSON.stringify([snapshot, intent, evaluation]); nextDrop({ snapshot, intent, evaluation, addsLeft: 2, misses: both }); expect(JSON.stringify([snapshot, intent, evaluation])).toBe(before);
  });
});

describe("it only names", () => {
  it("P3: snapshot, wishes, plan and evaluation stay byte for byte", () => {
    const snapshot = league(), evaluation = after(snapshot, [step("new", "low")]), weekPlan = [step("new", "low"), step("other", "high")];
    const freeze = (value: unknown): void => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); } }; const before = JSON.stringify([snapshot, intent, evaluation, weekPlan]);
    [snapshot.players, snapshot.roster, snapshot.context, evaluation, weekPlan].forEach(freeze); nextDrop({ snapshot, intent, evaluation, weekPlan, addsLeft: 1 });
    expect(JSON.stringify([snapshot, intent, evaluation, weekPlan])).toBe(before);
  });
  it("P7: counts a goalie by the ledger's own points, also when he is the one added", () => {
    const list: Row[] = [{ id: "low", own: true, on: [2], value: 3 }, { id: "keeper", own: true, goalie: true, on: [2, 4], value: 1, chance: .8 }, { id: "mid", own: true, on: [2], value: 5 }, { id: "relief", goalie: true, on: [3, 5], value: .4, chance: .6 }];
    const snapshot = week(list, { C: 2, G: 2 }, 0, 3), move = [step("relief", "low")], evaluation = after(snapshot, move), named = nextDrop({ snapshot, intent, evaluation, addsLeft: 2 });
    expect(named).toMatchObject({ playerId: "keeper", source: "fewest", spared: { playerId: "relief" } });
    expect((named as { pointsLeft: number }).pointsLeft).toBe(contributionLedger(snapshot, evaluation, { ...intent, steps: move }).get("keeper")!.projectedPoints);
  });
  it("ranks by starts where the league has no points, a goalie by his chances", () => {
    const list: Row[] = [{ id: "two", own: true, on: [2, 4], value: 1 }, { id: "keeper", own: true, goalie: true, on: [2, 4], value: 1, chance: .4 }, { id: "gone", own: true, on: [2], value: 1 }, { id: "new", on: [3, 5], value: 1 }];
    const snapshot = week(list, { C: 3, G: 1 }, 0, 3, { rules: { scoring: { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }] } } }), wishes: PlanIntent = { ...intent, objective: "agp" };
    expect(nextDrop({ snapshot, intent: wishes, evaluation: evaluatePlan(snapshot, wishes, "agp", [step("new", "gone")], false), addsLeft: 2 })).toEqual({ playerId: "keeper", pointsLeft: null, source: "fewest" });
  });
  it("names nobody for a move that breaks a rule", () => {
    const snapshot = league(), evaluation = after(snapshot, [step("new"), step("other")]); expect(evaluation.legal).toBe(false); expect(nextDrop({ snapshot, intent, evaluation, addsLeft: 2 })).toEqual({ playerId: null, reason: "nobody" });
    expect(nextDrop({ snapshot, intent, evaluation: { ...after(snapshot, []), legal: false }, weekPlan: [step("new", "low")], addsLeft: 2 })).toEqual({ playerId: null, reason: "nobody" });
  });
});
