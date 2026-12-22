import { describe, expect, it, vi } from "vitest";
import {
  RANKING_EDITION_UNAVAILABLE_MESSAGE,
  createRankingEditionPin,
  rankingEditionKey,
  rankingEditionPath,
  rankingEditionSeason,
} from "./editionPin";

const OLD = "2026-12-20", NEW = "2026-12-21";
const query = "entity=skaters&season=20262027&strength=5v5";
const path = (name: string, extra = "") => `/api/v1/contextual-rankings/${name}?${query}${extra}`;
const matrix = (editionDate?: string, newerEditionDate?: string, sourceTable = "entity_metric_rankings") =>
  ({ meta: { sourceTable, editionDate, newerEditionDate } });
const source = (editionDate?: string) => ({ source: { editionDate, sourceTables: ["entity_metric_rankings"] } });
const pinDate = (pin: ReturnType<typeof createRankingEditionPin>) => pin.getState().pinned["20262027"];

describe("rankings edition pin", () => {
  it("covers only current-season-scope 5v5 skater requests", () => {
    for (const name of ["matrix", "comparison", "snapshot"]) expect(rankingEditionSeason(path(name))).toBe("20262027");
    expect(rankingEditionSeason(path("trending"))).toBeNull();
    expect(rankingEditionSeason(path("matrix", "&window_scope=cross_season"))).toBeNull();
    expect(rankingEditionSeason(path("matrix").replace("5v5", "pp"))).toBeNull();
    expect(rankingEditionSeason(path("comparison").replace("skaters", "goalies"))).toBeNull();
    expect(rankingEditionKey(path("matrix"), 0)).toBe(path("matrix"));
    expect(rankingEditionPath(rankingEditionKey(path("matrix"), 3)!)).toBe(path("matrix"));
    expect(rankingEditionKey(path("trending"), 3)).toBe(path("trending"));
  });

  it("lets the first answer choose, then names that edition in every request", async () => {
    const pin = createRankingEditionPin();
    const fetcher = vi.fn(async (url: string) => url.includes("matrix") ? matrix(OLD) : source(OLD));
    await pin.load(path("matrix"), fetcher);
    await pin.load(path("comparison", "&player_ids=1"), fetcher);
    await pin.load(path("matrix", "&page=2"), fetcher);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      path("matrix"), path("comparison", "&player_ids=1&as_of_date=" + OLD), path("matrix", "&page=2&as_of_date=" + OLD),
    ]);
  });

  it("asks again when a parallel first request was answered from another edition", async () => {
    const pin = createRankingEditionPin();
    const fetcher = vi.fn(async (url: string) =>
      url.includes("matrix") ? matrix(OLD) : source(url.includes("as_of_date") ? OLD : NEW));
    const [, snapshot] = await Promise.all([pin.load(path("matrix"), fetcher), pin.load(path("snapshot"), fetcher)]);
    expect(snapshot).toEqual(source(OLD));
    expect(fetcher.mock.calls.at(-1)![0]).toBe(path("snapshot", "&as_of_date=" + OLD));
    expect(pin.getState().epoch).toBe(0);
  });

  it("reports a newer edition without moving, then moves everything on request", async () => {
    const pin = createRankingEditionPin();
    await pin.load(path("matrix"), async () => matrix(OLD));
    await pin.load(path("matrix", "&page=2"), async () => matrix(OLD, NEW));
    expect(pin.getState()).toMatchObject({ epoch: 0, newer: { "20262027": NEW } });
    expect(pinDate(pin)).toBe(OLD);
    pin.showNewest();
    expect(pin.getState()).toMatchObject({ epoch: 1, newer: {}, withdrawn: null });
    const fetcher = vi.fn(async () => matrix(NEW));
    await pin.load(path("matrix"), fetcher);
    expect(fetcher).toHaveBeenCalledWith(path("matrix", "&as_of_date=" + NEW));
  });

  it("ignores a late answer from before the move", async () => {
    const pin = createRankingEditionPin();
    let answer!: (value: unknown) => void;
    const late = pin.load(path("matrix"), () => new Promise((resolve) => { answer = resolve; }));
    pin.showNewest(); answer(matrix(OLD)); await late;
    expect(pinDate(pin)).toBeUndefined();
  });

  it("never returns another edition when the pinned one is gone; moves once, then waits", async () => {
    let clock = 0;
    const pin = createRankingEditionPin(() => clock);
    const lose = () => pin.load(path("comparison"), async () => source("2026-12-19"));
    await pin.load(path("matrix"), async () => matrix(OLD));
    await expect(lose()).rejects.toThrow(RANKING_EDITION_UNAVAILABLE_MESSAGE);
    expect(pin.getState()).toMatchObject({ epoch: 1, pinned: {}, withdrawn: { season: "20262027", date: OLD } });
    await pin.load(path("matrix"), async () => matrix(OLD)); // a server that still remembers it
    await expect(lose()).rejects.toThrow(RANKING_EDITION_UNAVAILABLE_MESSAGE);
    expect(pin.getState().epoch).toBe(1);
    clock = 60_000;
    await expect(lose()).rejects.toThrow(RANKING_EDITION_UNAVAILABLE_MESSAGE);
    expect(pin.getState().epoch).toBe(2);
    // Durable rows without a complete edition are not the pinned edition either.
    await pin.load(path("matrix"), async () => matrix(OLD));
    await expect(pin.load(path("snapshot"), async () => source(undefined))).rejects.toThrow();
  });

  it("does not pin seasons without editions, and accepts views built from game rows", async () => {
    const pin = createRankingEditionPin();
    const fetcher = vi.fn(async (_url: string) => matrix(undefined));
    await pin.load(path("matrix"), fetcher); await pin.load(path("matrix", "&page=2"), fetcher);
    expect(fetcher.mock.calls.every(([url]) => !url.includes("as_of_date"))).toBe(true);
    await pin.load(path("matrix"), async () => matrix(OLD));
    const rolling = matrix(undefined, undefined, "rolling_player_game_metrics");
    expect(await pin.load(path("matrix"), async () => rolling)).toBe(rolling);
    expect(pin.getState().epoch).toBe(0);
  });
});
