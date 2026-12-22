import { useEffect, useRef, useState } from "react";
import moment from "moment";

import Fetch from "lib/cors-fetch";

type UseHomepageGamesArgs = {
  initialGames: any[];
  nextGameDate: string;
  /** When the server built initialGames; the page itself may be cached. */
  initialUpdatedAt?: string;
};

type Slate = { date: string; games: any[]; updatedAt: string };

export function useHomepageGames({
  initialGames,
  nextGameDate,
  initialUpdatedAt
}: UseHomepageGamesArgs) {
  const [currentDate, setCurrentDate] = useState(() =>
    moment().format("YYYY-MM-DD")
  );
  // The last good response, tied to its date so it can never stand in for another day.
  const [slate, setSlate] = useState<Slate | null>(() =>
    currentDate === nextGameDate
      ? {
          date: currentDate,
          games: initialGames,
          updatedAt: initialUpdatedAt ?? new Date().toISOString()
        }
      : null
  );
  const slateRef = useRef(slate);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<{ date: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // Revalidate a slate that is already on screen without removing its cards.
    const hasGamesForDate = () =>
      slateRef.current?.date === currentDate && slateRef.current.games.length > 0;
    const accept = (games: any[]) => {
      if (cancelled) return;
      const next = { date: currentDate, games, updatedAt: new Date().toISOString() };
      slateRef.current = next;
      setSlate(next);
      setFailure(null);
    };
    const reject = (message: string) => {
      if (!cancelled) setFailure({ date: currentDate, message });
    };

    const fetchGamesForDate = async () => {
      try {
        setLoading(!hasGamesForDate());
        const res = await fetch(`/api/v1/games?date=${currentDate}`);
        if (!res.ok) {
          let message = `Slate request failed (${res.status}).`;
          try {
            const body = await res.json();
            if (typeof body?.error === "string") {
              message = body.error;
            }
          } catch {
            // Preserve the status-based fallback message.
          }
          reject(message);
          return;
        }
        const data = await res.json();
        // The games route also answers [] when its upstream body is malformed, so an
        // empty answer for a date that has games is not proof they are gone.
        if (!Array.isArray(data) || (data.length === 0 && hasGamesForDate())) {
          reject("Unable to refresh the slate.");
          return;
        }

        const liveGamePromises = data
          .filter((game) => game.gameState === "LIVE")
          .map(async (game) => {
            const liveDataResponse = await Fetch(
              `https://api-web.nhle.com/v1/gamecenter/${game.id}/landing`
            );
            const liveData = await liveDataResponse.json();

            return {
              id: game.id,
              clock: liveData.clock || null,
              periodDescriptor: liveData.periodDescriptor || null,
              homeShotsOnGoal:
                typeof liveData?.homeTeam?.sog === "number"
                  ? liveData.homeTeam.sog
                  : null,
              awayShotsOnGoal:
                typeof liveData?.awayTeam?.sog === "number"
                  ? liveData.awayTeam.sog
                  : null,
              shotsUpdatedAt: new Date().toISOString()
            };
          });

        const liveGamesData = await Promise.all(liveGamePromises);

        const updatedGames = data.map((game) => {
          const overlay = liveGamesData.find((liveGame) => liveGame.id === game.id);
          if (overlay) {
            return {
              ...game,
              clock:
                overlay.clock ||
                game.clock ||
                (typeof game.timeRemaining === "string" ||
                typeof game.inIntermission === "boolean"
                  ? {
                      timeRemaining: game.timeRemaining,
                      inIntermission: game.inIntermission
                    }
                  : null),
              periodDescriptor:
                overlay.periodDescriptor ||
                game.periodDescriptor ||
                (game.period || game.periodType
                  ? { number: game.period, periodType: game.periodType }
                  : null),
              // Official SOG replaces the stored pair only as a pair: one
              // official side never sits beside one stored side (rule 23).
              analytics: {
                ...(game.analytics || {}),
                ...(overlay.homeShotsOnGoal != null &&
                overlay.awayShotsOnGoal != null
                  ? {
                      homeShotsOnGoal: overlay.homeShotsOnGoal,
                      awayShotsOnGoal: overlay.awayShotsOnGoal,
                      shotsUpdatedAt: overlay.shotsUpdatedAt
                    }
                  : {})
              }
            };
          }

          const clockFromSchedule =
            typeof game.timeRemaining === "string" ||
            typeof game.inIntermission === "boolean"
              ? {
                  timeRemaining: game.timeRemaining,
                  inIntermission: game.inIntermission
                }
              : null;
          const periodDescriptorFromSchedule =
            game.periodDescriptor ||
            (game.period || game.periodType
              ? { number: game.period, periodType: game.periodType }
              : null);

          return {
            ...game,
            clock: game.clock || clockFromSchedule || null,
            periodDescriptor: periodDescriptorFromSchedule || null
          };
        });

        let gamesWithRecords = updatedGames;
        try {
          const standingsNowResp = await Fetch(
            "https://api-web.nhle.com/v1/standings/now"
          );
          const standingsNow = await standingsNowResp.json();
          const recordsByAbbrev: Record<string, string> = {};

          if (standingsNow && Array.isArray(standingsNow.standings)) {
            standingsNow.standings.forEach((row: any) => {
              const abbr = row?.teamAbbrev?.default;
              const wins = row?.wins ?? 0;
              const losses = row?.losses ?? 0;
              const otl = row?.otLosses ?? 0;
              if (abbr) recordsByAbbrev[abbr] = `${wins}-${losses}-${otl}`;
            });
          }

          gamesWithRecords = updatedGames.map((game: any) => {
            const homeAbbrev = game?.homeTeam?.abbrev;
            const awayAbbrev = game?.awayTeam?.abbrev;
            const homeRecord =
              typeof game?.homeTeam?.record === "string" && game.homeTeam.record
                ? game.homeTeam.record
                : homeAbbrev
                  ? recordsByAbbrev[homeAbbrev] || ""
                  : "";
            const awayRecord =
              typeof game?.awayTeam?.record === "string" && game.awayTeam.record
                ? game.awayTeam.record
                : awayAbbrev
                  ? recordsByAbbrev[awayAbbrev] || ""
                  : "";

            return {
              ...game,
              homeTeam: { ...game.homeTeam, record: homeRecord },
              awayTeam: { ...game.awayTeam, record: awayRecord }
            };
          });
        } catch (error) {
          console.warn("standings/now fetch failed; records may be missing", error);
        }

        accept(gamesWithRecords);
      } catch (error) {
        console.warn("Error fetching homepage games:", error);
        reject(
          error instanceof Error ? error.message : "Unable to refresh the slate."
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void fetchGamesForDate();

    return () => {
      cancelled = true;
    };
  }, [currentDate, attempt]);

  // Read on every render: a page left open past midnight must not call yesterday "Today's".
  const today = moment();
  const gamesHeaderText =
    currentDate === today.format("YYYY-MM-DD")
      ? "Today's"
      : currentDate === today.clone().subtract(1, "days").format("YYYY-MM-DD")
        ? "Yesterday's"
        : currentDate === today.clone().add(1, "days").format("YYYY-MM-DD")
          ? "Tomorrow's"
          : "Upcoming";

  const changeDate = (days: number) => {
    setCurrentDate((prevDate) =>
      moment(prevDate).add(days, "days").format("YYYY-MM-DD")
    );
  };

  const shown = slate?.date === currentDate ? slate : null;
  const games = shown?.games ?? [];
  const failed = failure?.date === currentDate;

  return {
    currentDate,
    games,
    gamesHeaderText,
    changeDate,
    loading,
    /** Set only when there is nothing to show; otherwise the kept slate is notUpdated. */
    error: failed && games.length === 0 ? failure!.message : null,
    notUpdated: failed && games.length > 0,
    retry: () => setAttempt((value) => value + 1),
    lastUpdatedAt: failed && games.length === 0 ? null : shown?.updatedAt ?? null
  };
}
