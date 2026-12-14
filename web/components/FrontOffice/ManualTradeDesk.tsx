import { useEffect, useMemo, useRef, useState } from "react";
import { comparisonMetrics, sampleValue } from "lib/frontOffice/production";
import { formatTradeValue as value } from "lib/frontOffice/trades";
import type { DeskContext } from "lib/frontOffice/valuation/yahooDesk";
import type { OfficeFocus, OfficePlayer } from "lib/frontOffice/types";
import type { Impact } from "lib/frontOffice/valuation";
import { leagueDay } from "lib/frontOffice/valuation/league";
import { rosterProblem, tradePeriods, type ManualComparison as Comparison } from "lib/frontOffice/valuation/manualTrade";
import { compareDeskTrade, reviewDeskTrade, type Suggestion } from "lib/frontOffice/valuation/tradeDiscovery";
import { compatibleActiveSlotTypes } from "lib/rosterScheduleOptimizer/eligibility";
import styles from "./TradeDesk.module.scss";

const signed = (n: number) => Number(n.toFixed(3)) === 0 ? "0" : (n > 0 ? "+" : "") + value(n);
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const range = (start: string, end: string) => shortDate.formatRange(new Date(start), new Date(end));
const playerOption = (p: OfficePlayer) => <option key={p.id} value={p.id}>{p.name} · {p.eligibility} · {p.team}</option>;

function blockedDates(result: Comparison, side: Impact, players: Map<string, OfficePlayer>) {
  const { league, trade } = result;
  const blocks = new Map<string, string[]>();
  for (const phase of ["before", "after"] as const) for (const day of side[phase].days) for (const id of day.benched) {
    const p = players.get(id)!;
    const types = compatibleActiveSlotTypes(p.eligibility, league.slots.map(s => s.type));
    const slots = league.slots.filter(s => types.includes(s.type));
    const filled = day.starters.flatMap(start => {
      const slot = slots.find(s => s.id === start.slotId);
      const score = side.priority === "FP" && start.stats.FP != null ? ` (${value(start.stats.FP)})` : "";
      return slot ? [`${players.get(start.playerId)!.name}${score} at ${slot.type}`] : [];
    });
    const points = side.priority === "FP" ? sampleValue(p, {
      ...trade.scenario, games: 1, stats: trade.scenario.perStart[id] ?? {},
    }, "FP", league.rules) : null;
    const reason = !slots.length ? "has no compatible slot" : points !== null && points < 0
      ? "sits with negative projected points" : "sits behind " + filled.join(", ");
    const line = `${phase === "before" ? "Hold" : "Trade"} · ${p.name}${points === null ? "" : " (" + value(points) + ")"} ${reason}.`;
    if (!blocks.has(line)) blocks.set(line, []);
    blocks.get(line)!.push(shortDate.format(new Date(day.date)));
  }
  return Array.from(blocks, ([line, dates]) => <li key={line}><strong>{dates.join(", ")}</strong> · {line}</li>);
}

