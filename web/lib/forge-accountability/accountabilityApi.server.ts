import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { teamsInfo } from "lib/teamsInfo";
import { ACCOUNTABILITY_EPOCH, ACCOUNTABILITY_MAX_DAYS, ACCOUNTABILITY_PAGE_SIZE, ACCOUNTABILITY_SMALL_SAMPLE, addDays, daysBetween, etDate, GAME_SORTS, isDate, recentWindow, TOTAL_SORTS,
  type DriftResponse, type GameRow, type GamesResponse, type OverviewResponse, type SeasonResponse, type SeasonTotalsResponse, type TotalRow, type TotalsResponse } from "./accountabilityContract";
import type { AccountabilityDrift, AccountabilityWindow, DriftRequest, WindowRequest } from "./accountabilityData.server";
import { GOALIE_METRICS_NOTICE, GOALIE_METRICS_UNAVAILABLE } from "./goalieMetricsNotice";
import { GOALIE_STUDY_HOLD_ACTIVE } from "./goalieStudyHoldout";
import { calibrationBins, coverageOf, dailyTrend, driftPoints, errorSummary, evidenceOf, gameRow, isMoved, outcomeCounts, pairedSummary, positionKnown, shownRows, sortRows, statErrors, totalRows, varianceBins,
  type PlayerFact, type Shown } from "./accountabilityMetrics";
import { SeasonUnavailableError, seasonFigures, seasonRange, seasonTotalRows, type SeasonAnswer, type SeasonData, type SeasonRange } from "./accountabilitySeason.server";

export const ACCOUNTABILITY_CACHE = "public, s-maxage=3600, stale-while-revalidate=86400";
/** While a result is still due: an old reply may be served once more for an hour, not for a day. */
export const ACCOUNTABILITY_WAITING_CACHE = "public, s-maxage=3600, stale-while-revalidate=3600";
/** The season's address holds no date, so a reply is kept only briefly. It names its own dates. */
export const ACCOUNTABILITY_SEASON_CACHE = "public, s-maxage=600, stale-while-revalidate=600";
/** An overview that couldn't find out whether there is a season view: kept for five minutes. */
export const ACCOUNTABILITY_UNSURE_CACHE = "public, s-maxage=300";
const cacheFor = (rows: Shown[]) => rows.some(row => row.status === "waiting") ? ACCOUNTABILITY_WAITING_CACHE : ACCOUNTABILITY_CACHE;
const teams = Object.values(teamsInfo);
const abbreviations = new Map(teams.flatMap(team => [team.id, ...(team.legacyIds ?? [])].map(id => [id, team.abbrev] as const)));
const teamName = (id: number) => abbreviations.get(id) ?? `Team ${id}`;

const date = z.string().refine(isDate, "must be a real date, YYYY-MM-DD"), id = z.string().regex(/^[1-9]\d{0,11}$/).transform(Number);
const scope = { start: date.optional(), end: date.optional(), class: z.enum(["skater", "goalie"]).default("skater") };
const filters = { team: z.string().refine(value => teams.some(team => team.abbrev === value), "unknown team").optional(), position: z.enum(["C", "L", "R", "D", "G"]).optional(),
  q: z.string().trim().min(2).max(40).optional(), dir: z.enum(["asc", "desc"]).default("desc"), page: z.string().regex(/^[1-9]\d{0,3}$/).transform(Number).default("1") };
const table = { ...scope, ...filters };
/** Strict: an unknown or repeated parameter is refused, so it can neither look honoured nor become a new cache key. */
const querySchema = z.discriminatedUnion("view", [
  z.object({ view: z.literal("overview"), ...scope }).strict(),
  z.object({ view: z.literal("games"), ...table, sort: z.enum(GAME_SORTS).default("date") }).strict(),
  z.object({ view: z.literal("totals"), ...table, sort: z.enum(TOTAL_SORTS).default("games") }).strict(),
  // No dates and no player class: the season is always the whole one, and skaters only.
  z.object({ view: z.literal("season") }).strict(),
  z.object({ view: z.literal("season_totals"), ...filters, position: z.enum(["C", "L", "R", "D"]).optional(), sort: z.enum(TOTAL_SORTS).default("games") }).strict(),
  z.object({ view: z.literal("drift"), player: id, game: id, date }).strict(),
]);

