import type { StatusReport } from "lib/skaterNews/availability";
import { scratchLabel } from "lib/sources/reportedScratch";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { EntryRevision, EntryView, GameGoalieReport, GameLinesResponse, GameTeamLines, LineClaim, LineConflict, LineGame, PPDecision, PPEndReason, SelectedLineUnit } from "lib/lines/types";
import type { TweetUnit } from "lib/sources/tweetInterpretation";
import SourceFeed from "./SourceFeed";
import { ORIGINAL_SOURCE_PENDING, formatTime, gameLabel, originalPostUrl, reviewReasonsCopy, revisionReasonCopy, shortDate, sourceAuthor } from "./reviewReasonCopy";
import styles from "./ProjectedLineups.module.scss";

export { gameLabel } from "./reviewReasonCopy";

export function mergeFrozenEntries(previous: GameLinesResponse | null, incoming: GameLinesResponse): GameLinesResponse {
  if (!previous || previous.entryView?.basis === "read_time" || previous.game?.id !== incoming.game?.id) return incoming;
  return { ...incoming, teams: incoming.teams.map((team) => {
    const entry = previous.teams.find((candidate) => candidate.teamId === team.teamId)?.entry;
    if (!entry || entry.status === "expected" || entry.id === team.entry?.id) return team;
    const revisions = new Map(team.entryRevisions.map((revision) => [revision.id, revision]));
    let current = team.entry;
    const seen = new Set<string>();
    while (current && current.id !== entry.id && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.status !== "corrected" || !current.previousId) break;
      current = revisions.get(current.previousId) ?? null;
    }
    return current?.id === entry.id ? team : { ...team, entry, unresolved: [...team.unresolved, { claimId: entry.id, reasons: ["Entry revision changed without a verified correction chain; the frozen entry is retained"] }] };
  }) };
}

const NARROW_QUERY = "(max-width: 799px)";
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return narrow;
}

const PHASE_COPY: Record<LineGame["phase"], string> = { scheduled: "Scheduled", pregame: "Pregame", live: "Live", final: "Final", postponed: "Postponed", unknown: "Game state unknown" };

function unitLabel(unit: TweetUnit): string {
  const number = unit.number == null ? ", unassigned" : ` ${unit.number}`;
  switch (unit.situation) {
    case "es_forward": return `Line${number}`;
    case "es_defense": return `Pair${number}`;
    case "pp": return `PP${number}`;
    case "pk": return `PK${number}`;
    case "goalie": return "Goalies";
    case "scratch": return "Scratches";
    case "injury": return "Injured";
  }
}
/** Player names joined by dashes; lines wrap only between players, never inside a name (non-breaking spaces). */
function names(unit: TweetUnit): string { return unit.players.map((player) => player.name.trim().replace(/\s+/g, "\u00a0")).join("\u00a0— "); }
/** Original author only; a relay account is never shown as the source. */
function authorOf(claim: LineClaim): string | null { return sourceAuthor(claim.originalAuthor !== undefined ? claim.originalAuthor : claim.author); }

function Source({ claim }: { claim: LineClaim }) {
  const author = authorOf(claim);
  const href = author ? originalPostUrl(author, claim.provenance?.originalTweetId, claim.sourceUrl) : null;
  if (!author) return <span className={styles.source}>{ORIGINAL_SOURCE_PENDING}</span>;
  return href
    ? <a className={styles.source} href={href} target="_blank" rel="noreferrer">@{author}</a>
    : <span className={styles.source}>@{author}</span>;
}
function ClaimTime({ claim }: { claim: LineClaim }) {
  const value = claim.time.originalPublishedAt;
  return <span className={styles.muted}>{value ? <time dateTime={value}>{formatTime(value)}</time> : `${claim.time.rawDisplay ?? "Post time unknown"} · time zone unknown`}</span>;
}
function Sources({ claims }: { claims: LineClaim[] }) {
  return <>{claims.map((claim) => <span key={claim.id} className={styles.sourceItem}><Source claim={claim} /> <ClaimTime claim={claim} /></span>)}</>;
}

