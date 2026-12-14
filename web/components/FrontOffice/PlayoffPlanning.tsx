import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/router";
import { parseSlotCounts } from "lib/rosterAutopsy/manual";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import { calculateSchedule, compareRound, combinedRounds, playoffRoster, type PlayoffMove, type RoundComparison } from "lib/frontOffice/playoffs";
import { comparisonMetrics } from "lib/frontOffice/production";
import { rsoHandoffRoute, saveRsoHandoff } from "lib/frontOffice/rsoHandoff";
import { realizableChange } from "lib/frontOffice/moveProduction";
import type { OfficeDepartmentProps, OfficePlayer } from "lib/frontOffice/types";
import DateRange from "./DateRange";
import styles from "./PlayoffPlanning.module.scss";

export const signedGames = (n: number | null) => n === null ? "Unknown" : n > 0 ? "+" + n : String(n);
const metricLabel = (key: string) => key === "FP" ? "Fantasy points" : key;
function formatTimeZone(tz: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longGeneric" }).formatToParts(new Date("2026-12-01T12:00:00Z"));
    return parts.find(p => p.type === "timeZoneName")?.value ?? tz;
  } catch { return tz; }
}
const change = (a: number | null, b: number | null) => a === null || b === null ? null : b - a;
const shown = (n: number | null) => n ?? "Unknown";

function quietRanges(start: string, end: string, busy: string[]) {
  const shift = (day: string, offset: number) => new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10);
  let from = start;
  const ranges: string[] = [];
  for (const date of busy) {
    if (from < date) ranges.push(from === shift(date, -1) ? from : from + " – " + shift(date, -1));
    if (date === end) return ranges;
    from = shift(date, 1);
  }
  if (from <= end) ranges.push(from === end ? from : from + " – " + end);
  return ranges;
}

function DailyDifference({ row, players, slots }: { row: RoundComparison; players: OfficePlayer[]; slots: string[] }) {
  if (row.before.active === null || row.after.active === null) return <p>{row.after.limitation ?? row.before.limitation}</p>;
  const names = new Map(players.map(p => [p.id, p.name]));
  const dates = [...new Set([...row.before.daily, ...row.after.daily].map(d => d.date))].sort();
  const quiet = quietRanges(row.period.start, row.period.end, dates);
  return <><ul className={styles.days}>{dates.map(date => {
    const old = row.before.daily.find(d => d.date === date), next = row.after.daily.find(d => d.date === date);
    const oldIds = old?.assignments.map(a => a.playerId) ?? [], newIds = next?.assignments.map(a => a.playerId) ?? [];
    const lost = oldIds.filter(id => !newIds.includes(id)), gained = newIds.filter(id => !oldIds.includes(id));
    const benched = next?.benchedPlayerIds ?? [];
    const filled = new Set(next?.assignments.map(a => a.slotId));
    const empty = slots.filter(id => !filled.has(id));
    return <li key={date}><strong>{date}</strong> · {oldIds.length} → {newIds.length} active
      {gained.length > 0 && <span>Gain · {gained.map(id => names.get(id)).join(", ")}</span>}
      {lost.length > 0 && <span>Displaced or outgoing · {lost.map(id => names.get(id)).join(", ")}</span>}
      {empty.length > 0 && <span>Unused slots · {empty.join(", ")}</span>}
      {benched.length > 0 && <span>Scheduled on bench · {benched.map(id => names.get(id)).join(", ")}</span>}
    </li>;
  })}</ul>{quiet.length > 0 && <p>No roster games on {quiet.join(", ")}. All {slots.length} starting slots are unused on each of those dates.</p>}</>;
}

