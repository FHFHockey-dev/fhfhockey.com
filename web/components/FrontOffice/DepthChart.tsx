"use client";

import { useMemo, useState } from "react";
import type { Position } from "lib/rosterAutopsy/manual";
import { canonicalMetric, comparisonMetrics, lineupCoverage, peerComparisonReader, positionalRead, playerComparison, positionPlayers, POSITIONS,
  productionValue, productionWindow, ratioMetric, recentChange } from "lib/frontOffice/production";
import type { OfficeContext, OfficeDepartmentProps, OfficePlayer } from "lib/frontOffice/types";
import styles from "./DepthChart.module.scss";

const label = (key: string) => key === "FP" ? "Fantasy points" : key;
function value(n: number | null, key: string, signed = false) {
  if (n === null) return "—";
  const ratio = key === "SV%";
  const options: Intl.NumberFormatOptions = { maximumFractionDigits: 2,
    signDisplay: signed ? "exceptZero" : "auto" };
  return ((ratio ? 100 : 1) * n).toLocaleString("en-US", options) + (ratio ? (signed ? " pp" : "%") : "");
}
function scope(entered: number, leagueSize: number | null) {
  return leagueSize === null ? `${entered} comparable teams · league size unknown` : `${entered}/${leagueSize} teams covered`;
}
function shortRank(rank: number, n: number, full: boolean, bare = false) {
  return full ? `League rank ${rank} of ${n}` : bare ? `${rank} of ${n}` : `${rank} of ${n} comparable teams`;
}