type Status = { label: string; tone: "confirmed" | "projected" | "practice" | "carried" | "derived" | "reported" };
function unitStatus(selection: SelectedLineUnit, games: LineGame[], decision?: PPDecision): Status {
  if (decision?.derivation) return { label: "Derived from PP swap", tone: "derived" };
  if (selection.designation === "carried") {
    const origin = games.find((game) => game.id === selection.originGameId);
    return { label: `Carried forward from ${origin ? gameLabel(origin) : "an earlier game"}`, tone: "carried" };
  }
  if (selection.claims.some((claim) => claim.context === "practice")) return { label: "Practice report, not game-confirmed", tone: "practice" };
  // An in-game report bound by NHL on-ice corroboration (penalty clue or period time): the reporter's unit, not game-verified personnel.
  if (selection.designation === "reported" && selection.claims.some((claim) => claim.phase === "in_game" && claim.binding.evidence.some((item) => item.startsWith("nhl_pp_faceoff:") || item === "binding_basis:period_time")))
    return { label: "Reporter-confirmed", tone: "reported" };
  // Goalie lists confirm who dressed, never who starts.
  if (selection.designation === "confirmed") return { label: selection.unit.situation === "goalie" ? "Tandem confirmed" : "Confirmed", tone: "confirmed" };
  if (selection.designation === "projected") return { label: "Projected", tone: "projected" };
  return { label: "Reported", tone: "reported" };
}
const TONE_CLASS: Record<Status["tone"], string | undefined> = {
  confirmed: styles.chipConfirmed, projected: styles.chipProjected, practice: styles.chipPractice, carried: styles.chipCarried, derived: styles.chipDerived, reported: undefined,
};

function endReasonCopy(reason: PPEndReason): string {
  if (reason.kind === "superseded") return "a newer report replaced it";
  if (reason.kind === "player_unavailable") return "a carried player is out of the lineup";
  return `not reaffirmed in ${reason.gamesElapsed} team games`;
}

function UnitRow({ selection, games, decision, hideSource = false }: { selection: SelectedLineUnit; games: LineGame[]; decision?: PPDecision; hideSource?: boolean }) {
  const unit = selection.unit;
  const status = unitStatus(selection, games, decision);
  const derivation = decision?.derivation;
  const base = derivation ? selection.claims.filter((claim) => derivation.baseClaimIds.includes(claim.id)) : [];
  const swap = derivation ? selection.claims.filter((claim) => derivation.swapClaimIds.includes(claim.id)) : [];
  return <li className={styles.unitRow}>
    <span className={styles.unitLabel}>{unitLabel(unit)}</span>
    <div className={styles.unitBody}>
      <strong className={styles.players}>{names(unit)}</strong>
      <p className={styles.meta}>
        <span className={[styles.chip, TONE_CLASS[status.tone]].filter(Boolean).join(" ")}>{status.label}</span>
        {!unit.complete && <span className={styles.chip}>Partial</span>}
        {unit.situation === "goalie" && <span className={styles.chip}>Starter not confirmed</span>}
      </p>
      {derivation && (base.length || swap.length)
        ? <p className={styles.sourceLine}>{!!base.length && <>Base unit: <Sources claims={base} /></>}{!!swap.length && <> Swap: <Sources claims={swap} /></>}</p>
        : !hideSource && <p className={styles.sourceLine}><Sources claims={selection.claims} /></p>}
    </div>
  </li>;
}

