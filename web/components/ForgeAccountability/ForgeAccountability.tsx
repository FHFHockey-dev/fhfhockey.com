import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ACCOUNTABILITY_EPOCH, ACCOUNTABILITY_MAX_DAYS, ACCOUNTABILITY_SMALL_SAMPLE, addDays, daysBetween, etDate, IF_HE_PLAYS_FROM, isDate, recentWindow, type GamesResponse, type GameSort, type GoalieNotice, type OverviewResponse,
  type PlayerClass, type SeasonResponse, type SeasonTotalsResponse, type TotalSort, type TotalsResponse } from "lib/forge-accountability/accountabilityContract";
import { teamsInfo } from "lib/teamsInfo";
import controls from "styles/Controls.module.scss";
import { GamesTable, StatTable, TotalsTable, type Sorting } from "./AccountabilityTables";
import { AccountabilityRequestError, readAccountability } from "./accountabilityRequest";
import { count, etTime, fixed, LEAN, longDate, MISSING, POSITION, shortDate, signed } from "./accountabilityFormat";
import styles from "./ForgeAccountability.module.scss";

const Charts = dynamic(() => import("./AccountabilityCharts"), { ssr: false, loading: () => <p className={styles.empty} role="status">Loading charts…</p> });
const SeasonCharts = dynamic(() => import("./AccountabilityCharts").then(charts => charts.DailyCharts), { ssr: false, loading: () => <p className={styles.empty} role="status">Loading charts…</p> });
const PERIODS = [["1", "Yesterday"], ["7", "7 days"], ["30", "30 days"]] as const;
const TEAMS = Object.values(teamsInfo).map(team => team.abbrev).filter((team, index, all) => all.indexOf(team) === index).sort();
const TEXT_SORTS = new Set<string>(["player", "team"]);
type Range = { start: string; end: string };

const rangeProblem = ({ start, end }: Range, today: string) => !isDate(start) || !isDate(end) ? "Enter both dates." : start < ACCOUNTABILITY_EPOCH ? `Tracking starts on ${longDate(ACCOUNTABILITY_EPOCH)}. Choose a later start date.`
  : end > today ? "The end date can't be in the future." : start > end ? "The start date must be on or before the end date."
    : daysBetween(start, end) + 1 > ACCOUNTABILITY_MAX_DAYS ? `Choose ${ACCOUNTABILITY_MAX_DAYS} days or fewer.` : null;

function GoalieHoldout({ goalies }: { goalies: GoalieNotice }) {
  if (!goalies.held) return null;
  return <p className={styles.notice} role="note">{goalies.notice}</p>;
}

function Tile({ label, value, children, lead }: { label: string; value: string; children?: React.ReactNode; lead?: boolean }) {
  return <div className={lead ? styles.leadTile : styles.tile}><dt>{label}</dt><dd><b>{value}</b>{children && <span>{children}</span>}</dd></div>;
}

/** A season has fewer counts and notes than a shorter range: those are left out, not shown as 0. */
type Headline = Omit<SeasonResponse, "view" | "counts" | "evidence" | "coverage"> & { coverage: OverviewResponse["coverage"] | SeasonResponse["coverage"]; positionUnknown?: number;
  counts: SeasonResponse["counts"] & { noNumberDressed?: number }; evidence: Pick<OverviewResponse["evidence"], "missingDates"> & Partial<OverviewResponse["evidence"]> };