function Replacement({ result, names }: { result: Comparison; names: string[] }) {
  const { league, mine, theirs } = result;
  const [metric, setMetric] = useState(mine.priority);
  const a = mine.replacement, b = theirs.replacement;
  if (a.status !== "available" || b.status !== "available") {
    return <div className={styles.warning}><h3>Replacement and scarcity unknown</h3>
      <p>{result.wireProblem ?? "Check player identities, availability and eligibility across all rosters and the waiver list."}</p>
      <p>Lineup impact stands on its own.</p></div>;
  }
  const players = league.teams.flatMap(t => t.players);
  const rows = (["outgoing", "incoming"] as const).flatMap(direction => a.value[direction].map(role => {
    const other = b.value[direction === "outgoing" ? "incoming" : "outgoing"].find(p => p.slot === role.slot);
    const player = players.find(p => p.id === mine[direction])!;
    const pair = [role, other].map(position => position?.benchmarks);
    const missing = pair.find(r => r?.status === "unavailable");
    const reasons = missing?.status === "unavailable" ? missing.reasons : [];
    const alternative = league.wire.find(w => w.player.id === reasons[1]);
    const figures = pair.map(r => r?.status === "available" ? r.value.find(v => v.metric === metric) : undefined);
    const complete = figures.every(Boolean);
    return <tr key={direction + role.slot}><th scope="row">{player.name} · {role.slot}
      {complete && <small>{role.available} eligible free {role.available === 1 ? "agent" : "agents"}</small>}</th>
      {complete ? figures.map((v, i) => v && <td key={i}><strong>{signed(v.aboveReplacement)}</strong>
        <small>vs {league.wire.find(w => w.player.id === v.alternativeId)?.player.name}</small></td>) :
        <td colSpan={2}>{reasons.includes("no_eligible_free_agent") ? "No eligible free agent" :
          `Check ${reasons.includes("missing_alternative_schedule") ? "schedule" : "projection"} for ${alternative?.player.name ?? "eligible alternatives"}`}</td>}
    </tr>;
  }));
  return <div>
    <h3>Value above replacement</h3>
    {mine.priority !== "FP" && <label>Replacement category<select value={metric} onChange={e => setMetric(e.target.value)}>
      {mine.meters.map(m => <option key={m.metric}>{m.metric}</option>)}</select></label>}
    <table aria-label="Positional replacement"><thead><tr><th scope="col">Player · slot</th>
      {names.map((name, i) => <th scope="col" key={i}>{name}</th>)}</tr></thead><tbody>{rows}</tbody></table>
    <p className={styles.note}>Each row compares the player with the best free agent for that slot on each roster.
      {rows.length > 2 && " Compare eligible slots separately. Adding them would double-count a player."}</p>
  </div>;
}

function WaiverAlternative({ result }: { result: Comparison }) {
  const { mine, league } = result;
  if (mine.priority !== "FP" || mine.replacement.status !== "available") return null;
  const choices = mine.replacement.value.incoming.flatMap(role => role.benchmarks.status === "available"
    ? role.benchmarks.value.filter(b => b.metric === "FP") : []);
  const best = choices.sort((a, b) => a.aboveReplacement - b.aboveReplacement)[0];
  if (!best) return null;
  const free = league.wire.find(w => w.player.id === best.alternativeId && w.availability === "available");
  const home = league.teams.find(t => t.id === mine.teamId)!;
  const outgoing = home.players.find(p => p.id === mine.outgoing)!;
  if (!free) return null;
  return <div className={styles.alternative}>
    <h3>Waiver alternative · {league.wireEvidence.asOf?.slice(11, 16)} UTC</h3>
    <p>If {home.name} can drop {outgoing.name} for {free.player.name} before the first game, they project {value(best.alternativeTotals.FP)} points.
      {" "}{best.aboveReplacement === 0 ? "That matches the trade and weakens the points case for a deal."
        : best.aboveReplacement < 0 ? "That beats the trade on projected points."
          : `The trade projects ${value(best.aboveReplacement)} more ${best.aboveReplacement === 1 ? "point" : "points"} than this pickup.`}</p>
  </div>;
}