type UnreadUnit = NonNullable<LineClaim["unreadUnits"]>[number];
/** Selected units in order, with a row for each line or pair the same posts printed but that could not be read. */
function withUnread(units: SelectedLineUnit[], all: SelectedLineUnit[], conflicts: LineConflict[], situations: string[]): Array<SelectedLineUnit | UnreadUnit> {
  const rows: Array<SelectedLineUnit | UnreadUnit> = [...units];
  const reported = new Map(all.flatMap((selection) => selection.claims).flatMap((claim) => claim.unreadUnits ?? []).map((unread) => [`${unread.situation}:${unread.number}`, unread]));
  for (const unread of reported.values()) {
    const { situation, number } = unread;
    // Another report supplied the line, or sources disagree on it: that is what the page says instead.
    if (!situations.includes(situation) || number != null && (all.some(({ unit }) => unit.situation === situation && unit.number === number)
      || conflicts.some((conflict) => conflict.unitKey.startsWith(`${situation}:${number}:`)))) continue;
    const place = (row: SelectedLineUnit | UnreadUnit) => "unit" in row ? row.unit : row;
    const after = rows.findIndex((row) => place(row).situation === situation && (number != null && (place(row).number ?? Infinity) > number));
    const end = rows.reduce((last, row, index) => place(row).situation === situation ? index + 1 : last, 0) || rows.length;
    rows.splice(after < 0 ? end : after, 0, unread);
  }
  return rows;
}
function UnreadUnitRow({ unread }: { unread: UnreadUnit }) {
  return <li className={styles.unreadRow}>{unread.number == null ? "Another row" : `${unread.situation === "es_forward" ? "Line" : "Pair"} ${unread.number}`} couldn&apos;t be read</li>;
}
function UnitRows({ rows, games, hideSource }: { rows: Array<SelectedLineUnit | UnreadUnit>; games: LineGame[]; hideSource?: boolean }) {
  return <ul className={styles.units}>{rows.map((row, index) => "unit" in row
    ? <UnitRow key={`${row.unit.situation}:${row.unit.number}:${index}`} selection={row} games={games} hideSource={hideSource} />
    : <UnreadUnitRow key={`unread:${row.situation}:${row.number}`} unread={row} />)}</ul>;
}
const ES_SITUATIONS = ["es_forward", "es_defense"];

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  // A labelled group, not a landmark: the h3 already gives navigation, and region names like
  // "Forwards" would collide with the legacy grid's sections on the team page.
  return <div role="group" className={styles.group} aria-labelledby={id}>
    <h3 id={id} className={styles.groupTitle}>{title}</h3>
    {children}
  </div>;
}

const ES_GROUPS: Array<{ title: string; situations: Array<TweetUnit["situation"]> }> = [
  { title: "Forwards", situations: ["es_forward"] },
  { title: "Defense", situations: ["es_defense"] },
  { title: "Goalies", situations: ["goalie"] },
  { title: "Other", situations: ["pk", "scratch", "injury"] },
];

function EsGroups({ units, conflicts, games }: { units: SelectedLineUnit[]; conflicts: LineConflict[]; games: LineGame[] }) {
  return <>{ES_GROUPS.map((group) => {
    const rows = units.filter((selection) => group.situations.includes(selection.unit.situation));
    const shown = withUnread(rows, units, conflicts, group.situations);
    // When every row comes from the same report(s), name the source once under the group heading.
    const signature = (selection: SelectedLineUnit) => selection.claims.map((claim) => claim.id).sort().join("|");
    const shared = rows.length > 1 && !!rows[0]!.claims.length && rows.every((selection) => signature(selection) === signature(rows[0]!)) ? rows[0]!.claims : null;
    return shown.length ? <Group key={group.title} title={group.title}>
      {shared && <p className={styles.groupSource}>Source: <Sources claims={shared} /></p>}
      <UnitRows rows={shown} games={games} hideSource={!!shared} />
    </Group> : null;
  })}</>;
}

function PracticeDiffers({ note }: { note: NonNullable<PPDecision["practiceDiffers"]> }) {
  const id = useId();
  return <div role="group" aria-labelledby={id} className={styles.notice}>
    <p id={id}><strong>Newer practice units differ</strong></p>
    <p className={styles.sourceLine}>{note.author && note.sourceUrl
      ? <a className={styles.source} href={note.sourceUrl} target="_blank" rel="noreferrer">@{note.author}</a>
      : <span className={styles.source}>{ORIGINAL_SOURCE_PENDING}</span>}
      {note.postedAt && <> · Posted <time dateTime={note.postedAt}>{formatTime(note.postedAt)}</time></>}</p>
    <ul className={styles.units}>{note.units.map((unit) => <li key={unit.number}>
      PP{unit.number}: {unit.players.map((player) => player.name).join(" — ")} <span className={styles.muted}>* Practice, not confirmed for this game</span>
    </li>)}</ul>
  </div>;
}

function ppEmptyCopy(number: number, decision: PPDecision | undefined): string {
  if (decision?.conflict) return `Sources disagree on PP${number}.`;
  if (decision?.reason?.startsWith("PP swap observed")) return `A PP${number} swap was reported, but there's no full unit to apply it to yet.`;
  return `No PP${number} report yet.`;
}

