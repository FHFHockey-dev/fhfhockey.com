// Keeps every edition-backed request of an open Rankings page (Matrix pages, side
// snapshot, Comparison) on one publication. The first answer picks it; later
// requests name it. The page moves only as a whole: when the visitor asks for the
// newest edition, or when the pinned one can no longer be served.

const EDITION_PATH = /^\/api\/v1\/contextual-rankings\/(matrix|comparison|snapshot)\?/;
const FORCED_MOVE_INTERVAL_MS = 60_000;

export type RankingEditionState = {
  /** Changes when the whole page moves; part of every edition-backed request key. */
  epoch: number;
  pinned: Readonly<Record<string, string>>;
  newer: Readonly<Record<string, string>>;
  /** Set after a move the visitor did not ask for: the edition that went away. */
  withdrawn: { season: string; date: string } | null;
};

type EditionInfo = { edition: string | null; newer: string | null; durable: boolean };

export const RANKING_EDITION_UNAVAILABLE_MESSAGE =
  "This rankings edition is no longer available. Try again in a minute.";

export const INITIAL_RANKING_EDITION_STATE: RankingEditionState = {
  epoch: 0, pinned: {}, newer: {}, withdrawn: null,
};

/** The season whose edition a request reads, or null when it is not edition-backed. */
export function rankingEditionSeason(path: string) {
  if (!EDITION_PATH.test(path)) return null;
  const params = new URLSearchParams(path.slice(path.indexOf("?") + 1));
  if (params.get("entity") !== "skaters" || params.get("strength") !== "5v5" ||
      params.has("window_scope")) return null;
  return params.get("season") || null;
}

function editionInfo(payload: unknown): EditionInfo | null {
  const body = payload as {
    meta?: { snapshotDate?: string | null; editionDate?: string; newerEditionDate?: string; sourceTable?: string };
    source?: { editionDate?: string; sourceTables?: string[] } | null;
  } | null;
  if (body?.meta) {
    return {
      edition: body.meta.editionDate ?? null,
      newer: body.meta.newerEditionDate ?? null,
      durable: body.meta.sourceTable === "entity_metric_rankings",
    };
  }
  if (!body?.source) return null;
  return {
    edition: body.source.editionDate ?? null,
    newer: null,
    durable: body.source.sourceTables?.[0] === "entity_metric_rankings",
  };
}

function dated(path: string, date: string) {
  return `${path}&as_of_date=${date}`;
}

export function createRankingEditionPin(now: () => number = Date.now) {
  let state = INITIAL_RANKING_EDITION_STATE;
  let lastForcedMove = Number.NEGATIVE_INFINITY;
  const listeners = new Set<() => void>();
  const update = (next: Partial<RankingEditionState>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };
  const moveAll = (
    pinned: RankingEditionState["pinned"],
    withdrawn: RankingEditionState["withdrawn"],
  ) => update({ epoch: state.epoch + 1, pinned, newer: {}, withdrawn });

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    // Name the newer edition outright: a server may still remember the older one.
    showNewest: () => moveAll({ ...state.pinned, ...state.newer }, null),
    async load<T>(path: string, fetcher: (path: string) => Promise<T>): Promise<T> {
      const season = rankingEditionSeason(path);
      if (!season) return fetcher(path);
      const { epoch } = state;
      const sentPin = state.pinned[season];
      let payload = await fetcher(sentPin ? dated(path, sentPin) : path);
      // The page has moved on: this answer belongs to a key nothing shows any more.
      if (state.epoch !== epoch) return payload;

      let info = editionInfo(payload);
      let pin = state.pinned[season];
      if (!pin) {
        if (info?.edition) update({ pinned: { ...state.pinned, [season]: info.edition } });
        return payload;
      }
      if (!sentPin && info && info.edition !== pin) {
        // Sent before the pin existed and answered from another edition: ask again.
        payload = await fetcher(dated(path, pin));
        if (state.epoch !== epoch) return payload;
        info = editionInfo(payload);
        pin = state.pinned[season];
      }
      // Views without durable rows come from game rows, not from an edition.
      if (info && info.edition !== pin && (info.edition || info.durable)) {
        if (now() - lastForcedMove >= FORCED_MOVE_INTERVAL_MS) {
          lastForcedMove = now();
          moveAll({}, { season, date: pin });
        }
        // Never show it beside the other parts, even when a move was too recent.
        throw new Error(RANKING_EDITION_UNAVAILABLE_MESSAGE);
      }
      if (info?.newer && info.newer !== state.newer[season]) {
        update({ newer: { ...state.newer, [season]: info.newer } });
      }
      return payload;
    },
  };
}

export type RankingEditionPin = ReturnType<typeof createRankingEditionPin>;

/** One pin per SWR cache, so the pin lives exactly as long as the answers it covers. */
const pins = new WeakMap<object, RankingEditionPin>();
export function rankingEditionPinFor(cache: object) {
  let pin = pins.get(cache);
  if (!pin) pins.set(cache, (pin = createRankingEditionPin()));
  return pin;
}

/** The request key: the plain path until the page moves, then a new key per move. */
export function rankingEditionKey(path: string | null, epoch: number) {
  return path && epoch > 0 && rankingEditionSeason(path) ? `${path}#edition-${epoch}` : path;
}

export function rankingEditionPath(key: string) {
  return key.replace(/#edition-\d+$/, "");
}
