import { useEffect, useMemo, useRef, useState } from "react";
import { comparisonMetrics } from "lib/frontOffice/production";
import { formatTradeValue } from "lib/frontOffice/trades";
import type { OfficePlayer } from "lib/frontOffice/types";
import type { DeskContext } from "lib/frontOffice/valuation/yahooDesk";
import type { Impact } from "lib/frontOffice/valuation";
import { leagueDay } from "lib/frontOffice/valuation/league";
import { eligibleTradePlayers, rosterProblem, tradePeriods } from "lib/frontOffice/valuation/manualTrade";
import { MAX_SEND, MAX_TARGETS, reviewDeskTrade, type DiscoveryReport, type DiscoveryRequest, type Search, type Suggestion } from "lib/frontOffice/valuation/tradeDiscovery";
import ManualTradeDesk, { TradeResults } from "./ManualTradeDesk";
import styles from "./TradeDesk.module.scss";

const labels = { both: "Both teams improve", "one-sided": "One-sided lead", tradeoff: "Category tradeoff", starts: "More starts, points unchanged" };
const playerOption = (p: OfficePlayer) => <option key={p.id} value={p.id}>{p.name} · {p.eligibility} · {p.team}</option>;

function pointsSummary(side: Impact) {
  const delta = Number(side.meters[0].delta.toFixed(3));
  const starts = Math.abs(side.usableDelta);
  const games = starts ? `${starts} ${side.usableDelta > 0 ? "more" : "fewer"} start${starts === 1 ? "" : "s"}`
    : `the same ${side.after.usable} start${side.after.usable === 1 ? "" : "s"}`;
  const points = delta ? `${delta > 0 ? "+" : ""}${formatTradeValue(delta)} point${Math.abs(delta) === 1 ? "" : "s"}` : "points unchanged";
  return `${points} with ${games}`;
}

function Offer({ suggestion, open }: { suggestion: Suggestion; open: () => void }) {
  const { result, kind } = suggestion;
  const { mine, theirs, league } = result;
  const own = league.teams.find(t => t.id === mine.teamId)!;
  const peer = league.teams.find(t => t.id === theirs.teamId)!;
  const give = own.players.find(p => p.id === mine.outgoing)!;
  const take = peer.players.find(p => p.id === theirs.outgoing)!;
  return <article className={styles.suggestion} aria-label={`${give.name} for ${take.name} with ${peer.name}`}>
    <div className={styles.offerTitle}>
      <strong className={kind === "both" ? styles.gain : styles.caution}>{labels[kind]}</strong>
      <h3>{give.name} for {take.name}</h3>
      <p>Send {give.eligibility} to {peer.name} · Receive {take.eligibility}</p>
      {mine.priority === "FP" && <div>
        <p>{own.name} · {pointsSummary(mine)}</p>
        <p>{peer.name} · {pointsSummary(theirs)}</p>
      </div>}
      <button type="button" data-primary="true" onClick={open}>Open in Trade Desk</button>
    </div>
    <TradeResults result={result} preview />
  </article>;
}

