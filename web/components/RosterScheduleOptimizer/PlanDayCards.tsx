import type { GameForecastPoints } from "lib/rosterScheduleOptimizer/planning";
import type { StartsNet } from "lib/rosterScheduleOptimizer/planFacts";
import type { PlanningGame, PlanningPlayer } from "lib/rosterScheduleOptimizer/planningTypes";
import { IF_MINIMUM_REACHED } from "lib/rosterScheduleOptimizer/pointsComparison";
import { lastName } from "./SlotWeekGrid";
import { moveNote, moveTime, pointTiers, signed, signedPoints, startsNet, stripLabel, type PlanGrid } from "./planGrid";
import styles from "./PlanDayCards.module.scss";

/** The Plan grid on a phone: one card a day, the streaming spot first, then the rest of that day's lineup. */
export default function PlanDayCards({ dates, plan, players, games, pointsFor }: { dates: string[]; plan: PlanGrid; players: PlanningPlayer[]; games: PlanningGame[];
  pointsFor?: (playerId: string, gameId: string) => GameForecastPoints }) {
  const playerById = new Map(players.map(player => [player.id, player])), nameOf = (id: string) => playerById.get(id)?.name ?? id;
  const gameOn = (id: string, date: string) => games.find(game => game.date === date && game.teamAbbreviation === playerById.get(id)?.teamAbbreviation);
  const tier = pointTiers(plan.facts.assignments.map(row => ({ playerClass: playerById.get(row.playerId)?.playerClass ?? "", value: pointsFor?.(row.playerId, row.gameId).expected })));
  const rows = (id: string, date: string) => { const row = plan.facts.assignments.find(item => item.date === date && item.playerId === id), game = gameOn(id, date);
    const points = row && pointsFor?.(id, row.gameId).expected;
    return { slot: row?.slotId.split("#")[0] ?? "BN", opponent: game ? `${game.home ? "vs" : "@"} ${game.opponent}` : null,
      state: row ? "starts" : game ? "on the bench" : "no game", points: !row || !plan.pointsLeague ? null : typeof points === "number" ? points.toFixed(1) : "—",
      tier: typeof points === "number" ? tier(playerById.get(id)?.playerClass ?? "", points) : undefined }; };
  const partial = (points: number | null, ids: string[], starts?: StartsNet) => { const text = plan.partialText(plan.pointsLeague && points !== null ? ids : null, starts?.unknownPlayerIds); return text && <em className={styles.partial} title={text}> partial<span className={styles.srOnly}>{text.replace("Partial", "")}</span></em>; };
  return <ol className={styles.days} aria-label="Plan by day">{dates.filter(date => plan.days.has(date)).map(date => {
    const day = plan.days.get(date)!, spots = plan.streamers.get(date) ?? new Map<string, number>(), moves = plan.moves.get(date) ?? [];
    const rest = plan.facts.assignments.filter(row => row.date === date && !spots.has(row.playerId));
    return <li key={date} className={styles.day}>
      <header><h4>{new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })}</h4>
        <p><b data-sign={day.netGames > 0 ? "up" : day.netGames < 0 ? "down" : undefined}>{startsNet(day.netGames, day.starts)}</b>{plan.pointsLeague && ` · ${signedPoints(day.netPoints)} FPts${day.conditional ? ` ${IF_MINIMUM_REACHED}` : ""}`}{partial(day.netPoints, day.partial, day.starts)} <span>vs Hold</span></p></header>
      {[...spots].map(([id, spot]) => { const move = moves.find(item => item.playerId === id), row = rows(id, date), note = move && moveNote(move);
        const meta = `${row.slot} · ${playerById.get(id)?.teamAbbreviation}${row.opponent ? ` ${row.opponent}` : ""}`;
        const body = <><small data-strip="" className={styles.strip}><span>{stripLabel(spot, plan.spots, move)}</span></small>
          {move ? <><span className={styles.added}><b>+ {nameOf(id)}</b><span>{meta} · {row.state}</span></span>
            <span className={styles.dropped} data-none={move.dropPlayerId ? undefined : ""}><b>{move.dropPlayerId ? `− ${nameOf(move.dropPlayerId)}` : "No drop needed"}</b>{row.points !== null && <strong data-tier={row.tier} title={`${nameOf(id)}'s projected points`}><span className={styles.srOnly}>{nameOf(id)}&apos;s projected points: </span>{row.points}</strong>}</span>
            <span className={styles.open}>{move.claim ? "Claim takes" : "Takes"} effect {moveTime(move.effectiveAt, plan.timeZone)}{note ? `; ${note}` : ""}</span></>
            : <span className={styles.who}><b>{nameOf(id)}</b><span>{meta} · held, {row.state}</span>{row.points !== null && <strong data-tier={row.tier}>{row.points}</strong>}</span>}
          {move && move.widelyRostered !== null && <span className={styles.warn}>⚠ {move.widelyRostered}% rostered: another team may claim this player</span>}
        </>;
        return move && plan.onMove ? <button type="button" key={id} className={styles.spot} data-stream="" onClick={() => plan.onMove!(move.stepId)}>{body}</button>
          : <div key={id} className={styles.spot} data-stream="" data-idle={row.state !== "starts" || undefined}>{body}</div>; })}
      {rest.length > 0 && <ul className={styles.rest} aria-label="Rest of the lineup">{rest.map(row => { const info = rows(row.playerId, date);
        return <li key={row.playerId}><b>{info.slot}</b><span>{lastName(nameOf(row.playerId))} <small>{info.opponent}</small></span><strong data-tier={info.tier}>{info.points}</strong></li>; })}</ul>}
      {day.displaced.length > 0 && <p className={styles.open}>Without {day.displaced.map(row => nameOf(row.playerId)).join(", ")}, who would start if you hold</p>}
      <footer>Running total <b>{startsNet(day.totalGames, day.totalStarts)}</b>{plan.pointsLeague && ` · ${signedPoints(day.totalPoints)} FPts${day.totalConditional && day.totalPoints !== null ? ` ${IF_MINIMUM_REACHED}` : ""}`}{partial(day.totalPoints, day.totalPartial, day.totalStarts)}</footer>
    </li>; })}</ol>;
}
