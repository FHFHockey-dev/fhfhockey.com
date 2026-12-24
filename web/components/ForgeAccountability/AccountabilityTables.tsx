import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { type DriftPoint, type DriftResponse, type GameRow, type GameSort, type GamesResponse, type StatError, type TotalSort, type TotalsResponse } from "lib/forge-accountability/accountabilityContract";
import { driftSegments } from "lib/forge-accountability/accountabilityMetrics";
import { readAccountability } from "./accountabilityRequest";
import { count, etTime, fixed, LEAN, MISSING, POSITION, shortDate, signed, STATUS } from "./accountabilityFormat";
import styles from "./ForgeAccountability.module.scss";

export type Sorting<T extends string> = { key: T; dir: "asc" | "desc" };
type HeadProps<T extends string> = { id: T; label: string; title?: string; sorting: Sorting<T>; onSort: (id: T) => void; text?: boolean };
function Head<T extends string>({ id, label, title, sorting, onSort, text }: HeadProps<T>) {
  const active = sorting.key === id;
  return <th scope="col" className={text ? styles.textCell : undefined} aria-sort={active ? (sorting.dir === "asc" ? "ascending" : "descending") : "none"}>
    <button type="button" onClick={() => onSort(id)} title={title}>{label}<span aria-hidden="true">{active ? (sorting.dir === "asc" ? "▲" : "▼") : ""}</span></button></th>;
}
const Off = ({ value }: { value: number | null }) => <td className={value === null ? undefined : Math.abs(value) < 0.005 ? undefined : value > 0 ? styles.high : styles.low}>{signed(value)}</td>;
const playerName = (row: { player: string | null; playerId: number }) => row.player ?? `Name unavailable (${row.playerId})`;

export function StatTable({ stats, missing }: { stats: StatError[]; missing: number }) {
  return <section className={styles.panel} aria-labelledby="stat-errors"><header className={styles.panelHeader}><h3 id="stat-errors">Accuracy by stat</h3></header>
    <p className={styles.note}>Per player-game. Small stats like goals have small misses, so compare each with its own actual average. Direction says &ldquo;About even&rdquo; when the lean, before rounding, is less than 5% of that stat&apos;s actual average. Averages below 0.01 count as 0.01. These are the same games as above{missing > 0 && `, so ${count(missing)} with a missing stat ${missing === 1 ? "is" : "are"} left out`}.</p>
    <div className={styles.scroll} role="region" aria-label="Accuracy by stat" tabIndex={0}><table>
      <thead><tr><th scope="col" className={styles.textCell}>Stat</th><th scope="col">Projected</th><th scope="col">Actual</th><th scope="col">Avg. miss</th><th scope="col">Lean</th><th scope="col" className={styles.textCell}>Direction</th></tr></thead>
      <tbody>{stats.map(row => <tr key={row.key}><th scope="row"><abbr title={row.name}>{row.label}</abbr></th><td>{fixed(row.meanProjected)}</td><td>{fixed(row.meanActual)}</td><td>{fixed(row.mae)}</td><Off value={row.bias} />
        <td className={styles.textCell}>{row.biasLabel ? LEAN[row.biasLabel] : MISSING}</td></tr>)}</tbody></table></div></section>;
}

const LEADS: Record<number, string> = { 6: "6 days out", 3: "3 days out", 1: "1 day out", 0: "Game day" };
/** Drawn only once two checkpoints exist. A missing checkpoint leaves a gap: no zero, no joined line. */
export function DriftLine({ points }: { points: DriftPoint[] }) {
  const known = points.filter(point => point.captured);
  if (known.length < 2) return null;
  const values = known.map(point => point.projected!), low = Math.min(...values), span = Math.max(...values) - low || 1;
  const at = (point: DriftPoint) => ({ x: 10 + (6 - point.leadDays) / 6 * 280, y: 62 - (point.projected! - low) / span * 46 });
  return <svg className={styles.drift} viewBox="0 0 300 74" role="img" aria-label={`Projection at each saved checkpoint: ${points.map(point => `${LEADS[point.leadDays]} ${point.captured ? fixed(point.projected) : "not captured"}`).join(", ")}`}>
    {driftSegments(points).map(([from, to]) => <line key={to.leadDays} x1={at(from).x} y1={at(from).y} x2={at(to).x} y2={at(to).y} />)}
    {known.map(point => <circle key={point.leadDays} cx={at(point).x} cy={at(point).y} r={5} />)}</svg>;
}
function Detail({ row }: { row: GameRow }) {
  const drift = useQuery({ queryKey: ["forge-accountability", "drift", row.playerId, row.gameId, row.date], staleTime: 600000, retry: false,
    queryFn: ({ signal }) => readAccountability<DriftResponse>({ view: "drift", player: String(row.playerId), game: String(row.gameId), date: row.date }, signal) });
  return <div className={styles.detail}>
    <div className={styles.scroll} role="region" aria-label={`${playerName(row)} stat by stat`} tabIndex={0}><table><caption>Stat by stat</caption><thead><tr><th scope="col" className={styles.textCell}>Stat</th>{row.stats.map(stat => <th key={stat.key} scope="col">{stat.label}</th>)}</tr></thead>
      <tbody><tr><th scope="row">Projected</th>{row.stats.map(stat => <td key={stat.key}>{fixed(stat.projected)}</td>)}</tr>
        <tr><th scope="row">Actual</th>{row.stats.map(stat => <td key={stat.key}>{stat.actual === null ? MISSING : fixed(stat.actual, 0)}</td>)}</tr></tbody></table></div>
    <div><h4>Projection as the game got closer</h4>
      {drift.isError ? <p className={styles.note} role="alert">These checkpoints didn&apos;t load. <button type="button" className={styles.textButton} onClick={() => drift.refetch()}>Try again</button></p>
        : drift.isPending ? <p className={styles.note} role="status">Loading checkpoints…</p>
          : <><DriftLine points={drift.data.points} /><dl className={styles.checkpoints}>{drift.data.points.map(point => <div key={point.leadDays}><dt>{LEADS[point.leadDays]}</dt><dd className={point.captured ? styles.captured : undefined}>{point.captured ? fixed(point.projected) : "Not captured"}</dd></div>)}</dl></>}
      <dl className={styles.times}><div><dt>Forecast issued</dt><dd>{etTime(row.issuedAt)}</dd></div><div><dt>Saved, inferred from the last-5 row</dt><dd>{etTime(row.savedAtInferred)}</dd></div></dl>
      {row.reaimed && <p className={styles.note}>FORGE had no projection built for this exact game, so the saved number is its latest one, adjusted for this opponent.</p>}</div>
  </div>;
}

