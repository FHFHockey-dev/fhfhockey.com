import { useState } from "react";
import { prepareYahooDesk } from "lib/frontOffice/valuation/yahooDesk";
import { failedAttemptAt, fixtureLeagues, replayCases, replayFrame, type FixtureLeague, type ReplayCase } from "lib/frontOffice/valuation/yahooRehearsal.fixture";
import TradeDiscovery from "./TradeDiscovery";
import styles from "./TradeDesk.module.scss";

const clock = (s?: string | null) => s ? s.slice(11, 16) + " UTC" : "Unverified";
const availability = { free_agent: "Free agent", waivers: "Pending claim", rostered: "Rostered", unknown: "Unknown", manager_available: "Unverified" };

function receipt(id: FixtureLeague, variant: ReplayCase, step: number) {
  const frame = replayFrame(id, variant, step);
  return { ...frame, ...prepareYahooDesk(frame) };
}
type Receipt = ReturnType<typeof receipt>;

function changes(previous: Receipt, next: Receipt) {
  const rows: string[] = [];
  for (const team of next.league.teams) {
    const before = previous.league.teams.find(t => t.id === team.id)?.players ?? [];
    for (const p of before) if (!team.players.some(player => player.id === p.id)) rows.push(p.name + " left " + team.name + ".");
    for (const p of team.players) if (!before.some(player => player.id === p.id)) rows.push(p.name + " joined " + team.name + ".");
  }
  for (const w of next.league.wire) {
    if (w.availability === "available" && previous.league.wire.some(old => old.player.id === w.player.id && old.availability === "claim")) {
      rows.push(w.player.name + " changed from pending to free agent in the " + clock(next.league.wireEvidence.asOf) + " scan.");
    }
  }
  return rows.join(" ");
}

function Evidence({ data }: { data: Receipt }) {
  const { read, league, players, home, peer, scenario, wireProblem } = data;
  const { rules, evidence, lockedAssignments, opponent } = read.snapshot;
  const { schedule, wire } = league;
  const roster = (team: typeof home) => team.players.map(p => `${p.name} (${p.eligibility || "unverified"}, ${p.status})`).join(" · ");
  const positions = Object.entries(rules.rosterSlots).filter(([, n]) => n).map(([type, n]) => n + " " + type).join(" · ");
  const matched = read.snapshot.players.filter(p => p.providerId && !p.identityGap && p.nhlId && p.nhlId > 0).length;
  const scoring = league.rules.metrics.map(m => m.key + (league.rules.scoring === "points" ? " × " + m.weight : "")).join(" · ");
  return <>
    <dl className={styles.receipts}>
      <div><dt>Scoring and slots <time>{clock(league.rulesEvidence.asOf)}</time></dt>
        <dd>{scoring} · {positions} · {rules.lineupMode} · {league.rules.timeZone}.
          {" "}{data.review ? "Synthetic settings review." : "Scoring, slots and zone unverified. The rules receipt covers waiver settings."}</dd></div>
      <div><dt>Lineup locks <time>{clock(league.asOf)}</time></dt>
        <dd>{lockedAssignments.length ? lockedAssignments.length + " locked assignment." :
          "No owned locks returned."} Derived from the roster and game times at assembly. Opponent locks unverified.</dd></div>
      <div><dt>{home.name} <time>{clock(home.evidence.asOf)}</time></dt>
        <dd>{roster(home)}. {data.variant === "raw" ? "Saved roster." : "Replayed roster."}</dd></div>
      <div><dt>{peer?.name ?? "Matchup opponent"} <time>{clock(peer?.evidence.asOf)}</time></dt>
        <dd>{peer ? roster(peer) + ". Synthetic review of matchup IDs, positions and statuses." :
          `${opponent?.roster.length ?? 0} matched rows marked active. No verified opponent roster or date.`}</dd></div>
      <div><dt>Player matches <time>{clock(evidence.identities?.asOf)}</time></dt>
        <dd>{matched} matched Yahoo keys. Opponent rows carry internal IDs only. Unseen players stay unknown.</dd></div>
      <div><dt>Schedule <time>{clock(schedule.evidence.asOf)}</time></dt>
        <dd>{schedule.from} – {schedule.through} · {schedule.games.length} team games from the FHFH schedule.</dd></div>
      <div><dt>Waiver coverage <time>{clock(league.wireEvidence.asOf)}</time></dt>
        <dd>{wire.filter(w => w.availability === "available").length} listed free agents · {wire.filter(w => w.availability === "claim").length} pending.
          {" "}{data.variant === "raw" ? "Scan ended. Original player keys and league-wide coverage are unverified." :
            wireProblem ?? "Complete for both fixture teams with a synthetic scan list."}</dd></div>
      <div><dt>Projections <time>{clock(scenario?.asOf)}</time></dt>
        <dd>{scenario ? "Synthetic per-start rates for this matchup, separate from Yahoo." : "No projection evidence in this saved read."}</dd></div>
    </dl>
    <details className={styles.identities}>
      <summary>Player IDs, eligibility and availability</summary>
      <ul>{players.map(p => {
        const raw = read.snapshot.players.find(row => row.id === p.id)!;
        const entry = [...home.players, ...(peer?.players ?? []), ...wire.map(w => w.player)].find(row => row.id === p.id);
        return <li key={p.id}>
          <strong>{raw.name} · {entry?.eligibility || "Eligibility unverified"}</strong>
          <span>FHFH {p.id} · NHL {p.nhlId ?? "unmatched"} · Yahoo {p.providerId ?? "unverified"}</span>
          <span>{availability[p.availability]}</span>
        </li>;
      })}</ul>
    </details>
  </>;
}

