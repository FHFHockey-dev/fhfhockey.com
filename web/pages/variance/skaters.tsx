import Head from "next/head";
import Link from "next/link";
import { useEffect, useState } from "react";

import supabase from "lib/supabase";
import { DEFAULT_SUPABASE_FILTER_CHUNK_SIZE } from "lib/supabase/pagination";
import SkaterList from "components/SkaterPage/SkaterList";
import Spinner from "components/Spinner/Spinner";
import {
  fetchSeasonSkaterRows,
  type SkaterDaysProgress
} from "components/SkaterPage/seasonSkaterRows";
import type {
  SkaterGameRow,
  SkaterWeek,
  YahooSkaterRow
} from "components/SkaterPage/skaterTypes";

import styles from "./variance.module.scss";

const YAHOO_SKATER_SELECT_FIELDS = [
  "player_key",
  "season",
  "player_name",
  "full_name",
  "percent_ownership",
  "ownership_timeline:normalized_ownership_timeline",
  "draft_analysis",
  "average_draft_pick",
  "average_draft_round",
  "average_draft_cost",
  "percent_drafted"
].join(",");

const INITIAL_PAGE_SIZE = 200;
// Keep the previous Yahoo identity batches on the complete, same-ordered WGO rows.
const PAGE_SIZE = 1000;

type YahooSkaterHistory = Omit<YahooSkaterRow, "player_id"> & {
  player_key: string | null;
};

async function fetchLatestSeasonId() {
  const { data: totalsData, error: totalsError } = await supabase
    .from("wgo_skater_stats_totals")
    .select("season")
    .not("season", "is", null)
    .order("season", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!totalsError) {
    const parsedSeasonId = Number(totalsData?.season);
    if (Number.isFinite(parsedSeasonId)) {
      return parsedSeasonId;
    }
  }

  const { data, error } = await supabase
    .from("wgo_skater_stats")
    .select("season_id")
    .not("season_id", "is", null)
    .order("season_id", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw totalsError ?? error;
  }

  return typeof data?.season_id === "number" ? data.season_id : null;
}

function getYahooSeasonFromNhlSeasonId(seasonId: number) {
  return Number.parseInt(String(seasonId).slice(0, 4), 10);
}

function getYahooSeasonStringFromNhlSeasonId(seasonId: number) {
  return String(seasonId).slice(0, 4);
}

type YahooMapping = {
  nhl_player_id: string | null;
  yahoo_player_id: string | null;
};

type YahooIdentity = {
  owners: Set<string | null>;
  inSeason: boolean;
  row?: YahooSkaterRow;
};

// Even a partial reply can expose a conflict. Commit new matches only after
// every chunk of all three reads has passed its exact-count check.
async function readYahooChunks<T>(
  values: Iterable<string>,
  read: (ids: string[]) => PromiseLike<{
    data: T[] | null;
    error: unknown;
    count: number | null;
  }>,
  observe: (row: T) => void
) {
  const ids = Array.from(new Set(values));
  const size = DEFAULT_SUPABASE_FILTER_CHUNK_SIZE;
  for (let start = 0; start < ids.length; start += size) {
    const { data, error, count } = await read(ids.slice(start, start + size));
    if (error) throw error;
    if (Array.isArray(data)) data.forEach(observe);
    if (!Array.isArray(data) || data.length !== count) {
      throw new Error("Incomplete Yahoo skater response");
    }
  }
}

function fetchYahooMappings(
  column: "nhl_player_id" | "yahoo_player_id",
  ids: Iterable<string>,
  observe: (row: YahooMapping) => void
) {
  return readYahooChunks(ids, (chunk) =>
    supabase
      .from("yahoo_nhl_player_map_read")
      .select("nhl_player_id, yahoo_player_id", { count: "exact" })
      .in(column, chunk),
    observe
  );
}

// Repeated identical mappings are harmless. A conflict stays unresolved.
function recordUnique<T>(
  index: Map<string, T | null>,
  key: string,
  value: T | null
) {
  index.set(key, index.has(key) && index.get(key) !== value ? null : value);
}

