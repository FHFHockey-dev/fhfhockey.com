import Head from "next/head";
import Link from "next/link";
import type { NextPage } from "next";
import { useRouter } from "next/router";
import { useEffect, useMemo, useState } from "react";

import CommandCenterControls from "components/forge-command-center/CommandCenterControls";
import FocusedSlateContext from "components/forge-command-center/FocusedSlateContext";
import GoalieContextPanel from "components/forge-command-center/GoalieContextPanel";
import PlayerInsightCore from "components/forge-command-center/PlayerInsightCore";
import TeamPowerTerminal from "components/forge-command-center/TeamPowerTerminal";
import TopAddsWatchlist from "components/forge-command-center/TopAddsWatchlist";
import {
  CommandCenterPanel,
  CommandCenterShell,
  MixedStateBanner,
  ModuleState,
} from "components/forge-command-center/CommandCenterShell";
import {
  loadCommandCenterData,
  type CommandCenterData,
} from "lib/dashboard/commandCenterData";
import {
  buildForgeHref,
  parseForgeDateParam,
  parseForgeModeParam,
  parseForgePositionParam,
  parseForgeResolvedDateParam,
  parseForgeSlateParam,
  parseForgeTeamParam,
} from "lib/dashboard/forgeLinks";
import { buildCommandCenterDestinations } from "lib/dashboard/commandCenterLinks";
import type {
  CommandCenterAddMode,
  CommandCenterPosition,
  CommandCenterRouteState,
  CommandCenterSlateMode,
} from "lib/dashboard/commandCenterTypes";
import { teamsInfo } from "lib/teamsInfo";
import styles from "styles/ForgeCommandCenter.module.scss";

function getTodayEt(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function formatDateLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;

  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}