/** The text under the coverage number. A season has one sentence when there is no number. */
function coverageNote(coverage: Headline["coverage"]) {
  const unknown = "positionUnknown" in coverage ? coverage.positionUnknown : 0, one = unknown === 1;
  if (coverage.share !== null) return <>{count(coverage.forecast ?? 0)} of {count(coverage.eligible ?? 0)} eligible player-games had a FORGE projection{unknown > 0 && `. ${count(unknown)} of them ${one ? "has" : "have"} no confirmed position and ${one ? "counts" : "count"} as not covered`}</>;
  if (!("state" in coverage)) return <>the saved player lists aren&apos;t complete or can&apos;t be fully confirmed</>;
  if (coverage.dates === 0) return "no game dates in this range";
  return <>the saved player list is {coverage.state === "missing" ? "missing" : "not complete"} for {count(coverage.dates - coverage.completeDates)} of {count(coverage.dates)} game dates{unknown > 0 && `. ${count(unknown)} listed ${one ? "player-game has" : "player-games have"} no confirmed position`}</>;
}
function Summary({ data }: { data: Headline }) {
  const { summary, paired, counts, coverage, evidence } = data, noNumberDressed = counts.noNumberDressed ?? 0, partialDates = evidence.partialDates ?? [], twoNumbers = evidence.twoNumbers ?? 0, settled = counts.graded + counts.satOut + counts.incomplete;
  const winner = paired.closer === null ? "" : paired.closer === "even" ? " Too close to call." : ` ${paired.closer === "forge" ? "FORGE" : "The last-5 average"} was closer.`;
  return <>
    {data.smallSample && <p className={styles.sample}><strong>Small sample.</strong> {count(summary.n)} graded player-games. Treat these numbers as early until there are {ACCOUNTABILITY_SMALL_SAMPLE}.</p>}
    <dl className={styles.tiles}>
      <Tile lead label="Average miss (MAE)" value={fixed(summary.mae)}>fantasy points per player-game</Tile>
      <Tile lead label="FORGE vs. last-5 average" value={paired.n ? `${fixed(paired.forgeMae)} vs. ${fixed(paired.baselineMae)}` : MISSING}>{paired.n > 0 ? <>average miss on the same {count(paired.n)} player-games.{winner}{!paired.sameTarget && " We don't name a winner."}</> : "No matched player-games"}</Tile>
      <Tile label="Lean (bias)" value={signed(summary.bias)}>{summary.biasLabel ? <>{LEAN[summary.biasLabel]}. Projected {fixed(summary.meanProjected)}, actual {fixed(summary.meanActual)}.</> : "No graded games"}</Tile>
      <Tile label="RMSE" value={fixed(summary.rmse)}>like average miss, but big misses count more</Tile>
      <Tile label="Graded player-games" value={count(summary.n)}>{shortDate(data.start)} to {shortDate(data.end)}.{noNumberDressed > 0 && ` ${count(noNumberDressed)} more dressed without a FORGE number.`}{counts.reportedOutPlayed > 0 && ` ${count(counts.reportedOutPlayed)} of the graded had been reported out.`}</Tile>
      <Tile label="Forecast coverage" value={coverage.share === null ? "Unavailable" : `${fixed(coverage.forecast === coverage.eligible ? 100 : Math.min(99.9, coverage.share * 100), 1)}%`}>{coverageNote(coverage)}</Tile>
      <Tile label="Projected, didn't dress" value={count(counts.satOut)}>counted here only, never in the averages{counts.reportedOut > 0 && `. ${count(counts.reportedOut)} more were reported out before the save`}</Tile>
      <Tile label="Results in" value={`${count(settled)} of ${count(settled + counts.waiting + counts.noResult)}`}>{count(counts.waiting)} waiting, {count(counts.noResult)} with no result{counts.incomplete > 0 && `, ${count(counts.incomplete)} missing a stat`}. Only settled games are graded.</Tile>
    </dl>
    <p className={styles.note}><strong>Reading the comparison:</strong> {data.playerClass === "skater" ? `FORGE's number assumes the skater plays, and is 0 if he was reported out. The last-5 average also assumes he plays. We show both misses and don't name a winner. We grade only skaters who dressed and had a FORGE number.${data.start < IF_HE_PLAYS_FROM ? ` Before ${shortDate(IF_HE_PLAYS_FROM)}, FORGE could also lower the number for a skater who was day-to-day, benched or hadn't played lately.` : ""}`
      : "Both numbers allow for the chance a goalie doesn't start. The last-5 average used ten starts until mid-November, then five."}</p>
    {evidence.missingDates.length > 0 && <p className={styles.sample}><strong>Not captured.</strong> There were games on {evidence.missingDates.map(shortDate).join(", ")}, but no FORGE numbers were saved. They can&apos;t be added later.</p>}
    {partialDates.length > 0 && <p className={styles.sample}><strong>Partly captured.</strong> Some games have no saved FORGE numbers on {partialDates.map(shortDate).join(", ")}.</p>}
    {twoNumbers > 0 && <p className={styles.note}>{count(twoNumbers)} {twoNumbers === 1 ? "player-game was" : "player-games were"} saved with two FORGE numbers. We graded the one built for that exact game.</p>}
    {counts.moved > 0 && <p className={styles.note}>{count(counts.moved)} player {counts.moved === 1 ? "row was" : "rows were"} saved for a game that was then moved or called off. We grade a game only on the day it was played.</p>}
    {data.positionUnknown === undefined ? <p className={styles.note}>Player rows we can&apos;t confirm as skaters are left out.</p>
      : data.positionUnknown > 0 && <p className={styles.note}>{count(data.positionUnknown)} player {data.positionUnknown === 1 ? "row is" : "rows are"} left out because we can&apos;t confirm the player is a skater.</p>}
  </>;
}

