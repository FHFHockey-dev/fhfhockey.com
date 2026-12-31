import { describe, expect, it } from "vitest";
import { hasTrendsView, readTrendsView, trendsViewQueryKey, writeTrendsView, type TrendsView } from "./trendsUrlState";

describe("movement address contract", () => {
  it.each<TrendsView>([
    { tab: "teams", category: "penaltyKill", entity: "CAR" },
    { tab: "teams", category: "offense", entity: null },
    { tab: "skaters", category: "powerPlayTime", position: "all", window: 20, entity: "1234" },
    { tab: "skaters", category: "timeOnIce", position: "defense", window: 1, entity: null },
    { tab: "goalies" },
  ])("round-trips an active movement view without rewriting unrelated parameters: %j", view => {
    const before = { date: "2026-04-08", keep: ["a", "b"], tab: "skaters", category: "shotsPer60", position: "forward", window: "3", entity: "1" };
    const next = writeTrendsView(before, view);
    expect(readTrendsView(next)).toEqual(view);
    expect(next.date).toBe(before.date); expect(next.keep).toEqual(before.keep);
    expect(before.entity).toBe("1");
    if (view.tab === "goalies") expect(Object.keys(next).sort()).toEqual(["date", "keep", "tab"]);
    if (view.tab === "teams") expect(next.position).toBeUndefined();
  });
  it("rejects repeated or non-canonical values and falls back per active tab", () => {
    expect(readTrendsView({ tab: ["skaters", "teams"], category: ["defense"], entity: ["CAR"] }))
      .toEqual({ tab: "teams", category: "offense", entity: null });
    expect(readTrendsView({ tab: "skaters", category: ["ixgPer60"], position: "goalies", window: "03", entity: "9007199254740992" }))
      .toEqual({ tab: "skaters", category: "shotsPer60", position: "forward", window: 3, entity: null });
    expect(readTrendsView({ tab: "goalies", entity: "1", category: "savePct", window: "10", position: "all" })).toEqual({ tab: "goalies" });
  });
  it("tracks only movement query changes, not unrelated date or duplicate router renders", () => {
    expect(hasTrendsView({ date: "2026-04-08" })).toBe(false);
    expect(hasTrendsView({ tab: "unknown" })).toBe(true);
    expect(trendsViewQueryKey({ date: "2026-04-08", tab: "teams" })).toBe(trendsViewQueryKey({ date: "2026-04-09", tab: "teams" }));
    expect(trendsViewQueryKey({ tab: "teams", entity: "CAR" })).not.toBe(trendsViewQueryKey({ tab: "teams", entity: ["CAR"] }));
  });
});
