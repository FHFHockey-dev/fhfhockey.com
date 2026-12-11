import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ManualWorkspace } from "lib/rosterAutopsy/manual";
import { formatPlayers, importStatLines, officeId, parsePeriods, parsePlayerLines, parseRules, parseTeamGames, resolveEnteredPlayer } from "lib/frontOffice/manualInput";
import { officeDataSchema } from "lib/frontOffice/workspace";
import type { OfficeContext, OfficeData, OfficeEvidence, OfficeLeague } from "lib/frontOffice/types";
import SeasonEvidenceImport from "./SeasonEvidenceImport";
import styles from "./FrontOffice.module.scss";

export type InputTab = "league" | "rosters" | "stats" | "periods" | "market";
type Props = { context: OfficeContext; tab: InputTab; setTab: (tab: InputTab) => void;
  save: (patch: Partial<OfficeData>, owned?: ManualWorkspace["players"]) => void };
type Commit = Props["save"];
const tabs: [InputTab, string][] = [["league", "League rules"], ["rosters", "Rosters & wire"], ["stats", "Player evidence"], ["periods", "Rounds & schedule"], ["market", "Market context"]];

function numberOrNull(raw: string) {
  if (!raw.trim()) return null;
  if (!/^\d+$/.test(raw)) throw new Error("Use a whole number or leave the field blank.");
  return Number(raw);
}

function LeagueForm({ context, commit }: { context: OfficeContext; commit: Commit }) {
  const league = context.league;
  const [mode, setMode] = useState(league.scoring);
  const [rules, setRules] = useState<Record<OfficeLeague["scoring"], string>>({
    unknown: "", categories: league.scoring === "categories" ? league.metrics.map(m => (m.direction === "lower" ? "-" : "") + m.key).join(", ") : "",
    points: league.scoring === "points" ? league.metrics.map(m => m.key + "=" + m.weight).join(", ") : "",
  });
  return <InputForm onSubmit={e => {
    e.preventDefault(); const data = new FormData(e.currentTarget);
    const read = (key: string) => String(data.get(key) ?? "").trim();
    commit({ league: { name: read("league"), teamName: read("team"), teamCount: numberOrNull(read("teams")), capacity: numberOrNull(read("capacity")),
      lineupMode: read("lock") as OfficeLeague["lineupMode"], timeZone: read("zone"), scoring: mode, metrics: parseRules(rules[mode], mode) },
      rosterAsOf: read("asOf") });
  }}>
    <div className={styles.formGrid}>
      <label>League name<input name="league" maxLength={160} defaultValue={league.name} /></label>
      <label>My team name<input name="team" maxLength={160} defaultValue={league.teamName} /></label>
      <label>Teams in league<input name="teams" type="number" min="2" max="100" defaultValue={league.teamCount ?? ""} placeholder="Unknown" /></label>
      <label>Total players allowed per team<input name="capacity" type="number" min="1" max="100" defaultValue={league.capacity ?? ""} placeholder="Include bench and reserves" /></label>
      <label>My roster as of<input name="asOf" type="date" defaultValue={context.rosterAsOf} /></label>
      <label>Lineup rules<select name="lock" defaultValue={league.lineupMode}><option value="unknown">Locks unknown</option><option value="daily">Daily changes before lock</option><option value="weekly">Weekly lock</option></select></label>
      <label>League time zone<input name="zone" defaultValue={league.timeZone} required /></label>
      <label>Scoring format<select value={mode} onChange={e => setMode(e.target.value as OfficeLeague["scoring"])}><option value="unknown">Scoring unknown</option><option value="points">Points</option><option value="categories">Categories</option></select></label>
    </div>
    {mode !== "unknown" && <label>{mode === "points" ? "League point weights" : "Scored categories"}<input value={rules[mode]} maxLength={768}
      placeholder={mode === "points" ? "G=3, A=2, HIT=0.5, GA=-1" : "G, A, HIT, BLK, SV%, -GAA"}
      onChange={e => setRules({ ...rules, [mode]: e.target.value })} /><small>{mode === "points" ? "Enter positive or negative weights for each stat (e.g. GA=-1)." : "Prefix a lower-is-better category with a minus sign."}</small></label>}
    <button type="submit">Save league rules</button>
  </InputForm>;
}

