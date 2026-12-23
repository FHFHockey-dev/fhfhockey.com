import { useEffect, useRef, useState } from "react";

import { goalieStartsText, signedStarts } from "lib/rosterScheduleOptimizer/startCounts";
import { parseSlotCounts, SLOT_TYPES } from "lib/rosterAutopsy/manual";
import { rosterFromText, type OfferTeam } from "lib/tradeAnalyzer/offer";
import type { SlotEntry } from "lib/tradeAnalyzer/slotFeasibility";
import { compareOffer, goalieStartsChange, goalieStartsOf, type Comparison, type Starts, type TeamView } from "lib/tradeImpact/compare";
import type { ImpactIssue, Meter, TeamImpact } from "lib/tradeImpact/impact";
import type { Lineup } from "lib/tradeImpact/lineup";
import type { EnteredPlayer, Picks, Unclear } from "lib/tradeImpact/match";
import { ratioMetric } from "lib/tradeImpact/metrics";
import type { ImpactRead } from "lib/tradeImpact/read";
import { parseScoring } from "lib/tradeImpact/scoring";
import type { SkippedDate } from "lib/tradeImpact/window";

import styles from "./TradeAnalyzer.module.scss";

const NEW_YORK = "America/New_York";
const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const list = (values: string[]) => new Intl.ListFormat("en-US").format(values);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const minus = (text: string) => text.replace("-", "−");
const amount = (metric: Pick<Meter, "metric" | "ratio">, value: number) => metric.metric === "SV%" ? value.toFixed(3).replace(/^(-?)0/, "$1") : metric.ratio ? value.toFixed(2) : value.toFixed(1);
const signed = (text: string) => minus(/^-?\.?0*\.?0*$/.test(text) ? text.replace("-", "") : text.startsWith("-") ? text : `+${text}`);
/** The change between the two numbers as shown, so a row always adds up on screen. */
const shownChange = (before: number, after: number, digits: number) => signed((Number(after.toFixed(digits)) - Number(before.toFixed(digits))).toFixed(digits));
/** The same for goalie starts, to RSO's two decimals; a change too small to show still has its sign. */
function goalieChange(before: number, after: number) {
  const cents = Math.round(after * 100) - Math.round(before * 100);
  return signedStarts(cents ? cents / 100 : after - before);
}
/** Our own server's sentences pass through; the read's internal wording doesn't. */
const readable = (error: unknown) => error instanceof Error && !/current read|planning|fetch|json|network|abort/i.test(error.message) ? error.message : "Projections for these dates couldn't be loaded. Try again in a moment.";
/** When FORGE's update was written: its first and last run, in New York time. */
function updated(from: string, to: string) {
  const date = new Date(to).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: NEW_YORK }), clock = (value: string) => new Date(value).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: NEW_YORK });
  return `${date}, ${clock(from) === clock(to) ? clock(to) : `${clock(from)} to ${clock(to)}`} ET`;
}
const entered = (players: { id: string; name: string; positions: string; status: string }[]): EnteredPlayer[] =>
  players.map(({ id, name, positions, status }) => ({ key: `${id}|${name}|${positions}`, name, positions, status }));

/** Skater starts are whole; projected goalie starts keep their own label, as in RSO (TJ #342). */
function startsText(starts: Starts) {
  const own = plural(starts.skaterGames, "skater start");
  if (!Object.keys(starts.goalieGames).length && !starts.unknown.length) return own;
  const goalies = goalieFigure(starts.goalieStarts, starts.unknown.length > 0);
  return goalies === "Unknown" ? `${own}, projected goalie starts unknown` : `${own} and ${goalies.replace(" (partial)", "")} projected goalie starts${starts.unknown.length ? " (partial)" : ""}`;
}
/** The known part, marked partial while a chance is missing, as RSO shows it; with nothing known, unknown. */
const goalieFigure = (value: number, partial: boolean, show = (known: number) => goalieStartsText(known).replace(/ projected goalie starts?$/, "")) => partial && value === 0 ? "Unknown" : `${show(value)}${partial ? " (partial)" : ""}`;
/** `said` are the goalie games another sentence already names. */
function unknownStarts(lineups: Starts[], name: (id: string) => string, said: Set<string>) {
  const dates = new Map<string, Set<string>>();
  for (const key of lineups.flatMap(starts => starts.unknown)) { const [id, game] = key.split(":"), date = game.split("|")[0]; if (!said.has(`${id}|${date}`)) dates.set(id, (dates.get(id) ?? new Set()).add(date)); }
  return dates.size ? `Start chance not known for ${list([...dates].map(([id, days]) => `${name(id)} (${list([...days].sort().map(day))})`))}. Left out of projected goalie starts.` : "";
}

