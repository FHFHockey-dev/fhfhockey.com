import React from "react";
import { LAST_FIVE_GAMES, type ActualStat, type LastFiveActual } from "lib/buyLowSellHigh/lastFiveActual";
import styles from "./BlshTrade.module.scss";

const COLUMNS: [ActualStat, string, string][] = [["goals", "G", "Goals"], ["assists", "A", "Assists"], ["points", "P", "Points"], ["powerPlayPoints", "PPP", "Power-play points"],
  ["shots", "SOG", "Shots on goal"], ["hits", "HIT", "Hits"], ["blocks", "BLK", "Blocked shots"], ["seconds", "TOI", "Ice time"]];
const day = (date: string, year = false) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) }).format(new Date(date + "T00:00:00Z"));
function Value({ stat, value }: { stat: ActualStat; value: number | null }) {
  if (value === null) return <span className={styles.muted}>Unavailable</span>;
  if (stat !== "seconds") return <>{value}</>;
  const s = Math.round(value);
  return <>{Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}</>;
}

/** What happened, apart from anything predicted. Takes no score, list or forecast. */
export default function LastFiveActualGames({ name, actual }: { name: string; actual?: LastFiveActual }) {
  const games = actual?.status === "available" ? actual.games : null, short = games !== null && games.length > 0 && games.length < LAST_FIVE_GAMES;
  return <section aria-label={`${name}: last five games played`} className={styles.actualGames}>
    <h3 className={styles.kicker}>Last five games played</h3>
    {actual?.status !== "available" || games === null ? <p className={styles.muted}>Game data is unavailable right now.</p>
      : games.length === 0 ? <p className={styles.muted}>No games played this season.</p> : <>
        {short && <p className={styles.evidenceLead}>{games.length === 1 ? "1 game played this season." : `${games.length} games played this season.`}</p>}
        <p className={styles.muted}>NHL numbers, with the day we read them.</p>
        <div className={styles.tableWrap} role="region" aria-label={`${name}: game numbers`} tabIndex={0}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Date</th><th scope="col">Opponent</th>
              {COLUMNS.map(([stat, short, full]) => <th scope="col" key={stat}><abbr title={full}>{short}</abbr></th>)}</tr></thead>
            <tbody>{games.map(game => <tr key={game.date}>
              <th scope="row"><span className={styles.num}>{day(game.date)}</span><small>{game.readOn ? `Read on ${day(game.readOn, true)}` : "Read date unknown"}</small></th><td>{game.opponent ?? "Unavailable"}</td>
              {COLUMNS.map(([stat]) => <td key={stat} className={styles.num}><Value stat={stat} value={game[stat]} /></td>)}</tr>)}</tbody>
            <tfoot><tr><th scope="row" colSpan={2}>{games.length === 1 ? "Total, 1 game" : `Total, ${games.length} games`}</th>
              {COLUMNS.map(([stat]) => <td key={stat} className={styles.num}><Value stat={stat} value={actual.totals[stat]} /></td>)}</tr></tfoot>
          </table>
        </div>
      </>}
    <p className={styles.muted}>These games show what happened. They aren&rsquo;t part of BLSH&rsquo;s track record.</p>
  </section>;
}