export function TradeResults({ result, preview = false }: { result: Comparison; preview?: boolean }) {
  const { mine, theirs, trade, league } = result;
  const teams = [mine, theirs].map(side => league.teams.find(team => team.id === side.teamId)!);
  const names = teams.map(t => t.name);
  const players = new Map(teams.flatMap(t => t.players).map(p => [p.id, p]));
  const points = mine.priority === "FP";
  const sides = [mine, theirs];
  return <>
    {!preview && <div className={styles.exchange}>{[mine, theirs].map((side, i) => {
      const p = players.get(side.outgoing)!;
      return <div key={side.teamId}>{i ? "You receive" : "You send"}<strong>{p.name}</strong>{p.team} · {p.eligibility}</div>;
    })}</div>}
    <div className={preview ? styles.preview : styles.comparison}>
      <div>
        <h3>Hold → trade</h3>
        {!points && <p className={styles.note}>Lineup priorities are {mine.priority} for {names[0]} and {theirs.priority} for {names[1]} (assumed).
          All categories use the same starters per team.</p>}
        <table aria-label="Hold versus trade"><thead><tr><th scope="col">Lineup impact</th>
          {names.map((name, i) => <th key={i} scope="col">{name}</th>)}</tr></thead>
          <tbody>
            {mine.meters.map((meter, i) => <tr key={meter.metric}><th scope="row">{points ? "Projected points" : meter.metric}
              {!points && <small>{meter.direction} is better</small>}</th>
              {sides.map(side => {
                const m = side.meters[i], gain = Number(m.delta.toFixed(3)) * (m.direction === "higher" ? 1 : -1);
                return <td key={side.teamId}>{value(m.before)} → {value(m.after)}
                  <strong className={gain > 0 ? styles.gain : gain < 0 ? styles.loss : undefined}>{signed(m.delta)}</strong></td>;
              })}</tr>)}
            <tr><th scope="row">Scheduled games</th>{sides.map(s => <td key={s.teamId}>{s.before.scheduled} → {s.after.scheduled}</td>)}</tr>
            <tr><th scope="row">Usable starts</th>{sides.map(s => <td key={s.teamId}>{s.before.usable} → {s.after.usable}</td>)}</tr>
          </tbody>
        </table>
        {league.source === "yahoo" && <WaiverAlternative result={result} />}
        <div className={styles.blocks}><h3>Blocked dates</h3>
          {sides.map((side, i) => {
            const dates = blockedDates(result, side, players);
            return <div key={side.teamId}><strong>{names[i]}</strong>{dates.length ? <ul>{dates}</ul> : <p>No blocked games.</p>}</div>;
          })}
        </div>
      </div>
      {preview ? <details><summary>{mine.replacement.status === "available" && theirs.replacement.status === "available"
        ? "Position depth and replacement" : "Replacement and scarcity unknown"}</summary>
        <Replacement result={result} names={names} /></details> : <Replacement result={result} names={names} />}
    </div>
    <p className={styles.basis}>{trade.scenario.source} · {trade.scenario.from} to {trade.scenario.through}.
      {league.source === "yahoo" ? " Fixture rates apply per start. The exchange must clear before the first game." :
        !preview && " Projections spread over team games. Starts assume the player plays and the trade clears before the first game."}</p>
  </>;
}