function PowerPlay({ team, games }: { team: GameTeamLines; games: LineGame[] }) {
  const entryPP = (team.entry?.units ?? []).filter((selection) => selection.unit.situation === "pp");
  const numbers = [...new Set([1, 2, ...team.ppDefaults.map((decision) => decision.unitNumber)])].sort((a, b) => a - b);
  const anyCarried = team.ppDefaults.some((decision) => decision.selection?.designation === "carried");
  return <>{numbers.map((number) => {
    const decision = team.ppDefaults.find((candidate) => candidate.unitNumber === number);
    const selection = decision?.selection ?? entryPP.find((candidate) => candidate.unit.number === number) ?? null;
    return <Group key={number} title={`Power play ${number}`}>
      {selection
        ? <ul className={styles.units}><UnitRow selection={selection} games={games} decision={decision?.selection ? decision : undefined} /></ul>
        : <p className={styles.muted}>{ppEmptyCopy(number, decision)}</p>}
      {decision?.endReason && <p className={styles.notice}>Carried PP{number} ended: {endReasonCopy(decision.endReason)}.</p>}
      {decision?.practiceDiffers && <PracticeDiffers note={decision.practiceDiffers} />}
    </Group>;
  })}
  {anyCarried && <p className={styles.muted}>Carried units come from an earlier game and haven&apos;t been confirmed for this one.</p>}</>;
}

function Entry({ team, games, entryView }: { team: GameTeamLines; games: LineGame[]; entryView?: EntryView }) {
  const headingId = useId();
  const entry = team.entry;
  const entering = entry?.status === "frozen" || entry?.status === "corrected";
  const missingFreeze = !entering && entryView != null && entryView.mode !== "expected";
  const esUnits = (entry?.units ?? []).filter((selection) => selection.unit.situation !== "pp");
  const fallback = !entry?.units.length ? team.fallback : null;
  const fallbackGame = fallback ? games.find((game) => game.id === fallback.gameId) : null;
  return <section className={styles.entry} aria-labelledby={headingId}>
    <h2 id={headingId} className={styles.entryTitle}>{team.abbreviation} · {entering ? "Lineup entering the game" : missingFreeze ? "Pregame reports" : "Expected game-entry lineup"}</h2>
    {missingFreeze && <p className={styles.muted}>The original game-entry lineup was not recorded.</p>}
    {entering && entry.cutoff && <p className={styles.muted}>{entry.frozenState?.actualStart ? "Set at puck drop" : "Recorded live"} · <time dateTime={entry.cutoff}>{formatTime(entry.cutoff)}</time></p>}
    {entry?.status === "corrected" && <p className={styles.notice}>Lineup corrected · revision {entry.revision} · {revisionReasonCopy(entry.reason)}</p>}
    {!esUnits.length && !fallback && <p className={styles.muted}>No game-entry lineup has been reported yet.</p>}
    <EsGroups units={esUnits} conflicts={entry?.conflicts ?? []} games={games} />
    {!!entry?.conflicts.length && <p className={styles.notice}>Sources disagree on part of this lineup. Those units stay out until it&apos;s settled.</p>}
    {fallback && <Group title={`Previous game's lineup · ${shortDate(fallback.date)}`}>
      <p className={styles.muted}>From {fallbackGame ? gameLabel(fallbackGame) : "the previous game"}. Nothing has been reported for this game yet.</p>
      <UnitRows rows={withUnread(fallback.entry.units, fallback.entry.units, fallback.entry.conflicts, ES_SITUATIONS)} games={games} />
    </Group>}
    <PowerPlay team={team} games={games} />
    {team.entryRevisions.length > 1 && <details className={styles.history}>
      <summary>Revision history ({team.entryRevisions.length})</summary>
      <ol className={styles.revisions}>{team.entryRevisions.map((revision: EntryRevision) => <li key={revision.id}>
        <p className={styles.itemTitle}>Revision {revision.revision} · {revision.status === "frozen" ? (revision.frozenState?.actualStart ? "Set at puck drop" : "Recorded live") : revision.status === "corrected" ? "Corrected" : "Expected"}</p>
        <p className={styles.muted}>{revisionReasonCopy(revision.reason)} · <time dateTime={revision.createdAt}>{formatTime(revision.createdAt)}</time></p>
        <UnitRows rows={withUnread(revision.units, revision.units, revision.conflicts, ES_SITUATIONS)} games={games} />
      </li>)}</ol>
    </details>}
  </section>;
}