class RequestError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
function range(query: { start?: string; end?: string }, today: string) {
  const recent = recentWindow(today, 30), end = query.end ?? recent.end;
  const earliest = addDays(end, -29), start = query.start ?? (earliest < ACCOUNTABILITY_EPOCH ? ACCOUNTABILITY_EPOCH : earliest);
  if (start < ACCOUNTABILITY_EPOCH) throw new RequestError(400, "before_history", `Tracking starts on ${ACCOUNTABILITY_EPOCH}.`);
  if (end > today) throw new RequestError(400, "future_date", "The end date can't be in the future.");
  if (start > end) throw new RequestError(400, "reversed_range", "The start date must be on or before the end date.");
  if (daysBetween(start, end) + 1 > ACCOUNTABILITY_MAX_DAYS) throw new RequestError(400, "range_too_long", `Choose ${ACCOUNTABILITY_MAX_DAYS} days or fewer.`);
  return { start, end };
}
/** Accents, letter case and the kind of apostrophe don't matter in a name search. */
const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").replace(/[\u2018\u2019\u02BC\u02B9\u0060\u00B4]/g, "'").toLowerCase();
const matchesPlayer = (player: PlayerFact, query: { position?: string; q?: string }) => (!query.position || player.position === query.position) && (!query.q || (player.name !== null && fold(player.name).includes(fold(query.q))));
const tieTotals = (a: TotalRow, b: TotalRow) => b.games - a.games || a.playerId - b.playerId;
/** A page past the end gives the last one, never an empty table. */
function slice<T>(rows: T[], asked: number) {
  const pages = Math.max(1, Math.ceil(rows.length / ACCOUNTABILITY_PAGE_SIZE)), page = Math.min(asked, pages);
  return { page, pages, total: rows.length, rows: rows.slice((page - 1) * ACCOUNTABILITY_PAGE_SIZE, page * ACCOUNTABILITY_PAGE_SIZE) };
}

export type AccountabilityDependencies = { loadWindow: (request: WindowRequest) => Promise<AccountabilityWindow>; loadDrift: (request: DriftRequest) => Promise<AccountabilityDrift>;
  /** The season range is offered only with both of these, and only once the database can answer it. */ loadSeason?: (range: SeasonRange) => Promise<SeasonData>; seasonReady?: () => Promise<SeasonAnswer>;
  now?: () => Date; /** Tests only. */ goalieHoldActive?: boolean };