function issueText(issue: ImpactIssue, team: string, name: (id: string) => string) {
  switch (issue.code) {
    case "limit_unknown": return `Enter and review ${team}'s maximum total players above.`;
    case "over_limit_before": return `${team}'s roster is already ${plural(issue.count, "player")} over the limit you entered.`;
    case "drops_needed": return `Choose ${plural(issue.count, "more drop")} to see ${team}'s change. The trade leaves ${plural(issue.after, "player")} and the limit is ${issue.limit}. We never pick a drop for you.`;
    case "priority_needed": return `Choose the category that breaks ties in ${team}'s lineup.`;
    case "bad_offer": return "Check the offer: each side's players must be on that team's roster, and nobody can be on both.";
    case "missing_projection": return `No projection for ${name(issue.playerId)} on ${day(issue.date)}.`;
    default: return "A legal lineup couldn't be worked out from these positions and slots.";
  }
}
function skippedText({ skipped, offDays }: Pick<Comparison, "skipped" | "offDays">) {
  const dates = (reason: SkippedDate["reason"]) => skipped.filter(row => row.reason === reason).map(row => day(row.date)), lines: string[] = [];
  if (dates("started").length) lines.push(`Not counted: ${list(dates("started"))}. Games have started or finished, and this page can't see which lineup spots are locked. Left out for both teams, before and after.`);
  if (dates("start_unknown").length) lines.push(`Not counted: ${list(dates("start_unknown"))}. A game has no confirmed start time, so its lock can't be known.`);
  if (dates("no_forecast").length) lines.push(`Not counted: ${list(dates("no_forecast"))}. FORGE has no projections for ${dates("no_forecast").length === 1 ? "that date" : "those dates"} yet.`);
  if (dates("schedule_unconfirmed").length) lines.push(`Not counted: ${list(dates("schedule_unconfirmed"))}. No NHL games are listed, but the schedule isn't confirmed.`);
  const gaps = new Map<string, string[]>();
  for (const row of skipped) if (row.reason === "player_unprojected") {
    const unknown = [...new Set(row.noChance ?? [])], other = [...new Set(row.players)].filter(player => !unknown.includes(player));
    const why = [...(other.length ? [`No projection for ${list(other)}.`] : []), ...(unknown.length ? [`Start chance not known for ${list(unknown)}.`] : [])].join(" ");
    gaps.set(why, [...gaps.get(why) ?? [], day(row.date)]);
  }
  for (const [why, days] of gaps) lines.push(`Not counted: ${list(days)}. ${why} Left out for both teams, before and after.`);
  if (offDays.length) lines.push(`NHL off-days, not counted as game dates: ${list(offDays.map(day))}.`);
  return lines;
}
const REASONS: Record<Unclear["reason"], string> = {
  position_missing: "Add this player's league positions.", position_invalid: "These positions couldn't be read. Use C, LW, RW, D or G, like C/LW.",
  status_unknown: "Set the status to active, bench, IR, IR+ or NA in the roster above.", not_found: "No NHL player has exactly this name. Check the spelling in the roster above.",
  several: "More than one player fits. Choose one.", position_differs: "The positions don't fit the player with this name. Choose the player, or correct the positions.",
  no_team: "This player has no current NHL team.", same_player: "This player is already on the list.",
};

