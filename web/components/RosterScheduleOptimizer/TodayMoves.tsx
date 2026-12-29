import type { ReactNode } from "react";
import type { PlanningPlayer, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import type { DayMoves, Gain, TodayMove, TodayRankings } from "lib/rosterScheduleOptimizer/todayMoves";
import type { TodayWindow } from "lib/rosterScheduleOptimizer/todayWindow";
import { planningDay, planningDayStart } from "lib/rosterScheduleOptimizer/planningDates";
import { IF_MINIMUM_REACHED } from "lib/rosterScheduleOptimizer/pointsComparison";
import { clock, dayTurnText, moment, viewerZone } from "lib/rosterScheduleOptimizer/turnTimes";
import { startsNet } from "./planGrid";
import styles from "./TodayMoves.module.scss";

const SHOWN = 5;
export const dayText = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const monthDay = (date: string) => `${date.slice(5, 7)}/${date.slice(8, 10)}`;
export const gamesOn = (date: string) => `Games on ${monthDay(date)}`;
const plus = (value: number) => { const shown = Number(value.toFixed(1)); return `${shown > 0 ? "+" : ""}${shown}`; };
/** "+3 starts, +12 pts". A day without a game is a known 0; only a missing projection reads unknown. */
const starts = (games: number) => `${plus(games)} start${Math.abs(games) === 1 ? "" : "s"}`;
/** Skater starts are whole; projected goalie starts keep their own label, and an unknown chance is said (TJ #342). */
export const startsText = ({ games, starts: parts }: Gain) => !parts ? starts(games) : [...(parts.skaterGames || !parts.goalieStarts && !parts.unknownPlayerIds.length ? [starts(parts.skaterGames)] : []),
  ...(parts.goalieStarts ? [startsNet(0, { ...parts, skaterGames: 0 })] : []), ...(parts.unknownPlayerIds.length ? ["goalie start chance unknown"] : [])].join(", ");
/** `label` false: the caller sets the goalie minimum's words apart from the number. */
export const gainText = (gain: Gain, categories: boolean, label = true) => { const { points } = gain; return `${startsText(gain)}${categories ? "" : points === null ? ", points unknown" : `, ${plus(points)} pts${gain.conditional && label ? ` ${IF_MINIMUM_REACHED}` : ""}`}`; };
/** An instant in the viewer's zone, naming New York's 3:00 a.m. where it is that and reads differently here. */
const when = (instant: string, zone: string) => { const text = moment(instant, zone), turn = Date.parse(instant) === Date.parse(planningDayStart(planningDay(instant)));
  return turn && clock(instant, zone) !== "3:00 AM" ? `${text} your time (3:00 a.m. ET)` : turn ? `${text} ET` : text; };
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Blueprint D2 and D3 (TJ #334, #343): the moves that count before today's first lock, best for the rest of the matchup
 * first and best tonight second; once Today is closed or off, a dated preview that can't be used. It follows the day the
 * plan starts from (TJ, F-042): on a later day it names that day, and its moves are only ever that preview. */
export default function TodayMoves({ window, rankings, loading, now, endDate, categories, players, weekPlan, askStarts, outOfDate = false, canUse, reasonId, onUse, onPreview, previewed, select }: {
  window: TodayWindow; rankings: TodayRankings | undefined; loading: boolean; now: Date; endDate: string; categories: boolean; players: ReadonlyMap<string, PlanningPlayer>;
  /** The suggested week plan and what it adds, to say when it skips tonight's best. */
  weekPlan?: { steps: PlanStep[]; gain: Gain };
  /** Asks for the goalie starts so far, beside gains that depend on them (V-08). */
  askStarts?: ReactNode;
  /** The plan behind the ranking has expired and nothing newer has arrived. */
  outOfDate?: boolean;
  canUse: boolean; reasonId?: string; onUse?: (steps: PlanStep[]) => void;
  /** Shows a move in the week without choosing it. `later`: it is for a day that can't be used from here. */
  onPreview?: (steps: PlanStep[], canUse: boolean, later: boolean) => void; /** The moves on show. */ previewed?: PlanStep[]; select: (id: string) => void }) {
  const zone = viewerZone(), name = (id: string) => players.get(id)?.name ?? id, through = `Through ${dayText(endDate)}`;
  const today = window.state === "open" && !window.nextDayAdds && rankings?.today?.day === window.day ? rankings.today : null;
  // Ranked before the day turned: still only a preview until the page has recomputed for the new day.
  const ahead = rankings?.next && (window.state === "ahead" ? rankings.next.day === window.day : rankings.next.day >= window.day) ? rankings.next : null;
  const move = (item: TodayMove, index: number, list: "matchup" | "day", listDay: string, dayName: string, usable: boolean) => {
    const player = players.get(item.playerId), lines = [[through, item.matchup, "matchup"], [dayName, item.day, "day"]] as const;
    const blocked = !item.budgetVerified ? `rso-today-allowance-${item.playerId}` : undefined;
    const skipped = usable && list === "day" && index === 0 && weekPlan?.steps.length && !weekPlan.steps.some(step => step.type === "add" && step.playerId === item.playerId);
    const planNote = planDrops(item, listDay, dayName, usable);
    return <li key={item.playerId} className={styles.move}>
      <div className={styles.who}><span className={styles.rank} aria-label={`Number ${index + 1}`}>{index + 1}</span><span className={styles.add}>ADD</span>
        <button type="button" className={styles.name} onClick={() => select(item.playerId)}>{name(item.playerId)}</button>
        <small>{player?.teamAbbreviation ?? "—"} · {player?.eligiblePositions.join("/") || "—"}{item.claim && " · Waivers"}</small></div>
      <div className={styles.who}>{item.dropPlayerId ? <><span className={styles.drop}>DROP</span><button type="button" className={styles.name} onClick={() => select(item.dropPlayerId!)}>{name(item.dropPlayerId)}</button></>
        : <small>{item.reserve ? `Move ${name(item.reserve.playerId)} to ${item.reserve.position} first; no drop needed` : "No drop needed"}</small>}</div>
      {/* The goalie minimum's words stand small under the last gain they belong to (TJ, Dec 28, 2026); a screen reader hears them with each. */}
      <dl>{[...lines].sort((a, b) => Number(b[2] === list) - Number(a[2] === list)).map(([label, gain, key], index, rows) =>
        <div key={key} data-lead={key === list || undefined}><dt>{label}</dt><dd>{gainText(gain, categories, false)}{!categories && gain.conditional && gain.points !== null && <small className={rows.slice(index + 1).some(([, other]) => other.conditional) ? styles.srOnly : undefined}> {IF_MINIMUM_REACHED}</small>}</dd></div>)}</dl>
      {item.claim && <p>Only if your waiver claim goes through.</p>}
      {skipped && <p>Not in the suggested week plan, which adds {gainText(weekPlan!.gain, categories)}.</p>}
      {planNote && <p>{planNote}</p>}
      {usable && blocked && <p id={blocked}>Adds left for these dates are unknown. Set them in League rules to use this swap.</p>}
      {onPreview || usable && onUse ? <div className={styles.actions}>{onPreview && <button type="button" className={styles.show} aria-pressed={previewed === item.steps} disabled={outOfDate}
        aria-label={`Preview this swap: add ${name(item.playerId)}${item.dropPlayerId ? `, drop ${name(item.dropPlayerId)}` : ""}${usable ? "" : `, for ${dayName}`}`} onClick={() => onPreview(item.steps, usable && canUse && item.budgetVerified, !usable)}>Preview</button>}
      {usable && onUse && <button type="button" className={styles.use} disabled={!canUse || !item.budgetVerified} aria-describedby={!canUse ? reasonId : blocked}
        aria-label={`Use this swap: add ${name(item.playerId)}${item.dropPlayerId ? `, drop ${name(item.dropPlayerId)}` : ""}`} onClick={() => onUse(item.steps)}>Use this swap</button>}</div> : null}
    </li>;
  };
  /** One sentence on why the week plan on screen drops someone else for the same pickup, or null (TJ #533). */
  const planDrops = (item: TodayMove, listDay: string, dayName: string, usable: boolean) => {
    const steps = weekPlan?.steps ?? [], index = steps.findIndex(step => step.type === "add" && step.playerId === item.playerId), dropId = steps[index]?.dropPlayerId ?? null;
    if (index < 0 || dropId === item.dropPlayerId) return null;
    const day = planningDay(steps[index].effectiveAt), instead = item.planDrop?.dropPlayerId === dropId ? item.planDrop : undefined;
    const plan = `The week plan ${day === listDay ? "" : `adds ${name(item.playerId)} on ${dayText(day)} and `}${dropId ? `drops ${name(dropId)} instead` : "drops nobody"}`;
    if (item.dropPlayerId === null) return `${plan}; this way nobody has to be dropped.`;
    if (steps.slice(0, index).some(step => step.type === "add" && step.playerId === dropId)) return `${plan}, after picking them up first.`;
    if (!instead) return `${plan}; that wasn't compared here.`;
    const text = gainText(instead.gain, categories), same = text === gainText(item[instead.span], categories);
    return `${plan}; doing that ${usable ? "today" : `for ${dayName}`} gives ${same ? "no more" : text} ${instead.span === "matchup" ? through.replace("Through", "through") : usable ? "tonight" : "that day"}.`;
  };
  const lists = (moves: DayMoves, dayName: string, usable: boolean) => <>{ranked(moves, dayName, usable, moves.conditional)}{moves.conditional && <section className={styles.ifReached} aria-label="If you reach your goalie minimum">
    <h3>Only if you reach your goalie minimum</h3>{askStarts}{ranked({ ...moves, ...moves.conditional }, dayName, usable)}</section>}
    {!moves.conditional && [...moves.matchup, ...moves.tonight].some(item => item.matchup.conditional || item.day.conditional) && askStarts}</>;
  /** `apart`: the moves listed apart, so an empty list here doesn't deny them. Without it, for that group itself, empty lists are left out. */
  const ranked = (moves: DayMoves, dayName: string, usable: boolean, apart?: DayMoves["conditional"]) => ([["matchup", "Best for the rest of the matchup", moves.matchup, "for the rest of the matchup"],
    ["day", usable ? "Best tonight" : `Best on ${dayName}`, moves.tonight, usable ? "tonight" : `on ${dayName}`]] as const).filter(([, , rows]) => rows.length || moves.conditional === apart).map(([key, title, rows, span]) => <section key={key} aria-label={moves.conditional === apart ? title : `${title}, ${IF_MINIMUM_REACHED}`}>
      <h4>{title}</h4>
      {rows.length ? <ol>{rows.slice(0, SHOWN).map((item, index) => move(item, index, key, moves.day, dayName, usable))}</ol> : <p>No move we checked {apart?.[key === "day" ? "tonight" : key].length ? "is a sure gain over" : "beats"} holding your roster {span}.</p>}
    </section>);
  const nothing = !rankings || window.state === "ahead" && !ahead, waiting = loading && nothing, unranked = !loading && nothing, titled = window.isToday && window.state !== "weekly";
  return <section className={styles.today} aria-labelledby={titled ? "rso-today-title" : undefined} aria-label={titled || window.state === "weekly" ? undefined : gamesOn(window.day)}>
    {titled && <p id="rso-today-title"><strong>Today&apos;s games</strong></p>}
    <div className={styles.state} role="status">
      {window.state === "weekly" ? <p><strong>Your league sets lineups once a week,</strong> so there is no separate Today. Use Full Week.</p>
        : window.state === "open" ? <><p><strong>Today, {dayText(window.day)}.</strong> Closes at {clock(window.lockAt!, zone)}, when the first game locks.</p>
          {window.nextDayAdds && <p><strong>Adds in your league count from the next day,</strong> so no pickup can help tonight.</p>}</>
        : window.state === "closed" ? <><p><strong>Today is closed.</strong> The first game locked{window.lockAt && Date.parse(window.lockAt) <= now.getTime() ? ` at ${clock(window.lockAt, zone)}` : ""}. Today reopens at {dayTurnText(now, zone)}.</p>
          {window.laterTonight && <p>Games later tonight still count in Full Week.</p>}</>
        : window.state === "ahead" ? <p><strong>{gamesOn(window.day)}:</strong> {plural(window.games, "game")}, {window.games === 1 ? "at" : "the first at"} {clock(window.lockAt!, zone)}.</p>
        : window.state === "unknown" && !window.isToday ? <p><strong>{gamesOn(window.day)}:</strong> {plural(window.games, "game")}. At least one has no start time yet, so no move is offered for this day. Use Full Week.</p>
        : window.state === "unknown" ? <p><strong>We can&apos;t tell when Today closes.</strong> A game today has no start time yet, so no move is offered for tonight. Use Full Week.</p>
        : <p><strong>{window.isToday ? `No games today (${dayText(window.day)}).` : `No games on ${monthDay(window.day)}.`}</strong></p>}
      {window.state !== "weekly" && window.state !== "open" && window.next?.day !== window.day && (window.next
        ? <p>{window.state === "off" ? "The next games are" : "Next games:"} {dayText(window.next.day)}{window.next.firstGameAt ? `, from ${clock(window.next.firstGameAt, zone)}` : ""}.</p>
        : <p>No games are left in these dates.</p>)}
    </div>
    {window.state !== "weekly" && (window.addsEnd || window.waiversFrom || window.addBy) && <ul className={styles.deadlines} aria-label="Before the next games">
      {window.addBy && window.next && <li>To use a pickup on {dayText(window.next.day)}, add them by {when(window.addBy, zone)}.</li>}
      {window.addsEnd && <li>{window.addsEnd.remaining === null ? "This period's adds end" : `Your ${plural(window.addsEnd.remaining, "add")} left ${window.addsEnd.remaining === 1 ? "expires" : "expire"}`} {when(window.addsEnd.at, zone)}, before the next game.</li>}
      {window.waiversFrom && <li>The first waiver player clears {when(window.waiversFrom, zone)}. Claim them before then.</li>}
    </ul>}
    {window.state !== "weekly" && waiting && <p role="status">Comparing moves for {window.isToday ? "today" : monthDay(window.day)}…</p>}
    {window.state !== "weekly" && unranked && <p role="status">{outOfDate ? "This plan is out of date. Recalculate to compare moves." : `${window.isToday ? "Today's moves" : `Moves for ${monthDay(window.day)}`} weren't compared. Search again, or use Full Week.`}</p>}
    {today && lists(today, "Tonight", true)}
    {!today && window.state !== "weekly" && ahead && <section className={styles.preview} aria-label={`Preview of ${dayText(ahead.day)}`}>
      <h3>Preview: {dayText(ahead.day)} <span>{window.isToday && ahead.day === window.day ? "Recalculate to use" : "Not today"}</span></h3>
      <p>What each move would add if you made it for that day. Check again when {dayText(ahead.day)} opens.</p>
      {lists(ahead, dayText(ahead.day), false)}
    </section>}
    {(today || !!ahead && window.state !== "weekly") && <p className={styles.note}>Compared with making no moves. {through} includes {today ? "tonight" : dayText(ahead!.day)} and assumes you keep them and make no other move.</p>}
  </section>;
}
