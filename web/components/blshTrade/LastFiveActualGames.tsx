import React from "react";
import { LAST_FIVE_GAMES, type ActualStat, type LastFiveActual } from "lib/buyLowSellHigh/lastFiveActual";
import styles from "./BlshTrade.module.scss";

const COLUMNS: [ActualStat, string, string][] = [["goals", "G", "Goals"], ["assists", "A", "Assists"], ["points", "P", "Points"], ["powerPlayPoints", "PPP", "Power-play points"],
  ["shots", "SOG", "Shots on goal"], ["hits", "HIT", "Hits"], ["blocks", "BLK", "Blocked shots"], ["seconds", "TOI", "Ice time"]];
const day = (date: string, year = false) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) }).format(new Date(date + "T00:00:00Z"));
function Value({ stat, value }: { stat: ActualStat; value: number | null }) {
  if (value === null) return <span className={styles.unknown}><span>Unavailable</span></span>;
  if (stat !== "seconds") return <>{value}</>;
  const s = Math.round(value);
  return <>{Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}</>;
}

/** What happened, apart from anything predicted. Takes no score, list or forecast. On a phone each game takes two lines, so no number is off screen;
 * the explicit roles keep it a table for screen readers there. */
export default function LastFiveActualGames({ name, actual, trackRecordNote = true }: { name: string; actual?: LastFiveActual; trackRecordNote?: boolean }) {
  const games = actual?.status === "available" ? actual.games : null, short = games !== null && games.length > 0 && games.length < LAST_FIVE_GAMES;
  return <section aria-label={`${name}: last five games played`} className={styles.actualGames}>
    <h3 className={styles.kicker}>Last five games played</h3>
    {actual?.status !== "available" || games === null ? <p className={styles.muted}>Game data is unavailable right now.</p>
      : games.length === 0 ? <p className={styles.muted}>No games played this season.</p> : <>
        {short && <p className={styles.evidenceLead}>{games.length === 1 ? "1 game played this season." : `${games.length} games played this season.`}</p>}
        <p className={styles.muted}>NHL numbers, with the day we read them.</p>
        <table role="table" className={styles.games} aria-label={`${name}: game numbers`}>
          <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Date</th><th role="columnheader" scope="col">Opponent</th>
              {COLUMNS.map(([stat, short, full]) => <th role="columnheader" scope="col" key={stat}><abbr title={full}>{short}</abbr></th>)}</tr></thead>
          <tbody role="rowgroup">{games.map(game => <tr role="row" key={game.date}>
              <th role="rowheader" scope="row"><span className={styles.num}>{day(game.date)}</span><small>{game.readOn ? `Read on ${day(game.readOn, true)}` : "Read date unknown"}</small></th><td role="cell" className={styles.opponent}>{game.opponent ?? "Unavailable"}</td>
              {COLUMNS.map(([stat]) => <td role="cell" key={stat} className={styles.num}><Value stat={stat} value={game[stat]} /></td>)}</tr>)}</tbody>
          <tfoot role="rowgroup"><tr role="row"><th role="rowheader" scope="row" colSpan={2}>{games.length === 1 ? "Total, 1 game" : `Total, ${games.length} games`}</th>
              {COLUMNS.map(([stat]) => <td role="cell" key={stat} className={styles.num}><Value stat={stat} value={actual.totals[stat]} /></td>)}</tr></tfoot>
        </table>
      </>}
    {games !== null && games.length > 0 && <p className={styles.muted}>These games show what happened.{trackRecordNote && <> They aren&rsquo;t part of BLSH&rsquo;s track record.</>}</p>}
  </section>;
}