function UnclearPlayers({ title, rows, picks, pick }: { title: string; rows: Unclear[]; picks: Picks; pick: (key: string, value: Picks[string]) => void }) {
  return <div className={styles.warning}><h4>{title}</h4><ul>{rows.map(row => <li key={row.key}><strong>{row.name || "Unnamed player"}.</strong> {REASONS[row.reason]}
    {["position_missing", "position_invalid", "position_differs"].includes(row.reason) && <label>League positions for {row.name}<input defaultValue={picks[row.key]?.positions ?? ""} placeholder="C/LW" onBlur={event => pick(row.key, { ...picks[row.key], positions: event.target.value })} /></label>}
    {["several", "position_differs"].includes(row.reason) && row.options.length > 0 && <label>Which {row.name}?<select value={picks[row.key]?.playerId ?? ""} onChange={event => pick(row.key, { ...picks[row.key], playerId: event.target.value || undefined })}>
      <option value="">Choose a player</option>{row.options.map(option => <option key={option.id} value={option.id}>{option.name} · {option.team ?? "no team"} · {option.positions.join("/")}</option>)}</select></label>}
  </li>)}</ul></div>;
}

/** What a total is missing besides dates: unprojected players and stats FORGE never projects. Every total says it the same way. */
function missingText(leftOut: { playerId: string; date: string }[], without: string[], name: (id: string) => string, points: boolean, noChance: Set<string>) {
  const named = (rows: typeof leftOut) => [...new Set(rows.map(row => row.playerId))].map(id => `${name(id)} (${list(rows.filter(row => row.playerId === id).map(row => day(row.date)))})`);
  const isUnknown = (row: typeof leftOut[number]) => noChance.has(`${row.playerId}|${row.date}`), left = named(leftOut.filter(row => !isUnknown(row))), unknown = named(leftOut.filter(isUnknown));
  return [without.length > 0 && `FORGE doesn't project ${list(without)}, so ${points ? "points leave it out" : "that category has no result"}.`,
    left.length > 0 && `No projection for ${list(left)}. Left out of both lineups, not counted as zero.`,
    // FORGE gives a goalie with no known start chance no projection either, so one sentence says both.
    unknown.length > 0 && `Start chance not known for ${list(unknown)}, so there's no projection. Left out of both lineups and of projected goalie starts, not counted as zero.`].filter(Boolean).join(" ");
}

