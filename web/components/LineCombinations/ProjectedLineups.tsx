import { LIVE_STATE_MAX_AGE_MS, trustworthyState } from "lib/lines/gameState";
import { instant } from "lib/lines/types";
import type { TeamAvailability } from "lib/skaterNews/availability";
import { scratchLabel } from "lib/sources/reportedScratch";
import { useEffect, useId, useRef, useState } from "react";
import Script from "next/script";
import type { ProjectedUnitSet, ProjectionReport } from "lib/sources/projectedLineups";
import styles from "./ProjectedLineups.module.scss";
import GameLineSnapshots, { mergeFrozenEntries } from "./GameLineSnapshots";
import { formatTime, gameLabel } from "./reviewReasonCopy";
import type { GameLinesResponse, LineGame } from "lib/lines/types";

type RailReport = Omit<ProjectionReport, "teamId" | "teamAbbreviation"> & { teamId: number | null; teamAbbreviation: string | null; reportedStarter?: { status: "confirmed" | "projected"; author: string; playerId: number; playerName: string; teamAbbreviation: string } };
type ProjectionResponse = { enabled: boolean; sets: ProjectedUnitSet[]; reports: RailReport[];
  navigation?: { selectedGameId: number | null; games: Pick<LineGame, "id" | "date" | "awayAbbreviation" | "homeAbbreviation">[] };
  reportScope?: { requestedDate: string; reportDate: string; fallback: boolean } };

function reportSession(report: Pick<ProjectionReport, "reportedInGamePP" | "interpretation">) {
  if (report.reportedInGamePP?.length) return "in game";
  return report.interpretation.context === "unknown" ? "session unspecified" : report.interpretation.context;
}