function Session({ id, variant }: { id: FixtureLeague; variant: ReplayCase }) {
  const [last, setLast] = useState<{ current: Receipt; step: number; delta: string }>();
  const [failed, setFailed] = useState(false);
  const [planning, setPlanning] = useState(false);
  function refresh(fail = false) {
    setPlanning(false);
    setFailed(fail);
    if (fail) return;
    const step = last ? last.step + 1 : 0;
    const current = receipt(id, variant, step);
    setLast({ step, current, delta: last ? changes(last.current, current) : "" });
  }
  if (!last) return <button data-primary="true" type="button" onClick={() => refresh()}>Sync fixture</button>;
  const { current, step, delta } = last;
  const { league, snapshotId, context, problems } = current;
  const canRefresh = step < 2 && variant !== "raw";
  return <>
    <div className={styles.syncActions}>
      {context && !failed && !planning && <button data-primary="true" type="button" onClick={() => setPlanning(true)}>Find a trade</button>}
      {canRefresh && <button type="button" onClick={() => refresh()}>{failed ? "Retry refresh" : "Refresh fixture"}</button>}
      {canRefresh && !failed && <button type="button" onClick={() => refresh(true)}>Simulate failed refresh</button>}
      <button type="button" onClick={() => { setPlanning(false); setFailed(false); setLast(undefined); }}>Reset replay</button>
    </div>
    {failed && <div role="alert" className={styles.warning}><h3>Refresh failed</h3>
      <p>The simulated roster read timed out at {clock(failedAttemptAt(step))}. Previous offers are closed. Retry before using this league.</p></div>}
    <div className={styles.syncStatus} role="status">
      <h2>{failed ? "Last successful snapshot" : step ? "Refresh " + step + " of 2" : "Fixture synced"} · {clock(league.asOf)}</h2>
      <p>{variant === "raw" ? "Saved planning read" : "Synthetic variation"} · {league.leagueId} · {snapshotId}</p>
      {!failed && step > 0 && <p>{delta} Previous offers cleared. Run discovery again.</p>}
      {!failed && <p>Evaluated at {clock(current.policy.decisionAt)} on {league.asOf.slice(0, 10)}. This replay allows evidence up to one hour old.</p>}
    </div>
    <Evidence data={current} />
    {!failed && !context && <div className={styles.warning}>
      <h3>Trade discovery unavailable</h3>
      {problems.map(problem => <p key={problem}>{problem}</p>)}
    </div>}
    {!failed && planning && context && <TradeDiscovery key={snapshotId} context={context}
      onClose={() => { setPlanning(false); document.getElementById("yahoo-sync")?.scrollIntoView(); }} />}
  </>;
}

export default function YahooRehearsal() {
  const [id, setLeague] = useState<FixtureLeague | "">("");
  const [variant, setVariant] = useState<ReplayCase>("complete");
  return <section id="yahoo-sync" aria-label="Yahoo rehearsal" className={`${styles.desk} ${styles.rehearsal}`}>
    <header><div><p>Fantasy Front Office · Offline fixture</p><h1>Yahoo rehearsal</h1></div>
      <a href="/roster-autopsy?tradeDesk=manual">Manual Trade Desk</a></header>
    <p>Replay a sanitized planning read with synthetic variations. No account connection. Changing league or case resets this rehearsal.</p>
    <div className={styles.replayControls}>
      <label>Fixture league<select value={id} onChange={e => { setLeague(e.target.value as FixtureLeague); setVariant("complete"); }}>
        <option value="">Choose a league</option>
        {Object.entries(fixtureLeagues).map(([key, league]) => <option key={key} value={key}>{league.name} · {league.home}</option>)}
      </select></label>
      <label>Replay case<select value={variant} disabled={!id} onChange={e => setVariant(e.target.value as ReplayCase)}>
        {Object.entries(replayCases).filter(([key]) => key !== "raw" || id === "league-a").map(([key, label]) =>
          <option value={key} key={key}>{label}</option>)}
      </select></label>
    </div>
    {id && <Session key={id + variant} id={id} variant={variant} />}
  </section>;
}