function Impact({ impact, starts, name, points, without, covers, short, early, unknown }: { unknown: Set<string>; covers: string | null; short: boolean; early: boolean; impact: TeamImpact; starts: { before: Starts; after: Starts }; name: (id: string) => string; points: boolean; without: string[] }) {
  const missing = missingText(impact.leftOut, without, name, points, unknown), partial = short || missing !== "", headline = points ? impact.meters[0] : null;
  const better = (meter: Meter) => early || meter.delta === null || Math.abs(meter.delta) < 1e-9 ? undefined : (meter.delta > 0) === (meter.direction === "higher") ? "better" : "worse";
  const { before, after } = starts, net = goalieStartsChange(before, after), noChance = unknownStarts([before, after], name, unknown);
  const goalieIds = [...new Set([before, after].flatMap(side => [...Object.keys(side.goalieGames), ...side.unknown]).map(key => key.split(":")[0]))], isGoalie = (id: string) => goalieIds.includes(id);
  const figure = (side: Starts, id: string) => { const own = goalieStartsOf(side, id); return goalieFigure(own.value, own.partial); };
  // A goalie can swap one day for another: the same number of games, but not the same chance.
  const swapped = goalieIds.filter(id => !impact.changes.some(row => row.playerId === id) && figure(before, id) !== figure(after, id)).map(playerId => ({ playerId, before: 0, after: 0, why: "moved" as const }));
  const changes = [...impact.changes, ...swapped];
  return <>
    {covers && <p><strong>{covers}</strong></p>}
    {headline && headline.delta !== null && <p className={styles.impactTotal}><strong data-change={better(headline)}>{shownChange(headline.before!, headline.after!, 1)} projected points{partial && " (partial)"}</strong>
      <span>{headline.before!.toFixed(1)} before, {headline.after!.toFixed(1)} after</span></p>}
    {!points && partial && <p><strong>Category changes (partial)</strong></p>}
    <table className={styles.impactTable}><thead><tr><th scope="col">{points ? "Lineup" : "Category"}</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Change</th></tr></thead><tbody>
      {!points && impact.meters.map(meter => <tr key={meter.metric}><th scope="row">{meter.metric}{meter.direction === "lower" && " (lower is better)"}</th>
        <td>{meter.before === null ? "Unknown" : amount(meter, meter.before)}</td><td>{meter.after === null ? "Unknown" : amount(meter, meter.after)}</td>
        <td data-change={better(meter)}>{meter.delta === null ? "Unknown" : meter.metric === "SV%" ? signed(amount(meter, Number(meter.after!.toFixed(3)) - Number(meter.before!.toFixed(3)))) : shownChange(meter.before!, meter.after!, meter.ratio ? 2 : 1)}</td></tr>)}
      <tr><th scope="row">Skater starts</th><td>{before.skaterGames}</td><td>{after.skaterGames}</td><td>{signed(String(after.skaterGames - before.skaterGames))}</td></tr>
      <tr><th scope="row">Projected goalie starts</th><td>{goalieFigure(before.goalieStarts, before.unknown.length > 0)}</td><td>{goalieFigure(after.goalieStarts, after.unknown.length > 0)}</td><td>{goalieFigure(net.value, net.partial, () => goalieChange(before.goalieStarts, after.goalieStarts))}</td></tr>
    </tbody></table>
    {!points && <p className={styles.note}>There is no overall score. Weigh the categories yourself.{impact.meters.some(meter => meter.ratio && meter.delta === null) && " An unknown ratio is missing a goalie's projected parts, or has no projected shots or minutes."}</p>}
    {(missing || noChance) && <p className={styles.note}>{[missing, noChance].filter(Boolean).join(" ")}</p>}
    <h4>Starts change for</h4>{changes.length ? <ul>{changes.map(row => <li key={row.playerId}>{name(row.playerId)}: {isGoalie(row.playerId) ? `${figure(before, row.playerId)} → ${figure(after, row.playerId)} projected goalie starts` : `${row.before} → ${row.after}`}{{ traded_in: " (arrives)", traded_away: " (traded away)", dropped: " (dropped)", moved: "" }[row.why]}</li>)}</ul> : <p>Nobody.</p>}
    <h4>Roster space</h4><p>{impact.space.after} of {impact.space.limit} spots used after the trade{impact.space.open ? `, ${impact.space.open} open` : ""}.</p>
    {impact.openSpot?.best && <p>Best free agent you listed for an open spot: {name(impact.openSpot.best.playerId)}, {signed(impact.openSpot.best.delta.toFixed(1))} {points ? "projected points" : impact.openSpot.best.metric}. Not included above.</p>}
    <h4>Against the free agents you listed</h4>
    {impact.replacement.some(row => row.positions.status === "available") ? <ul>{impact.replacement.map(row => <li key={row.playerId}>{name(row.playerId)}: {row.positions.status === "unavailable" ? row.positions.reasons[0] === "reserve_status" ? "on reserve, not compared." : "not compared."
      : row.positions.value.map(position => `${position.slot}: ${position.benchmarks.status === "available"
        ? position.benchmarks.value.map(mark => `${signed(mark.aboveReplacement.toFixed(1))} ${points ? "points" : mark.metric} better than ${name(mark.alternativeId)}`.replace("+", "").replace(/^−([\d.]+) (.+) better/, "$1 $2 worse")).join(", ")
        : position.benchmarks.reasons[0] === "no_eligible_free_agent" ? "nobody listed fits" : `no projection for ${name(position.benchmarks.reasons[1] ?? "")}`}`).join("; ")}</li>)}</ul>
      : <p className={styles.note}>Replacement value needs free agents. List some above.</p>}
  </>;
}