const seasonUnavailable = (error: unknown) => error instanceof AccountabilityRequestError && error.code === "season_unavailable";
function Failure({ onRetry, children }: { onRetry: () => void; children: React.ReactNode }) {
  return <div className={styles.failure} role="alert"><p>{children}</p><button type="button" onClick={onRetry}>Try again</button></div>;
}

function Pager({ page, pages, total, busy, onPage }: { page: number; pages: number; total: number; /** Another page or range is loading: these numbers are the old one's. */ busy: boolean; onPage: (page: number) => void }) {
  return <div className={styles.pager}><span aria-live="polite">{count(total)} {total === 1 ? "row" : "rows"}{pages > 1 && `, page ${page} of ${pages}`}</span>
    {pages > 1 && <>{([["Previous", page - 1], ["Next", page + 1]] as const).map(([label, to]) => {
      // Unavailable but still focusable: a disabled button would drop keyboard focus to the top of the page.
      const off = busy || to < 1 || to > pages;
      return <button key={label} type="button" aria-disabled={off} onClick={() => { if (!off) onPage(to); }}>{label}</button>;
    })}</>}</div>;
}

/** While new dates load, the old numbers stay up: say what is coming and what is still shown. */
const Pending = ({ next, shown, season = false }: { next: Range; shown: Range; season?: boolean }) => <p className={styles.pending} role="status">Loading {season ? "the season so far. Still showing " : next.start === shown.start && next.end === shown.end ? "" : `${shortDate(next.start)} to ${shortDate(next.end)}. Still showing `}{shortDate(shown.start)} to {shortDate(shown.end)}…</p>;
const AsOf = ({ asOf }: { asOf: string }) => <p className={styles.note}>Numbers as of {etTime(asOf)}.</p>;