export function ProjectedLineupsContent({ data, onGameChange }: { data: ProjectionResponse; onGameChange?: (id: number) => void }) {
  const selectId = useId();
  const rail = useRef<HTMLElement>(null);
  const loadEmbeds = () => {
    const twitter = (window as unknown as { twttr?: { widgets?: { load: (element: HTMLElement) => void } } }).twttr;
    if (rail.current) twitter?.widgets?.load(rail.current);
  };
  useEffect(loadEmbeds, [data]);
  if (!data.enabled) return null;
  const reports = [...data.reports].sort((a, b) => Date.parse(b.publishedAt ?? b.receivedAt) - Date.parse(a.publishedAt ?? a.receivedAt));
  const nav = data.navigation;
  const selected = nav?.games.find(game => game.id === nav.selectedGameId);
  return <section className={styles.layout} aria-label="Projected line combinations">
    <div>
      {nav && nav.games.length > 0 && <header className={styles.gameHeader}>
        <label htmlFor={selectId}>Game</label>
        <select id={selectId} value={nav.selectedGameId ?? ""} onChange={event => onGameChange?.(Number(event.target.value))}>
          {!selected && <option value="" disabled>Select a game</option>}
          {nav.games.map(game => <option key={game.id} value={game.id}>{gameLabel(game)}</option>)}
        </select>
      </header>}
      <h2>{selected ? `Projected line combinations · ${gameLabel(selected)}` : data.reportScope?.fallback ? "Latest reported line combinations" : "Projected line combinations"}</h2>
      {data.reportScope?.fallback
        ? <p className={styles.stateWarn} role="status">No reports for <time dateTime={data.reportScope.requestedDate}>{data.reportScope.requestedDate}</time> yet. Showing the latest retained reports from <time dateTime={data.reportScope.reportDate}>{data.reportScope.reportDate}</time> (Eastern dates).{!nav && " These are older reports, not a confirmed lineup for today."}</p>
        : <p className={styles.muted}>Latest validated reports. Times and practice context are shown for each update.</p>}
      {!data.sets.length && <p>{selected ? "No complete projected units have been reported for this game." : "No complete projected units have been reported for this occasion. Partial reports appear in the rail."}</p>}
      {data.sets.map((set) => <article className={styles.card} key={set.key}>
        <p className={styles.itemTitle}>{set.reports[0]!.teamAbbreviation} · {set.situation === "es" ? "Even strength" : set.situation.toUpperCase()}{set.group ? ` · Group ${set.group.toUpperCase()}` : ""}</p>
        <p className={styles.muted}>{reportSession(set.reports[0]!)} · {set.reports[0]!.interpretation.certainty} · <time dateTime={set.publishedAt}>{formatTime(set.publishedAt)}</time></p>
        <ul className={styles.units}>{set.units.map((unit, index) => <li key={`${unit.situation}:${unit.number}:${index}`}>
          <span>{unit.situation === "es_defense" ? "Pair" : unit.situation === "es_forward" ? "Line" : unit.situation.toUpperCase()} {unit.number}</span>
          <strong>{unit.players.map((player) => player.name).join(" — ")}</strong>
        </li>)}</ul>
        {set.reports.map((report) => report.originalUrl ? <a className={styles.source} key={report.key} href={report.originalUrl} target="_blank" rel="noreferrer">Original report</a> : <span className={styles.muted} key={report.key}>Original source link pending</span>)}
      </article>)}
    </div>
    <aside ref={rail} className={styles.rail} aria-label="Latest team reports">
      <h2>Latest reports</h2>
      {reports.length === 0 && <p>No reports yet.</p>}
      {reports.map((report) => {
        const game = nav?.games.find(candidate => candidate.id === report.gameId);
        const decisions = report.interpretation.events?.filter(e => e.kind === "participation" && e.state === "game_time_decision") ?? [];
        const conflicting = report.reviewReason === "conflicting_claims";
        const datedStarts = !conflicting && report.verifiedOriginalAuthor ? report.interpretation.reportedGoalieDates ?? [] : [];
        const starter = !conflicting && selected && selected.id === report.gameId && selected.date === report.date ? report.reportedStarter : undefined;
        return <article className={styles.card} key={report.key}>
          <p className={styles.itemTitle}>{report.teamAbbreviation ? `${report.teamAbbreviation} · ${reportSession(report)}` : "Subject team unverified"}</p>
          {report.reportedInGamePP?.length
            ? <p className={styles.muted}>{report.gameId ? `Intake game link · ${game ? gameLabel(game) : report.gameId}` : "No verified game for this report"}</p>
            : nav && <p className={styles.muted}>{game ? `Report for ${gameLabel(game)}` : report.gameId ? `Report for game ${report.gameId}` : "No verified game for this report"}</p>}
          {conflicting && <p className={styles.stateWarn}>Conflicting readings of this report. Player status is unverified.</p>}
          {starter && <p><strong>{starter.teamAbbreviation} {starter.status} starter · {starter.playerName}</strong> · Reported by @{starter.author}</p>}
          {datedStarts.length > 0 &&
            <div><p>Starts reported by @{report.verifiedOriginalAuthor}</p>
              <ul>{datedStarts.map(start => <li key={`${start.playerId}:${start.evidence.start}`}>
                <time dateTime={start.day.date ?? undefined}>{start.day.date}</time> · {start.playerName}
              </li>)}</ul></div>}
          {!conflicting && decisions.map(e => <p key={e.playerId + ":" + e.evidence.start}>
            <strong>{e.playerName} · Game-time decision</strong>
          </p>)}
          {!conflicting && report.interpretation.reportedScratches?.map(s => <p key={"scratch:" + s.subject.start}>
            <strong>{s.playerName} · {scratchLabel(s.reason)}</strong>
          </p>)}
          {!conflicting && report.reportedLineupEntries?.map(entry => <p key={"entry:" + entry.playerId}>
            <strong>{entry.playerName} · Reported in lineup</strong>
          </p>)}
          {!conflicting && report.reportedLineupExpectations?.map(event => <p key={"expectation:" + event.playerId}>
            <strong>{event.playerName} · {event.status === "expected_in_lineup" ? "Expected in lineup" : "Possible return"}</strong>
          </p>)}
          {!conflicting && report.reportedPracticeDepth?.map(unit => <p key={unit.situation + unit.number}>
            <strong>Practice {unit.situation === "es_forward" ? "line" : "pair"} {unit.number}</strong> · {unit.players.map(player => player.name).join(" — ")}
          </p>)}
          {!conflicting && report.reportedUnboundPP?.filter(unit => !data.sets.some(set => set.situation === "pp"
            && set.reports.some(source => source.key === report.key) && set.units.some(shown => shown.number === unit.number))).map(unit => <p key={unit.number}>
            <strong>Reported PP{unit.number}</strong> · {unit.players.map(player => player.name).join(" — ")}
          </p>)}
          {!conflicting && report.reportedInGamePP?.map(unit => <p key={unit.number}>
            <strong>Reported in-game PP{unit.number}</strong> · {unit.players.map(player => player.name).join(" — ")}
          </p>)}
          {nav || report.reportedUnboundPP?.length || decisions.length || report.interpretation.reportedScratches?.length || report.reportedLineupEntries?.length || report.reportedLineupExpectations?.length || report.reportedInGamePP?.length || report.reportedPracticeDepth?.length ? <p className={styles.muted}>{report.originalPublishedAt ? <>Posted <time dateTime={report.originalPublishedAt}>{formatTime(report.originalPublishedAt)}</time></> : "Original post time unavailable"}
            {report.receivedAt && <> · Received <time dateTime={report.receivedAt}>{formatTime(report.receivedAt)}</time></>}</p>
            : report.publishedAt && <time className={styles.muted} dateTime={report.publishedAt}>{formatTime(report.publishedAt)}</time>}
          {report.originalUrl ? <blockquote className="twitter-tweet" data-theme="dark" data-conversation="none"><p className={styles.rawText}>{report.text}</p><a href={report.originalUrl}>View original post</a></blockquote> : <><p className={styles.rawText}>{report.text}</p><p className={styles.muted}>Original source link pending</p></>}
        </article>;
      })}
      {reports.some((report) => report.originalUrl) && <Script id="projected-tweet-embeds" src="https://platform.twitter.com/widgets.js" strategy="lazyOnload" onReady={loadEmbeds} />}
    </aside>
  </section>;
}