export default function PlayoffPlanning({ context: ctx, focus }: OfficeDepartmentProps) {
  const router = useRouter();
  const periods = useMemo(() => [...ctx.periods].sort((a, b) => a.start.localeCompare(b.start)), [ctx.periods]);
  const initialSource = focus?.peerId ? "peer:" + focus.peerId : focus?.dropId && !focus?.playerId ? "drop" : "wire";
  const [source, setSource] = useState(initialSource), [add, setAdd] = useState(focus?.playerId ?? "");
  const [drop, setDrop] = useState(focus?.giveId ?? focus?.dropId ?? ""), [date, setDate] = useState(periods[0]?.start ?? "");
  const [selected, setSelected] = useState(focus?.periodId ?? periods[0]?.id ?? "");
  const [error, setError] = useState(""), [activateReserve, setActivateReserve] = useState(false);
  useEffect(() => {
    setSource(initialSource); setAdd(focus?.playerId ?? ""); setDrop(focus?.giveId ?? focus?.dropId ?? "");
    setSelected(focus?.periodId ?? periods[0]?.id ?? ""); setDate(periods[0]?.start ?? ""); setError(""); setActivateReserve(false);
  }, [focus?.periodId, focus?.playerId, focus?.giveId, focus?.dropId, initialSource, periods]);
  const sourceTeam = ctx.peers.find(p => "peer:" + p.id === source);
  const pool = source === "wire" ? ctx.wire : sourceTeam?.players ?? [];
  const target = pool.find(p => p.id === add);
  const dropping = source === "drop";
  const isReserve = target && target.status !== "active" && target.status !== "bench";
  const move: PlayoffMove | undefined = add || (dropping && drop) ? { source, addId: add || null, dropId: drop || null, effectiveDate: date,
    ...(isReserve && activateReserve ? { activateReserve: true } : {}) } : undefined;
  const proposal = move ? playoffRoster(ctx, move) : ctx.own.players;
  const rounds = periods.map(period => compareRound(ctx, period, move));
  const all = combinedRounds(rounds);
  const choice = rounds.find(row => row.period.id === selected) ?? rounds[0];
  const netStarts = all && change(all.before.active, all.after.active);
  const roundChanges = rounds.map(row => `${row.period.name} ${signedGames(change(row.before.active, row.after.active))}`);
  const players = [...ctx.own.players, ...(target ? [target] : [])];
  const metrics = comparisonMetrics(ctx.league);
  const slotCounts = parseSlotCounts(ctx.slots);
  const slots = slotCounts ? expandActiveSlots(slotCounts).activeSlots.map(s => s.id) : [];
  const targetGames = (row: RoundComparison): number | null => {
    if (!target || !move) return null;
    const coveredRounds = row === all ? periods : [row.period];
    let games = 0;
    for (const period of coveredRounds) {
      if (period.end < move.effectiveDate) continue;
      const covered = { ...period, start: period.start > move.effectiveDate ? period.start : move.effectiveDate };
      const count = calculateSchedule(ctx, [{ ...target, status: "bench" }], covered).scheduled;
      if (count === null) return null;
      games += count;
    }
    return games;
  };
  async function openPlanner() {
    if (!choice) return;
    try {
      saveRsoHandoff(window.sessionStorage, ctx, choice.period.id, move ?? null);
      await router.push(rsoHandoffRoute);
    } catch { setError("The comparison could not be transferred. Check the selected roster, dates and browser session storage."); }
  }
  return <section className={styles.panel} aria-label="Playoff planning"><h2>Playoff Planning</h2>
    {!periods.length ? <p>Enter the inclusive dates of each playoff round in your league workspace.</p> : <>
      <div className={styles.topSplit}>
        <div className={styles.fields}><label>Move to compare<select value={source} onChange={e => { setSource(e.target.value); setAdd(""); setDrop(""); setActivateReserve(false); }}>
          <option value="wire">Waiver pool</option><option value="drop">Drop without adding</option>{ctx.peers.map(p => <option key={p.id} value={"peer:" + p.id}>{p.name}</option>)}</select></label>
          {!dropping && <label>Incoming player<select value={add} onChange={e => { setAdd(e.target.value); setActivateReserve(false); }}><option value="">Hold current roster</option>
            {pool.filter(p => !ctx.own.players.some(o => o.id === p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          {(add || dropping) && <><label>{source === "wire" || dropping ? "Outgoing player" : "Give in trade"}<select value={drop} onChange={e => setDrop(e.target.value)}>
            <option value="">{source === "wire" ? "Use a vacancy" : "Choose a player"}</option>
            {ctx.own.players.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            {isReserve && <label><input type="checkbox" checked={activateReserve} onChange={e => setActivateReserve(e.target.checked)} />
              Model activation of {target.name} from {target.status}. I confirmed active-roster eligibility.</label>}
            <label>{dropping ? "First day off roster" : "First available day"}<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label></>}
        </div>
        <div className={styles.topNotes}>
          <p>Maximum starts with daily changes before lineup lock, in {formatTimeZone(ctx.league.timeZone)}. Reserve players stay out. Goalie slots count opportunities to play. Actual appearances and provider locks are unknown.</p>
          {ctx.schedule && <p>Manager-entered schedule as of {ctx.schedule.asOf}. Dates cover {ctx.schedule.from} through {ctx.schedule.through}.</p>}
          {move && dropping && <p>Drop without a replacement, effective before lineup lock on {move.effectiveDate}.</p>}
          {move && !dropping && <p>{source === "wire" ? `Wire availability as of ${ctx.wireAsOf || "an unknown date"}` : `Conditional trade with ${sourceTeam?.name ?? "the selected team"}`}. Assumes clearance before the first available day’s locks for the selected transaction. Transaction limits and approval require league confirmation.</p>}
          {isReserve && !activateReserve && <p>{target.name} stays on {target.status} and earns zero active opportunities.</p>}
          {typeof proposal === "string" && <p role="status">{proposal}</p>}
        </div>
      </div>
      {move && all && rounds.length > 1 && netStarts !== null && <p role="status">
        <strong>{netStarts === 0
          ? `Holding and making this move each give you ${all.before.active} usable ${all.before.active === 1 ? "start" : "starts"} across all rounds.`
          : `${signedGames(netStarts)} usable ${Math.abs(netStarts) === 1 ? "start" : "starts"} versus holding across all rounds.`}</strong>
        <br />{roundChanges.join(" · ")}
      </p>}
      {/* Phones stack each round into a block (CSS); explicit table roles keep the table semantics a display change would drop. */}
      <div className={`${styles.tableWrap} ${styles.stackable}`} tabIndex={0} role="region" aria-label="Roster opportunities by entered round"><table role="table">
        <caption>Roster opportunities by entered round<small className={styles.stackNote}>Each value reads hold → plan.</small></caption>
        <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Round</th><th role="columnheader" scope="col">Scheduled<br/>hold → plan</th>
        {target && <th role="columnheader" scope="col">{target.name}<br/>team-games</th>}<th role="columnheader" scope="col">Active games<br/>hold → plan</th>{move && <th role="columnheader" scope="col">Net active</th>}<th role="columnheader" scope="col">Unused slot-days<br/>hold → plan</th></tr></thead>
        <tbody role="rowgroup">{[...rounds, ...(all && rounds.length > 1 ? [all] : [])].map((row, i) => {
          const net = change(row.before.active, row.after.active);
          return <tr role="row" key={i} className={row === all ? styles.totalRow : undefined}>
            <th role="rowheader" scope="row">{row.period.name}<small><DateRange from={row.period.start} through={row.period.end} /></small></th>
            <td role="cell" data-label="Scheduled">{shown(row.before.scheduled)} → {shown(row.after.scheduled)}</td>
            {target && <td role="cell" data-label={`${target.name} team-games`}>{shown(targetGames(row))}</td>}
            <td role="cell" data-label="Active games">{shown(row.before.active)} → {shown(row.after.active)}</td>
            {move && <td role="cell" data-label="Net active">{signedGames(net)}</td>}
            <td role="cell" data-label="Unused slot-days">{shown(row.before.unused)} → {shown(row.after.unused)}</td>
          </tr>;
        })}</tbody></table></div>
      <p>Each unused slot-day is one starting slot without an assigned game. A scheduled player on the bench counts toward lineup congestion.</p>
      {choice && <><label>Round details<select value={choice.period.id} onChange={e => setSelected(e.target.value)}>
        {periods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        {target && <p>{target.name} has {shown(targetGames(choice))} scheduled team-games after acquisition and {shown(choice.after.starts ? choice.after.starts[target.id] ?? 0 : null)} assigned opportunities in this round.</p>}
        {move && <p>{metrics.length ? metrics.map(m => {
          const delta = typeof proposal === "string" ? null : realizableChange(ctx, ctx.own.players, proposal, choice.period, "forecast", m.key, move?.effectiveDate)?.delta ?? null;
          return `${metricLabel(m.key)} ${delta === null ? "unavailable" : signedGames(Number(delta.toFixed(2)))}`;
        }).join(" · ") : "Scored impact unavailable"}. Net production allocates matching round forecast totals across scheduled opportunities. Daily participation and game-specific forecasts are unverified.</p>}
        <details><summary>Daily starts and displaced players</summary><DailyDifference row={choice} players={players} slots={slots} /></details>
        {choice.after.limitation && <p>{choice.after.limitation}</p>}
        <button type="button" data-primary="true" disabled={typeof proposal === "string"} onClick={openPlanner}>Open daily plan in RSO</button>
        {error && <p role="alert">{error}</p>}</>}
    </>}
  </section>;
}