function RostersForm({ context, commit }: { context: OfficeContext; commit: Commit }) {
  const [list, setList] = useState("waivers");
  const peer = context.peers.find(p => "peer/" + p.id === list);
  const own = list === "own", wire = list === "waivers";
  const existing = own ? context.own.players : wire ? context.wire : peer?.players ?? [];
  return <><label>List to edit<select value={list} onChange={e => setList(e.target.value)}><option value="waivers">Available waiver players</option><option value="own">My roster</option>
    {context.peers.map(p => <option key={p.id} value={"peer/" + p.id}>{p.name}</option>)}<option value="newPeer">Add opponent</option></select></label>
    <InputForm key={list} onSubmit={e => {
      e.preventDefault(); const f = new FormData(e.currentTarget);
      const peerName = String(f.get("name") ?? "").trim(), asOf = String(f.get("date") ?? "");
      const others = [...(own ? [] : context.own.players), ...(wire ? [] : context.wire), ...context.peers.filter(p => p !== peer).flatMap(p => p.players)];
      const players = parsePlayerLines(String(f.get("players") ?? ""), existing, others, wire ? 1500 : 100);
      if (!own && !wire && !peerName) throw new Error("Name the opponent team.");
      if (!own && !wire && context.peers.some(p => p !== peer && p.name.toLocaleLowerCase() === peerName.toLocaleLowerCase())) throw new Error("An opponent already uses this name.");
      const reviewed = f.get("reviewed") === "on";
      if (own) {
        const originals = new Map(context.own.players.map(p => [p.id, p]));
        commit({ rosterAsOf: asOf }, players.map(p => ({ ...p, recent: (originals.get(p.id) as ManualWorkspace["players"][number] | undefined)?.recent ?? null })));
      } else if (wire) {
        commit({ wire: players, wireAsOf: asOf, wireComplete: reviewed });
      } else {
        const updated = { id: peer?.id ?? officeId(), name: peerName, asOf, reviewed, players };
        commit({ peers: peer ? context.peers.map(p => p.id === peer.id ? updated : p) : [...context.peers, updated] });
        setList("peer/" + updated.id);
      }
    }}>
      {!own && !wire && <label>Opponent team name<input name="name" maxLength={160} required defaultValue={peer?.name ?? ""} /></label>}
      <label>{wire ? "Waiver players" : own ? "My roster lines" : "Opponent roster"}<textarea name="players" rows={6} maxLength={180000}
        defaultValue={formatPlayers(existing)} placeholder="Player name | C/LW | EDM | bench" />
        <small>One player per line. Enter name, eligible positions, NHL team, and status. Separate fields with | or tabs. Saving replaces this list.</small></label>
      <label>List as of<input type="date" name="date" defaultValue={own ? context.rosterAsOf : wire ? context.wireAsOf : peer?.asOf ?? ""} /></label>
      {!own && <label className={styles.check}><input type="checkbox" name="reviewed" defaultChecked={wire ? context.wireComplete : peer?.reviewed} />
        {wire ? "I checked the complete available player pool for this league and date." : "I reviewed this opponent’s complete roster, ownership and eligibility under the same league rules."}</label>}
      <button type="submit">{own ? "Save my roster for review" : wire ? "Save waiver list" : "Save opponent"}</button>
    </InputForm></>;
}