const ForgeCommandCenterPage: NextPage = () => {
  const router = useRouter();
  const todayEt = useMemo(() => getTodayEt(), []);
  const [date, setDate] = useState(todayEt);
  const [resolvedDate, setResolvedDate] = useState<string | null>(null);
  const [team, setTeam] = useState("all");
  const [position, setPosition] = useState<CommandCenterPosition>("all");
  const [slateMode, setSlateMode] = useState<CommandCenterSlateMode>("main");
  const [addMode, setAddMode] = useState<CommandCenterAddMode>("tonight");
  const [weekRequestedDate, setWeekRequestedDate] = useState<string | null>(null);
  const [commandData, setCommandData] = useState<CommandCenterData | null>(
    null,
  );
  const [dataError, setDataError] = useState<string | null>(null);
  // Parts that already loaded come from the page's own cache, so a retry asks again only for what failed.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [dataLoading, setDataLoading] = useState(false);
  const [routeStateHydrated, setRouteStateHydrated] = useState(false);
  const teamOptions = useMemo(
    () =>
      Object.values(teamsInfo)
        .map((teamInfo) => teamInfo.abbrev)
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b)),
    [],
  );
  const requestedState = useMemo(() => {
    const requestedDate = parseForgeDateParam(router.query.date, todayEt);
    const requestedResolvedDate = parseForgeResolvedDateParam(
      router.query.resolvedDate,
    );
    const requestedTeam = parseForgeTeamParam(router.query.team);
    const requestedPosition = parseForgePositionParam(router.query.position);
    const requestedSlate = parseForgeSlateParam(router.query.slate);
    const requestedMode = parseForgeModeParam(router.query.mode);
    const normalizedTeam =
      requestedTeam &&
      requestedTeam !== "ALL" &&
      teamOptions.includes(requestedTeam)
        ? requestedTeam
        : "all";

    return {
      date: requestedDate,
      resolvedDate: requestedResolvedDate,
      team: normalizedTeam,
      position: requestedPosition ?? "all",
      slateMode: requestedSlate ?? "main",
      addMode: requestedMode ?? "tonight",
    };
  }, [router.query, teamOptions, todayEt]);
  const dateLabel = useMemo(() => formatDateLabel(date), [date]);
  const destinations = useMemo(
    () =>
      buildCommandCenterDestinations({
        date,
        resolvedDate,
        team,
        position,
        slateMode,
        addMode,
        returnTo: buildForgeHref("/forge/command-center", {
          date,
          resolvedDate,
          team,
          position,
          slate: slateMode,
          mode: addMode,
        }),
      }),
    [addMode, date, position, resolvedDate, slateMode, team],
  );
  const routeState = useMemo<CommandCenterRouteState>(
    () => ({
      date,
      resolvedDate: null,
      team,
      position,
      slateMode,
      addMode: "tonight", // Base modules do not depend on Adds display mode.
    }),
    [date, position, slateMode, team],
  );

  useEffect(() => {
    if (!router.isReady) return;
    setDate(requestedState.date);
    setResolvedDate(requestedState.resolvedDate);
    setTeam(requestedState.team);
    setPosition(requestedState.position);
    setSlateMode(requestedState.slateMode);
    setAddMode(requestedState.addMode);
    setRouteStateHydrated(true);
  }, [requestedState, router.isReady]);

  useEffect(() => {
    if (
      !router.isReady ||
      !routeStateHydrated ||
      typeof router.replace !== "function"
    )
      return;
    const href = buildForgeHref("/forge/command-center", {
      date,
      resolvedDate,
      team,
      position,
      slate: slateMode,
      mode: addMode,
    });

    if (router.asPath === href) return;
    void router.replace(href, undefined, { shallow: true, scroll: false });
  }, [
    addMode,
    date,
    position,
    resolvedDate,
    routeStateHydrated,
    router,
    slateMode,
    team,
  ]);

  useEffect(() => {
    if (!router.isReady || !routeStateHydrated) return;
    let active = true;
    setDataLoading(true);
    setDataError(null);

    loadCommandCenterData(routeState)
      .then((data) => {
        if (!active) return;
        setCommandData(data);
        setResolvedDate(data.routeState.resolvedDate);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setDataError(
          error instanceof Error
            ? error.message
            : "Failed to load command-center data.",
        );
        setCommandData(null);
      })
      .finally(() => {
        if (!active) return;
        setDataLoading(false);
      });

    return () => {
      active = false;
    };
  }, [loadAttempt, routeState, routeStateHydrated, router.isReady]);

  const resetFilters = () => {
    setDate(todayEt);
    setResolvedDate(null);
    setTeam("all");
    setPosition("all");
    setSlateMode("main");
    setAddMode("tonight");
    setWeekRequestedDate(null);
  };

  return (
    <>
      <Head>
        <title>FORGE Command Center | FHFHockey</title>
        <meta
          name="description"
          content="FORGE Command Center: team strength, matchups, top adds, player trends and goalie risk for fantasy hockey."
        />
      </Head>

      <CommandCenterShell
        title="FORGE Command Center"
        subtitle="Team strength, matchups, top adds, player trends and goalie risk in one place."
        dateLabel={dateLabel}
      >
        <CommandCenterControls
          date={date}
          team={team}
          position={position}
          addMode={addMode}
          teamOptions={teamOptions}
          onDateChange={(next) => { setDate(next); setResolvedDate(null); setWeekRequestedDate(null); }}
          onTeamChange={(value) => setTeam(value === "all" ? "all" : value)}
          onPositionChange={setPosition}
          onAddModeChange={(mode) => { setAddMode(mode); setWeekRequestedDate(mode === "week" ? date : null); }}
          onReset={resetFilters}
        />

        {commandData ? (
          <MixedStateBanner mixedState={commandData.mixedState} />
        ) : null}
        {dataError ? (
          <p className={styles.moduleStateWarning}>
            The Command Center didn&apos;t load. Refresh the page to try again.
          </p>
        ) : null}

        <section
          className={styles.commandLayout}
          aria-label="Command center modules"
        >
          <CommandCenterPanel
            eyebrow="Team Power Terminal"
            title="Power + CTPI"
            meta={commandData?.modules.teamPower.status === "partial" &&
              commandData.modules.teamPower.data.ratings.length === 0 &&
              commandData.modules.teamPower.data.ctpi.teams.length > 0
                ? commandData.modules.teamPower.resolvedDate ?? "Date unknown"
                : commandData?.modules.teamPower.resolvedDate ?? date}
            className={styles.teamPanel}
          >
            {commandData ? (
              commandData.modules.teamPower.status === "partial" &&
              commandData.modules.teamPower.data.ratings.length === 0 &&
              commandData.modules.teamPower.data.ctpi.teams.length > 0 ? (
                <ModuleState module={commandData.modules.teamPower}>
                  <p>CTPI only; Power Score unavailable.</p>
                  <p>{commandData.modules.teamPower.data.ctpi.dateUsed
                    ? `CTPI data date: ${commandData.modules.teamPower.data.ctpi.dateUsed}.`
                    : "CTPI data date unknown."}</p>
                  <ul>
                    {commandData.modules.teamPower.data.ctpi.teams.map((row) => (
                      <li key={row.team}>{row.team}: {row.ctpi_0_to_100 ?? "--"}</li>
                    ))}
                  </ul>
                </ModuleState>
              ) : (
              <TeamPowerTerminal
                module={commandData.modules.teamPower}
                slateModule={commandData.modules.focusedSlate}
                selectedTeam={team}
                teamHref={destinations.team}
              />
              )
            ) : (
              <ModuleState
                module={{
                  status: dataLoading ? "loading" : "empty",
                  data: null,
                  requestedDate: date,
                  resolvedDate: date,
                  fallbackApplied: false,
                  message: null,
                  error: dataError,
                  contract: {
                    id: "team_power",
                    label: "Team Power Terminal",
                    sourceApis: [],
                    sourceTables: [],
                    freshnessExpectation: "",
                    fallbackStrategy: "",
                    emptyStateRule: "Team power has not loaded yet.",
                    clickDestination: "/forge/team/[teamId]",
                  },
                }}
              />
            )}
          </CommandCenterPanel>

          <CommandCenterPanel
            eyebrow="Focused Slate + Goalie Context"
            title="Best Fantasy Environment"
            meta={commandData?.modules.focusedSlate.resolvedDate ?? date}
            className={styles.slatePanel}
          >
            {commandData ? (
              <FocusedSlateContext
                module={commandData.modules.focusedSlate}
                selectedTeam={team}
                startChartHref={destinations.startChart}
              />
            ) : (
              <p className={styles.panelText}>Loading slate context...</p>
            )}
          </CommandCenterPanel>

          <CommandCenterPanel
            eyebrow="Top Adds Watchlist"
            title="Ownership-Aware Adds"
            meta={addMode === "tonight" ? "Adds 1D" : "This Week"}
            className={styles.addsPanel}
          >
            {commandData ? (
              <TopAddsWatchlist
                module={commandData.modules.topAdds}
                position={position}
                addMode={addMode}
                playerHref={destinations.forgePlayer}
                weekDate={date}
                weekRequested={weekRequestedDate === date}
                onRequestWeek={() => setWeekRequestedDate(date)}
              />
            ) : (
              <p className={styles.panelText}>Loading add candidates...</p>
            )}
          </CommandCenterPanel>
          <CommandCenterPanel
            eyebrow="Player Insight Core"
            title="Trust, Fade + Momentum"
            meta="Own 25-50%"
            className={styles.insightPanel}
          >
            {commandData ? (
              <PlayerInsightCore
                module={commandData.modules.playerInsight}
                playerHref={destinations.trendsPlayer}
                onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
                retrying={dataLoading}
              />
            ) : (
              <p className={styles.panelText}>Loading player insight...</p>
            )}
          </CommandCenterPanel>

          <CommandCenterPanel
            eyebrow="Goalie Context"
            title="Probability + Risk"
            meta={commandData?.modules.goalieContext.resolvedDate ?? date}
            className={styles.goaliePanel}
          >
            {commandData ? (
              <GoalieContextPanel
                module={commandData.modules.goalieContext}
                selectedTeam={team}
              />
            ) : (
              <p className={styles.panelText}>Loading goalie context...</p>
            )}
          </CommandCenterPanel>

          <CommandCenterPanel
            title="More tools"
            className={styles.routePanel}
          >
            <div
              className={styles.quickLinkRow}
              aria-label="Command center destinations"
            >
              <Link href={destinations.startChart}>Start Chart</Link>
              <Link href={destinations.trends}>Trends</Link>
              {destinations.teamDetail ? (
                <Link href={destinations.teamDetail}>Team Detail</Link>
              ) : null}
            </div>
          </CommandCenterPanel>
        </section>
      </CommandCenterShell>
    </>
  );
};

export default ForgeCommandCenterPage;