function Players({ range, playerClass, season, onSeasonGone }: { range: Range; playerClass: PlayerClass; /** Totals over the whole season; single games need a shorter range. */ season: boolean; /** The database can no longer answer for one. */ onSeasonGone: () => void }) {
  const [perPlayer, setTotals] = useState(false), totals = season || perPlayer, [team, setTeam] = useState(""), [position, setPosition] = useState(""), [search, setSearch] = useState(""), [q, setQ] = useState("");
  // A page number belongs to the dates it was chosen for: other dates start at page 1, with the filters kept.
  const dates = season ? "season" : `${range.start}:${range.end}`, [paged, setPaged] = useState({ dates, page: 1 }), page = paged.dates === dates ? paged.page : 1, setPage = (to: number) => setPaged({ dates, page: to });
  const [gameSort, setGameSort] = useState<Sorting<GameSort>>({ key: "date", dir: "desc" }), [totalSort, setTotalSort] = useState<Sorting<TotalSort>>({ key: "games", dir: "desc" });
  // Back to page 1 only for a new search.
  useEffect(() => {
    const wanted = search.trim().length >= 2 ? search.trim() : "";
    if (wanted === q) return;
    const timer = setTimeout(() => { setQ(wanted); setPaged(current => ({ ...current, page: 1 })); }, 300);
    return () => clearTimeout(timer);
  }, [search, q]);
  const sorting = totals ? totalSort : gameSort, query = { ...(season ? { view: "season_totals" } : { view: totals ? "totals" : "games", class: playerClass, ...range }), team, position, q, sort: sorting.key, dir: sorting.dir, page: String(page) };
  const result = useQuery({ queryKey: ["forge-accountability", query], staleTime: 600000, retry: false, placeholderData: keepPreviousData,
    queryFn: ({ signal }) => readAccountability<GamesResponse | TotalsResponse | SeasonTotalsResponse>(query, signal) });
  const gone = seasonUnavailable(result.error);
  useEffect(() => { if (gone) onSeasonGone(); }, [gone, onSeasonGone]);
  const next = <T extends string>(current: Sorting<T>, key: T): Sorting<T> => ({ key, dir: current.key === key ? (current.dir === "desc" ? "asc" : "desc") : TEXT_SORTS.has(key) ? "asc" : "desc" });
  const filtered = !!(team || position || q), clear = () => { setTeam(""); setPosition(""); setSearch(""); setQ(""); setPage(1); }, data = result.data;
  return <section className={styles.panel} aria-labelledby="players-heading"><header className={styles.panelHeader}><h2 id="players-heading">Player by player</h2></header>
    <div className={`${controls.scope} ${styles.filters}`}>
      {!season && <div className={styles.toggle} role="group" aria-label="Rows"><button type="button" aria-pressed={!totals} onClick={() => { setTotals(false); setPage(1); }}>Per game</button><button type="button" aria-pressed={totals} onClick={() => { setTotals(true); setPage(1); }}>Totals</button></div>}
      <label className={styles.search}><span>Player</span><input type="search" value={search} maxLength={40} placeholder="Search by name" onChange={event => setSearch(event.target.value)} /></label>
      <label><span>Team</span><select value={team} onChange={event => { setTeam(event.target.value); setPage(1); }}><option value="">All teams</option>{TEAMS.map(name => <option key={name}>{name}</option>)}</select></label>
      {playerClass === "skater" && <label><span>Position</span><select value={position} onChange={event => { setPosition(event.target.value); setPage(1); }}><option value="">All positions</option>{["C", "L", "R", "D"].map(key => <option key={key} value={key}>{POSITION[key]}</option>)}</select></label>}
      {filtered && <button type="button" onClick={clear}>Clear filters</button>}
    </div>
    {season && team && <p className={styles.note} role="status">A traded player&apos;s totals cover his whole season, not only his games for {team}.</p>}
    {result.isError && !gone ? <Failure onRetry={() => result.refetch()}>The player table didn&apos;t load.</Failure> : !data ? <p className={styles.empty} role="status">Loading players…</p>
      : <>{result.isPlaceholderData && <Pending next={range} season={season} shown={data} />}<div className={result.isPlaceholderData ? styles.stale : undefined} aria-busy={result.isPlaceholderData}>
        {data.total === 0 ? <p className={styles.empty}>{filtered ? "No players match these filters." : "No FORGE projections were saved for these dates."}</p>
          : data.view === "games" ? <GamesTable data={data} sorting={gameSort} onSort={key => { setGameSort(current => next(current, key)); setPage(1); }} />
            : <TotalsTable data={data} sorting={totalSort} onSort={key => { setTotalSort(current => next(current, key)); setPage(1); }} />}
        {data.total > 0 && <div className={controls.scope}><Pager page={data.page} pages={data.pages} total={data.total} busy={result.isPlaceholderData} onPage={setPage} /></div>}
        <p className={styles.note}>Diff. is projected minus actual: <span className={styles.high}>+ too high</span>, <span className={styles.low}>− too low</span>. {totals ? "Matched columns use only games that also have a last-5 average." : "Miss is the size of that gap."}{!totals && " Open a player for each stat and forecast time."}</p>
        <AsOf asOf={data.asOf} />
      </div></>}
  </section>;
}

function Season({ data }: { data: SeasonResponse }) {
  return <><p className={styles.note}><strong>Season so far:</strong> {longDate(data.start)} to {longDate(data.end)}. Tracking started {shortDate(data.start)}, and nothing before it is filled in.</p>
    <AsOf asOf={data.asOf} /><Summary data={data} /><SeasonCharts daily={data.daily} graded={data.summary.n} />
    <p className={styles.note}>For accuracy by stat, projected vs. actual, the size of misses, partly captured dates and single games, choose {ACCOUNTABILITY_MAX_DAYS} days or fewer.</p></>;
}