/** Each team's best legal lineup before and after the entered offer (TJ #352, #393). Rosters are matched and compared in this tab. */
export default function RosterImpact({ teams, slots, from }: { teams: [OfferTeam, OfferTeam]; slots: [SlotEntry, SlotEntry]; from: string }) {
  const [mode, setMode] = useState<"points" | "categories">("points"), [scoring, setScoring] = useState("");
  const [through, setThrough] = useState(""), [daily, setDaily] = useState(false), [listedText, setListedText] = useState("");
  const [priority, setPriority] = useState<Record<string, string>>({}), [picks, setPicks] = useState<Picks>({});
  const [read, setRead] = useState<ImpactRead | null>(null), [status, setStatus] = useState<{ state: "idle" | "loading" | "changed" } | { state: "error"; text: string }>({ state: "idle" });
  const [now, setNow] = useState(() => new Date().toISOString());
  const request = useRef<AbortController | null>(null), shownEdition = useRef<string | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const { rules, problems } = parseScoring(mode, scoring), counts = slots.map(entry => entry.slotsReviewed ? parseSlotCounts(entry.slots) : null);
  const current = read && read.from === from && read.through === through ? read : null;
  // A started game changes what may be counted, so the comparison is worked out again at the next start.
  useEffect(() => {
    if (!current) return;
    const next = Math.min(...current.games.map(game => Date.parse(game.startsAt ?? "")).filter(start => start > Date.now()));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(new Date().toISOString()), Math.min(next - Date.now() + 1000, 2_147_000_000));
    return () => clearTimeout(timer);
  }, [current, now]);

  const needs = [
    ...(!teams.some(team => team.givePlayerIds.length) ? ["Choose the players in the offer above."] : []),
    ...teams.flatMap((team, index) => { const label = team.name || `Team ${index ? "B" : "A"}`; return [...(!team.roster.length || !team.rosterReviewed ? [`Enter and review ${label}'s complete roster above.`] : []), ...(!counts[index] ? [`Enter and review ${label}'s starting slots above.`] : [])]; }),
    ...(counts[0] && counts[1] && SLOT_TYPES.some(type => counts[0]![type] !== counts[1]![type]) ? ["Both teams need the same starting slots. This compares two teams in one league."] : []),
    ...problems, ...(!daily ? ["Confirm that your league sets lineups daily. Weekly lineups aren't supported yet."] : []),
    ...(!from ? ["Set the proposed effective date above."] : !through ? ["Choose a last date."] : through < from ? ["The last date is before the first."] : []),
  ];
  const listed = rosterFromText("a", listedText).map((player, index) => ({ ...player, id: `listed:${index + 1}`, status: "bench" }));
  const side = (index: 0 | 1) => { const team = teams[index], rows = entered(team.roster), keyOf = (id: string) => rows[team.roster.findIndex(player => player.id === id)]?.key ?? id;
    return { id: team.id, players: rows, capacity: team.capacityReviewed ? team.totalCapacity : null, give: team.givePlayerIds.map(keyOf), drop: team.dropPlayerIds.map(keyOf), priority: priority[team.id] }; };
  const comparison: Comparison | null = current && !needs.length && status.state !== "changed"
    ? compareOffer({ read: current, now, timeZone: NEW_YORK, rules, slots: counts[0]!, teams: [side(0), side(1)], listed: entered(listed), picks }) : null;
  const label = (index: number) => teams[index].name || `Team ${index ? "B" : "A"}`;

  async function compare() {
    // The visitor has seen that the projections changed; the new read is already here.
    if (status.state === "changed" && current) { shownEdition.current = current.edition.status === "one" ? current.edition.key : null; setNow(new Date().toISOString()); setStatus({ state: "idle" }); return; }
    request.current?.abort();
    const controller = request.current = new AbortController();
    setStatus({ state: "loading" });
    try {
      // Loaded only when asked: the page makes no projection request, and carries none of this code, before that.
      const { readImpactData } = await import("lib/tradeImpact/read");
      const next = await readImpactData(from, through, controller.signal);
      if (controller.signal.aborted) return;
      const key = next.edition.status === "one" ? next.edition.key : null, sameDates = read?.from === from && read.through === through;
      const changed = sameDates && shownEdition.current !== null && key !== null && key !== shownEdition.current;
      setRead(next); setNow(new Date().toISOString()); setStatus({ state: changed ? "changed" : "idle" });
      if (!changed) shownEdition.current = key;
    } catch (error) {
      if (!controller.signal.aborted) { setRead(null); setStatus({ state: "error", text: readable(error) }); }
    }
  }
  // Said beside every number, so a total over fewer dates never looks like the whole window. NHL off-days are apart from the game dates (TJ, Dec 22).
  const off = comparison?.offDays.length ?? 0, gameDates = (comparison?.asked ?? 0) - off, counted = comparison?.status === "ready" ? comparison.dates.length : 0, short = counted < gameDates;
  // Under half the game dates, the values stay but nothing may read as good or bad (TJ, Dec 22).
  const early = comparison?.status === "ready" && counted * 2 < gameDates;
  const lastForecast = current?.forecastDates[current.forecastDates.length - 1] ?? "", beyond = comparison?.skipped.filter(row => row.reason === "no_forecast" && row.date > lastForecast).length ?? 0;
  const covers = comparison?.status === "ready" && (short || off)
    ? `${early ? "Too early to judge: this covers" : "Result covers"} ${[`${counted} of ${plural(gameDates, "NHL game date")}`, ...(beyond ? [`${beyond} ${beyond === 1 ? "is" : "are"} beyond FORGE's range`] : []), ...(off ? [`${off} ${off === 1 ? "off-day isn't" : "off-days aren't"} counted`] : [])].join("; ")}.` : null;
  const pick = (key: string, value: Picks[string]) => setPicks(all => ({ ...all, [key]: value }));
  const without = comparison?.status === "ready" ? comparison.without : [];
  const beforeOnly = (before: Lineup, starts: Starts, name: (id: string) => string, unknown: Set<string>) => {
    const points = mode === "points", missing = missingText(before.unprojected ?? [], without, name, points, unknown), noChance = unknownStarts([starts], name, unknown), partial = short || missing ? " (partial)" : "";
    return <><p><strong>Before the trade:</strong> {points ? `${before.totals.FP.toFixed(1)} projected points${partial}, ${startsText(starts)}.` : `${startsText(starts)}${partial}.`}{covers && ` ${covers}`}</p>
      {(missing || noChance) && <p className={styles.note}>{[missing, noChance].filter(Boolean).join(" ")}</p>}</>;
  };
  const teamView = (view: TeamView, index: number) => <section key={view.id} className={styles.panel} aria-label={`${label(index)} roster impact`}>
    <h3>{label(index)}: gives {teams[index].givePlayerIds.length}, gets {teams[1 - index].givePlayerIds.length}</h3>
    {view.unclear.length > 0 && <UnclearPlayers title={`Who are these players on ${label(index)}?`} rows={view.unclear} picks={picks} pick={pick} />}
    {view.blockedByPlayers ? <p>{view.unclear.length ? `${label(index)}'s change can't be worked out until these are clear.` : `${label(index)}'s change needs the unclear players on ${label(1 - index)} first.`}</p>
      : view.result.status === "unavailable" ? <><div className={styles.warning}>{view.result.issues.map(issue => issueText(issue, label(index), view.name)).map(line => <p key={line}>{line}</p>)}</div>
        {view.result.before && view.starts.before && beforeOnly(view.result.before, view.starts.before, view.name, view.noChance)}</>
        : <Impact unknown={view.noChance} impact={view.result.value} starts={{ before: view.starts.before!, after: view.starts.after! }} short={short} early={early} name={view.name} points={mode === "points"} without={without} covers={covers} />}
  </section>;

  return <section className={styles.impact} aria-labelledby="roster-impact-heading">
    <div className={styles.panel}>
      <h2 id="roster-impact-heading">Roster impact</h2>
      <p>Each team&apos;s best legal lineup before and after this offer, on the same league settings, dates and projections.</p>
      <div className={styles.impactFields}>
        <label>Scoring<select value={mode} onChange={event => { setMode(event.target.value as typeof mode); setScoring(""); }}><option value="points">Points</option><option value="categories">Categories</option></select></label>
        <label>{mode === "points" ? "Point values, one per line" : "Categories, one per line"}<textarea rows={4} maxLength={2000} value={scoring} placeholder={mode === "points" ? "G 3\nA 2\nSOG 0.4" : "G\nSOG\nGAA lower"} onChange={event => setScoring(event.target.value)} /></label>
        <label>Last date<input type="date" value={through} min={from || undefined} onChange={event => setThrough(event.target.value)} /></label>
        <label>Free agents to compare (optional)<textarea rows={4} maxLength={6000} value={listedText} placeholder={"Player name | LW\nAnother player | D"} onChange={event => setListedText(event.target.value)} /></label>
        {mode === "categories" && rules.metrics.length > 0 && teams.map((team, index) => <label key={team.id}>Category that breaks ties for {label(index)}<select value={priority[team.id] ?? ""} onChange={event => setPriority(all => ({ ...all, [team.id]: event.target.value }))}>
          <option value="">Choose a category</option>{rules.metrics.filter(metric => !ratioMetric(metric.key)).map(metric => <option key={metric.key} value={metric.key}>{metric.key}</option>)}</select></label>)}
      </div>
      <p className={styles.note}>The first date is the proposed effective date above. Listing a free agent here doesn&apos;t mean the player is available in your league.</p>
      <label className={styles.check}><input type="checkbox" checked={daily} onChange={event => setDaily(event.target.checked)} />Our league sets lineups daily.</label>
      {needs.length > 0 && <ul className={styles.note} aria-label="Needed before comparing">{needs.map(need => <li key={need}>{need}</li>)}</ul>}
      <button type="button" className={styles.previewButton} disabled={needs.length > 0 || status.state === "loading"} onClick={() => void compare()}>{status.state === "loading" ? "Getting projections…" : status.state === "changed" ? "Compare with the new projections" : "Compare lineups"}</button>
      <p className={styles.note}>Your rosters stay in this tab. Comparing asks our server only for these dates&apos; schedule and projections.</p>
      <div aria-live="polite">
        {status.state === "error" && <p className={styles.warning}>{status.text}</p>}
        {status.state === "changed" && current?.edition.status === "one" && <p className={styles.warning}>The projections changed since your last comparison. The new update is from {updated(current.edition.from, current.edition.to)}. Your earlier result is no longer shown.</p>}
        {comparison?.status === "blocked" && <div className={styles.warning}><p>{{ mixed_editions: "No comparison: these dates mix projections from different FORGE updates. Try again after the next update.", no_projections: "FORGE has no projections for these dates yet.",
          no_dates: "No result: none of these dates can be compared.", too_few_dates: `No result: a traded or dropped player has no projection on ${comparison.skipped.filter(row => row.reason === "player_unprojected").length} of the ${comparison.covered} dates that could be compared. That's more than half.`, stats_unprojected: `FORGE doesn't project ${list(comparison.stats)}, so this scoring can't be compared.` }[comparison.reason]}</p>{skippedText(comparison).map(line => <p key={line}>{line}</p>)}</div>}
        {comparison?.status === "ready" && current?.edition.status === "one" && <p><strong>{`Comparing ${short ? `${counted} of ` : ""}${plural(gameDates, "NHL game date")}`}, {day(current.from)} to {day(current.through)}.</strong> Projections: FORGE, updated {updated(current.edition.from, current.edition.to)}.</p>}
      </div>
      {comparison?.status === "ready" && skippedText(comparison).map(line => <p key={line} className={styles.note}>{line}</p>)}
      {comparison?.status === "ready" && comparison.listedUnclear.length > 0 && <UnclearPlayers title="Free agents we couldn't match" rows={comparison.listedUnclear} picks={picks} pick={pick} />}
    </div>
    {comparison?.status === "ready" && <><div className={styles.teamGrid}>{comparison.teams.map(teamView)}</div>
      <p className={styles.note}>{teams.some(team => team.otherAssets.length) && "Picks and other assets in this offer aren't counted. "}This is the offer you entered, not a market price. No real trades of these players are loaded, and we can&apos;t say whether the other manager would accept. Reserve rules and trade deadlines aren&apos;t checked.</p></>}
  </section>;
}