export default function TradeDiscovery({ context: ctx, periodId, onClose }: {
  context: DeskContext; periodId?: string; onClose: (periodId: string) => void;
}) {
  const periods = tradePeriods(ctx);
  const categories = ctx.league.scoring === "categories";
  const [search, setSearch] = useState<Search>({ periodId: periodId ?? periods[0]?.id ?? "", giveIds: [], targets: [],
    need: categories ? "" : "FP", peerPriority: "", immediate: false });
  const [peerId, setPeer] = useState(ctx.peers[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<DiscoveryReport>();
  const [active, setActive] = useState<Suggestion>();
  const worker = useRef<Worker | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const today = leagueDay(ctx.yahoo?.policy.decisionAt ?? new Date().toISOString(), ctx.league.timeZone) ?? "";
  const period = periods.find(p => p.id === search.periodId);
  const peer = ctx.peers.find(p => p.id === peerId);
  const review = useMemo(() => reviewDeskTrade(ctx, peerId, search.periodId, today), [ctx, peerId, search.periodId, today]);
  const { giving, receiving, wireProblem } = review;
  const { giveIds, targets } = search;
  const size = giveIds.length * targets.length;
  const metrics = comparisonMetrics(ctx.league);
  const commonIssues = report && report.partners.length > 1
    ? report.partners[0].issues.filter(issue => report.partners.every(p => p.issues.includes(issue))) : [];
  const goal = search.need === "FP" ? "Projected points" : search.need === "starts" ? "Usable starts" : search.need;
  function cancel() {
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
  }
  useEffect(() => {
    // Any saved input change invalidates the displayed results and wire confirmation.
    setReport(undefined); setActive(undefined); setError(""); setBusy(false);
    const available = comparisonMetrics(ctx.league).map(m => m.key);
    const points = ctx.league.scoring !== "categories";
    setSearch(previous => ({ ...previous, immediate: false,
      need: points ? (previous.need === "starts" ? "starts" : "FP") : available.includes(previous.need) ? previous.need : "",
      peerPriority: !points && available.includes(previous.peerPriority) ? previous.peerPriority : "",
      periodId: tradePeriods(ctx).find(p => p.id === previous.periodId)?.id ?? tradePeriods(ctx)[0]?.id ?? "",
      giveIds: previous.giveIds.filter(id => eligibleTradePlayers(ctx, ctx.own).some(p => p.id === id)),
      targets: previous.targets.filter(t => eligibleTradePlayers(ctx, ctx.peers.find(p => p.id === t.peerId)).some(p => p.id === t.playerId)),
    }));
    setPeer(previous => ctx.peers.find(p => p.id === previous)?.id ?? ctx.peers[0]?.id ?? "");
    return () => { worker.current?.terminate(); worker.current = null; };
  }, [ctx, today]);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [report, active]);

  function run() {
    setError(""); setBusy(true);
    function failed() {
      cancel();
      setError("The local search could not finish. Your selection is intact. Try again or open one offer in Trade Desk.");
    }
    try {
      const job = new Worker(new URL("../../lib/frontOffice/valuation/tradeDiscovery.worker.ts", import.meta.url));
      worker.current = job;
      job.onerror = failed;
      job.onmessage = ({ data }: MessageEvent<DiscoveryReport>) => {
        if (worker.current !== job) return;
        cancel();
        if (data.problem) setError(data.problem);
        else setReport(data);
      };
      job.postMessage({ context: ctx, search, confirmedAt: ctx.yahoo?.policy.decisionAt ?? new Date().toISOString() } satisfies DiscoveryRequest);
    } catch { failed(); }
  }
  if (active) return <ManualTradeDesk context={ctx} initial={active.offer} suggestion={active} onClose={() => setActive(undefined)} />;
  return <section className={`${styles.desk} ${styles.manual} ${styles.discovery}`} aria-label="Trade discovery">
    <header>
      <div><h2 tabIndex={-1} ref={heading}>Trade discovery</h2>
        <p>{ctx.own.name} · {report && period ? `${period.name} · ${goal}` : ctx.yahoo ? ctx.league.name : "Manual workspace"}</p>
        {ctx.yahoo && <a href="#yahoo-sync">Yahoo fixture · {ctx.yahoo.league.asOf.slice(11, 16)} UTC · Review sync</a>}
      </div>
      {report ? <button type="button" onClick={() => setReport(undefined)}>Edit search</button> :
        <button type="button" onClick={() => onClose(search.periodId)} aria-label={ctx.yahoo ? "Back to sync" : "Back to Trade Planning"}>
          {ctx.yahoo ? "Back to sync" : <>Back<span> to Trade Planning</span></>}</button>}
    </header>
    {report ? <>
      <p className={styles.summary} role="status">{report.modeled} of {size} selected {size === 1 ? "pair" : "pairs"} modeled.
        {report.modeled > 0 && ` ${report.qualifying} met your goal.`}
        {report.suggestions.length > 1 && " Showing up to two, prioritizing gains for both teams and then your goal."}</p>
      {!report.suggestions.length && <div className={styles.warning}><h3>No supported offer</h3>
        <p>{!report.modeled ? "Review the missing evidence before comparing these rosters." :
          search.need === "starts" ? "No modeled exchange added usable starts without losing points." :
            "No modeled exchange met this goal. Try a different player or period."}</p>
      </div>}
      {commonIssues.map(issue => <p key={issue}>{issue}</p>)}
      <div className={styles.offers}>
        {report.suggestions.map(s => <Offer key={JSON.stringify([s.offer.peerId, s.offer.giveId, s.offer.playerId])}
          suggestion={s} open={() => setActive(s)} />)}
        {report.partners.length > 0 && <aside>
          {report.partners.map((p, i) => <div key={i} className={styles.warning}>
            <h3>{p.name} · {p.fit ? "Possible position fit" : "Evidence needed"}</h3>
            {p.fit && <p>{p.fit} Slot coverage alone cannot establish a trade benefit.</p>}
            {p.issues.filter(issue => !commonIssues.includes(issue)).map((issue, index) => <p key={index}>{issue}</p>)}
          </div>)}
        </aside>}
      </div>
    </> : <form onSubmit={e => { e.preventDefault(); run(); }}>
      <fieldset disabled={busy} className={styles.searchFields}>
        <div className={styles.picks}>
          <label>Planning period<select value={search.periodId} onChange={e => setSearch({ ...search, periodId: e.target.value, immediate: false })}>
            {!periods.length && <option value="">Add a matchup or round</option>}
            {periods.map(p => <option key={p.id} value={p.id}>{p.name} · {p.start} – {p.end}</option>)}
          </select></label>
          <label>I need help with<select required value={search.need} onChange={e => setSearch({ ...search, need: e.target.value })}>
            {categories ? <><option value="">Choose a category</option>{metrics.map(m =>
              <option key={m.key} value={m.key}>{m.key} · {m.direction} is better</option>)}</> :
              <><option value="FP">Projected points</option><option value="starts">Usable starts without losing points</option></>}
          </select></label>
          {categories && <label>Opponent priority (assumed for this search)<select required value={search.peerPriority}
            onChange={e => setSearch({ ...search, peerPriority: e.target.value })}>
            <option value="">Choose a category</option>{metrics.map(m => <option key={m.key}>{m.key}</option>)}
          </select></label>}
        </div>
        <div className={styles.picks}>
          <div className={styles.pool}>
            <h3>Players to offer <small>{giveIds.length} / {MAX_SEND}</small></h3>
            <label>Add from {ctx.own.name}<select value="" disabled={!giving.length || giveIds.length === MAX_SEND}
              onChange={e => setSearch({ ...search, giveIds: [...giveIds, e.target.value] })}>
              <option value="" disabled>Choose a player</option>{giving.filter(p => !giveIds.includes(p.id)).map(playerOption)}
            </select></label>
            {giveIds.map(id => {
              const p = giving.find(p => p.id === id);
              return p && <button type="button" key={id} aria-label={`Remove ${p.name}`}
                onClick={() => setSearch({ ...search, giveIds: giveIds.filter(g => g !== id) })}>{p.name} · {p.eligibility}<span>×</span></button>;
            })}
          </div>
          <div className={styles.pool}>
            <h3>Players to target <small>{targets.length} / {MAX_TARGETS}</small></h3>
            <label>Opponent<select value={peerId} onChange={e => setPeer(e.target.value)}>
              {!ctx.peers.length && <option value="">Add a named opponent</option>}
              {ctx.peers.map(t => <option key={t.id} value={t.id}>{t.name}{rosterProblem(t, today) ? " · Review roster" : ""}</option>)}
            </select></label>
            <label>Add a target<select value="" disabled={!receiving.length || targets.length === MAX_TARGETS}
              onChange={e => setSearch({ ...search, immediate: false, targets: [...targets, { peerId, playerId: e.target.value }] })}>
              <option value="" disabled>Choose a player</option>{receiving.filter(p => !targets.some(t => t.playerId === p.id)).map(playerOption)}
            </select></label>
            {targets.map(t => {
              const team = ctx.peers.find(p => p.id === t.peerId);
              const p = team?.players.find(p => p.id === t.playerId);
              return p && <button type="button" key={p.id} aria-label={`Remove ${p.name}`}
                onClick={() => setSearch({ ...search, targets: targets.filter(item => item !== t), immediate: false })}>
                {p.name} · {p.eligibility} · {team?.name}<span>×</span></button>;
            })}
          </div>
        </div>
        {(!period || !giving.length || !receiving.length || !metrics.length) && <div className={styles.warning}>
          {review.issues.map((issue, i) => <p key={i}>{issue}</p>)}
          <p>Use Workspace setup below to review inputs.</p></div>}
        <div className={styles.review}>
          {ctx.yahoo ? <p>Offline rehearsal using {ctx.yahoo.scenario.source} for {period?.name}. Each pair is a separate one-for-one exchange.</p> :
            <p>Each pair is a separate one-for-one exchange. By searching, you confirm the selected rosters, daily rules, schedule and projections are current as of {today}.</p>}
          {wireProblem ? <p>{wireProblem} Replacement and scarcity are unavailable.</p> :
            ctx.yahoo ? <p>Only matched free agents count toward replacement. Pending claims are excluded.</p> :
            <label><input type="checkbox" checked={search.immediate} onChange={e => setSearch({ ...search, immediate: e.target.checked })} />
              All selected teams can add every listed free agent immediately. Include replacement comparisons.</label>}
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {busy ? <><p role="status">Comparing {size} pairs locally…</p><button type="button" onClick={cancel}>Cancel search</button></> :
        <button type="submit" data-primary="true" disabled={!size || !period || !metrics.length}>Find trades{size ? ` · ${size} ${size === 1 ? "pair" : "pairs"}` : ""}</button>}
    </form>}
  </section>;
}