function StatsForm({ context, commit }: { context: OfficeContext; commit: Commit }) {
  const [kind, setKind] = useState<keyof OfficeEvidence>("season");
  const roster = [...context.own.players, ...context.wire, ...context.peers.flatMap(p => p.players)];
  return <InputForm onSubmit={e => {
    e.preventDefault(); const f = new FormData(e.currentTarget);
    commit({ evidence: importStatLines(context, String(f.get("rows") ?? ""), kind, {
      from: String(f.get("from") ?? ""), through: String(f.get("through") ?? ""), source: String(f.get("source") ?? ""),
    }) });
  }}>
    <label>Evidence basis<select value={kind} onChange={e => setKind(e.target.value as keyof OfficeEvidence)}><option value="season">Season to date · actual totals</option>
      <option value="recent">Recent form · actual totals</option><option value="forecast">Dated external projection</option></select></label>
    <div className={styles.formGrid}><label>Sample start<input name="from" type="date" required /></label><label>Sample end<input name="through" type="date" required /></label>
    <label>Source or edition<input name="source" required maxLength={160} placeholder={kind === "forecast" ? "Projection publisher, issue date and edition" : "e.g. official box scores, Dec 10"} /></label></div>
    <label>Player stat totals<textarea name="rows" rows={5} required maxLength={250000} placeholder={"Player | GP | G | A | HIT | BLK\nPlayer name | 12 | 3 | 5 | 14 | 8"} />
    <small>Paste a spreadsheet with a Player and GP header plus league stat columns. Use totals over the dates above. Leave unknown cells blank. Goalie ratios use SV, SA, GA and MIN.</small></label>
    {kind === "forecast" && <label className={styles.check}><input type="checkbox" required />I reviewed this independently issued projection for these dates, players and projected appearances. Recent rates belong under observed evidence.</label>}
    <button type="submit" disabled={!roster.length}>Save player evidence</button>
    {roster.length === 0 && <small>Enter roster or waiver players first so the evidence can be matched.</small>}
    {roster.some(p => context.evidence[p.id]?.[kind]) && <details><summary>Saved evidence in this window</summary><ul>{roster.map(p => {
      const sample = context.evidence[p.id]?.[kind]; return sample && <li key={p.id}>{p.name} · {sample.games} games · {sample.from} to {sample.through} · {sample.source}</li>;
    })}</ul></details>}
  </InputForm>;
}

function PeriodsForm({ context, commit }: { context: OfficeContext; commit: Commit }) {
  const schedule = context.schedule;
  return <>
    <InputForm onSubmit={e => { const f = new FormData(e.currentTarget), start = String(f.get("start") ?? ""), end = String(f.get("end") ?? "");
      commit({ outlook: start || end ? { id: "matchup", name: "Selected matchup", start, end } : undefined }); }}>
      <h3>Matchup for trade and waiver comparisons</h3><div className={styles.formGrid}>
        <label>Matchup start<input type="date" name="start" defaultValue={context.outlook?.start} /></label>
        <label>Matchup end<input type="date" name="end" defaultValue={context.outlook?.end} /></label></div>
      <button type="submit">Save matchup dates</button>
    </InputForm>
    <InputForm onSubmit={e => { e.preventDefault(); commit({ periods: parsePeriods(String(new FormData(e.currentTarget).get("rounds") ?? ""), context.periods) }); }}>
      <label>Playoff rounds<textarea name="rounds" rows={3} maxLength={5000} defaultValue={context.periods.map(p => [p.name, p.start, p.end].join(" | ")).join("\n")} placeholder="Round 1 | YYYY-MM-DD | YYYY-MM-DD" />
      <small>Use your league’s inclusive dates. Enter each round on a separate line.</small></label>
      <button type="submit">Save playoff rounds</button>
    </InputForm>
    <InputForm onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget);
      const read = (k: string) => String(f.get(k) ?? "").trim();
      commit({ schedule: { from: read("start"), through: read("end"), asOf: read("date"), teams: read("teams").toUpperCase().split(/[,\s]+/).filter(Boolean), games: parseTeamGames(read("games")) } });
    }}>
      <h3>Reviewed team schedule</h3>
      <div className={styles.formGrid}><label>Schedule start<input name="start" type="date" defaultValue={schedule?.from} required /></label>
      <label>Schedule end<input name="end" type="date" defaultValue={schedule?.through} required /></label><label>Schedule checked on<input name="date" type="date" defaultValue={schedule?.asOf} required /></label></div>
      <label>NHL teams with complete coverage<input name="teams" defaultValue={schedule?.teams.join(", ")} placeholder="BOS, EDM, TOR" required /></label>
      <label>Teams playing by date<textarea name="games" rows={4} maxLength={160000} defaultValue={schedule?.games.map(g => g.date + " | " + g.team).join("\n")} placeholder="YYYY-MM-DD | BOS, EDM" />
      <small>Use league-local dates. For a covered team, an omitted date means no game. Leave teams with unknown schedules out of the coverage list.</small></label>
      <label className={styles.check}><input type="checkbox" required />I checked every covered team for the full date range.</label>
      <button type="submit">Save reviewed schedule</button>
    </InputForm></>;
}