const KIND_COPY: Record<LineClaim["kind"], string> = { entry: "Lineup report", iga: "In-game change", pp: "Power play", entry_correction: "Lineup correction", retraction: "Retraction" };
const RELATION_COPY: Record<string, string> = { continuity: "Together", substitution: "Substitution", swap: "Swap", alternatives: "Alternating" };

/** A pregame post counts as pregame only if it also reached us before the start. */
function pregameCopy(claim: LineClaim, game: LineGame | undefined): string {
  const start = Date.parse(game?.actualStart ?? game?.scheduledStart ?? ""), received = Date.parse(claim.time.ingestedAt);
  if (!Number.isFinite(received)) return "Timing unclear";
  return received >= start && !(Date.parse(claim.time.originalPublishedAt ?? "") >= start) ? "Reached us after the start time" : "Before the game";
}

function ClaimRow({ claim, games, selectedGameId }: { claim: LineClaim; games: LineGame[]; selectedGameId: number | null }) {
  const unit = claim.unit;
  const subject = unit ? unitLabel(unit) : claim.relationship ? RELATION_COPY[claim.relationship.kind] ?? "Line note" : "Line note";
  const game = claim.binding.status === "bound" ? games.find((candidate) => candidate.id === claim.gameId) : null;
  const phase = claim.phase === "pregame" ? pregameCopy(claim, game ?? games.find((candidate) => candidate.id === selectedGameId)) : claim.phase === "in_game" ? "During the game" : "Timing unclear";
  const applies = claim.binding.status !== "bound" ? "Game not identified"
    : claim.gameId === selectedGameId || !game ? "This game" : `Applies to ${gameLabel(game)}`;
  const observed = claim.binding.status === "bound" && claim.phase === "in_game" && !claim.reviewReasons.length && claim.accepted;
  const review = reviewReasonsCopy(claim.reviewReasons);
  const designation = claim.context === "practice" ? "Practice report, not game-confirmed"
    : claim.certainty === "confirmed" && claim.confirmationEvidence.length ? "Confirmed" : claim.certainty === "projected" ? "Projected" : "Reported";
  const label = `${KIND_COPY[claim.kind]} · ${subject}`;
  return <div role="group" aria-label={label} className={styles.claim}>
    <p className={styles.claimTitle}>{label}{unit && !unit.complete && <span className={styles.chip}>Partial</span>}
      {observed && <span className={[styles.chip, styles.chipConfirmed].join(" ")}>Observed in game</span>}</p>
    {unit && <p className={styles.players}>{names(unit)}</p>}
    {claim.relationship && <p className={styles.players}>{claim.relationship.evidence.text}</p>}
    <p className={styles.muted}>{phase} · {applies} · {designation}</p>
    {!!review.length && <div className={styles.review}><p>Needs review</p><ul>{review.map((line) => <li key={line}>{line}</li>)}</ul></div>}
    {(claim.supersedes.length > 0 || claim.retracts.length > 0) && <p className={styles.notice}>Corrects an earlier report. The original stays in the history.</p>}
  </div>;
}

function captureTime(claims: LineClaim[]): number { return Date.parse(claims[0]!.time.originalPublishedAt ?? claims[0]!.time.ingestedAt) || 0; }

function sourceOrderedUpdates(group: LineClaim[]): LineClaim[] {
  if (group.length < 2) return group;
  const first = group[0]!;
  const positions = new Map<LineClaim, number>();
  for (const claim of group) {
    const span = claim.unit?.evidence?.[0];
    if (claim.kind !== "iga" || claim.text !== first.text || claim.version !== first.version
      || claim.time.interpretedAt !== first.time.interpretedAt || !span?.text
      || !Number.isInteger(span.start) || !Number.isInteger(span.end) || span.start < 0
      || span.end > claim.text.length || claim.text.slice(span.start, span.end) !== span.text) return group;
    positions.set(claim, span.start);
  }
  return [...group].sort((a, b) => positions.get(a)! - positions.get(b)!);
}