export function GamesTable({ data, sorting, onSort }: { data: GamesResponse; sorting: Sorting<GameSort>; onSort: (id: GameSort) => void }) {
  const [open, setOpen] = useState<string | null>(null), head = { sorting, onSort };
  return <div className={styles.scroll} role="region" aria-label="Projected and actual points per game" tabIndex={0}><table className={styles.main}>
    <caption className={styles.hidden}>Projected and actual fantasy points per game</caption>
    <thead><tr><Head id="player" label="Player" text {...head} /><Head id="date" label="Date" text {...head} /><Head id="team" label="Game" text {...head} /><Head id="projected" label="Projected" {...head} /><Head id="actual" label="Actual" {...head} />
      <Head id="variance" label="Diff." title="Projected minus actual" {...head} /><Head id="error" label="Miss" title="Size of the difference" {...head} /><Head id="baseline" label="Last 5" title="Average of up to five previous games this season" {...head} /><th scope="col" className={styles.textCell}>Status</th></tr></thead>
    <tbody>{data.rows.map(row => {
      const id = `${row.date}-${row.gameId}-${row.playerId}`, expanded = open === id;
      return <Fragment key={id}><tr className={expanded ? styles.openRow : undefined}>
        <th scope="row"><button type="button" className={styles.expander} aria-expanded={expanded} aria-controls={expanded ? `detail-${id}` : undefined} onClick={() => setOpen(expanded ? null : id)}><span aria-hidden="true">{expanded ? "−" : "+"}</span>{playerName(row)}{row.position && <small>{POSITION[row.position] ?? row.position}</small>}</button></th>
        <td className={styles.textCell}>{shortDate(row.date)}</td><td className={styles.textCell}>{row.team} {row.home ? "vs." : "at"} {row.opponent}</td>
        <td>{fixed(row.projected)}</td><td>{fixed(row.actual)}</td><Off value={row.variance} /><td>{fixed(row.error)}</td><td>{fixed(row.baseline)}</td><td className={styles.textCell}>{row.status === "graded" && row.reportedOut ? "Reported out, but played" : row.status === "reported_out" && row.dressed === false ? "Reported out, didn't play" : STATUS[row.status]}</td></tr>
      {expanded && <tr id={`detail-${id}`}><td colSpan={9} className={styles.detailCell}><Detail row={row} /></td></tr>}</Fragment>;
    })}</tbody></table></div>;
}

export function TotalsTable({ data, sorting, onSort }: { data: Pick<TotalsResponse, "rows">; sorting: Sorting<TotalSort>; onSort: (id: TotalSort) => void }) {
  const head = { sorting, onSort };
  return <div className={styles.scroll} role="region" aria-label="Totals by player" tabIndex={0}><table className={styles.main}>
    <caption className={styles.hidden}>Projected and actual fantasy points added up by player</caption>
    <thead><tr><Head id="player" label="Player" text {...head} /><Head id="team" label="Team" text {...head} /><Head id="games" label="Games" title="Graded games" {...head} /><Head id="projected" label="Projected" {...head} /><Head id="actual" label="Actual" {...head} />
      <Head id="variance" label="Diff." title="Projected minus actual, added up" {...head} /><Head id="mae" label="Avg. miss" title="Average miss (MAE)" {...head} /><Head id="bias" label="Lean" title="Average of projected minus actual (bias)" {...head} />
      <Head id="rmse" label="RMSE" title="Like average miss, but big misses count more" {...head} /><Head id="matchedGames" label="Matched" title="Games that also have a last-5 average" {...head} /><Head id="matchedForgeMae" label="FORGE miss" title="FORGE's average miss on matched games" {...head} /><Head id="matchedBaselineMae" label="Last-5 miss" title="The last-5 average's miss on matched games" {...head} /><Head id="satOut" label="Didn't dress" {...head} /></tr></thead>
    <tbody>{data.rows.map(row => <tr key={row.playerId}><th scope="row"><span className={styles.name}>{playerName(row)}{row.position && <small>{POSITION[row.position] ?? row.position}</small>}{row.fewGames && <em>Few games</em>}</span></th>
      <td className={styles.textCell}>{row.team}</td><td>{count(row.games)}</td><td>{fixed(row.projected)}</td><td>{fixed(row.actual)}</td><Off value={row.variance} /><td>{fixed(row.mae)}</td><Off value={row.bias} /><td>{fixed(row.rmse)}</td><td>{count(row.matchedGames)}</td><td>{fixed(row.matchedForgeMae)}</td><td>{fixed(row.matchedBaselineMae)}</td><td>{count(row.satOut)}</td></tr>)}</tbody></table></div>;
}