function MarketForm({ context, commit }: { context: OfficeContext; commit: Commit }) {
  const market = context.market;
  const players = [...context.own.players, ...context.peers.flatMap(p => p.players), ...context.wire];
  return <InputForm onSubmit={e => {
    e.preventDefault(); const f = new FormData(e.currentTarget), value = (k: string) => String(f.get(k) ?? "").trim();
    const values: Record<string, number> = {};
    for (const row of value("values").split(/\n/).filter(s => s.trim())) {
      const [name, num, ...extra] = row.split(/[|\t]/).map(p => p.trim());
      if (!name || !num || extra.length || !Number.isFinite(Number(num))) throw new Error("Enter each player and an observed numeric market measure.");
      const player = resolveEnteredPlayer(name, players);
      if (Object.hasOwn(values, player.id)) throw new Error("A market observation appears twice for the same player.");
      values[player.id] = Number(num);
    }
    if (!Object.keys(values).length) throw new Error("At least one dated market observation is required.");
    commit({ market: { source: value("source"), asOf: value("date"), scale: value("scale"), higherIsBetter: value("direction") === "higher", values } });
  }}>
    <p>Compare values from one source, format, and scale. The other manager’s asking price is still unknown.</p>
    <div className={styles.formGrid}><label>Market source<input name="source" required defaultValue={market?.source} maxLength={160} /></label><label>Market observation date<input name="date" type="date" required defaultValue={market?.asOf} /></label>
    <label>Published scale and format<input name="scale" required defaultValue={market?.scale} maxLength={160} /></label><label>Market scale direction<select name="direction" defaultValue={market?.higherIsBetter === false ? "lower" : "higher"}><option value="higher">Higher indicates greater value</option><option value="lower">Lower indicates greater value</option></select></label></div>
    <label>Market observations<textarea name="values" rows={4} required placeholder="Player name | published value" defaultValue={players.filter(p => market?.values[p.id] !== undefined).map(p => p.name + " | " + market!.values[p.id]).join("\n")} /></label>
    <button type="submit">Save market context</button>{market && <button type="button" onClick={() => commit({ market: undefined })}>Clear market context</button>}
  </InputForm>;
}

export default function OfficeInputs({ context, tab, setTab, save }: Props) {
  const [message, setMessage] = useState(""), [problem, setProblem] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = tabsRef.current;
    const active = strip?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!strip || !active || strip.scrollWidth <= strip.clientWidth) return;
    const left = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    strip.scrollTo?.({ left: Math.max(0, left), behavior: reduced ? "auto" : "smooth" });
  }, [tab]);
  function commit(patch: Partial<OfficeData>, owned?: ManualWorkspace["players"]) {
    const { own, slots, slotsReviewed, principalId, ...base } = context;
    const parsed = officeDataSchema.safeParse({ ...base, ...patch });
    if (!parsed.success) throw new Error(parsed.error.issues[0].message);
    save(patch, owned); setProblem(false); setMessage("Saved to this workspace.");
  }
  // Each draft owns its fields; validation errors leave the draft and the saved evidence intact.
  const form = tab === "league" ? <LeagueForm context={context} commit={commit} /> : tab === "rosters" ? <RostersForm context={context} commit={commit} />
    : tab === "stats" ? <StatsForm context={context} commit={commit} /> : tab === "periods" ? <PeriodsForm context={context} commit={commit} /> : <MarketForm context={context} commit={commit} />;
  return <section id="front-office-inputs" className={styles.inputs} aria-label="Front Office inputs">
    <h2>Workspace inputs</h2><div ref={tabsRef} className={styles.inputTabs} role="group" aria-label="Workspace input sections">{tabs.map(([key, title]) => <button type="button" key={key} aria-pressed={tab === key} onClick={() => { setMessage(""); setTab(key); }}>{title}</button>)}</div>
    <ErrorReporter.Provider value={error => { setProblem(true); setMessage(error); }}>{form}{tab === "stats" && <SeasonEvidenceImport context={context} onEvidence={evidence => commit({ evidence })} />}</ErrorReporter.Provider>
    {message && <p role={problem ? "alert" : "status"}>{message}</p>}
  </section>;
}

const ErrorReporter = createContext<(message: string) => void>(() => undefined);

function InputForm({ children, onSubmit, ...props }: { children: ReactNode; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const report = useContext(ErrorReporter);
  return <form {...props} onSubmit={event => {
    event.preventDefault();
    try { onSubmit(event); } catch (error) { report(error instanceof Error ? error.message : "Review the entered values."); }
  }}>{children}</form>;
}
