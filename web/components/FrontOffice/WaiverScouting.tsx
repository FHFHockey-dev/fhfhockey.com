import { useMemo, useState } from "react";
import { waiverComparison } from "lib/frontOffice/waivers";
import type { GoalieLog, OfficeDepartmentProps } from "lib/frontOffice/types";
import DateRange from "./DateRange";
import GainingTheCrease from "./GainingTheCrease";
import crease from "./GainingTheCrease.module.scss";
import styles from "./FrontOffice.module.scss";

const metricLabel = (key: string) => key === "FP" ? "Fantasy points" : key;
const display = (n: number, key = "") => key === "SV%" ? (100 * n).toFixed(2) + "%" : Number(n.toFixed(2)).toLocaleString();
const signed = (n: number, key = "") => (n > 0 ? "+" : "") + display(n, key);

export default function WaiverScouting({ context, focus, navigate, saveLog }: OfficeDepartmentProps & {
  saveLog: (log: GoalieLog) => void;
}) {
  const [goalies, setGoalies] = useState(false);
  const [selected, setSelected] = useState(focus?.playerId ?? context.wire[0]?.id ?? "");
  const [dropId, setDropId] = useState(focus?.dropId ?? "");
  const periods = [...(context.outlook ? [context.outlook] : []), ...context.periods];
  const [periodId, setPeriod] = useState(focus?.periodId ?? periods[0]?.id ?? "");
  const period = periods.find(p => p.id === periodId);
  const target = context.wire.find(p => p.id === selected), drop = context.own.players.find(p => p.id === dropId) ?? null;
  const result = useMemo(() => !goalies && target ? waiverComparison(context, target, drop, period) : null,
    [context, target, drop, period, goalies]);
  const [showScenario, setShowScenario] = useState(false);
  return <section className={styles.department} aria-labelledby="wire-heading">
    <header className={styles.departmentHead}>
      <div><h2 id="wire-heading">Waiver Scouting</h2><p>Compare a pickup with holding your current roster.</p></div>
      <label className={styles.headerSelect}>Comparison period<select value={periodId} onChange={e => setPeriod(e.target.value)}><option value="">Historical evidence only</option>
        {periods.map(p => <option key={p.id} value={p.id}>{p.name} · {p.start} – {p.end}</option>)}</select></label>
    </header>
    <div className={crease.switcher} role="group" aria-label="Scouting view">
      <button type="button" aria-pressed={!goalies} onClick={() => setGoalies(false)}>All players</button>
      <button type="button" aria-pressed={goalies} onClick={() => setGoalies(true)}>Goalies</button>
    </div>
    {goalies ? <GainingTheCrease context={context} period={period} saveLog={saveLog} /> : <>
    <div className={styles.twoCol}>
      <section><h3>{context.own.name}</h3><label>Outgoing player<select value={dropId} onChange={e => setDropId(e.target.value)}>
        <option value="">Fill a vacant roster spot</option>{context.own.players.map(p => <option key={p.id} value={p.id}>{p.name} · {p.eligibility}</option>)}</select></label>
        <p>{context.own.players.length} players · {context.league.capacity ?? "Unknown"} total capacity</p></section>
      <section><h3>Available talent</h3><label>Waiver target<select value={selected} onChange={e => setSelected(e.target.value)}>
        <option value="">Choose a player</option>{context.wire.map(p => <option key={p.id} value={p.id}>{p.name} · {p.eligibility}</option>)}</select></label>
        <p>{context.wire.length} entered · {context.wireComplete ? "Reviewed complete pool" : "Entered shortlist"} · {context.wireAsOf || "Availability date unknown"}</p></section>
    </div>
    {!context.wire.length && <p>Open Rosters &amp; wire below to enter available players. A shortlist is enough to compare a named alternative.</p>}
    {focus?.position && <p>Compass identified a need at {focus.position}. Other targets remain available.</p>}
    {result && target && <section className={styles.finding} aria-label="Waiver comparison">
      <h3>{result.label}</h3><p>{target.name}{drop ? " for " + drop.name : " into a vacant spot"}</p>
      {result.rosterIssue && <p role="status">{result.rosterIssue}</p>}
      {(result.availableSlots !== null || result.startDelta !== null) && <div className={styles.impactRow}>
        {result.availableSlots !== null && <p className={styles.impactStat}><strong data-sign={result.availableSlots > 0 ? "pos" : result.availableSlots < 0 ? "neg" : "flat"}>{signed(result.availableSlots)}</strong> filled starting {Math.abs(result.availableSlots) === 1 ? "slot" : "slots"} in the simultaneous eligibility check.</p>}
        {result.startDelta !== null && <p className={styles.impactStat}><strong data-sign={result.startDelta > 0 ? "pos" : result.startDelta < 0 ? "neg" : "flat"}>{signed(result.startDelta)}</strong> net usable {Math.abs(result.startDelta) === 1 ? "start" : "starts"} against holding during {period?.name}.</p>}
      </div>}
      {result.startDelta === null && <p>{result.scheduleAfter?.limitation ?? result.scheduleBefore?.limitation ?? "Enter dates, a reviewed schedule and lineup rules to compare usable starts."}</p>}
      {result.values.length > 0 && <><h4>Observed production</h4><div className={styles.scroll} tabIndex={0} role="region" aria-label="Observed production table"><table><caption>Season and recent rates · target / outgoing</caption>
        <thead><tr><th scope="col">League measure</th><th scope="col">Season to date</th><th scope="col">Recent form</th></tr></thead>
        <tbody>{result.values.map(row => <tr key={row.key}><th scope="row">{metricLabel(row.key)}</th>{[row.season, row.recent].map((item, i) => <td key={i}>{item
          ? <>{display(item.target, row.key)} / {item.outgoing === null ? "—" : display(item.outgoing, row.key)}<small><DateRange from={item.span.from} through={item.span.through} /><br/>
            {context.evidence[target.id]?.[i ? "recent" : "season"]?.games} GP{drop && " / " + (context.evidence[drop.id]?.[i ? "recent" : "season"]?.games ?? "unknown") + " GP"}<br/>{item.sources}</small></> : "Unavailable"}</td>)}</tr>)}</tbody></table></div></>}
      {result.values.some(row => row.forecast) ? <><h4>Projected change in the legal lineup</h4><ul>{result.values.map(row => <li key={row.key}>{metricLabel(row.key)} · {row.forecast ? signed(row.forecast.delta, row.key) + " · " + row.forecast.source : "Projection unavailable"}</li>)}</ul><small>Period projection totals are allocated across scheduled team games, using only games the lineup can use.</small></>
        : <p>Expected production gain is unavailable until comparable projections cover the selected dates and affected lineup.</p>}
      <label className={styles.check}><input type="checkbox" checked={showScenario} onChange={e => setShowScenario(e.target.checked)} />Explore a recent-rate scenario</label>
      {showScenario && <div><h4>If recent rates continue</h4><p>This scenario assumes each assigned player appears at their observed rate. Short samples and goalie participation can change the result.</p>
        {result.values.some(v => v.conditional) ? <ul>{result.values.map(v => <li key={v.key}>{metricLabel(v.key)} · {v.conditional ? signed(v.conditional.delta, v.key) : "Unknown"}</li>)}</ul>
          : <p>Supply a common dated recent sample, eligible lineup, and a later period with complete team schedules.</p>}</div>}
      {context.periods.length > 0 && <button type="button" data-primary="true" onClick={() => navigate("playoffs", { playerId: target.id, dropId: drop?.id, periodId: context.periods.find(p => p.id === periodId)?.id })}>Compare this pickup in the playoffs</button>}
    </section>}
    </>}
  </section>;
}
