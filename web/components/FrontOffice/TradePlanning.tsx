import { useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/router";
import { lineupCoverage, ratioMetric } from "lib/frontOffice/production";
import { makeTradeHandoff, stageTradeHandoff, tradeAnalyzerRoute } from "lib/frontOffice/tradeHandoff";
import { evaluateTrade, formatTradeValue, ownershipContext, tradeLeads } from "lib/frontOffice/trades";
import type { OfficeContext, OfficeDepartmentProps, OfficePlayer, OfficeTeam } from "lib/frontOffice/types";
import styles from "./TradePlanning.module.scss";

const TradeDesk = process.env.NODE_ENV === "development" ? dynamic(() => import("./TradeDesk")) : null;
const ManualTradeDesk = process.env.NODE_ENV === "development" ? dynamic(() => import("./ManualTradeDesk")) : null;
const TradeDiscovery = process.env.NODE_ENV === "development" ? dynamic(() => import("./TradeDiscovery")) : null;

type Assessment = ReturnType<typeof evaluateTrade>;
const metricLabel = (key: string) => key === "FP" ? "Fantasy points" : key;
const value = (n: number | null) => n === null ? "unknown" : formatTradeValue(n);
const difference = (n: number) => (n > 0 ? "+" : "") + value(n);

function Side({ team, giving, taking, side, result, ctx, metric }: { metric: string; team: OfficeTeam; giving: OfficePlayer; taking: OfficePlayer; side: "own" | "peer"; result: Assessment; ctx: OfficeContext }) {
  const after = team.players.map(p => p.id === giving.id ? taking : p);
  const beforeFit = !result.issue && lineupCoverage(ctx, team);
  const afterFit = !result.issue && lineupCoverage(ctx, { ...team, players: after });
  const schedule = side === "own" ? result.ownSchedule : result.peerSchedule;
  const coverage = beforeFit && afterFit && !beforeFit.invalidPlayers.length && !afterFit.invalidPlayers.length ?
    `Fillable starting slots: ${beforeFit.assignments.length} → ${afterFit.assignments.length} of ${beforeFit.totalSlots}.` : "Starting-slot coverage needs reviewed rosters, slots and positions.";
  return <section className={styles.side} aria-label={team.name + " trade impact"}>
    <h3>{team.name}</h3>
    <p>Gives <strong>{giving.name}</strong> · Receives <strong>{taking.name}</strong></p>
    <p>{coverage} {ctx.league.capacity !== null && after.length > ctx.league.capacity && "Roster exceeds the total-player limit."}</p>
    {schedule && <p>Period games, before → after: scheduled {value(schedule.before.scheduled)} → {value(schedule.after.scheduled)}, possible active {value(schedule.before.active)} → {value(schedule.after.active)}. {schedule.before.limitation || schedule.after.limitation}</p>}
    {schedule && result.periodRows.filter(row => row.key === metric).map(row => {
      const dated = row[side];
      return <div key={row.key} className={styles.stat}><h4>{metricLabel(row.key)} · planning period</h4>
        {dated ? <><p>{dated.basis === "forecast" ? "Entered forecast allocated to available starts" : `Conditional at ${dated.basis} rates if each assigned game is played`}: {value(dated.before)} → {value(dated.after)} ({difference(dated.delta)}). {dated.source}.</p>
          {dated.alternative && <p>With {dated.alternative.name} from waivers: {value(dated.alternative.value)}. Trade vs this alternative: {difference(dated.alternative.difference)} {metricLabel(row.key)}.</p>}</>
          : <p>Period production unavailable. Check the event dates, schedule, starting rules and common dated samples.</p>}</div>;
    })}
    {result.rows.filter(row => row.key === metric).map(row => {
      const r = row[side], alt = r.alternative;
      return <div className={styles.stat} key={row.key}><h4>{metricLabel(row.key)} ({row.direction} is better) · {row.window === "forecast" ? "entered forecast" : row.window + " history"}</h4>
        <p>{row.span.from} – {row.span.through} · {row.sources.join(", ")}</p>
        <p>Playable roster total {value(r.before.total)} → {value(r.after.total)}. Fixed lineup {value(r.before.active)} → {value(r.after.active)}
          {r.after.active !== null && r.before.active !== null && ` (${difference(r.after.active - r.before.active)})`}.</p>
        {ratioMetric(row.key) && <p>Ratio pooled over one feasible lineup.</p>}
        {r.after.active !== null && <details><summary>Lineup for {metricLabel(row.key)}</summary>
          <p>Before · {r.before.players.join(", ") || "Empty"}</p><p>After · {r.after.players.join(", ") || "Empty"}</p></details>}
        {alt ? <><p>Drop {giving.name} and add <strong>{alt.player.name}</strong> from the entered wire instead: {value(alt.active)} in the fixed lineup.</p>
          <p>Holding {giving.name} vs this replacement: {difference(alt.beforeEdge)} {metricLabel(row.key)}. Trading for {taking.name} vs this replacement: {difference(alt.afterEdge)} {metricLabel(row.key)}.</p>
          {((row.direction === "higher" ? 1 : -1) * alt.afterEdge <= 0) &&
            <p>{alt.player.name} can match or improve on the trade in {metricLabel(row.key)} for this lineup.</p>}
          <small>{alt.comparable} comparable wire players screened. {alt.tested} lineup substitutions evaluated
            {ratioMetric(row.key) ? " from the leading individual ratios, capped at 12" : " using the strongest contribution for each eligibility profile"}.</small></> :
          <p>Replacement impact unknown. No comparable active-lineup result for a dated wire alternative.</p>}
        {r.scarcity.map(s => <p key={s.role}>{s.complete
          ? `Complete playable wire, ${ctx.wireAsOf}: ${s.matches.length} of ${s.eligible} ${s.role}-eligible options matched or exceeded ${taking.name}’s ${metricLabel(row.key)} contribution in this window.`
          : s.matches.length ? `Named ${s.role} alternatives matching ${taking.name}’s ${metricLabel(row.key)} contribution: ${s.matches.slice(0, 3).join(", ")}. Pool-wide scarcity is unknown.`
          : `No named ${s.role} match established for ${metricLabel(row.key)}; pool-wide scarcity is unknown.`}</p>)}
      </div>;
    })}
    <details><summary>Full rosters · {team.players.length} before / {after.length} after</summary>
      <ul>{team.players.map((p, i) => <li key={p.id}>{p.name} ({p.eligibility}, {p.status}) → {after[i].name} ({after[i].eligibility}, {after[i].status})</li>)}</ul>
    </details>
  </section>;
}

export default function TradePlanning({ context: ctx, focus, navigate, startInDesk }: OfficeDepartmentProps & { startInDesk?: "manual" | "discover" | null }) {
  const router = useRouter();
  const [desk, setDesk] = useState<"manual" | "discover" | "example" | null>(startInDesk ?? null);
  const deskButton = useRef<HTMLButtonElement>(null);
  const exampleButton = useRef<HTMLButtonElement>(null);
  const discoveryButton = useRef<HTMLButtonElement>(null);
  const [selection, setSelection] = useState<{ peerId?: string; giveId?: string; playerId?: string; periodId?: string }>(focus ?? {});
  const [notice, setNotice] = useState("");
  const [metricChoice, setMetricChoice] = useState("");
  const periods = ctx.outlook ? [ctx.outlook, ...ctx.periods] : ctx.periods;
  const period = periods.find(p => p.id === selection.periodId) ?? (selection.periodId === undefined ? (ctx.objective === "playoffs" ? ctx.periods[0] ?? ctx.outlook : ctx.outlook) : undefined);
  const leads = useMemo(() => desk ? [] : tradeLeads(ctx, period ?? null), [ctx, period, desk]);
  const peer = ctx.peers.find(t => t.id === selection.peerId) ?? leads[0]?.peer ?? ctx.peers[0];
  const first = leads.find(l => l.peer.id === peer?.id);
  const give = ctx.own.players.find(p => p.id === selection.giveId) ?? first?.give ?? ctx.own.players[0];
  const take = peer?.players.find(p => p.id === selection.playerId) ?? first?.take ?? peer?.players[0];
  const selectedLead = leads.find(l => l.peer.id === peer?.id && l.give.id === give?.id && l.take.id === take?.id);
  const result = useMemo(() => !desk && peer && give && take ? evaluateTrade(ctx, peer, give, take, period) : null, [ctx, peer, give, take, period, desk]);
  const metricKeys = result?.periodRows.map(r => r.key) ?? [];
  const metric = metricKeys.includes(metricChoice) ? metricChoice : metricKeys[0] ?? "";
  const select = (patch: Partial<typeof selection>) => { setNotice(""); setSelection(s => ({ ...s, ...patch })); };
  async function openAnalyzer() {
    if (!peer || !give || !take || !result) return;
    const verdict = result.verdict;
    const reasons = [[verdict.label, verdict.own.text, verdict.peer.text, verdict.basis].join(" "), ...verdict.alternatives, selectedLead?.reason || `Manager-selected exchange of ${give.name} for ${take.name}.`,
      ...result.reasons, ...result.periodRows.filter(r => r.own || r.peer).map(r =>
        `${period?.name} · ${r.key} · ${r.window === "forecast" ? "entered forecast" : r.window + "-rate conditional scenario"}: ${ctx.own.name} ${r.own ? difference(r.own.delta) : "unknown"}; ${peer.name} ${r.peer ? difference(r.peer.delta) : "unknown"}.`), result.issue, result.missing.length > 0 && `Full-lineup evidence missing: ${result.missing.join(", ")}.`,
      result.market || "Comparable market evidence unavailable.", ownershipContext].filter((s):s is string => typeof s === "string");
    const handoff = makeTradeHandoff(ctx, peer, give.id, take.id, period, reasons);
    if (!handoff.success) { setNotice(handoff.error.issues[0]?.message || "Review the exchange before transferring it."); return; }
    stageTradeHandoff(ctx.principalId, handoff.data);
    try { if (!await router.push(tradeAnalyzerRoute)) setNotice("Navigation was interrupted. Open the analyzer again."); }
    catch { setNotice("The analyzer could not open. Your exchange is still selected."); }
  }
  function closeDesk() {
    setDesk(null);
    const button = desk === "discover" ? discoveryButton : desk === "example" ? exampleButton : deskButton;
    requestAnimationFrame(() => button.current?.focus());
  }
  if (TradeDesk && desk === "example") return <TradeDesk onClose={closeDesk} />;
  if (TradeDiscovery && desk === "discover") return <TradeDiscovery context={ctx} periodId={period?.id}
    onClose={periodId => { select({ periodId }); closeDesk(); }} />;
  if (ManualTradeDesk && desk === "manual") return <ManualTradeDesk context={ctx} initial={{ ...selection, periodId: period?.id }}
    onDiscover={offer => { select(offer); setDesk("discover"); }}
    onClose={offer => { select(offer); closeDesk(); }} />;
  const tradeControls = <div className={styles.controls}>
    <label>Trading partner<select value={peer?.id ?? ""} onChange={e => select({ peerId: e.target.value, playerId: undefined })}>
      {!ctx.peers.length && <option value="">Add a peer roster</option>}{ctx.peers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
    <label>Planning period<select value={period?.id ?? ""} onChange={e => select({ periodId: e.target.value })}>
      <option value="">Historical comparison</option>{periods.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select></label>
    <label>You offer<select value={give?.id ?? ""} onChange={e => select({ giveId: e.target.value })}>
      {!ctx.own.players.length && <option value="">Add your roster</option>}{ctx.own.players.map(p => <option key={p.id} value={p.id}>{p.name} · {p.eligibility} · {p.status}</option>)}</select></label>
    <label>You receive<select value={take?.id ?? ""} onChange={e => select({ playerId: e.target.value })}>
      {!peer?.players.length && <option value="">Add the peer roster</option>}{peer?.players.map(p => <option key={p.id} value={p.id}>{p.name} · {p.eligibility} · {p.status}</option>)}</select></label>
  </div>;
  return <section className={styles.page} aria-label="Trade Planning">
    <header className={styles.heading}>
      <div><h2>Trade Planning</h2><p>Find a one-for-one exchange that addresses a roster need on each side.</p></div>
      {ManualTradeDesk && <div className={styles.deskActions}>
        <button ref={discoveryButton} type="button" onClick={() => setDesk("discover")}>Find trades</button>
        <button ref={deskButton} type="button" data-primary="true" onClick={() => {
          select({ peerId: peer?.id, giveId: give?.id, playerId: take?.id, periodId: period?.id });
          setDesk("manual");
        }}>Open Trade Desk</button>
        <button ref={exampleButton} type="button" onClick={() => setDesk("example")}>Open Trade Desk example</button>
      </div>}
    </header>
    <fieldset className={styles.builderBox}><legend>Build an exchange</legend>{tradeControls}</fieldset>
    {leads.length > 0 && <section><h3>Partners to explore</h3><ul className={styles.leads}>{leads.map(l => <li key={l.peer.id} data-selected={selectedLead === l || undefined}>
      <button type="button" aria-pressed={selectedLead === l} onClick={() => select({ peerId: l.peer.id, giveId: l.give.id, playerId: l.take.id })}>{l.give.name} for {l.take.name}</button>
      <p>{l.reason.startsWith(l.peer.name) ? l.reason : `${l.peer.name} · ${l.reason}`}</p></li>)}</ul></section>}
    {!leads.length && <p>No complementary lead surfaced from the reviewed positions or dated production. Select players to explore another exchange.</p>}
    {result && peer && give && take && <>
      <div className={styles.exchangeHead}><h3>{give.name} for {take.name}</h3>
        <div className={styles.summaryGrid}>
          <section className={styles.side} aria-label="Offer interpretation">
            <h4>{result.verdict.label}</h4><p>{result.verdict.own.text} {result.verdict.peer.text}</p>
            <p>{result.verdict.basis}</p>{result.verdict.alternatives.map(line => <p key={line}>{line}</p>)}
            <p>{result.market ? `Manager-reported market reference · ${result.market}` : "Comparable market evidence is missing for this pair."}</p>
            <p>{ownershipContext}</p>
          </section>
        </div>
        <div className={styles.summaryNotes}>
          {selectedLead && <p>{selectedLead.reason}</p>}
          {result.issue && <p>{result.issue}</p>}
          <p>{period ? `${period.name}, ${period.start} – ${period.end}. ` : ""}Fixed lineups hold one feasible set of starters for the sample. Each counting category uses its own strongest full lineup. Reserves stay off the ice. Season and recent figures describe historical production.</p>
          {result.missing.length > 0 && <p>Comparable full-roster production unavailable for {result.missing.map(metricLabel).join(", ")}.</p>}
          {!result.rows.length && !result.missing.length && <p>Enter supported league scoring rules and comparable dated production for both teams to see roster value.</p>}
          {!!result.raw.length && <details><summary>Individual player production</summary><ul>{result.raw.map(r => <li key={r.key}>
            {metricLabel(r.key)} · {give.name} {value(r.give)} / {take.name} {value(r.take)} · {r.window} {r.span.from} – {r.span.through}</li>)}</ul></details>}
        </div>
      </div>
      {!!result.rows.length && <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="Fixed-lineup change after the exchange"><table className={styles.table}><caption>Fixed-lineup change after the exchange</caption>
        <thead><tr><th scope="col">Scoring measure</th><th scope="col">Evidence</th><th scope="col">{ctx.own.name}</th><th scope="col">{peer.name}</th></tr></thead>
        <tbody>{result.rows.map(r => <tr key={r.key}><th scope="row">{metricLabel(r.key)} ({r.direction})</th><td>{r.window} · {r.span.from} – {r.span.through}</td>
          {[r.own, r.peer].map((v, i) => <td key={i}>{v.before.active === null || v.after.active === null ? "Unknown" : difference(v.after.active - v.before.active)}</td>)}</tr>)}</tbody>
      </table></div>}
      {metricKeys.length > 1 && <label className={styles.measure}>Compare lineups and waiver options for<select value={metric} onChange={e => setMetricChoice(e.target.value)}>
        {metricKeys.map(key => <option key={key} value={key}>{metricLabel(key)}</option>)}</select></label>}
      <div className={styles.sides}><Side team={ctx.own} giving={give} taking={take} side="own" result={result} ctx={ctx} metric={metric}/>
        <Side team={peer} giving={take} taking={give} side="peer" result={result} ctx={ctx} metric={metric}/></div>
      <section><h3>Wire coverage</h3>
        <p>{ctx.wireComplete ? "Wire marked complete" : "Partial wire"}{ctx.wireAsOf && ` as of ${ctx.wireAsOf}`}. {result.wireCount} named, non-reserve options match the roster date. Each comparison uses a waiver add in place of the outgoing player. Claim priority, acquisition cost and current availability need confirmation.</p>

      </section>
      <div className={styles.actions}><button type="button" data-primary="true" onClick={openAnalyzer}>Open in Trade Analyzer</button>
        <button type="button" onClick={() => navigate("playoffs", { peerId: peer.id, giveId: give.id, playerId: take.id, periodId: period?.id })}>Review playoff fit</button>
        {notice && <p role="status">{notice}</p>}</div>
    </>}
  </section>;
}