/** Interpreted reports. Every report renders; the panel scrolls instead of paging. */
function UpdateList({ team, games, selectedGameId }: { team: GameTeamLines; games: LineGame[]; selectedGameId: number | null }) {
  const [history, setHistory] = useState(false);
  const claims = history ? team.history : team.observations;
  const groups = new Map<string, LineClaim[]>();
  for (const claim of claims) groups.set(claim.captureId, [...groups.get(claim.captureId) ?? [], claim]);
  const reports = [...groups.values()].sort((a, b) => captureTime(b) - captureTime(a) || a[0]!.id.localeCompare(b[0]!.id));
  const unresolved = reviewReasonsCopy(team.unresolved.flatMap((issue) => issue.reasons));
  const official = team.officialPowerPlay;
  return <>
    <p className={styles.muted}>In-game observations and reports. The game-entry lineup is shown separately.</p>
    <button type="button" className={styles.historyButton} aria-pressed={history} onClick={() => setHistory(!history)}>
      {history ? "Show in-game updates only" : `Show all reports (${new Set(team.history.map((claim) => claim.captureId)).size})`}
    </button>
    {official === null && <p className={styles.muted}>NHL on-ice observations are unavailable.</p>}
    {!!official?.length && <ol className={styles.reportList} aria-label="NHL on-ice observations">
      {official.map(event => <li key={event.eventId} className={styles.report}>
        <p className={styles.itemTitle}>Observed power play · unit not specified.</p>
        <p className={styles.players}>{event.players.map(player => player.name).join(" — ")}</p>
        <p className={styles.muted}>Period {event.period} · {event.elapsed} elapsed</p>
        <a className={styles.source} href={event.sourceUrl} target="_blank" rel="noreferrer">NHL play-by-play · event {event.reportEvent}</a>
      </li>)}
    </ol>}
    {!reports.length && !official?.length && <p className={styles.muted}>No {history ? "reports" : "in-game updates"} yet.</p>}
    {!!reports.length && <ol className={styles.reportList} aria-label={`${team.abbreviation} ${history ? "all reports" : "in-game updates"}`}>
      {reports.map((group) => {
        const claim = group[0]!;
        return <li key={claim.captureId} className={styles.report}>
          <p className={styles.itemTitle}><Source claim={claim} /> <ClaimTime claim={claim} /></p>
          {sourceOrderedUpdates(group).map((item) => <ClaimRow key={item.id} claim={item} games={games} selectedGameId={selectedGameId} />)}
          {/* Arrival time only adds information when it differs from the post time shown above. */}
          {(!claim.time.originalPublishedAt || formatTime(claim.time.originalPublishedAt) !== formatTime(claim.time.ingestedAt))
            && <p className={styles.muted}>Received {formatTime(claim.time.ingestedAt)}</p>}
          <details className={styles.rawDetails}><summary>Source text</summary><p className={styles.rawText}>{claim.text}</p></details>
        </li>;
      })}
    </ol>}
    {!!unresolved.length && <details className={styles.history}><summary>Needs review ({unresolved.length})</summary>
      <ul className={styles.reviewList}>{unresolved.map((line) => <li key={line}>{line}</li>)}</ul>
    </details>}
  </>;
}

function GoalieReport({ report }: { report: GameGoalieReport }) {
  return <article className={styles.card}>
    <p className={styles.itemTitle}>{report.starter ? `${report.starter.playerName} · reported ${report.starter.status} starter` : "Starter unverified"}</p>
    <p className={styles.rawText}>{report.text}</p>
    <p className={styles.muted}>{report.originalUrl
      ? <a href={report.originalUrl} target="_blank" rel="noreferrer">{report.author ? `@${report.author}` : "Original report"}</a>
      : "Original source link pending"} · {report.postedAt ? <>Posted <time dateTime={report.postedAt}>{formatTime(report.postedAt)}</time></> : "Original post time unavailable"}
      {report.receivedAt && <> · Received <time dateTime={report.receivedAt}>{formatTime(report.receivedAt)}</time></>}</p>
  </article>;
}