/** GET only, read-only, public: aggregates and rows of the captured serving checkpoints. */
export function createAccountabilityHandler({ loadWindow, loadDrift, loadSeason, seasonReady, now = () => new Date(), goalieHoldActive = GOALIE_STUDY_HOLD_ACTIVE }: AccountabilityDependencies) {
  return async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ success: false, code: "method_not_allowed", error: "Method not allowed" }); }
    res.setHeader("Cache-Control", "no-store");
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ success: false, code: "invalid_query", error: "Invalid query parameters", details: parsed.error.flatten() });
    const query = parsed.data, today = etDate(now()), goalies = !goalieHoldActive;
    const envelope = { success: true as const, today, goalies: { held: goalieHoldActive, notice: goalieHoldActive ? GOALIE_METRICS_NOTICE : null } };
    try {
      if (query.view === "drift") {
        const { facts, gameDates } = await loadDrift({ playerId: query.player, gameId: query.game, goalies });
        const rows = shownRows(facts, today, gameDates), row = rows.find(item => item.servedDate === query.date);
        const body: DriftResponse = { ...envelope, view: "drift", playerId: query.player, gameId: query.game, date: query.date, points: driftPoints(facts, query.date),
          actual: row?.status === "graded" ? row.actual : null, status: row?.status ?? null };
        res.setHeader("Cache-Control", cacheFor(rows));
        return res.status(200).json(body);
      }
      if (query.view === "season" || query.view === "season_totals") {
        if (!loadSeason) throw new SeasonUnavailableError();
        const season = await loadSeason(seasonRange(today)), figures = seasonFigures(season, today), window = { start: figures.firstTracked ?? season.start, end: season.end, playerClass: "skater" as const, asOf: season.readAt };
        const names = { team: teamName, player: (playerId: number) => season.players.get(playerId) ?? { name: null, position: null } };
        const body: SeasonResponse | SeasonTotalsResponse = query.view === "season"
          ? { ...envelope, ...window, view: "season", summary: figures.summary, paired: figures.paired, counts: figures.counts, smallSample: figures.summary.n < ACCOUNTABILITY_SMALL_SAMPLE, coverage: { eligible: figures.coverage.eligible, forecast: figures.coverage.forecast, share: figures.coverage.share }, evidence: figures.evidence, daily: figures.daily }
          : { ...envelope, ...window, view: "season_totals", ...slice(sortRows(seasonTotalRows(season, teamName).filter(row => (!query.team || row.team.split("/").includes(query.team)) && matchesPlayer(names.player(row.playerId), query)), query.sort, query.dir, tieTotals), query.page) };
        res.setHeader("Cache-Control", ACCOUNTABILITY_SEASON_CACHE);
        return res.status(200).json(body);
      }
      const { start, end } = range(query, today), playerClass = query.class;
      if (playerClass === "goalie" && !goalies) throw new RequestError(403, "goalies_withheld", GOALIE_METRICS_UNAVAILABLE);
      const [data, answer] = await Promise.all([loadWindow({ start, end, goalies }), query.view === "overview" && loadSeason && seasonReady ? seasonReady().catch((): SeasonAnswer => "no answer") : "missing"]);
      const known = (row: { playerId: number }) => positionKnown(data.players.get(row.playerId)?.position, playerClass), ofClass = data.facts.filter(row => row.playerClass === playerClass);
      const saved = ofClass.filter(known), rows = shownRows(saved, today, data.gameDates), window = { start, end, playerClass, asOf: data.readAt };
      const names = { team: teamName, player: (playerId: number) => data.players.get(playerId) ?? { name: null, position: null } };
      let body: OverviewResponse | GamesResponse | TotalsResponse;
      if (query.view === "overview") {
        const summary = errorSummary(rows), evidence = evidenceOf(data.schedule, rows, today);
        // Listed players without a position count in coverage.
        const unknown = new Set([...ofClass, ...data.universe].map(row => row.playerId).filter(playerId => !data.players.get(playerId)?.position));
        const here = (row: { gameId: number; servedDate: string; playerId: number }) => !isMoved(row, data.gameDates) && (known(row) || unknown.has(row.playerId));
        body = { ...envelope, ...window, view: "overview", summary, paired: pairedSummary(rows), counts: outcomeCounts(rows), positionUnknown: shownRows(ofClass.filter(row => unknown.has(row.playerId)), today, data.gameDates).length, smallSample: summary.n < ACCOUNTABILITY_SMALL_SAMPLE,
          coverage: coverageOf(data.universe.filter(row => row.playerClass === playerClass && here(row)), rows, ofClass.filter(here), data.schedule, playerClass, unknown), evidence,
          daily: dailyTrend(rows, start, evidence.missingDates), stats: statErrors(rows, playerClass), calibration: calibrationBins(rows), variance: varianceBins(rows, playerClass), season: answer === "yes" };
      } else {
        const matches = rows.filter((row: Shown) => (!query.team || teamName(row.teamId) === query.team) && matchesPlayer(names.player(row.playerId), query));
        if (query.view === "games") {
          const tie = (a: GameRow, b: GameRow) => b.date.localeCompare(a.date) || a.gameId - b.gameId || a.playerId - b.playerId;
          body = { ...envelope, ...window, view: "games", ...slice(sortRows(matches.map(row => gameRow(row, names)), query.sort, query.dir, tie), query.page) };
        } else {
          body = { ...envelope, ...window, view: "totals", ...slice(sortRows(totalRows(matches, names), query.sort, query.dir, tieTotals), query.page) };
        }
      }
      // Without both dates the address means another range tomorrow, so nothing may keep it.
      if (query.start && query.end) res.setHeader("Cache-Control", answer === "no answer" ? ACCOUNTABILITY_UNSURE_CACHE : cacheFor(rows));
      return res.status(200).json(body);
    } catch (error) {
      if (error instanceof SeasonUnavailableError) return res.status(404).json({ success: false, code: "season_unavailable", error: "The season view isn't available right now." });
      if (error instanceof RequestError) return res.status(error.status).json({ success: false, code: error.code, error: error.message });
      console.error("forge accountability read failed:", error);
      return res.status(503).json({ success: false, code: "read_failed", error: "Accuracy results could not be loaded." });
    }
  };
}
