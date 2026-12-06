import { describe, expect, it } from "vitest";
import { observeRetainedGoalie, type ShotExpectations } from "./retainedGoalie";
import packet from "./retainedGoalieGames.json";

const [seattle, vancouver] = packet.games;
const [daccord, grubauer] = seattle.goalies;
const facedIds = [58, 158, 290, 401, 481, 485, 499, 548, 561, 574, 597, 835, 846, 864, 874, 897, 995, 1004];
// Disposable arithmetic control. These probabilities have no empirical model behind them.
const matched: ShotExpectations = {
  gameId: 2026020399, goalieId: 8478916, modelVersion: "test-only", population: "guarded_on_target",
  shots: facedIds.map(eventId => ({ eventId, saveProbability: eventId === 58 ? 0.75 : 0.95 })).reverse(),
};

describe("retained VuDu goalie observations", () => {
  it("reconciles Daccord’s guarded events and corrected workload without inventing an expectation", () => {
    const o = observeRetainedGoalie(seattle, daccord);
    expect(o).toMatchObject({ role: "Starter", toiSeconds: 3407, emptyNetIds: [310], expectedSaves: null, gap: null });
    expect(o.shots.map(s => s.eventId)).toEqual(facedIds);
    expect(o.shots.filter(s => s.typeDescKey === "goal").map(s => s.eventId)).toEqual([874, 897]);
    expect(o.observedRate).toBeCloseTo(16 / 18);
    expect(o.meanDistance).toBeCloseTo(38.12414, 4);
  });

  it("keeps a dressed goalie with no appearance distinct from missing plays for a starter", () => {
    expect(observeRetainedGoalie(seattle, grubauer)).toMatchObject({
      role: "No appearance", toiSeconds: 0, shots: [], observedRate: null, meanDistance: null, gap: null,
      gapReason: "No guarded shots faced.",
    });
    expect(observeRetainedGoalie(vancouver, vancouver.goalies[0])).toMatchObject({
      role: "Starter", toiSeconds: 3600, observedRate: 25 / 30, meanDistance: null, gap: null,
      gapReason: "Missing retained play-by-play.",
    });
  });

  it("joins by event identity and computes expected minus observed saves per 100 only for a complete match", () => {
    const o = observeRetainedGoalie(seattle, daccord, matched);
    expect(o.expectedSaves).toBeCloseTo(16.9);
    expect(o.gap).toBeCloseTo(5);
  });

  it.each([
    { population: "unblocked_attempts" }, { population: "forward_forge_sv_pct" },
    { gameId: 2026020310 }, { goalieId: grubauer.playerId }, { modelVersion: "" },
    { shots: matched.shots.slice(1) },
    { shots: [{ ...matched.shots[0], eventId: 310 }, ...matched.shots.slice(1)] },
    { shots: [matched.shots[1], ...matched.shots.slice(1)] },
    { shots: [{ ...matched.shots[0], saveProbability: 1.1 }, ...matched.shots.slice(1)] },
  ])("withholds the gap for incompatible expectations %#", override => {
    expect(observeRetainedGoalie(seattle, daccord, { ...matched, ...override }).gap).toBeNull();
  });

  it("refuses mismatched counts or net occupancy and excludes shootouts", () => {
    const events = seattle.events!;
    for (const changed of [events.filter(s => s.eventId !== 58),
      events.map(s => s.eventId === 58 ? { ...s, situationCode: "1550" } : s), [...events, events[0]]]) {
      expect(observeRetainedGoalie({ ...seattle, events: changed }, daccord, matched).gap).toBeNull();
    }
    const shootout = { ...events[0], eventId: 9001, periodType: "SO" };
    expect(observeRetainedGoalie({ ...seattle, events: [...events, shootout] }, daccord, matched).gap).toBeCloseTo(5);
  });
});