function PregameDecisions({ team, history }: { team: GameTeamLines; history: StatusReport[] }) {
  const reports = [
    ...(team.gameTimeDecisionReports ?? []).map(report => ({ ...report, label: "Game-time decision" })),
    ...(team.lineupEntryReports ?? []).map(report => ({ ...report, label: "Reported in lineup" })),
    ...(team.scratchReports ?? []).map(report => ({ ...report, label: scratchLabel(report.reason) })),
  // A failed refresh hides the new list. It must not bring an older report back below the lineup.
  ].filter(report => !history.some(n => n.playerId === report.playerId &&
    (n.url === report.originalUrl || Date.parse(n.publishedAt) > Date.parse(report.postedAt))));
  if (team.gameTimeDecisionReports === null || team.scratchReports === null || team.lineupEntryReports === null) return <p role="status">Pregame availability reports are temporarily unavailable.</p>;
  if (!reports?.length) return null;
  return <section aria-label={team.abbreviation + " pregame availability reports"} className={styles.group}>
    <h3>Pregame availability · {team.abbreviation}</h3>
    {reports.map(report => <article key={report.originalUrl + report.playerId}>
      <strong>{report.playerName} · {report.label}</strong>
      <p><a href={report.originalUrl} target="_blank" rel="noreferrer">@{report.author}</a> · Posted <time dateTime={report.postedAt}>{formatTime(report.postedAt)}</time>
        {" · Received "}<time dateTime={report.receivedAt}>{formatTime(report.receivedAt)}</time></p>
    </article>)}
  </section>;
}

function GameGoalies({ team }: { team: GameTeamLines }) {
  const reports = team.goalieReports;
  if (reports === undefined) return null;
  return <section aria-label={`${team.abbreviation} goalie reports`} className={styles.group}>
    <h3>Goalie reports · {team.abbreviation}</h3>
    {reports === null ? <p role="status">Goalie reports are temporarily unavailable.</p>
      : !reports.length ? <p className={styles.muted}>No goalie report for this game yet.</p>
      : <>{new Set(reports.flatMap(report => report.starter ? [report.starter.playerId] : [])).size > 1 &&
          <p className={styles.notice}>These reports name different starters. See each report’s source and time.</p>}
        <GoalieReport report={reports[0]!} />
        {reports.length > 1 && <details className={styles.history}><summary>Other goalie reports ({reports.length - 1})</summary>
          {reports.slice(1).map(report => <GoalieReport key={report.key} report={report} />)}</details>}</>}
  </section>;
}

function PregameAvailability({ reports }: { reports: StatusReport[] }) {
  if (!reports.length) return null;
  return <section className={styles.availability} aria-label="Pregame availability">
    <h3>Pregame availability</h3>
    <ul>
      {reports.map(report => <li key={report.playerId}>
        <div className={styles.availabilityRow}>
          <strong>{report.name}</strong>
          <span data-status={report.status}>{report.status}</span>
        </div>
        <p className={styles.muted}>
          {report.reason}{report.status === "Questionable" ? " · reported, not confirmed" : ""}
        </p>
        <p className={styles.sourceLine}>
          <a className={styles.source} href={report.url} target="_blank" rel="noreferrer">@{report.author}</a>
          {" · "}<time dateTime={report.publishedAt}>{formatTime(report.publishedAt)}</time>
        </p>
      </li>)}
    </ul>
  </section>;
}