type PeerReader = ReturnType<typeof peerComparisonReader>;
export function PeerCards({ context, navigate, reader, headingLevel = 3, onReviewRoster }: OfficeDepartmentProps & {
  reader?: PeerReader; headingLevel?: 2 | 3; onReviewRoster?: () => void;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const TeamHeading = headingLevel === 2 ? "h3" : "h4";
  const table = useMemo(() => reader ?? peerComparisonReader(context), [context, reader]);
  const [choice, setChoice] = useState("");
  const key = table.rules.find(rule => rule.key === choice)?.key ?? table.rules[0]?.key;
  const groups = useMemo(() => [undefined, ...POSITIONS].map(position => ({ name: position ?? "Whole roster",
    comparison: key ? table.comparison(key, position) : null })), [table, key]);
  const wholeCategories = useMemo(() => context.league.scoring === "categories" && table.rules.length > 1
    ? table.rules.flatMap(rule => table.comparison(rule.key) ?? []) : [], [context.league.scoring, table]);
  // Window and coverage belong to each measure, not to a team: say them once above the cards, per row only when rows differ.
  const live = groups.flatMap(({ comparison: c }) => c?.ranked.length ? [c] : []);
  const windows = new Set(live.map(c => c.from + " – " + c.through));
  const scopes = new Set(live.map(c => scope(c.ranked.length, context.league.teamCount)));
  const sharedWindow = windows.size === 1 ? [...windows][0] : null;
  const sharedScope = scopes.size === 1 ? [...scopes][0] : null;
  const peerNote = [sharedWindow && "Season totals · " + sharedWindow, sharedScope,
    live.some(c => !c.complete) && "rank among comparable teams"].filter(Boolean).join(" · ").replace(/^r/, "R");
  // The category list says only what differs from that note; a row says only what differs from the list.
  const catWindows = new Set(wholeCategories.map(c => c.from + " – " + c.through));
  const catScopes = new Set(wholeCategories.map(c => scope(c.ranked.length, context.league.teamCount)));
  const catWindow = catWindows.size === 1 ? [...catWindows][0] : null;
  const catScope = catScopes.size === 1 ? [...catScopes][0] : null;
  const catNote = [catWindow && catWindow !== sharedWindow && "Season totals · " + catWindow, catScope && catScope !== sharedScope && catScope,
    !live.some(c => !c.complete) && wholeCategories.some(c => !c.complete) && "rank among comparable teams"].filter(Boolean).join(" · ").replace(/^r/, "R");
  return <section className={styles.panel} aria-label="League peers">
    <div className={styles.panelHead}>
      <Heading>League peers</Heading>
      {context.peers.length > 0 && key && context.own.reviewed && <label className={styles.inlineSelect}>Peer card measure<select value={key} onChange={e => setChoice(e.target.value)}>
        {table.rules.map(rule => <option key={rule.key} value={rule.key}>{label(rule.key)}</option>)}</select></label>}
    </div>
    {!context.peers.length ? <p>Add a dated, reviewed peer roster in league setup to compare production or explore a trade.</p> : <>
      {peerNote ? <small>{peerNote}</small> : !live.length && <small>{context.own.reviewed
        ? "No comparable production for this measure yet." : <>Ranks appear once your roster is reviewed.
          {onReviewRoster && <> <button type="button" className={styles.textButton} onClick={onReviewRoster}>Review my roster</button></>}</>}</small>}
      <div className={styles.cards}>{context.peers.map(team => {
        const rows = groups.map(({ name, comparison }) => ({ name, comparison, row: comparison?.ranked.find(r => r.team.id === team.id) }));
        // A card with nothing ranked says so once, not "Unknown" on every row; with nothing ranked anywhere, the note above says why.
        const known = rows.some(({ comparison, row }) => comparison && row);
        return <article className={styles.card} key={team.id}>
          <TeamHeading>{team.name}</TeamHeading>
          <p>{team.players.length} players · {team.reviewed ? "Reviewed" : "Awaiting review"} · {team.asOf || "Roster date needed"}</p>
          {known ? <dl className={styles.peerPositions}>{rows.map(({name, comparison: c, row}) => <div key={name}>
            <dt>{name}</dt><dd>{row && c && key ? <>
              <strong>{value(row.value, key)}</strong><span>{c.ranked.some(r => r.team.id !== team.id && r.rank === row.rank) ? "Tied " : ""}{shortRank(row.rank, c.ranked.length, c.complete, true)}</span>
              {(!sharedScope || !sharedWindow) && <small>{[!sharedScope && scope(c.ranked.length, context.league.teamCount), !sharedWindow && c.from + " – " + c.through].filter(Boolean).join(" · ")}</small>}
            </> : <span className={styles.unknown}>Unknown</span>}</dd></div>)}</dl> : live.length > 0 && <p className={styles.unknown}>Not ranked for this measure.</p>}
          {wholeCategories.some(c => c.ranked.some(r => r.team.id === team.id)) && <details>
            <summary>Whole-roster category standings</summary>{catNote && <small>{catNote}</small>}
            <dl className={styles.peerPositions}>{wholeCategories.map(c => {
              const r = c.ranked.find(item => item.team.id === team.id);
              const rowNote = [!catScope && scope(c.ranked.length, context.league.teamCount), !catWindow && c.from + " – " + c.through].filter(Boolean).join(" · ");
              return r && <div key={c.key}><dt>{label(c.key)}</dt><dd><strong>{value(r.value, c.key)}</strong><span>{shortRank(r.rank, c.ranked.length, c.complete, true)}</span>
                {rowNote && <small>{rowNote}</small>}</dd></div>;
            })}</dl>
          </details>}
          <button type="button" onClick={() => navigate("trade", { peerId: team.id })}>Explore trade with {team.name}</button>
        </article>;
      })}</div>
      {live.length > 0 && <small>Each position includes players eligible there. Unknown means the selected measure has insufficient comparable evidence or does not apply to that position.</small>}
    </>}
  </section>;
}

function PositionReading({ reader, context, position }: { reader: PeerReader; context: OfficeContext; position: Position }) {
  const rows = useMemo(() => positionalRead(reader, context.own.id, position), [reader, context.own.id, position]);
  return <section className={styles.panel} aria-label="Position assessment">
    <h3>{position} · {context.league.scoring === "points" ? "Points assessment" : "Category assessment"}</h3>
    <p>Season production compared with the median of the other reviewed teams in each measure.</p>
    {!rows.length && <p>Confirm the league’s scoring rules to assess this group.</p>}
    <ul>{rows.map(({key, group, positionRead, wholeRead}) => <li key={key}>
      <strong>{label(key)}</strong> · {group && positionRead ? <>
        {positionRead.standing === "ahead" ? "Ahead of" : positionRead.standing === "behind" ? "Behind" : "Level with"} the peer median · {value(positionRead.value, key)} vs {value(positionRead.median, key)}.
        {positionRead.standing === "behind" && (wholeRead ? <> {wholeRead.standing === "behind" ? "The whole roster also trails" :
          wholeRead.standing === "level" ? "The whole roster offsets the gap and matches" : "The whole roster offsets the gap and beats"} the same peers’ median · {value(wholeRead.value, key)} vs {value(wholeRead.median, key)}.</>
          : " Whole-roster offset is unknown for these peers and dates.")}
        <small>{scope(group.ranked.length, context.league.teamCount)} · {group.from} – {group.through}</small>
      </> : "Insufficient comparable evidence or inapplicable to this position."}
    </li>)}</ul>
  </section>;
}

function ProductionRow({ context, players, name, metric }: { context: OfficeContext; players: OfficePlayer[]; name: string; metric: string }) {
  return <tr><th scope="row">{name}</th><td>{players.length}</td>
    <td>{value(productionValue(context, players, "season", metric), metric)}</td>
    <td>{value(productionValue(context, players, "season", metric, "perGame"), metric)}</td>
    <td>{value(productionValue(context, players, "recent", metric, "perGame"), metric)}</td>
    <td>{value(recentChange(context, players, metric), metric, true)}</td></tr>;
}

export default function DepthChart({ context, focus, navigate }: OfficeDepartmentProps) {
  const { own, league } = context;
  const leagueMetrics = comparisonMetrics(league).map(m => m.key);
  const keys = [...new Set([...leagueMetrics, "G", "A", "PPP", "SOG", "HIT", "BLK", "W", "SV", "SA", "GA", "MIN", "SV%", "GAA"])];
  const [selectedMetric, setMetric] = useState("");
  const metric = keys.includes(selectedMetric) ? selectedMetric : keys[0];
  const [positionChoice, setPosition] = useState<Position | "">(() => POSITIONS.find(p => p === focus?.position) ?? "");
  const [playerChoice, setPlayer] = useState(focus?.playerId ?? "");
  const filtered = positionPlayers(own, positionChoice || undefined);
  const selected = filtered.find(player => player.id === playerChoice) ?? filtered[0];
  const coverage = lineupCoverage(context);
  const reader = useMemo(() => peerComparisonReader(context), [context]);
  const comparison = reader.comparison(metric, positionChoice || undefined);
  const individual = selected ? playerComparison(context, selected, metric, positionChoice || undefined) : null;
  const season = productionWindow(context, filtered, "season", metric);
  const recent = productionWindow(context, filtered, "recent", metric);
  const evidence = selected ? context.evidence[selected.id] : undefined;
  const unit = ratioMetric(metric) ? "ratio" : "per game";
  const actualWeight = league.metrics.filter(m => m.weight && canonicalMetric(m.key));
  return <div className={styles.depth}>
    <section className={styles.panel}>
      <h2>Depth Chart</h2>
      <h3>Starting lineup coverage</h3>
      {coverage ? <>
        <p><strong>{coverage.assignments.length} of {coverage.totalSlots} starting slots can be filled at once.</strong>{" "}
          {coverage.available} available · {coverage.excludedReserves} reserve. {coverage.incomplete && "Provisional while roster or eligibility review is open."}</p>
        <details><summary>View legal lineup and eligible players</summary>
          <p>{coverage.assignments.map(a => `${a.slotType} · ${a.playerName || a.playerId}`).join(" / ") || "No legal assignments."}</p>
          <ul>{coverage.positions.map(p => <li key={p.position}><strong>{p.position}</strong> · {p.eligible.length} eligible, {p.dedicatedSlots} dedicated slots
            {p.uncertainPlayers > 0 && ` · ${p.uncertainPlayers} unclear`}. {p.eligible.map(player => player.name).join(", ")}</li>)}</ul>
        </details>
      </> : <p>Review the starting slots and enter your roster to calculate simultaneous coverage.</p>}
      <div className={styles.controls}><button type="button" onClick={() => navigate("waivers", { position: positionChoice || coverage?.positions.find(p => p.state === "short")?.position })}>Find waiver coverage</button>
        <button type="button" onClick={() => navigate("playoffs", { dropId: selected?.id })}>Check playoff starts</button></div>
    </section>
    <section className={styles.panel}>
      <div className={styles.panelHead}>
        <h3>Production by position</h3>
        <div className={styles.controls}>
          <label className={styles.inlineSelect}>Production metric<select value={metric} onChange={e => setMetric(e.target.value)}>{keys.map(key => <option key={key} value={key}>{label(key)}</option>)}</select></label>
          <label className={styles.inlineSelect}>Comparison group<select value={positionChoice} onChange={e => setPosition(POSITIONS.find(p => p === e.target.value) ?? "")}>
            <option value="">Whole roster</option>{POSITIONS.map(p => <option key={p}>{p}</option>)}</select></label>
        </div>
      </div>
      <p>Season and recent samples include all rostered players, including reserves. Each eligible position credits the player’s full contribution. The whole roster counts each player once.</p>
      {metric === "FP" && <p>Point weights · {actualWeight.map(m => `${canonicalMetric(m.key)} × ${m.weight}`).join(", ")}</p>}
      {ratioMetric(metric) ? <p>{metric === "SV%" ? "Save percentage pools saves and shots against." : "GAA pools goals against and minutes, scaled to 60 minutes."}</p> :
        <p>Per game divides production by appearances for players eligible to contribute to the selected metric.</p>}
      <div className={styles.scroll} tabIndex={0} role="region" aria-label="Production by position table"><table className={styles.table}><thead><tr>
        <th scope="col">Group</th><th scope="col">Players</th><th scope="col">Season</th><th scope="col">Season {unit}</th>
        <th scope="col">Recent {unit}</th><th scope="col">Pace change</th>
      </tr></thead><tbody>
        <ProductionRow context={context} players={own.players} name="Whole roster" metric={metric} />
        {(positionChoice ? [positionChoice] : POSITIONS).map(pos => <ProductionRow key={pos} context={context} players={positionPlayers(own,pos)} name={pos} metric={metric} />)}
      </tbody></table></div>
      <p>{positionChoice || "Whole roster"} · season {season ? `${season.from} – ${season.through}` : "window unavailable"} · recent {recent ? `${recent.from} – ${recent.through}` : "window unavailable"}.</p>
      <small>— means evidence is missing, incompatible or inapplicable. Pace change compares a trailing recent window against the season through the same date.</small>
    </section>
    {positionChoice && <PositionReading reader={reader} position={positionChoice} context={context} />}
    <section className={styles.panel}>
      <h3>{positionChoice || "Whole-roster"} peer comparison</h3>
      {comparison ? <>
        <p>{label(metric)} · {comparison.direction === "lower" ? "lower" : "higher"} is better · {scope(comparison.ranked.length, league.teamCount)}.
          {" "}{comparison.from} – {comparison.through}. Current roster production over this window.</p>
        <div className={styles.scroll} tabIndex={0} role="region" aria-label="Peer comparison standings"><table className={styles.table}><thead><tr><th scope="col">Team</th><th scope="col">{label(metric)}</th><th scope="col">Standing</th></tr></thead><tbody>
          {comparison.ranked.map(({ team, value: n, rank }) => <tr key={team.id}><th scope="row">{team.name}</th><td>{value(n, metric)}</td>
            <td>{shortRank(rank, comparison.ranked.length, comparison.complete)}</td></tr>)}
        </tbody></table></div>
      </> : <p>{leagueMetrics.includes(metric) ? "Enter at least two reviewed rosters with matching as-of dates and complete scoring inputs for the same calendar window." :
        "Choose a configured league scoring metric for peer standings. Raw production remains available for other stats."}</p>}
    </section>
    <section className={styles.panel}>
      <h3>Player comparison</h3>
      {selected ? <>
        <div className={styles.controls}><label>Rostered player<select value={selected.id} onChange={e => setPlayer(e.target.value)}>
          {filtered.map(p => <option key={p.id} value={p.id}>{p.name} · {p.eligibility}</option>)}</select></label>
          <button type="button" onClick={() => navigate("trade", { giveId: selected.id, position: positionChoice || undefined })}>Explore a trade</button>
        </div>
        <p>{selected.name} · season {label(metric)} {value(productionValue(context, [selected], "season", metric), metric)} · {unit} {value(productionValue(context, [selected], "season", metric, "perGame"), metric)}
          {" "}· recent {unit} {value(productionValue(context, [selected], "recent", metric, "perGame"), metric)}.</p>
        <small>Season source · {evidence?.season ? `${evidence.season.source}, ${evidence.season.from} – ${evidence.season.through}, ${evidence.season.games} appearances` : "unavailable"}.
          {" "}Recent source · {evidence?.recent ? `${evidence.recent.source}, ${evidence.recent.from} – ${evidence.recent.through}, ${evidence.recent.games} appearances` : "unavailable"}.</small>
        {individual ? <details><summary>{individual.rank} of {individual.total} comparable {individual.positions.join("/")} players by {label(metric)} {unit} · {scope(individual.teamCount, league.teamCount)}</summary>
          <ul>{individual.ranked.map(row => <li key={row.player.id}>{row.player.name} · {row.team.name} · {value(row.value, metric)}</li>)}</ul>
        </details> : <p>Player standing needs a shared eligible position and a complete comparable player group on at least two reviewed teams.</p>}
      </> : <p>No rostered player has the selected eligibility.</p>}
    </section>
    <PeerCards context={context} navigate={navigate} reader={reader} />
  </div>;
}