type Props = {
  teamId?: number;
  gameId?: number;
  onGameChange?: (id: number) => void;
  availability?: TeamAvailability | null;
};

function visibleReports(response: GameLinesResponse | null, availability: TeamAvailability | null | undefined,
  teamId: number | undefined, selection: number | undefined, now: number) {
  const game = response?.game;
  if (!availability || !teamId || !game || !response?.enabled || response.status !== "ready" || !response.controls?.entryServing
    || (selection != null && game.id !== selection) || !["scheduled", "pregame"].includes(game.phase)
    || game.actualStart != null || !trustworthyState(game, new Date(now).toISOString())) return null;
  const posted = instant(availability.asOf);
  const start = instant(game.scheduledStart);
  const team = response.teams.find(t => t.teamId === teamId);
  const abbreviation = teamId === game.homeTeamId ? game.homeAbbreviation : teamId === game.awayTeamId ? game.awayAbbreviation : null;
  if (!team || !abbreviation || team.abbreviation !== abbreviation || posted == null || posted > now || start == null) return null;
  const expires = Math.min(start, instant(game.observedAt)! + LIVE_STATE_MAX_AGE_MS + 1, posted + LIVE_STATE_MAX_AGE_MS + 1);
  if (now >= expires) return null;
  const otherReports = [...team.gameTimeDecisionReports ?? [], ...team.lineupEntryReports ?? [], ...team.scratchReports ?? []];
  const reports = availability.reports.filter(n => n.gameId === game.id && n.date === game.date && n.teamId === teamId
    && n.club === abbreviation && n.endRule === "game" && Date.parse(n.publishedAt) <= posted
    && !otherReports.some(other => other.playerId === n.playerId && other.originalUrl !== n.url
      && !(Date.parse(other.postedAt) < Date.parse(n.publishedAt))));
  return reports.length ? { reports, expires } : null;
}

export default function ProjectedLineups({ teamId, gameId, onGameChange, availability }: Props) {
  const [data, setData] = useState<ProjectionResponse | GameLinesResponse | null>(null);
  const [selectedGameId, setSelectedGameId] = useState<number | undefined>(gameId);
  const [failed, setFailed] = useState(false);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [lastSuccess, setLastSuccess] = useState<{ teamId?: number; gameId?: number } | null>(null);
  const [clock, setClock] = useState(0);
  const current = !failed && data && "mode" in data && lastSuccess?.teamId === teamId
    && lastSuccess?.gameId === selectedGameId && (gameId == null || gameId === selectedGameId);
  const visible = visibleReports(current ? data : null, availability, teamId, selectedGameId, Math.max(clock, Date.now()));
  const expires = visible?.expires;
  useEffect(() => {
    if (expires == null) return;
    const timer = setTimeout(() => setClock(expires), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires]);
  useEffect(() => setSelectedGameId(gameId), [gameId, teamId]);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    params.set("view", "game");
    if (teamId) params.set("teamId", String(teamId));
    if (selectedGameId) params.set("gameId", String(selectedGameId));
    setData(null); setFailed(false); setLoadedAt(null);
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const response = await fetch(`/api/v1/lines/projected?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error("unavailable");
        const result = await response.json();
        if (!controller.signal.aborted) {
          setData((previous) => result.mode === "snapshots" ? mergeFrozenEntries(previous && "mode" in previous ? previous : null, result) : result);
          setLastSuccess({ teamId, gameId: selectedGameId });
          setFailed(false); setLoadedAt(new Date().toISOString());
        }
      } catch { if (!controller.signal.aborted) setFailed(true); }
      finally { if (!controller.signal.aborted) refresh = setTimeout(load, 60_000); }
    };
    void load();
    return () => { controller.abort(); clearTimeout(refresh); };
  }, [teamId, selectedGameId]);
  if (!data) return failed
    ? <p role="status" className={styles.stateError}>Lineups are unavailable right now. We&apos;ll try again in a minute.</p>
    : <p role="status" aria-busy="true" className={styles.stateLoading}>Loading game lineups…</p>;
  // Publishing switched off is an internal state: render nothing rather than flag wording (style audit High 2).
  if (!data.enabled || ("mode" in data && data.status === "disabled")) return null;
  const selectGame = (id: number) => { setSelectedGameId(id); onGameChange?.(id); };
  return <>{failed && <p role="status" className={styles.stateWarn}>Couldn&apos;t refresh. Showing lineups as of {loadedAt ? <time dateTime={loadedAt}>{formatTime(loadedAt)}</time> : "the last update"}.</p>}
    {"mode" in data ? <GameLineSnapshots data={data} onGameChange={selectGame} availability={visible?.reports} history={availability?.reports} /> : <ProjectedLineupsContent data={data} onGameChange={selectGame} />}</>;
}
