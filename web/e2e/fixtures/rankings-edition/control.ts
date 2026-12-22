import { clearEntityMetricRankingReaderCachesForTests } from "lib/rankings/entityMetricRankingReader";
import { clearPlayerMatrixSurfaceCachesForTests } from "lib/rankings/playerMatrix";
import { clearContextualRankingsQueryCachesForTests } from "lib/rankings/rankingQueries";
import { changeDuringBuilds, publish, reset, withdraw } from "./db";

const actions: Record<string, (dates: string[]) => void> = {
  reset,
  publish: (dates) => dates.forEach(publish),
  withdraw: (dates) => dates.forEach(withdraw),
  "change-during-builds": changeDuringBuilds,
};

export function control({ action, dates }: { action: string; dates: string[] }) {
  if (!actions[action]) throw new Error(`Unknown fixture action: ${action}`);
  actions[action](dates);
  clearPlayerMatrixSurfaceCachesForTests();
  clearEntityMetricRankingReaderCachesForTests();
  clearContextualRankingsQueryCachesForTests();
}