export default function ForgeAccountability() {
  // The Eastern date is read in the browser: the page itself is static.
  const [today, setToday] = useState<string | null>(null), [playerClass, setPlayerClass] = useState<PlayerClass>("skater"), [range, setRange] = useState<Range | null>(null), [draft, setDraft] = useState<Range | null>(null);
  useEffect(() => { const date = etDate(new Date()), initial = recentWindow(date, 30); setToday(date); setRange(initial); setDraft(initial); }, []);
  const overview = useQuery({ queryKey: ["forge-accountability", "overview", playerClass, range], enabled: range !== null, staleTime: 600000, retry: false, placeholderData: keepPreviousData,
    queryFn: ({ signal }) => readAccountability<OverviewResponse>({ view: "overview", class: playerClass, ...range! }, signal) });
  // The season is offered only when the server says the database can answer it. If it stops answering, the page goes back to its dates.
  const [wantsSeason, setWantsSeason] = useState(false), [seasonGone, setSeasonGone] = useState(false), offered = overview.data?.season === true && !seasonGone && playerClass === "skater", season = wantsSeason && !seasonGone && playerClass === "skater";
  const whole = useQuery({ queryKey: ["forge-accountability", "season"], enabled: season, staleTime: 600000, retry: false, queryFn: ({ signal }) => readAccountability<SeasonResponse>({ view: "season" }, signal) });
  const missing = seasonUnavailable(whole.error), leaveSeason = useCallback(() => { setSeasonGone(true); setWantsSeason(false); setDraft(range); }, [range]);
  useEffect(() => { if (missing) leaveSeason(); }, [missing, leaveSeason]);
  // In the season view the date boxes show the season; it is longer than a range one can type.
  const seasonDates = today ? { start: ACCOUNTABILITY_EPOCH, end: addDays(today, -1) } : null, untouched = season && draft?.start === seasonDates?.start && draft?.end === seasonDates?.end;
  const data = overview.data, problem = draft && today && !untouched ? rangeProblem(draft, today) : null;
  const choose = (next: Range, now = today) => { setDraft(next); if (now && !rangeProblem(next, now)) { setRange(next); setWantsSeason(false); } };
  const picked = (days: string) => { if (!today || !range || season) return false; const recent = recentWindow(today, Number(days)); return range.start === recent.start && range.end === recent.end; };
  return <main className={styles.page}>
    <header className={styles.header}><h1>FORGE Accountability</h1>
      <p>How close FORGE&apos;s saved game-day projections for the Roster Schedule Optimizer (RSO) came to real results. Scored with FHFH default league points, starting {longDate(ACCOUNTABILITY_EPOCH)}.</p></header>
    <section className={`${controls.scope} ${styles.filters} ${styles.scopeBar}`} aria-label="Dates and players">
      {data && !data.goalies.held && <div className={styles.toggle} role="group" aria-label="Players"><button type="button" aria-pressed={playerClass === "skater"} onClick={() => setPlayerClass("skater")}>Skaters</button><button type="button" aria-pressed={playerClass === "goalie"} onClick={() => setPlayerClass("goalie")}>Goalies</button></div>}
      <div className={styles.toggle} role="group" aria-label="Period">{PERIODS.map(([days, label]) => <button key={days} type="button" disabled={!today} aria-pressed={picked(days)} onClick={() => { const now = etDate(new Date()); setToday(now); choose(recentWindow(now, Number(days)), now); }}>{label}</button>)}{(offered || season) && <button type="button" aria-pressed={season} onClick={() => { setDraft(seasonDates); setWantsSeason(true); }}>Season so far</button>}</div>
      <label><span>From</span><input type="date" value={draft?.start ?? ""} disabled={!today} min={ACCOUNTABILITY_EPOCH} max={today ?? undefined} aria-invalid={!!problem} aria-describedby="range-help" onChange={event => choose({ start: event.target.value, end: draft?.end ?? "" })} /></label>
      <label><span>To</span><input type="date" value={draft?.end ?? ""} disabled={!today} min={ACCOUNTABILITY_EPOCH} max={today ?? undefined} aria-invalid={!!problem} aria-describedby="range-help" onChange={event => choose({ start: draft?.start ?? "", end: event.target.value })} /></label>
      <p id="range-help" className={problem ? styles.problem : styles.help} role={problem ? "alert" : undefined}>{problem ?? (untouched ? `The whole season. To choose dates yourself, up to ${ACCOUNTABILITY_MAX_DAYS} days at a time` : `Up to ${ACCOUNTABILITY_MAX_DAYS} days at a time`)}</p>
    </section>
    {data && <GoalieHoldout goalies={data.goalies} />}
    {seasonGone && <p className={styles.note} role="status">The season view isn&apos;t available right now.</p>}
    <section aria-labelledby="overall-heading" aria-busy={season ? whole.isFetching : overview.isFetching}><h2 id="overall-heading">Overall accuracy</h2>
      <p className={styles.hidden} role="status">{season ? whole.data ? "Accuracy numbers loaded for the season so far." : "" : data && !overview.isPlaceholderData ? `Accuracy numbers loaded for ${shortDate(data.start)} to ${shortDate(data.end)}.` : ""}</p>
      {season ? whole.data ? <Season data={whole.data} /> : whole.isError && !missing ? <Failure onRetry={() => whole.refetch()}>The season numbers didn&apos;t load.</Failure> : <p className={styles.empty} role="status">Loading the season so far…</p>
        : overview.isError ? <Failure onRetry={() => overview.refetch()}>The accuracy numbers didn&apos;t load.</Failure> : !data ? <p className={styles.empty} role="status">Loading accuracy…</p>
        : <>{overview.isPlaceholderData && <Pending next={range!} shown={data} />}<div className={overview.isPlaceholderData ? styles.stale : undefined}><AsOf asOf={data.asOf} /><Summary data={data} /><Charts data={data} /><StatTable stats={data.stats} missing={data.counts.missingStat} /></div></>}
    </section>
    {range && <Players key={playerClass} range={range} playerClass={playerClass} season={season} onSeasonGone={leaveSeason} />}
    <section className={styles.method} aria-labelledby="method-heading"><h2 id="method-heading">How this works</h2><ul>
      <li><strong>What we grade.</strong> Captured serving checkpoints: the numbers our game-day save recorded from what RSO was serving. They aren&apos;t a record of what each visitor saw. If the save runs twice in a day, the later number replaces the earlier one, and earlier ones aren&apos;t kept.</li>
      <li><strong>Two kinds of number.</strong> FORGE builds a number for the exact game. When it has none, RSO adjusts FORGE&apos;s latest number to the opponent. If both were saved, we always grade the exact one.</li>
      <li><strong>Scoring.</strong> Skaters: goal 3, assist 2, power-play point 1, shot 0.2, hit 0.2, block 0.25. Goalies: save 0.2, goal against −1, win 4, shutout 3.</li>
      <li><strong>Who counts.</strong> Only players who dressed and had a FORGE number. Players who didn&apos;t dress are counted separately. When FORGE wasn&apos;t sure a skater would play it saved no number, and he shows &ldquo;No FORGE number&rdquo;. A skater reported out before the save has a 0: it&apos;s graded only if he played. Before mid-November we couldn&apos;t confirm some sit-outs, so those players show &ldquo;No result recorded&rdquo;.</li>
      <li><strong>Forecast coverage.</strong> Each morning we also save a list of the players we could identify on both rosters. Coverage is the share of that list with a FORGE projection. A 0 for a player reported out isn&apos;t one. It doesn&apos;t wait for results. If the list is missing or short for any game date, we show &ldquo;Unavailable&rdquo;.</li>
      <li><strong>When results arrive.</strong> Each morning, for the previous three days. A game still open after that stays ungraded.</li>
      <li><strong>Moved games.</strong> If a game is moved or called off after we save it, that save shows &ldquo;Moved or called off&rdquo; and isn&apos;t graded. A game is graded only on the day it was played.</li>
      <li><strong>Earlier projections.</strong> We save game-day projections only, so 6, 3 and 1 days out always show &ldquo;Not captured&rdquo;. We don&apos;t recreate or estimate them.</li>
      <li><strong>Last-5 average.</strong> {`The player's average over up to five previous games ${playerClass === "goalie" ? "started this season, scaled by how often the goalie starts" : "played this season"}. Early on it can be one game. It's a simple yardstick, not a forecast.`}</li>
    </ul></section>
  </main>;
}
