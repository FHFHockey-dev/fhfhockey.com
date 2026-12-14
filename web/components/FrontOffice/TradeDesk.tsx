import { useEffect, useMemo, useRef, useState } from "react";
import { formatTradeValue } from "lib/frontOffice/trades";
import type { Impact, League } from "lib/frontOffice/valuation";
import { tradeDeskExample, type DeskEvidence, type DeskSource } from "lib/frontOffice/valuation/tradeDeskExample";
import styles from "./TradeDesk.module.scss";

const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const signed = (n: number) => (n > 0 ? "+" : "") + formatTradeValue(n);
const sources = [["manual", "Manual"], ["yahoo", "Yahoo fixture"]] as const;
const evidenceStates = [["complete", "Complete"], ["partial", "Partial wire"], ["stale", "Stale roster"]] as const;

function blockedStart(league: League, mine: Impact, theirs: Impact) {
  const day = mine.after.days.find(d => d.benched.includes(mine.incoming));
  if (!day) return null;
  const players = league.teams.flatMap(t => t.players);
  const incoming = players.find(p => p.id === mine.incoming);
  const slots = league.slots.filter(s => s.type === incoming?.eligibility);
  const starter = day.starters.find(s => s.slotId === slots[0]?.id);
  const occupying = players.find(p => p.id === starter?.playerId);
  const benched = theirs.before.days.find(d => d.date === day.date)?.starters.find(s => s.playerId === mine.incoming);
  if (!incoming || slots.length !== 1 || !starter || !occupying || !benched) return null;
  return <p className={styles.note}><strong>Why the extra game is blocked</strong>
    On {date.format(new Date(day.date))}, {occupying.name} ({starter.stats.FP} projected points) takes the only {slots[0].type} slot
    ahead of {incoming.name} ({benched.stats.FP}).</p>;
}

function benchmark(impact: Impact, side: "incoming" | "outgoing") {
  if (impact.replacement.status !== "available") return;
  const [position] = impact.replacement.value[side];
  if (position?.benchmarks.status === "available") return position.benchmarks.value.find(b => b.metric === "FP");
}

function Replacement({ league, mine, theirs }: { league: League; mine: Impact; theirs: Impact }) {
  const wire = league.wire;
  const rows = (["outgoing", "incoming"] as const).map(side => {
    const home = benchmark(mine, side), away = benchmark(theirs, side === "outgoing" ? "incoming" : "outgoing");
    const player = league.teams.flatMap(t => t.players).find(p => p.id === mine[side]);
    const alternative = wire.find(w => w.player.id === home?.alternativeId);
    if (!home || !away || !player || !alternative || home.alternativeId !== away.alternativeId) return null;
    return <tr key={player.id}>
      <th scope="row">{player.name}<small>vs {alternative.player.name}</small></th>
      {[home, away].map((b, i) => <td key={i}><strong>{signed(b.aboveReplacement)}</strong>
        <small>{formatTradeValue(b.playerMarginal)} vs {formatTradeValue(b.replacementMarginal)}</small></td>)}
    </tr>;
  });
  if (rows.includes(null)) return <div className={styles.warning}>
    <h3>{league.wireEvidence.completeness === "partial" ? "Partial waiver wire" : "Replacement unknown"}</h3>
    <p>You can still compare both lineups. Scarcity and value above replacement need a complete, current list of eligible free agents.</p>
  </div>;
  return <div>
    <h3>Value above replacement</h3>
    <table aria-label="Value above replacement in points">
      <thead><tr><th scope="col">Player</th><th scope="col">Your team</th><th scope="col">Opponent</th></tr></thead>
      <tbody>{rows}</tbody>
    </table>
    <p className={styles.note}>Points added by each player versus the best free agent at the same position.</p>
  </div>;
}

function Comparison({ desk }: { desk: ReturnType<typeof tradeDeskExample> }) {
  const { league, report, rosterDay } = desk;
  const { mine, theirs } = report;
  if (mine.status !== "available" || theirs.status !== "available") {
    const stale = mine.status === "unavailable" && mine.reasons.includes("unverified_or_stale_rosters");
    return <div className={styles.warning}>
      <h3>{stale ? "Your roster is out of date" : "Lineup comparison unavailable"}</h3>
      {stale && <p>Your last roster review was {date.format(new Date(rosterDay))}. This comparison needs a roster
        current on {date.format(new Date(report.provenance.policy.decisionAt))}.</p>}
      <p>Review both rosters to see projected points, starts and replacement values for either team.</p>
    </div>;
  }
  const sides = [mine.value, theirs.value];
  return <div className={styles.comparison}>
    <div>
      <h3>Lineup impact</h3>
      <table aria-label="Lineup impact before and after the trade">
        <thead><tr><th scope="col">Before → after</th><th scope="col">Your team</th><th scope="col">Opponent</th></tr></thead>
        <tbody>
          <tr><th scope="row">Projected points</th>{sides.map(s => <td key={s.teamId}>
            {formatTradeValue(s.before.totals.FP)} → {formatTradeValue(s.after.totals.FP)}
          </td>)}</tr>
          <tr className={styles.change}><th scope="row">Net points</th>{sides.map(s => {
            const delta = s.meters[0].delta;
            return <td key={s.teamId} className={delta > 0 ? styles.gain : delta < 0 ? styles.loss : undefined}>{signed(delta)}</td>;
          })}</tr>
          <tr><th scope="row">Scheduled games</th>{sides.map(s => <td key={s.teamId}>{s.before.scheduled} → {s.after.scheduled}</td>)}</tr>
          <tr><th scope="row">Usable starts</th>{sides.map(s => <td key={s.teamId}>{s.before.usable} → {s.after.usable}</td>)}</tr>
        </tbody>
      </table>
      {blockedStart(league, mine.value, theirs.value)}
    </div>
    <Replacement league={league} mine={mine.value} theirs={theirs.value} />
  </div>;
}

export default function TradeDesk({ onClose }: { onClose: () => void }) {
  const [source, setSource] = useState<DeskSource>("manual");
  const [evidence, setEvidence] = useState<DeskEvidence>("complete");
  const desk = useMemo(() => tradeDeskExample(source, evidence), [source, evidence]);
  const { scenario, giveId, takeId } = desk.trade;
  const players = desk.league.teams.flatMap(t => t.players);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, []);

  return <section className={styles.desk} aria-label="Trade Desk">
    <header>
      <div><h2 ref={heading} tabIndex={-1}>Trade Desk</h2><p>Offline example · {date.formatRange(new Date(scenario.from), new Date(scenario.through))}, {scenario.from.slice(0, 4)}</p></div>
      <button type="button" aria-label="Back to Trade Planning" onClick={onClose}>Back<span> to Trade Planning</span></button>
    </header>
    <div className={styles.controls}>
      <div role="group" aria-label="Example source">
        {sources.map(([key, label]) => <button type="button" key={key} aria-pressed={source === key} onClick={() => setSource(key)}>{label}</button>)}
      </div>
      <div role="group" aria-label="Evidence">
        {evidenceStates.map(([key, label]) => <button type="button" key={key} aria-pressed={evidence === key} onClick={() => setEvidence(key)}>{label}</button>)}
      </div>
    </div>
    <div className={styles.exchange}>
      {[giveId, takeId].map(id => {
        const player = players.find(p => p.id === id);
        return <div key={id}>{id === giveId ? "You send" : "You receive"}
          <strong>{player?.name}</strong>{player?.team} · {player?.eligibility}</div>;
      })}
    </div>
    <div aria-live="polite" aria-atomic="true"><Comparison desk={desk} /></div>
  </section>;
}