async function fetchYahooSkaterRowsForNhlPlayerIds(
  seasonId: number,
  nhlPlayerIds: number[],
  identities: Map<string, YahooIdentity>
) {
  const nhlIds = new Set(nhlPlayerIds.map(String));
  const batch = new Map<string, YahooIdentity>();
  await fetchYahooMappings("nhl_player_id", nhlIds, (link) => {
    const { nhl_player_id: id, yahoo_player_id: key } = link;
    if (!id || !nhlIds.has(id) || !key || !/^\d+\.p\.\d+$/.test(key)) return;
    const identity = identities.get(key) ?? { owners: new Set<string | null>(), inSeason: false };
    identity.owners.add(id);
    identities.set(key, identity);
    batch.set(key, identity);
  });

  // The map spans seasons. Only keys with a row in this season compete.
  const season = getYahooSeasonFromNhlSeasonId(seasonId);
  const byKey = new Map<string, YahooSkaterHistory | null>();
  await readYahooChunks(batch.keys(), (chunk) =>
    supabase
      .from("yahoo_players_with_normalized_history")
      .select(YAHOO_SKATER_SELECT_FIELDS, { count: "exact" })
      .eq("season", season)
      .in("player_key", chunk),
    (data) => {
      const row = data as unknown as YahooSkaterHistory;
      const key = row.player_key;
      if (row.season !== season || !key) return;
      const identity = batch.get(key);
      if (!identity) return;
      identity.inSeason = true;
      recordUnique(byKey, key, row);
    }
  );

  // A reverse reply can expose a second key for a skater on any game page.
  const confirmed = new Map<string, string>();
  await fetchYahooMappings("yahoo_player_id", byKey.keys(), (link) => {
    const { nhl_player_id: id, yahoo_player_id: key } = link;
    if (!key || !byKey.has(key)) return;
    const identity = batch.get(key);
    if (!identity) return;
    identity.owners.add(id);
    if (id && nhlIds.has(id)) confirmed.set(key, id);
  });

  for (const [key, id] of confirmed) {
    const row = byKey.get(key);
    const identity = batch.get(key);
    if (row && identity?.owners.size === 1) {
      identity.row = { ...row, player_id: Number(id) };
    }
  }
}

// Rebuild both directions for the entire load, including disputed keys.
// A later page can withdraw the last previously displayed match.
function verifiedYahooRows(identities: Map<string, YahooIdentity>) {
  const byPlayer = new Map<string, YahooIdentity | null>();
  for (const identity of identities.values()) {
    if (!identity.inSeason) continue;
    for (const id of identity.owners) {
      if (id) recordUnique(byPlayer, id, identity);
    }
  }
  const rows: YahooSkaterRow[] = [];
  for (const identity of byPlayer.values()) {
    if (identity?.row && identity.owners.size === 1) rows.push(identity.row);
  }
  return rows;
}

async function fetchYahooMatchupWeeks(seasonId: number) {
  const yahooSeason = getYahooSeasonStringFromNhlSeasonId(seasonId);
  const { data, error } = await supabase
    .from("yahoo_matchup_weeks")
    .select("season, week, start_date, end_date")
    .eq("season", yahooSeason)
    .order("week", { ascending: true });

  if (error) {
    throw error;
  }

  return (
    (data ?? []) as Array<{
      season: string | number | null;
      week: number | null;
      start_date: string | null;
      end_date: string | null;
    }>
  )
    .filter(
      (week) =>
        week.week !== null && week.start_date !== null && week.end_date !== null
    )
    .map(
      (week): SkaterWeek => ({
        key: `${week.season ?? yahooSeason}:${week.week}`,
        season: week.season,
        weekNumber: week.week,
        startDate: week.start_date as string,
        endDate: week.end_date as string
      })
    );
}