type TabKey = "updates" | "feed";
function Sidebar({ team, games, selectedGameId, reports }: { team: GameTeamLines; games: LineGame[]; selectedGameId: number | null; reports: StatusReport[] }) {
  const narrow = useNarrow();
  const base = useId();
  const [tab, setTab] = useState<TabKey>("updates");
  const [open, setOpen] = useState<Record<TabKey, boolean>>({ updates: false, feed: false });
  const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({ updates: null, feed: null });
  const updateCount = new Set(team.observations.map((claim) => claim.captureId)).size + (team.officialPowerPlay?.length ?? 0);
  const feed = team.feed ?? [];
  const sections: Array<{ key: TabKey; label: string; body: ReactNode }> = [
    { key: "updates", label: `In-game updates (${updateCount})`, body: <UpdateList team={team} games={games} selectedGameId={selectedGameId} /> },
    { key: "feed", label: `Source feed (${feed.length})`, body: <SourceFeed items={feed} games={games} teamAbbreviation={team.abbreviation} /> },
  ];
  const label = `${team.abbreviation} updates and sources`;
  if (narrow) return <section className={styles.rail} aria-label={label}>
    <PregameAvailability reports={reports} />
    {sections.map((section) => <section key={section.key} className={styles.collapsible}>
      <h3 className={styles.collapsibleTitle}>
        <button type="button" className={styles.sectionToggle} aria-expanded={open[section.key]} aria-controls={`${base}-${section.key}`}
          onClick={() => setOpen({ ...open, [section.key]: !open[section.key] })}>{section.label}</button>
      </h3>
      <div id={`${base}-${section.key}`} hidden={!open[section.key]} className={styles.collapsibleBody}>{section.body}</div>
    </section>)}
  </section>;
  const keys = sections.map((section) => section.key);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = keys.indexOf(tab);
    const next = event.key === "ArrowRight" ? keys[(index + 1) % keys.length] : event.key === "ArrowLeft" ? keys[(index - 1 + keys.length) % keys.length]
      : event.key === "Home" ? keys[0] : event.key === "End" ? keys[keys.length - 1] : null;
    if (!next) return;
    event.preventDefault(); setTab(next); tabRefs.current[next]?.focus();
  };
  return <section className={styles.rail} aria-label={label}>
    <PregameAvailability reports={reports} />
    <div role="tablist" aria-label={label} className={styles.tabs} onKeyDown={onKeyDown}>
      {sections.map((section) => <button key={section.key} ref={(element) => { tabRefs.current[section.key] = element; }} type="button" role="tab"
        id={`${base}-${section.key}-tab`} aria-selected={tab === section.key} aria-controls={`${base}-${section.key}-panel`} tabIndex={tab === section.key ? 0 : -1}
        className={styles.tab} onClick={() => setTab(section.key)}>{section.label}</button>)}
    </div>
    {sections.map((section) => <div key={section.key} role="tabpanel" id={`${base}-${section.key}-panel`} aria-labelledby={`${base}-${section.key}-tab`}
      tabIndex={0} hidden={tab !== section.key} className={styles.tabPanel}>{section.body}</div>)}
  </section>;
}

export default function GameLineSnapshots({ data, onGameChange, availability = [], history = [] }: {
  data: GameLinesResponse;
  onGameChange?: (id: number) => void;
  availability?: StatusReport[];
  history?: StatusReport[];
}) {
  const selectId = useId();
  if (!data.enabled || data.status === "disabled") return null;
  const game = data.game;
  return <section aria-label="Game line combinations" className={styles.snapshots}>
    <header className={styles.gameHeader}>
      <div><label htmlFor={selectId}>Game</label><select id={selectId} value={game?.id ?? ""} onChange={(event) => onGameChange?.(Number(event.target.value))}>
        {!game && <option value="">No live or upcoming game</option>}
        {data.games.map((candidate) => <option value={candidate.id} key={candidate.id}>{gameLabel(candidate)}</option>)}
      </select></div>
      {game && <p className={styles.muted}>{PHASE_COPY[game.phase]}
        {game.observedAt && <> · checked <time dateTime={game.observedAt}>{formatTime(game.observedAt)}</time></>}</p>}
    </header>
    {!game && <p role="status" className={styles.stateEmpty}>No live or upcoming game for this team.{data.games.length ? " Earlier games are in the list above." : ""}</p>}
    {game?.phase === "unknown" && <p role="status" className={styles.stateWarn}>We can&apos;t read the game state right now, so the lineup isn&apos;t locked yet.</p>}
    {data.teams.map((team) => {
      const reports = availability.filter(report => report.teamId === team.teamId);
      const sameGame = history.filter(n => n.teamId === team.teamId && n.gameId === game?.id && n.date === game?.date);
      return <section aria-label={`${team.abbreviation} lines`} key={`${game?.id}:${team.teamId}`} className={styles.layout}>
        <div>
          <Entry team={team} games={data.games} entryView={data.entryView} />
          <PregameDecisions team={team} history={sameGame} />
          <GameGoalies team={team} />
        </div>
        <Sidebar team={team} games={data.games} selectedGameId={game?.id ?? null} reports={reports} />
      </section>;
    })}
  </section>;
}
