import { useEffect, useRef, useState } from "react";
import moment from "moment";

import Fetch from "lib/cors-fetch";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import { viewerDay } from "lib/viewerDay";
import { placeHomepageGames, type HomepageGamePlaces } from "./homepageGamePresentation";
import {
  applyLiveScores,
  isLiveOrDue,
  isLiveRefreshDue,
  isLiveSlateDate,
  isPastSlateDate,
  nextLiveCheckAt
} from "lib/homepageLiveScores";

type UseHomepageGamesArgs = {
  initialGames: any[];
  nextGameDate: string;
  /** When the server built initialGames; the page itself may be cached. */
  initialUpdatedAt?: string;
  /** The server looked and found no games on its day; false when it could not tell. */
  noGamesOnServedDay?: boolean;
};

type Slate = { date: string; games: any[]; updatedAt: string; places: HomepageGamePlaces };
const NO_PLACES: HomepageGamePlaces = {};

const LIVE_REQUEST_TIMEOUT_MS = 10_000;
// setTimeout misfires past 24.8 days, so a far-off start is waited for in steps.
const MAX_TIMER_MS = 6 * 60 * 60_000;

export function useHomepageGames({
  initialGames,
  nextGameDate,
  initialUpdatedAt,
  noGamesOnServedDay = false
}: UseHomepageGamesArgs) {
  // The server cannot know the visitor's clock, so its page is for New York's hockey day. The first draw repeats that
  // day exactly; the browser then moves to the visitor's own day if it is another one (TJ #480).
  const [servedDay] = useState(() => planningDay(initialUpdatedAt ?? moment().toISOString()));
  const [currentDate, setCurrentDate] = useState(servedDay);
  const [hydrated, setHydrated] = useState(false);
  // The last good response, tied to its date so it can never stand in for another day.
  const [slate, setSlate] = useState<Slate | null>(() =>
    currentDate === nextGameDate
      ? {
          date: currentDate,
          games: initialGames,
          updatedAt: initialUpdatedAt ?? new Date().toISOString(),
          places: placeHomepageGames(initialGames)
        }
      : null
  );
  const slateRef = useRef(slate);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<{ date: string; message: string; live?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [visible, setVisible] = useState(true);
  // The last finished request for a date's games; the next live check is timed from it.
  const [lastAttempt, setLastAttempt] = useState<{ date: string; at: number; failures: number } | null>(null);
  const busyRef = useRef(false);
  // Cards change group only after something the viewer did: a date change or a return to the tab.
  const regroupRef = useRef(false);
  const show = (next: Omit<Slate, "places">) => {
    const held = slateRef.current;
    const keep = !regroupRef.current && held?.date === next.date;
    regroupRef.current = false;
    slateRef.current = { ...next, places: placeHomepageGames(next.games, keep ? held.places : undefined) };
    setSlate(slateRef.current);
  };

  useEffect(() => {
    let hidden = false;
    const update = () => {
      const visibleNow = document.visibilityState !== "hidden";
      if (visibleNow && hidden) regroupRef.current = true;
      hidden = !visibleNow;
      setVisible(visibleNow);
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  const openedRef = useRef(false);
  useEffect(() => {
    if (!openedRef.current) {
      openedRef.current = true;
      setHydrated(true);
      const day = viewerDay();
      if (day !== currentDate) {
        setCurrentDate(day);
        return;
      }
    }
    let cancelled = false;
    // Revalidate a slate that is already on screen without removing its cards.
    const hasGamesForDate = () =>
      slateRef.current?.date === currentDate && slateRef.current.games.length > 0;
    const accept = (games: any[]) => {
      if (cancelled) return;
      show({ date: currentDate, games, updatedAt: new Date().toISOString() });
      setFailure(null);
    };
    const reject = (message: string) => {
      if (!cancelled) setFailure({ date: currentDate, message });
    };

    const fetchGamesForDate = async () => {
      busyRef.current = true;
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
        if (cancelled) return;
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
        if (cancelled) return;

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
        if (!cancelled) {
          busyRef.current = false;
          setLoading(false);
          setLastAttempt({ date: currentDate, at: Date.now(), failures: 0 });
        }
      }
    };

    void fetchGamesForDate();

    return () => {
      cancelled = true;
    };
  }, [currentDate, attempt]);

  // Scores only, while the tab is visible and a shown game is live, due to start or just over.
  useEffect(() => {
    const held = slateRef.current;
    if (!visible || lastAttempt?.date !== currentDate || held?.date !== currentDate) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let asking = false;

    const refresh = async () => {
      asking = busyRef.current = true;
      const timeout = window.setTimeout(() => controller.abort("timeout"), LIVE_REQUEST_TIMEOUT_MS);
      let next = { date: currentDate, games: held.games, updatedAt: held.updatedAt };
      let updated = false;
      try {
        const res = await fetch(`/api/v1/homepage/live-scores?date=${currentDate}`, { signal: controller.signal });
        const body = res.ok ? await res.json() : null;
        if (Array.isArray(body?.games) && Number.isFinite(Date.parse(body.updatedAt))) {
          const { games, allMissing } = applyLiveScores(held.games, body.games, body.updatedAt, held.updatedAt);
          updated = !allMissing;
          next = { date: currentDate, games, updatedAt: updated ? body.updatedAt : held.updatedAt };
        }
      } catch {
        // Reported below as a refresh that failed.
      }
      window.clearTimeout(timeout);
      if (controller.signal.aborted && controller.signal.reason !== "timeout") return;
      asking = busyRef.current = false;
      show(next);
      // A missed check on games that are all over adds nothing to report, and leaves an earlier failure as it was.
      const wanted = held.games.some((game) => isLiveOrDue(game, Date.now()));
      setFailure((held) => updated ? null : !wanted ? held : { date: currentDate, message: "Unable to refresh the scores.", live: true });
      setLastAttempt({ date: currentDate, at: Date.now(), failures: updated || !wanted ? 0 : lastAttempt.failures + 1 });
    };

    const wait = () => {
      // The full list is loading; it sets the next check when it finishes.
      if (busyRef.current) return;
      const now = Date.now();
      const due = isLiveRefreshDue(held.games, lastAttempt.at, now);
      if (isPastSlateDate(currentDate, now)) {
        // A tab reopened days later: these games are over, so reload the list once instead.
        if (due) setAttempt((value) => value + 1);
        else if (regroupRef.current) show(held);
        return;
      }
      const at = due
        ? now
        : nextLiveCheckAt(held.games, lastAttempt.at, lastAttempt.failures);
      // Back in the tab with nothing to ask for yet: regroup what is already known.
      if (regroupRef.current && (at === null || at > now)) show(held);
      if (at === null) return;
      if (at <= now) {
        if (isLiveSlateDate(currentDate, now)) void refresh();
      }
      else timer = window.setTimeout(wait, Math.min(at - now, MAX_TIMER_MS));
    };
    wait();

    return () => {
      window.clearTimeout(timer);
      controller.abort("left");
      if (asking) busyRef.current = false;
    };
  }, [currentDate, lastAttempt, visible]);

  // Read on every render: a page left open past the day's turn must not call yesterday "Today's".
  const today = moment(hydrated ? viewerDay() : servedDay);
  const gamesHeaderText =
    currentDate === today.format("YYYY-MM-DD")
      ? "Today's"
      : currentDate === today.clone().subtract(1, "days").format("YYYY-MM-DD")
        ? "Yesterday's"
        : currentDate === today.clone().add(1, "days").format("YYYY-MM-DD")
          ? "Tomorrow's"
          : currentDate < today.format("YYYY-MM-DD")
            ? "Past"
            : "Upcoming";

  const changeDate = (days: number) => {
    regroupRef.current = true;
    setCurrentDate((prevDate) =>
      moment(prevDate).add(days, "days").format("YYYY-MM-DD")
    );
  };

  const shown = slate?.date === currentDate ? slate : null;
  const games = shown?.games ?? [];
  const failed = failure?.date === currentDate;
  // From the first draw of another date until its games arrive, not only once the request has begun.
  const awaited = hydrated && !shown && !failed && lastAttempt?.date !== currentDate;
  // The server has just said this day has no games, so that stays up while the first answer is on its way.
  const knownEmpty = noGamesOnServedDay && currentDate === servedDay && lastAttempt === null;

  return {
    currentDate,
    games,
    places: shown?.places ?? NO_PLACES,
    gamesHeaderText,
    changeDate,
    loading: (loading || awaited) && !knownEmpty,
    /** Set only when there is nothing to show; otherwise the kept slate is notUpdated. */
    error: failed && games.length === 0 ? failure!.message : null,
    notUpdated: failed && games.length > 0,
    retry: () => {
      if (busyRef.current) return;
      // An attempt "at 0" is overdue, so the scores are asked for at once.
      if (failure?.live) setLastAttempt({ date: currentDate, at: 0, failures: 0 });
      else setAttempt((value) => value + 1);
    },
    lastUpdatedAt: failed && games.length === 0 ? null : shown?.updatedAt ?? null
  };
}
