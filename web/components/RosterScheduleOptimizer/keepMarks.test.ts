// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type * as rsoPolicy from "lib/player-forecasts/rsoUsePolicy";
import { protectionOnlyChange } from "hooks/useRosterPlanning";
import { workspaceSchema } from "lib/in-season/workspaceSchema";
import { planRoster } from "lib/rosterScheduleOptimizer/planning";
import type { PlanIntent } from "lib/rosterScheduleOptimizer/planningTypes";
import { dropEligible, userMarkedDrop } from "lib/rosterScheduleOptimizer/retention";
import { policy, week, type Row } from "lib/rosterScheduleOptimizer/syntheticWeek.fixture";
import { defaultIntent, defaultWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { DROP_MARKS, dropMarked, toggleDrop } from "./dropMarks";
import { carryKeep, keptPlayers, tickDrop, tickKeep, withKeep } from "./keepMarks";

vi.mock("lib/player-forecasts/rsoUsePolicy", async original => ({ ...await original<typeof rsoPolicy>(), currentRsoUsePolicy: () => policy }));

const own = ["kept", "low", "star", "high"], can = (id: string) => id !== "locked", base: PlanIntent = { ...defaultIntent(), objective: "outcome" };
const rows: Row[] = [{ id: "kept", own: true, on: [2, 4], value: 1 }, { id: "low", own: true, on: [2, 4], value: 2 }, { id: "star", own: true, on: [4], value: 1 }, { id: "high", own: true, on: [2, 4], value: 6 }, { id: "new", on: [1, 3, 5], value: 5 }];
const league = () => { const snapshot = week(rows, { C: 4, G: 0 }, 0, 3); snapshot.players.find(row => row.id === "star")!.ownership = 95; return snapshot; };
const planned = (intent: PlanIntent) => { const plan = planRoster(league(), intent); return new Set([...plan.alternatives, ...plan.streaming?.chains ?? []].flatMap(row => row.steps.flatMap(step => step.dropPlayerId ?? []))); };
const plain = (value: unknown) => JSON.stringify(value, (key, item) => key === "elapsedMs" ? 0 : item);

describe("the Keep box in the saved plan (TJ 2026-12-28)", () => {
  it("shows nobody as Keep from a plan saved before it, whatever its lists hold", () => {
    for (const protectedPlayerIds of [[], ["kept", "star"], [DROP_MARKS, "kept", "star"], toggleDrop(own, [], "low", can)])
      for (const excludedPlayerIds of [[], ["kept"], ["new", "star"]]) expect([...keptPlayers({ ...base, protectedPlayerIds, excludedPlayerIds }, own)]).toEqual([]);
  });
  it("changes nothing at all while nobody is kept: the planner gets the very same object", () => {
    for (const intent of [base, { ...base, protectedPlayerIds: ["star"], excludedPlayerIds: ["new"] }]) { expect(withKeep(intent, own)).toBe(intent); expect(carryKeep(intent, own)).toBe(intent); }
  });
  it("ticks and unticks, and gives back the plan as it was", () => {
    const intent = { ...base, excludedPlayerIds: ["new"] }, on = tickKeep(intent, own, "kept", can);
    expect([...keptPlayers(on, own)]).toEqual(["kept"]); expect(on.excludedPlayerIds).toEqual(["new", "rso:keep:kept"]); expect(on.protectedPlayerIds).toEqual([]);
    expect(tickKeep(on, own, "kept", can)).toEqual(intent);
  });
  it("stores the same list whichever box was ticked first, so two copies don't look different", () => {
    const one = tickKeep(tickKeep(base, own, "star", can), own, "kept", can), two = tickKeep(tickKeep(base, own, "kept", can), own, "star", can);
    expect(one).toEqual(two);
  });
  it("Keep and Drop exclude each other: the later tick wins, the others stay", () => {
    const drops = { ...base, protectedPlayerIds: toggleDrop(own, toggleDrop(own, [], "low", can), "kept", can) }, keep = tickKeep(drops, own, "kept", can);
    expect([...dropMarked(own, keep.protectedPlayerIds, can)]).toEqual(["low"]); expect([...keptPlayers(keep, own)]).toEqual(["kept"]);
    const back = tickDrop(tickKeep(keep, own, "star", can), own, "kept", can);
    expect([...dropMarked(own, back.protectedPlayerIds, can)].sort()).toEqual(["kept", "low"]); expect([...keptPlayers(back, own)]).toEqual(["star"]);
    expect([...keptPlayers(tickDrop(back, own, "kept", can), own)], "unticking Drop doesn't bring Keep back").toEqual(["star"]);
  });
  it("Keep on the only ticked player hands the choice back to the planner, without him", () => {
    const keep = tickKeep({ ...base, protectedPlayerIds: toggleDrop(own, [], "kept", can) }, own, "kept", can);
    expect(keep.protectedPlayerIds).toEqual([]); expect(withKeep(keep, own).protectedPlayerIds).toEqual(["kept"]);
  });
  it("a Drop tick or untick beside it is stored exactly as today", () => {
    const keep = tickKeep(base, own, "kept", can), on = tickDrop(keep, own, "low", can);
    expect(on.protectedPlayerIds).toEqual(toggleDrop(own, [], "low", can)); expect([...keptPlayers(on, own)]).toEqual(["kept"]); expect(tickDrop(on, own, "low", can)).toEqual(keep);
  });
  it("a player shown as ticked by an old protect list: Keep unticks him alone", () => {
    const old = { ...base, protectedPlayerIds: ["star"] }, keep = tickKeep(old, own, "kept", can);
    expect([...dropMarked(own, old.protectedPlayerIds, can)]).toEqual(["kept", "low", "high"]); expect([...dropMarked(own, keep.protectedPlayerIds, can)]).toEqual(["low", "high"]);
  });
  it("after an older page ticked Drop on a kept player, the Drop tick holds, and Keep is gone for good at the next tick", () => {
    const older = { ...tickKeep(tickKeep(base, own, "kept", can), own, "star", can), protectedPlayerIds: toggleDrop(own, [], "kept", can) };
    expect([...keptPlayers(older, own)]).toEqual(["star"]); expect(own.filter(id => userMarkedDrop({ id }, withKeep(older, own)))).toEqual(["kept"]);
    expect(carryKeep(older, own).excludedPlayerIds).toEqual(["rso:keep:star"]);
  });
  it("leaves with the player, and doesn't come back with him", () => {
    const keep = tickKeep(tickKeep(base, own, "kept", can), own, "star", can), after = carryKeep(keep, ["low", "star", "high"]);
    expect([...keptPlayers(after, own)]).toEqual(["star"]); expect(carryKeep(keep, []), "an empty roster is one not read yet").toBe(keep);
  });
});

describe("what the planner makes of it", () => {
  const keep = tickKeep(base, own, "kept", can), seen = withKeep(keep, own);
  it("never drops the one who is kept, and nobody becomes easier to drop", () => {
    expect(planned(base)).toContain("kept"); const drops = planned(seen); expect(drops).not.toContain("kept"); expect(drops).not.toContain("star"); expect(drops.size).toBeGreaterThan(0);
    const players = league().players, may = (intent: PlanIntent) => own.filter(id => dropEligible(players.find(row => row.id === id)!, intent, new Set()));
    expect(may(seen)).toEqual(may(base).filter(id => id !== "kept")); expect(own.filter(id => userMarkedDrop({ id }, seen))).toEqual([]);
  });
  it("holds beside ticked Drop boxes: exactly those ticked, no one else", () => {
    const both = withKeep(tickDrop(keep, own, "low", can), own); expect(own.filter(id => userMarkedDrop({ id }, both))).toEqual(["low"]); expect([...planned(both)]).toEqual(["low"]);
  });
  it("reading it twice is the same as once, and the stored plan isn't touched", () => {
    expect(withKeep(seen, own)).toEqual(seen); expect(keep.protectedPlayerIds).toEqual([]); expect(seen.excludedPlayerIds, "the planner never sees the entry itself").toEqual([]); expect(keep.excludedPlayerIds).toEqual(["rso:keep:kept"]);
  });
  it("a tick is a change of who may be dropped and of nothing else, so the plan on screen stays until the new one is there", () => {
    const real = { ...base, excludedPlayerIds: ["new"] }; for (const from of [real, { ...real, protectedPlayerIds: toggleDrop(own, [], "low", can) }]) { const { protectedPlayerIds: _a, ...before } = withKeep(from, own), { protectedPlayerIds: _b, ...after } = withKeep(tickKeep(from, own, "kept", can), own); expect(after).toEqual(before); }
    expect(protectionOnlyChange(withKeep(base, own), seen)).toBe(true);
  });
  it("a page that doesn't know Keep plans as if nobody were kept", () => {
    expect(plain(planRoster(league(), keep))).toBe(plain(planRoster(league(), base)));
  });
  it("the account stores and returns it unchanged", () => {
    const read = workspaceSchema.safeParse(JSON.parse(JSON.stringify({ ...defaultWorkspace(), intent: keep }))); expect(read.success).toBe(true); expect(read.data!.intent).toEqual(keep);
  });
});
