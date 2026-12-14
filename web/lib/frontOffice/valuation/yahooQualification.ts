import { compatibleActiveSlotTypes, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { covered, wireIssue } from "./evidence";
import { instant } from "./league";
import { compareDeskTrade } from "./tradeDiscovery";
import { prepareYahooDesk, type YahooInput } from "./yahooDesk";

// Offline only. These are the proposed attempt limits, not the planning loader's defaults.
export const qualificationLimits = { pageSize: 25, pages: 2, requests: 6, perRequestMs: 10_000, totalMs: 45_000 } as const;

type Match = { key: string; playerId: string | null };
type Roster = {
  declared: number;
  asOf: string;
  openForModel: boolean;
  rows: (Match & { position: string; eligiblePositions: string[] })[];
};
type Page = {
  start: number;
  declared: number;
  leagueId: string;
  seasonId: number;
  observedAt: string;
  // Independent, scoped population total, if actually provided. Never the page's count.
  population: number | null;
  rows: (Match & { ownership: "freeagents" | "waivers" | "unknown" })[];
};

// Private, run-local joins. Obtain the roster and page rows BEFORE filtering or
// deduplicating. Reconstructing them from the matched planning catalog is circular.
export type QualificationProof = {
  selection: {
    authorized: boolean; leagueId: string; teamId: string; seasonId: number;
    startDate: string; endDate: string; peerId: string; timeZone: string;
  };
  // Relative elapsed times in the simulated dispatch, separate from cached source clocks.
  attempts: {
    resource: "settings" | "owner" | "scoreboard" | "rosters" | "wire-0" | "wire-25";
    startMs: number; endMs: number; status: number;
  }[];
  snapshotId: string;
  // Team boundaries before the loader flattens the selected opponent.
  rosterTeamIds: string[];
  home: Roster;
  peer: Roster;
  pages: Page[];
};
type Pair = { giveId: string; playerId: string; categoryPriority?: { mine: string; theirs: string } };

function attemptIssue({ attempts, pages }: QualificationProof) {
  const limits = qualificationLimits;
  if (attempts.length > limits.requests || pages.length > limits.pages || pages.some(p => p.rows.length > limits.pageSize)) {
    return "over-budget";
  }
  const expected = ["settings", "owner", "scoreboard", "rosters", "wire-0", "wire-25"];
  if (pages.length === 2 && (pages[0].declared !== limits.pageSize || pages[0].rows.length !== limits.pageSize)) {
    return "unsafe-attempts";
  }
  let previous = 0;
  for (const [i, { resource, startMs, endMs, status }] of attempts.entries()) {
    if (status !== 200) return "failed-read";
    if (expected[i] !== resource || startMs < previous || !Number.isFinite(startMs) || !Number.isFinite(endMs)
      || endMs < startMs || endMs - startMs >= limits.perRequestMs || endMs >= limits.totalMs) return "unsafe-attempts";
    previous = endMs;
  }
  return attempts.length === 4 + pages.length ? null : "attempt-page-mismatch";
}

function wireCheck(frame: YahooInput, pages: Page[], match: (row: Match) => boolean) {
  const { snapshot } = frame.read;
  const { pageSize } = qualificationLimits;
  const scan = frame.review?.scan;
  if (!scan || !pages.length) return "no-original-scan";
  if (scan.asOf !== snapshot.evidence.availability?.asOf) return "wrong-scan";
  const seen = new Set<string>();
  let previous = instant(scan.asOf);
  let population: number | null = null;
  for (const [i, page] of pages.entries()) {
    const observed = instant(page.observedAt);
    if (!(previous <= observed && observed <= instant(frame.policy.decisionAt))) return "page-clock";
    previous = observed;
    if (page.start !== i * pageSize) return "noncontiguous-pages";
    if (page.declared !== page.rows.length || page.declared > pageSize) return "page-count";
    if (page.declared < pageSize && i < pages.length - 1) return "rows-after-end";
    if (page.population !== null) {
      if (!Number.isSafeInteger(page.population) || page.population < 0 ||
        (population !== null && population !== page.population)) return "unstable-total";
      population = page.population;
    }
    for (const row of page.rows) {
      if (seen.has(row.key)) return "duplicate-wire-key";
      seen.add(row.key);
      if (!match(row)) return "wire-identity";
      const player = snapshot.players.find(p => p.id === row.playerId);
      if ((row.ownership !== "freeagents" && row.ownership !== "waivers") || !player?.eligibilityVerified ||
        player.availability !== (row.ownership === "waivers" ? "waivers" : "free_agent")) return "wire-status";
    }
  }
  const last = pages[pages.length - 1];
  if (last.declared === pageSize || (last.declared > 0 && population === null)) return "no-terminal-page";
  if (population !== null && population !== seen.size) return "population-count";
  if (seen.size !== scan.providerIds.length || !scan.providerIds.every(key => seen.has(key))) return "scan-mismatch";
  return null;
}

// Only allowlisted verdicts and aggregate permission flags leave this boundary.
// No provider text, principal, player or league identifiers, and no raw receipts.
const stop = (reason: string) => ({ status: "stop", reason, lineups: false, slotDepth: false, replacement: false } as const);
const partial = (reason: string, slotDepth = false) =>
  ({ status: "partial", reason, lineups: true, slotDepth, replacement: false } as const);

export function verifyYahooQualification(frame: YahooInput, proof: QualificationProof, pair: Pair) {
  const { read, review, policy } = frame;
  const { snapshot } = read;
  const { context } = snapshot;
  const { selection, pages } = proof;
  if (!selection.authorized || read.code || read.retryAfterSeconds != null || context.provider !== "yahoo"
    || snapshot.id !== proof.snapshotId || selection.timeZone !== context.timeZone
    || selection.leagueId !== context.leagueId || selection.teamId !== context.teamId || selection.seasonId !== context.seasonId
    || selection.startDate !== context.startDate || selection.endDate !== context.endDate) return stop("scope-or-read-failure");
  const issue = attemptIssue(proof);
  if (issue) return stop(issue);
  if (pages.some(p => p.leagueId !== context.leagueId || p.seasonId !== context.seasonId)) return stop("wrong-page-scope");
  if (!selection.peerId.trim() || !review?.opponent || review.opponent.teamId !== selection.peerId
    || !review.confirmedSettingsAsOf) return stop("unverified-review");
  const census = new Set(proof.rosterTeamIds);
  if (!census.has(selection.teamId) || !census.has(selection.peerId)) return stop("missing-participant");

  const desk = prepareYahooDesk(frame);
  const { league, home, peer } = desk;
  if (!peer || peer.id !== selection.peerId || !covered(league.rulesEvidence, league, policy)) return stop("rules-or-matchup");
  if (![home, peer].every(t => covered(t.evidence, league, policy))) return stop("roster-coverage-or-freshness");
  if (!covered(league.schedule.evidence, league, policy)) return stop("schedule-coverage-or-freshness");
  if (!frame.scenario) return stop("missing-projections");
  if (!desk.context) return stop("identity-lock-schedule-or-forecast");

  const keys = new Set<string>(), ids = new Set<string>(), nhl = new Set<number>();
  const catalog = new Map(snapshot.players.map(p => [p.id, p]));
  function match({ key, playerId }: Match, peerRow = false) {
    const p = playerId && catalog.get(playerId);
    if (!p || !key.trim() || key !== key.trim() || p.identityGap || !p.nhlId || !Number.isSafeInteger(p.nhlId) || p.nhlId < 1
      || ((!peerRow || p.providerId) && p.providerId !== key)
      || keys.has(key) || ids.has(p.id) || nhl.has(p.nhlId)) return false;
    keys.add(key);
    ids.add(p.id);
    nhl.add(p.nhlId);
    return true;
  }
  for (const [team, source] of [[home, proof.home], [peer, proof.peer]] as const) {
    if (!source.openForModel || source.asOf !== team.evidence.asOf) return stop("roster-time-or-lock");
    if (source.declared !== source.rows.length || source.declared !== team.players.length) return stop("roster-count");
    for (const row of source.rows) {
      const p = team.players.find(p => p.id === row.playerId);
      const eligibility = normalizeEligibility(row.eligiblePositions);
      if (!p || !match(row, team === peer)) return stop("roster-identity");
      if (row.position !== p.status || !eligibility.valid || eligibility.positions.join("/") !== p.eligibility) {
        return stop("roster-position");
      }
    }
  }

  const coverage = census.size === proof.rosterTeamIds.length && census.size === review.teamCount;
  const wire = coverage ? wireCheck(frame, pages, match) ?? wireIssue(league, policy) : "incomplete_league_rosters";
  // Even a successful planning response may carry an incomplete pre-resolution list.
  // Remove its wire authority before evaluating, rather than filtering numbers afterward.
  const ctx = desk.context;
  const qualified = wire ? { ...ctx, yahoo: { ...ctx.yahoo!, league: { ...league, wireEvidence: {
    ...league.wireEvidence, completeness: "partial" as const,
  } } } } : ctx;
  const result = compareDeskTrade(qualified, {
    ...pair, peerId: peer.id, periodId: ctx.outlook!.id, snapshotKey: ctx.yahoo!.key, immediate: false,
  }, policy.decisionAt);
  if (!result.ok) return stop("unsupported-pair");
  if (wire) return partial(wire);
  const free = league.wire.filter(w => w.availability === "available");
  for (const side of [result.mine, result.theirs]) {
    if (side.replacement.status !== "available") return partial("no-benchmark", true);
    const { outgoing, incoming } = side.replacement.value;
    for (const role of [...outgoing, ...incoming]) {
      const eligible = free.filter(w => compatibleActiveSlotTypes(w.player.eligibility, [role.slot]).length);
      if (role.available !== eligible.length) return stop("ineligible-depth");
      if (role.benchmarks.status !== "available") {
        return partial(role.available ? "missing-alternative-evidence" : "no-free-alternative", true);
      }
      if (role.benchmarks.value.some(b => !eligible.some(w => w.player.id === b.alternativeId))) return stop("ineligible-benchmark");
    }
  }
  return { status: "pass", reason: "selected-pair", lineups: true, slotDepth: true, replacement: true } as const;
}
