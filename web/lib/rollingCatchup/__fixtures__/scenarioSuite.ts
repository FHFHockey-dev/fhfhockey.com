// PRD section 7 through the real tick loop: seed, every input mutation alone and together, on both states of the
// unconfirmed stamp-integrity migration (G3). The pass check is always a rebuild from empty on the same inputs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasLocalPostgres } from "./localDatabase";
import { NO_DIFFERENCE } from "./reference";
import { INPUT_SCENARIOS } from "./scenarios";
import { openLab, openWorld, prepareInstalled, prepareSettled, type Lab } from "./world";

export const defineScenarioSuite = (label: string, stampTriggers: boolean) => describe.skipIf(!hasLocalPostgres)(label, () => {
  let lab: Lab, installed: string, settled: string;
  beforeAll(async () => {
    lab = await openLab();
    installed = await prepareInstalled(lab, stampTriggers);
    settled = await prepareSettled(lab, installed);
  }, 400_000);
  afterAll(async () => { await lab?.stop(); });

  it.each(INPUT_SCENARIOS.map((scenario) => [scenario.id, scenario.name, scenario] as const))("scenario %i: %s", async (_id, _name, scenario) => {
    const world = await openWorld(lab, settled);
    try {
      const later = await world.pairs("game_date > '2026-11-22'");
      await scenario.mutate(world.db.owner);
      const ticks = await world.drain();
      expect(ticks.map((tick) => tick.error), JSON.stringify(ticks.at(-1))).toEqual(ticks.map(() => null));
      expect(ticks.every((tick) => tick.telemetry.unitErrors === 0)).toBe(true);
      expect(await world.pairs("game_date > '2026-11-22'")).toEqual(later);
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
    } finally { await world.close(); }
  }, 180_000);

  it("all of them at once", async () => {
    const world = await openWorld(lab, settled);
    try {
      for (const scenario of INPUT_SCENARIOS) await scenario.mutate(world.db.owner);
      const ticks = await world.drain();
      expect(ticks.every((tick) => tick.error === null && tick.telemetry.unitErrors === 0)).toBe(true);
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
    } finally { await world.close(); }
  }, 180_000);
});