export default function VarianceSkatersPage() {
  const [gameRows, setGameRows] = useState<SkaterGameRow[]>([]);
  const [seasonId, setSeasonId] = useState<number | null>(null);
  const [yahooRows, setYahooRows] = useState<YahooSkaterRow[]>([]);
  const [matchupWeeks, setMatchupWeeks] = useState<SkaterWeek[]>([]);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<SkaterDaysProgress | null>(null);
  const [retry, setRetry] = useState(0);
  const [yahooIncomplete, setYahooIncomplete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loadController = new AbortController();
    const loadedPlayerIds = new Set<number>();
    const yahooIdentities = new Map<string, YahooIdentity>();

    const collectNewPlayerIds = (rows: SkaterGameRow[]) => {
      const nextPlayerIds: number[] = [];

      rows.forEach((row) => {
        if (
          typeof row.player_id !== "number" ||
          !Number.isSafeInteger(row.player_id) ||
          row.player_id <= 0
        ) {
          return;
        }

        if (!loadedPlayerIds.has(row.player_id)) {
          loadedPlayerIds.add(row.player_id);
          nextPlayerIds.push(row.player_id);
        }
      });

      return nextPlayerIds;
    };

    const loadYahooRowsForPlayers = async (
      nextSeasonId: number,
      playerIds: number[]
    ) => {
      if (playerIds.length === 0) return;

      try {
        await fetchYahooSkaterRowsForNhlPlayerIds(
          nextSeasonId,
          playerIds,
          yahooIdentities
        );
      } catch (yahooError) {
        if (!cancelled) setYahooIncomplete(true);
        console.warn("Yahoo skater context is unavailable:", yahooError);
      }
      if (!cancelled) setYahooRows(verifiedYahooRows(yahooIdentities));
    };

    const loadRows = async () => {
      setLoading(true);
      setProgress(null);
      setYahooIncomplete(false);
      setError(null);
      setGameRows([]);
      setYahooRows([]);
      setMatchupWeeks([]);

      try {
        const latestSeasonId = await fetchLatestSeasonId();

        if (!latestSeasonId) {
          throw new Error("No skater season is available.");
        }

        // No leaderboard is mounted until the entire observed date range has
        // passed the bounded daily reader. Keep Yahoo reads out of that pool.
        const fullRows = await fetchSeasonSkaterRows(supabase, latestSeasonId, {
          onProgress: (next) => { if (!cancelled) setProgress(next); },
          isCancelled: () => cancelled,
          signal: loadController.signal
        });
        if (cancelled) return;
        if (!fullRows.length) {
          setError("No skater game rows are available for this season.");
          return;
        }
        const nextMatchupWeeks = await fetchYahooMatchupWeeks(latestSeasonId).catch((weekError) => {
          console.warn("Yahoo matchup weeks are unavailable:", weekError);
          return [] as SkaterWeek[];
        });
        // Retain the old 200/1000 row partition and sequential Yahoo identity
        // processing; changing it can change proof against conflicting replies.
        for (let start = 0; start < fullRows.length && !cancelled;) {
          const end = Math.min(fullRows.length, start + (start === 0 ? INITIAL_PAGE_SIZE : PAGE_SIZE));
          await loadYahooRowsForPlayers(latestSeasonId, collectNewPlayerIds(fullRows.slice(start, end)));
          start = end;
        }
        if (!cancelled) {
          setSeasonId(latestSeasonId);
          setMatchupWeeks(nextMatchupWeeks);
          setGameRows(fullRows);
        }
      } catch (loadError) {
        console.error("Error loading skater variance rows:", loadError);
        if (!cancelled) {
          setError("Season rankings could not be loaded completely. Try again.");
          setGameRows([]);
          setYahooRows([]);
          setMatchupWeeks([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    loadRows();

    return () => {
      cancelled = true;
      loadController.abort();
    };
  }, [retry]);

  return (
    <>
      <Head>
        <title>Variance Skaters | FHFHockey</title>
        <meta
          name="description"
          content="Skater variance leaderboard with ownership and ADP valuation."
        />
      </Head>

      <main className={styles.page}>
        <header className={styles.hero}>
          <p className={styles.eyebrow}>Variance</p>
          <h1 className={styles.title}>Skaters</h1>
          <p className={styles.description}>
            Weekly fantasy-point variance, peer-bucket value, and standard
            skater metrics from existing game rows.
          </p>
          <Link className={styles.backLink} href="/variance">
            Back to Variance
          </Link>
        </header>

        {loading ? (
          <div className={styles.loadingState}>
            <Spinner center />
            <p className={styles.statusText} role="status">Loading season rankings…{progress ? ` ${progress.daysDone} of ${progress.totalDays} days` : ""}</p>
          </div>
        ) : error ? (
          <div className={styles.loadingState}>
            <p className={styles.statusText} role="alert">{error}</p>
            <button type="button" className={styles.segmentButton} onClick={() => { setLoading(true); setProgress(null); setError(null); setRetry(value => value + 1); }}>Try again</button>
          </div>
        ) : (
          <>
            {yahooIncomplete ? (
              <p className={styles.statusText} role="status">
                Some Yahoo data could not be loaded. Ownership and ADP may be incomplete.
              </p>
            ) : null}
            <SkaterList
              seasonId={seasonId}
              gameRows={gameRows}
              yahooRows={yahooRows}
              matchupWeeks={matchupWeeks}
            />
          </>
        )}
      </main>
    </>
  );
}