export default function ManualTradeDesk({ context: ctx, initial, onClose, onDiscover, suggestion }: {
  context: DeskContext; initial: OfficeFocus; onClose: (offer: OfficeFocus) => void;
  onDiscover?: (offer: OfficeFocus) => void; suggestion?: Suggestion;
}) {
  const today = leagueDay(ctx.yahoo?.policy.decisionAt ?? new Date().toISOString(), ctx.league.timeZone) ?? "";
  const periods = tradePeriods(ctx);
  const [selectedPeer, setPeer] = useState(initial.peerId);
  const [selectedPeriod, setPeriod] = useState(initial.periodId);
  const peerId = ctx.peers.find(p => p.id === selectedPeer)?.id ?? ctx.peers.find(p => !rosterProblem(p, today))?.id ?? ctx.peers[0]?.id ?? "";
  const periodId = periods.find(p => p.id === selectedPeriod)?.id ?? periods[0]?.id ?? "";
  const [give, setGive] = useState(initial.giveId);
  const [take, setTake] = useState(initial.playerId);
  const [priority, setPriority] = useState(suggestion?.offer.categoryPriority ?? { mine: "", theirs: "" });
  const [confirmedWire, setConfirmedWire] = useState<DeskContext | null>(suggestion?.offer.immediate ? ctx : null);
  const [analysis, setAnalysis] = useState<{ context: DeskContext; outcome: ReturnType<typeof compareDeskTrade> } | undefined>(
    suggestion && suggestion.offer.snapshotKey === ctx.yahoo?.key ? { context: ctx, outcome: suggestion.result } : undefined);
  const outcome = analysis?.context === ctx ? analysis.outcome : null;
  const result = outcome?.ok ? outcome : null;
  const review = useMemo(() => reviewDeskTrade(ctx, peerId, periodId, today), [ctx, peerId, periodId, today]);
  const { period, giving, receiving, rates, wireProblem } = review;
  const giveId = giving.find(p => p.id === give)?.id ?? giving[0]?.id ?? "";
  const playerId = receiving.find(p => p.id === take)?.id ?? receiving[0]?.id ?? "";
  const offer = { peerId, periodId, giveId, playerId };
  const categories = ctx.league.scoring === "categories";
  const issues = outcome && !outcome.ok ? outcome.issues : review.issues;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [outcome]);
  return <section className={`${styles.desk} ${styles.manual}`} aria-label={ctx.yahoo ? "Yahoo fixture Trade Desk" : "Manual Trade Desk"}>
    <header>
      <div><h2 ref={heading} tabIndex={-1}>Trade Desk</h2><p>{ctx.league.name || "Manual league"} · {(result || ctx.yahoo) && period ? range(period.start, period.end) : "Manual workspace"}</p>
        {ctx.yahoo && <a href="#yahoo-sync">Yahoo fixture · {ctx.yahoo.league.asOf.slice(11, 16)} UTC · Review sync</a>}</div>
      <div className={styles.deskNav}>
        {suggestion && <button type="button" onClick={() => onClose(offer)}>Back to discovery</button>}
        {!result && onDiscover && <button type="button" onClick={() => onDiscover(offer)}>Find trades</button>}
        {result ? <button type="button" data-primary="true" onClick={() => setAnalysis(undefined)}>Edit offer</button> :
          !suggestion && <button type="button" aria-label="Back to Trade Planning" onClick={() => onClose(offer)}>Back<span> to Trade Planning</span></button>}
      </div>
    </header>
    {result ? <TradeResults result={result} /> : <form onChange={() => setAnalysis(undefined)} onSubmit={e => {
      e.preventDefault();
      setAnalysis({ context: ctx, outcome: compareDeskTrade(ctx, { ...offer, categoryPriority: priority,
        snapshotKey: suggestion?.offer.snapshotKey, immediate: confirmedWire === ctx }, ctx.yahoo?.policy.decisionAt ?? new Date().toISOString()) });
    }}>
      <div className={styles.picks}>
        <label>Opponent<select value={peerId} onChange={e => {
          setPeer(e.target.value); setTake(undefined); setPriority({ ...priority, theirs: "" }); setConfirmedWire(null);
        }}>
          {!ctx.peers.length && <option value="">Add an opponent</option>}
          {ctx.peers.map(p => <option key={p.id} value={p.id}>{p.name}{rosterProblem(p, today) ? " · Review roster" : ""}</option>)}
        </select></label>
        <label>Planning period<select value={periodId} onChange={e => { setPeriod(e.target.value); setConfirmedWire(null); }}>
          {!periods.length && <option value="">Add a matchup or round</option>}
          {periods.map(p => <option key={p.id} value={p.id}>{p.name} · {range(p.start, p.end)}</option>)}
        </select></label>
        <label>You offer<select value={giveId} onChange={e => setGive(e.target.value)}>
          {!giving.length && <option value="">No eligible player</option>}{giving.map(playerOption)}</select></label>
        <label>You receive<select value={playerId} onChange={e => setTake(e.target.value)}>
          {!receiving.length && <option value="">No eligible player</option>}{receiving.map(playerOption)}</select></label>
        {categories && (["mine", "theirs"] as const).map(side => <label key={side}>
          {side === "mine" ? "Your lineup priority" : "Opponent priority (assumed)"}
          <select required value={priority[side]} onChange={e => setPriority({ ...priority, [side]: e.target.value })}>
            <option value="">Choose a category</option>{comparisonMetrics(ctx.league).map(m => <option key={m.key}>{m.key}</option>)}
          </select></label>)}
      </div>
      {issues.length ? <div className={styles.warning} role="status">
        <h3>Before comparing</h3>
        <ul>{issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
        <p>{ctx.yahoo ? "Review the fixture evidence above." : "Use Edit league inputs below to review rosters, the schedule or dated projections under Evidence."}</p>
      </div> : <>
        <div className={styles.review}>
          <strong>{ctx.yahoo?.scenario.source ?? rates?.source} · {period && range(period.start, period.end)}</strong>
          {ctx.yahoo ? <p>Only this fixture snapshot applies. A refresh clears the offer.</p> :
            <p>By comparing, you confirm that the rosters, daily rules, schedule and projections are current for {today}.</p>}
          {wireProblem ? <p>{wireProblem} Replacement and scarcity are unavailable.</p> :
            !ctx.yahoo && <label><input type="checkbox" checked={confirmedWire === ctx} onChange={e => setConfirmedWire(e.target.checked ? ctx : null)} />
              Both teams can add every listed free agent immediately. Enable replacement comparisons.</label>}
        </div>
        <button type="submit" data-primary="true">Compare hold vs trade</button>
      </>}
      <p className={styles.safe}>Planning only. Your saved rosters stay unchanged.</p>
    </form>}
  </section>;
}
