import { createHash } from "crypto";
import { resolveStatDirection } from "lib/projectionsConfig/statsMasterList";

import type { YahooGameContext } from "./gameContext";

export const YAHOO_FANTASY_API_BASE_URL =
  "https://fantasysports.yahooapis.com/fantasy/v2";

export type YahooDraftProviderStatus =
  | "predraft"
  | "drafting"
  | "postdraft"
  | "unknown";
export type YahooDraftSessionStatus =
  | "predraft"
  | "active"
  | "stopped"
  | "complete"
  | "error"
  | "reauth_required";
export type YahooDraftOrder = "snake" | "straight";

export type YahooDraftPick = {
  pickNumber: number;
  roundNumber: number;
  yahooTeamKey: string;
  yahooPlayerKey: string;
  yahooPlayerId: string;
  playerName: string | null;
  nhlTeamAbbreviation: string | null;
  position: string | null;
  cost: number | null;
};

export type YahooDraftSettings = {
  teamCount: number | null;
  isSnakeDraft: boolean;
  rosterConfig: Record<string, number>;
  playoffWeeks?: number[];
  draftKeepers?: YahooDraftKeeper[];
  draftKeepersCheckedAt?: string;
  draftKeepersWarning?: string;
  draftPickOwners?: { pickNumber: number; roundNumber: number; yahooTeamKey: string }[];
  leagueType: "points" | "categories";
  scoringCategories: Record<string, number>;
  categoryWeights: Record<string, number>;
  draftOrder: YahooDraftOrder;
  requiresConfirmation: boolean;
  requiresScoringConfirmation: boolean;
  requiresDraftOrderConfirmation: boolean;
  normalized: {
    gameKey: string;
    season: string;
    providerStatus: YahooDraftProviderStatus;
    draftOrder: YahooDraftOrder;
    draftType: "live_standard" | "offline" | "autopick" | "unknown";
    teamCount: number | null;
    rosterSize: number | null;
    pickTimeSeconds: number | null;
    draftTime: string | null;
  };
  diagnostics: {
    source: "yahoo_fantasy_api";
    leagueKeyMatched: boolean;
    draftStatusRaw: string | null;
    draftTypeRaw: string | null;
    draftOrderRaw: string | boolean | number | null;
    isAuctionDraftRaw: string | boolean | number | null;
    inferredDraftOrder: boolean;
    warnings: string[];
    unsupportedRosterSlots: string[];
    unsupportedStatIds: string[];
    excludedInjurySlots: Record<string, number>;
    draftPositionsComplete: boolean;
    draftPositionIssues: string[];
    scoringTypeRaw: string | null;
    scoringTypeRecognized: boolean;
  };
};

export type YahooDraftTeam = {
  yahooTeamKey: string;
  name: string | null;
  draftPosition: number | null;
  isOwned: boolean;
};

export type YahooDraftKeeper = {
  yahooPlayerKey: string;
  yahooTeamKey: string;
  displayName: string;
};

/** Keeper costs are not assumed to be draft rounds: Yahoo also uses auction costs. */
export function parseYahooDraftKeepers(payload: unknown, context: YahooGameContext, leagueKey: string): { keepers: YahooDraftKeeper[]; playerCount: number } {
  assertYahooLeagueKey(leagueKey, context);
  const entities: unknown[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      if (entityScalar(value, ["player_key"]) !== null) entities.push(value);
      else value.forEach(visit);
    } else if (isRecord(value)) {
      if (value.player !== undefined) entities.push(value.player);
      else if (value.player_key !== undefined) entities.push(value);
      else Object.values(value).forEach(visit);
    }
  };
  visit(payload);
  const keepers = new Map<string, YahooDraftKeeper>();
  for (const entity of entities) {
    const flag = findFirstValue(entity, ["is_keeper"]);
    if (!(isRecord(flag) ? isTruthyYahooValue(flag.kept) : isTruthyYahooValue(flag))) continue;
    const yahooPlayerKey = toText(findFirstScalar(entity, ["player_key"]));
    const keeperTeam = isRecord(flag) ? toInteger(flag.ik_tid) : null;
    const yahooTeamKey = toText(findFirstScalar(entity, ["owner_team_key"])) || (keeperTeam ? `${leagueKey}.t.${keeperTeam}` : null);
    if (!yahooPlayerKey || !yahooPlayerKeyPattern(context).test(yahooPlayerKey) ||
      !yahooTeamKey || !yahooTeamKeyPattern(context).test(yahooTeamKey) || !yahooTeamKey.startsWith(`${leagueKey}.t.`) ||
      (keeperTeam && yahooTeamKey !== `${leagueKey}.t.${keeperTeam}`)) {
      throw new YahooLiveDraftError("Yahoo returned a keeper without a valid player/team identity.", 502, "yahoo_keeper_response_invalid");
    }
    if (keepers.has(yahooPlayerKey) && keepers.get(yahooPlayerKey)!.yahooTeamKey !== yahooTeamKey) {
      throw new YahooLiveDraftError("Yahoo returned conflicting keeper owners.", 502, "yahoo_keeper_response_invalid");
    }
    keepers.set(yahooPlayerKey, { yahooPlayerKey, yahooTeamKey, displayName: toText(findFirstScalar(entity, ["full"])) || yahooPlayerKey });
  }
  return { keepers: [...keepers.values()], playerCount: entities.length };
}

export type YahooDraftSnapshot = {
  providerStatus: YahooDraftProviderStatus;
  leagueKey: string | null;
  picks: YahooDraftPick[];
  pickOwners?: { pickNumber: number; roundNumber: number; yahooTeamKey: string }[];
};

export class YahooLiveDraftError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "YahooLiveDraftError";
  }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function scalar(value: unknown): string | number | boolean | null {
  return typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? value
    : null;
}

function findFirstScalar(
  value: unknown,
  keys: readonly string[],
): string | number | boolean | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFirstScalar(item, keys);
      if (found !== null) return found;
    }
    return null;
  }
  if (!isRecord(value)) return null;

  for (const key of keys) {
    const found = scalar(value[key]);
    if (found !== null) return found;
  }
  for (const child of Object.values(value)) {
    const found = findFirstScalar(child, keys);
    if (found !== null) return found;
  }
  return null;
}

function entityScalar(
  value: unknown,
  keys: readonly string[],
): string | number | boolean | null {
  if (isRecord(value)) {
    for (const key of keys) {
      const found = scalar(value[key]);
      if (found !== null) return found;
    }
    return null;
  }
  if (!Array.isArray(value)) return null;
  for (const child of value) {
    if (!isRecord(child)) continue;
    for (const key of keys) {
      const found = scalar(child[key]);
      if (found !== null) return found;
    }
  }
  return null;
}

function collectEntities(value: unknown, discriminator: string) {
  const entities: unknown[] = [];
  const visit = (candidate: unknown) => {
    if (Array.isArray(candidate)) {
      const directMatches = candidate.filter(
        (item) => isRecord(item) && scalar(item[discriminator]) !== null,
      );
      if (
        directMatches.length <= 1 &&
        entityScalar(candidate, [discriminator]) !== null
      ) {
        entities.push(candidate);
        return;
      }
      candidate.forEach(visit);
    } else if (isRecord(candidate)) {
      if (entityScalar(candidate, [discriminator]) !== null) {
        entities.push(candidate);
        return;
      }
      Object.values(candidate).forEach(visit);
    }
  };
  visit(value);
  return entities;
}

function toInteger(value: unknown) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function toNumber(value: unknown) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function toText(value: unknown) {
  const found = scalar(value);
  return found === null ? null : String(found);
}

function isTruthyYahooValue(value: unknown) {
  if (value === true || value === 1) return true;
  return typeof value === "string" &&
    ["1", "true", "yes"].includes(value.trim().toLowerCase());
}

function findFirstValue(value: unknown, keys: readonly string[]): unknown {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFirstValue(item, keys);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    if (value[key] !== undefined && value[key] !== null) return value[key];
  }
  for (const child of Object.values(value)) {
    const found = findFirstValue(child, keys);
    if (found !== undefined) return found;
  }
  return undefined;
}

export const YAHOO_STAT_KEY_BY_ID: Readonly<Record<string, string>> = {
  "1": "GOALS",
  "2": "ASSISTS",
  "3": "POINTS",
  "4": "PLUS_MINUS",
  "5": "PENALTY_MINUTES",
  "6": "PP_GOALS",
  "7": "PP_ASSISTS",
  "8": "PP_POINTS",
  "9": "SH_GOALS",
  "10": "SH_ASSISTS",
  "11": "SH_POINTS",
  "12": "GAME_WINNING_GOALS",
  "14": "SHOTS_ON_GOAL",
  "15": "SHOOTING_PERCENTAGE",
  "16": "FACEOFFS_WON",
  "17": "FACEOFFS_LOST",
  "18": "GAMES_STARTED",
  "19": "WINS_GOALIE",
  "20": "LOSSES_GOALIE",
  "22": "GOALS_AGAINST_GOALIE",
  "23": "GOALS_AGAINST_AVERAGE",
  "24": "SHOTS_AGAINST_GOALIE",
  "25": "SAVES_GOALIE",
  "26": "SAVE_PERCENTAGE",
  "27": "SHUTOUTS_GOALIE",
  "31": "HITS",
  "32": "BLOCKED_SHOTS",
  "34": "TIME_ON_ICE_PER_GAME",
};

const YAHOO_STAT_KEY_BY_LABEL: Record<string, string> = {
  G: "GOALS",
  GOAL: "GOALS",
  GOALS: "GOALS",
  A: "ASSISTS",
  ASSIST: "ASSISTS",
  ASSISTS: "ASSISTS",
  P: "POINTS",
  PTS: "POINTS",
  POINTS: "POINTS",
  PLUS: "PLUS_MINUS",
  PLUSMINUS: "PLUS_MINUS",
  PIM: "PENALTY_MINUTES",
  PENALTYMINUTES: "PENALTY_MINUTES",
  PPG: "PP_GOALS",
  POWERPLAYGOALS: "PP_GOALS",
  PPA: "PP_ASSISTS",
  POWERPLAYASSISTS: "PP_ASSISTS",
  PPP: "PP_POINTS",
  POWERPLAYPOINTS: "PP_POINTS",
  SHP: "SH_POINTS",
  SHORTHANDEDPOINTS: "SH_POINTS",
  SHG: "SH_GOALS",
  SHORTHANDEDGOALS: "SH_GOALS",
  SHA: "SH_ASSISTS",
  SHORTHANDEDASSISTS: "SH_ASSISTS",
  GWG: "GAME_WINNING_GOALS",
  GAMEWINNINGGOALS: "GAME_WINNING_GOALS",
  SOG: "SHOTS_ON_GOAL",
  SHOTSONGOAL: "SHOTS_ON_GOAL",
  SHPERCENT: "SHOOTING_PERCENTAGE",
  SHOOTINGPERCENTAGE: "SHOOTING_PERCENTAGE",
  HIT: "HITS",
  HITS: "HITS",
  BLK: "BLOCKED_SHOTS",
  BLOCKEDSHOTS: "BLOCKED_SHOTS",
  FW: "FACEOFFS_WON",
  FACEOFFSWON: "FACEOFFS_WON",
  FL: "FACEOFFS_LOST",
  FACEOFFSLOST: "FACEOFFS_LOST",
  GS: "GAMES_STARTED",
  GAMESSTARTED: "GAMES_STARTED",
  W: "WINS_GOALIE",
  WINS: "WINS_GOALIE",
  L: "LOSSES_GOALIE",
  LOSSES: "LOSSES_GOALIE",
  GA: "GOALS_AGAINST_GOALIE",
  GOALSAGAINST: "GOALS_AGAINST_GOALIE",
  GAA: "GOALS_AGAINST_AVERAGE",
  GOALSAGAINSTAVERAGE: "GOALS_AGAINST_AVERAGE",
  SA: "SHOTS_AGAINST_GOALIE",
  SHOTSAGAINST: "SHOTS_AGAINST_GOALIE",
  SV: "SAVES_GOALIE",
  SAVES: "SAVES_GOALIE",
  SVPERCENT: "SAVE_PERCENTAGE",
  SAVEPERCENTAGE: "SAVE_PERCENTAGE",
  SHO: "SHUTOUTS_GOALIE",
  SHUTOUTS: "SHUTOUTS_GOALIE",
  TOIG: "TIME_ON_ICE_PER_GAME",
  TIMEONICEPERGAME: "TIME_ON_ICE_PER_GAME",
};

// Use Yahoo matchup-week IDs directly; do not infer bracket duration from team count.
export function parseYahooPlayoffWeeks(payload: unknown): number[] | undefined {
  const enabled = findFirstScalar(payload, ["uses_playoff"]);
  if (enabled === false || enabled === 0 || enabled === "0") return [];
  const start = toInteger(findFirstScalar(payload, ["playoff_start_week"]));
  const end = toInteger(findFirstScalar(payload, ["end_week"]));
  if (start === null || end === null || start < 1 || end < start || end > 53) return undefined;
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

function rosterPositionRows(payload: unknown) {
  const source = findFirstValue(payload, ["roster_positions"]);
  return collectEntities(source, "position").flatMap((entity) => {
    const position = toText(entityScalar(entity, ["position"]));
    const count = toInteger(entityScalar(entity, ["count"])) ?? 0;
    return position && count > 0 ? [{ position, count }] : [];
  });
}

function statCategoryRows(payload: unknown) {
  const source = findFirstValue(payload, ["stat_categories"]);
  return collectEntities(source, "stat_id").flatMap((entity) => {
    const statId = toText(entityScalar(entity, ["stat_id"]));
    const abbreviation = toText(
      entityScalar(entity, ["abbr", "display_name", "name"]),
    );
    const displayOnly = entityScalar(entity, ["is_only_display_stat"]);
    const sortOrder = toText(entityScalar(entity, ["sort_order"]));
    return statId ? [{ statId, abbreviation, sortOrder, displayOnly: displayOnly === true || displayOnly === 1 || displayOnly === "1" }] : [];
  });
}

function statModifierRows(payload: unknown) {
  const source = findFirstValue(payload, ["stat_modifiers"]);
  return collectEntities(source, "stat_id").flatMap((entity) => {
    const statId = toText(entityScalar(entity, ["stat_id"]));
    const value = toNumber(entityScalar(entity, ["value"]));
    return statId && value !== null ? [{ statId, value }] : [];
  });
}

function adaptRosterConfig(payload: unknown) {
  const rosterConfig: Record<string, number> = {};
  const excludedInjurySlots: Record<string, number> = {};
  const unsupportedRosterSlots = new Set<string>();
  const aliases: Record<string, string> = {
    BN: "bench",
    BENCH: "bench",
    UTIL: "utility",
    UTILITY: "utility",
    C: "C",
    LW: "LW",
    RW: "RW",
    W: "W",
    F: "FWD",
    FWD: "FWD",
    D: "D",
    G: "G",
  };
  for (const row of rosterPositionRows(payload)) {
    const normalizedPosition = row.position.trim().toUpperCase();
    if (["IR", "IR+", "IR-LT", "NA"].includes(normalizedPosition)) {
      excludedInjurySlots[row.position] =
        (excludedInjurySlots[row.position] ?? 0) + row.count;
      continue;
    }
    const target = aliases[normalizedPosition];
    if (!target) {
      unsupportedRosterSlots.add(row.position);
      continue;
    }
    rosterConfig[target] = (rosterConfig[target] ?? 0) + row.count;
  }
  if (!("bench" in rosterConfig)) rosterConfig.bench = 0;
  if (!("utility" in rosterConfig)) rosterConfig.utility = 0;
  return {
    rosterConfig,
    excludedInjurySlots,
    unsupportedRosterSlots: [...unsupportedRosterSlots].sort(),
  };
}

function adaptScoring(payload: unknown) {
  const scoringType = String(
    findFirstScalar(payload, ["scoring_type"]) ?? "",
  ).toLowerCase();
  const leagueType: "points" | "categories" = scoringType.includes("point")
    ? "points"
    : "categories";
  const scoringTypeRecognized =
    scoringType.includes("point") ||
    scoringType.includes("head") ||
    scoringType.includes("roto");
  const scoringCategories: Record<string, number> = {};
  const categoryWeights: Record<string, number> = {};
  const unsupportedStatIds = new Set<string>();
  // What Yahoo reports about a scored stat with no key of ours: its points value and direction, never a guess (TJ #331).
  const unpricedStats: { statId: string; modifier: number | null; direction: "higher" | "lower" | null }[] = [];
  const categories = statCategoryRows(payload);
  const modifiers = new Map(
    statModifierRows(payload).map(({ statId, value }) => [statId, value]),
  );
  for (const { statId, abbreviation, sortOrder, displayOnly } of categories) {
    if (displayOnly) continue;
    const direction = sortOrder === "1" ? "higher" : sortOrder === "0" ? "lower" : null;
    const labelKey = String(abbreviation ?? "")
      .toUpperCase()
      .replace(/\+\/-/g, "PLUSMINUS")
      .replace(/%/g, "PERCENT")
      .replace(/[^A-Z0-9]+/g, "");
    const byLabel = YAHOO_STAT_KEY_BY_LABEL[labelKey];
    const byId = YAHOO_STAT_KEY_BY_ID[statId];
    const statKey = byLabel ? (byId === byLabel ? byLabel : undefined) : byId;
    if (!statKey) {
      unsupportedStatIds.add(statId);
      unpricedStats.push({ statId, modifier: modifiers.get(statId) ?? null, direction });
      continue;
    }
    if (byLabel && byId && byLabel !== byId) {
      unsupportedStatIds.add(statId);
      unpricedStats.push({ statId, modifier: modifiers.get(statId) ?? null, direction });
      continue;
    }
    if (leagueType === "points") {
      const modifier = modifiers.get(statId);
      if (modifier === undefined) unsupportedStatIds.add(statId);
      else scoringCategories[statKey] = modifier;
    } else {
      categoryWeights[statKey] = direction && direction !== resolveStatDirection(statKey) ? -1 : 1;
    }
  }
  return {
    leagueType,
    scoringCategories,
    categoryWeights,
    unsupportedStatIds: [...unsupportedStatIds].sort(),
    unpricedStats,
    scoringTypeRaw: scoringType || null,
    scoringTypeRecognized,
  };
}

// Older sessions may have cached display-only statistics as scoring categories.
export function removeYahooDisplayOnlyScoring(settings: YahooDraftSettings, payload: unknown): YahooDraftSettings {
  const scoringCategories = { ...settings.scoringCategories };
  const categoryWeights = { ...settings.categoryWeights };
  for (const { statId, displayOnly } of statCategoryRows(payload)) {
    if (!displayOnly) continue;
    const key = YAHOO_STAT_KEY_BY_ID[statId];
    if (!key) continue;
    delete scoringCategories[key];
    delete categoryWeights[key];
  }
  return { ...settings, scoringCategories, categoryWeights };
}

// Shared in-season vocabulary without imposing draft-order or auction restrictions.
export function parseYahooBoardSettings(payload: unknown) {
  // NHL leagues report the weekly goalie minimum as min_games_played; counting and penalty are not reported.
  // An explicit zero means no minimum; an absent key stays unknown.
  const goalieMinimum = toText(findFirstScalar(payload, ["min_games_played"]))?.trim();
  return { ...adaptRosterConfig(payload), ...adaptScoring(payload),
    weeklyDeadline: toText(findFirstScalar(payload, ["weekly_deadline"])),
    rosterType: toText(findFirstScalar(payload, ["roster_type"])),
    minimumGoalieStarts: goalieMinimum && /^\d+$/.test(goalieMinimum) ? Number(goalieMinimum) : null,
  };
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function yahooLeagueKeyPattern(context: YahooGameContext) {
  return new RegExp(`^${escapeRegExp(context.gameKey)}\\.l\\.\\d+$`, "u");
}

function yahooTeamKeyPattern(context: YahooGameContext) {
  return new RegExp(
    `^${escapeRegExp(context.gameKey)}\\.l\\.\\d+\\.t\\.\\d+$`,
    "u",
  );
}

function yahooPlayerKeyPattern(context: YahooGameContext) {
  return new RegExp(`^${escapeRegExp(context.gameKey)}\\.p\\.(\\d+)$`, "u");
}

export function assertYahooLeagueKey(
  value: string,
  context: YahooGameContext,
) {
  if (!yahooLeagueKeyPattern(context).test(value)) {
    throw new YahooLiveDraftError(
      "This Yahoo league is not part of the configured NHL season.",
      409,
      "yahoo_game_mismatch",
    );
  }
  return value;
}

export function parseYahooProviderStatus(value: unknown): YahooDraftProviderStatus {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (["predraft", "pre", "notstarted"].includes(normalized)) return "predraft";
  if (["drafting", "inprogress", "started"].includes(normalized)) return "drafting";
  if (["postdraft", "complete", "completed"].includes(normalized)) return "postdraft";
  return "unknown";
}

export function sessionStatusForProvider(
  providerStatus: YahooDraftProviderStatus,
): YahooDraftSessionStatus {
  if (providerStatus === "drafting") return "active";
  if (providerStatus === "postdraft") return "complete";
  return "predraft";
}

export function parseYahooDraftSettings(
  payload: unknown,
  context: YahooGameContext,
): YahooDraftSettings {
  const leagueKey = toText(findFirstScalar(payload, ["league_key"]));
  if (leagueKey) assertYahooLeagueKey(leagueKey, context);

  const draftStatusRaw = toText(findFirstScalar(payload, ["draft_status"]));
  const draftTypeRaw = toText(findFirstScalar(payload, ["draft_type"]));
  const draftOrderRaw = findFirstScalar(payload, [
    "draft_order_type",
    "draft_order",
    "is_snake_draft",
  ]);
  const isAuctionDraftRaw = findFirstScalar(payload, [
    "is_auction_draft",
    "is_salary_cap_draft",
  ]);
  const normalizedDraftType = String(draftTypeRaw ?? "").toLowerCase();
  if (
    isTruthyYahooValue(isAuctionDraftRaw) ||
    normalizedDraftType.includes("auction") ||
    normalizedDraftType.includes("salary")
  ) {
    throw new YahooLiveDraftError(
      "Salary-cap Yahoo drafts are not supported by the live draft companion.",
      422,
      "yahoo_salary_cap_unsupported",
    );
  }

  const normalizedOrder = String(draftOrderRaw ?? "").toLowerCase();
  const explicitlyStraight =
    normalizedOrder.includes("straight") ||
    normalizedOrder.includes("linear") ||
    normalizedOrder === "false" ||
    normalizedOrder === "no" ||
    draftOrderRaw === false ||
    draftOrderRaw === 0 ||
    draftOrderRaw === "0";
  const explicitlySnake =
    normalizedOrder.includes("snake") ||
    normalizedOrder.includes("serpentine") ||
    isTruthyYahooValue(draftOrderRaw);
  const inferredDraftOrder = !explicitlyStraight && !explicitlySnake;
  const draftOrder: YahooDraftOrder = explicitlyStraight ? "straight" : "snake";

  let draftType: YahooDraftSettings["normalized"]["draftType"] = "unknown";
  if (normalizedDraftType.includes("offline")) draftType = "offline";
  else if (normalizedDraftType.includes("auto")) draftType = "autopick";
  else if (
    normalizedDraftType.includes("live") ||
    normalizedDraftType.includes("standard")
  ) {
    draftType = "live_standard";
  }

  const warnings: string[] = [];
  if (inferredDraftOrder) {
    warnings.push("Yahoo did not expose a draft-order mode; snake order was assumed.");
  }
  if (draftType === "unknown") {
    warnings.push("Yahoo returned an unrecognized draft type.");
  }
  const roster = adaptRosterConfig(payload);
  const scoring = adaptScoring(payload);
  if (roster.unsupportedRosterSlots.length > 0) {
    warnings.push("Some Yahoo roster slots are not supported by the draft dashboard.");
  }
  if (scoring.unsupportedStatIds.length > 0) {
    warnings.push("Some Yahoo scoring stats could not be mapped automatically.");
  }
  if (!scoring.scoringTypeRecognized) {
    warnings.push("Yahoo returned an unrecognized or missing scoring type.");
  }
  if (Object.values(roster.rosterConfig).reduce((sum, count) => sum + count, 0) === 0) {
    warnings.push("Yahoo did not return a usable roster configuration.");
  }
  if (
    (scoring.leagueType === "points" &&
      Object.keys(scoring.scoringCategories).length === 0) ||
    (scoring.leagueType === "categories" &&
      Object.keys(scoring.categoryWeights).length === 0)
  ) {
    warnings.push("Yahoo did not return a complete scoring configuration.");
  }
  const teamCount = toInteger(findFirstScalar(payload, ["num_teams", "team_count"]));
  const requiresConfirmation =
    inferredDraftOrder ||
    draftType === "unknown" ||
    roster.unsupportedRosterSlots.length > 0 ||
    scoring.unsupportedStatIds.length > 0 ||
    !scoring.scoringTypeRecognized ||
    warnings.some((warning) => warning.includes("usable roster") || warning.includes("complete scoring"));
  const requiresScoringConfirmation =
    scoring.unsupportedStatIds.length > 0 ||
    !scoring.scoringTypeRecognized ||
    warnings.some((warning) => warning.includes("complete scoring"));

  return {
    teamCount,
    isSnakeDraft: draftOrder === "snake",
    rosterConfig: roster.rosterConfig,
    playoffWeeks: parseYahooPlayoffWeeks(payload),
    leagueType: scoring.leagueType,
    scoringCategories: scoring.scoringCategories,
    categoryWeights: scoring.categoryWeights,
    draftOrder,
    requiresConfirmation,
    requiresScoringConfirmation,
    requiresDraftOrderConfirmation: inferredDraftOrder,
    normalized: {
      gameKey: context.gameKey,
      season: context.season,
      providerStatus: parseYahooProviderStatus(draftStatusRaw),
      draftOrder,
      draftType,
      teamCount,
      rosterSize: Object.values(roster.rosterConfig).reduce(
        (sum, count) => sum + count,
        0,
      ),
      pickTimeSeconds: toInteger(
        findFirstScalar(payload, ["pick_time", "draft_pick_time"]),
      ),
      draftTime: toText(findFirstScalar(payload, ["draft_time"])),
    },
    diagnostics: {
      source: "yahoo_fantasy_api",
      leagueKeyMatched: leagueKey
        ? yahooLeagueKeyPattern(context).test(leagueKey)
        : false,
      draftStatusRaw,
      draftTypeRaw,
      draftOrderRaw,
      isAuctionDraftRaw,
      inferredDraftOrder,
      warnings,
      unsupportedRosterSlots: roster.unsupportedRosterSlots,
      unsupportedStatIds: scoring.unsupportedStatIds,
      excludedInjurySlots: roster.excludedInjurySlots,
      draftPositionsComplete: true,
      draftPositionIssues: [],
      scoringTypeRaw: scoring.scoringTypeRaw,
      scoringTypeRecognized: scoring.scoringTypeRecognized,
    },
  };
}

export function applyYahooTeamDraftPositionDiagnostics(
  settings: YahooDraftSettings,
  teams: YahooDraftTeam[],
) {
  const expectedTeamCount = settings.teamCount ?? teams.length;
  const positions = teams.map((team) => team.draftPosition);
  const validPositions = positions.filter(
    (position): position is number =>
      Number.isInteger(position) &&
      Number(position) >= 1 &&
      Number(position) <= expectedTeamCount,
  );
  const issues: string[] = [];
  if (teams.length !== expectedTeamCount) issues.push("team_count_mismatch");
  if (validPositions.length !== teams.length) issues.push("missing_or_out_of_range");
  if (new Set(validPositions).size !== validPositions.length) issues.push("duplicate");
  if (
    validPositions.length === expectedTeamCount &&
    !Array.from({ length: expectedTeamCount }, (_, index) => index + 1).every(
      (position) => validPositions.includes(position),
    )
  ) {
    issues.push("non_contiguous");
  }
  const draftPositionsComplete = issues.length === 0;
  if (draftPositionsComplete) return settings;
  const warning =
    "Yahoo did not return a complete, unique draft position for every team.";
  return {
    ...settings,
    requiresConfirmation: true,
    requiresDraftOrderConfirmation: true,
    diagnostics: {
      ...settings.diagnostics,
      draftPositionsComplete,
      draftPositionIssues: issues,
      warnings: settings.diagnostics.warnings.includes(warning)
        ? settings.diagnostics.warnings
        : [...settings.diagnostics.warnings, warning],
    },
  };
}

export function parseYahooDraftTeams(
  payload: unknown,
  context: YahooGameContext,
): YahooDraftTeam[] {
  const byKey = new Map<string, YahooDraftTeam>();
  for (const entity of collectEntities(payload, "team_key")) {
    if (entityScalar(entity, ["pick"]) !== null) continue;
    const yahooTeamKey = toText(entityScalar(entity, ["team_key"]));
    if (!yahooTeamKey || !yahooTeamKeyPattern(context).test(yahooTeamKey)) {
      continue;
    }
    const candidate: YahooDraftTeam = {
      yahooTeamKey,
      name: toText(entityScalar(entity, ["name", "team_name"])),
      draftPosition: toInteger(
        entityScalar(entity, ["draft_position", "draft_order"]),
      ),
      isOwned: isTruthyYahooValue(
        entityScalar(entity, ["is_owned_by_current_login", "is_owned"]),
      ),
    };
    const existing = byKey.get(yahooTeamKey);
    if (!existing || (!existing.name && candidate.name)) byKey.set(yahooTeamKey, candidate);
  }
  return [...byKey.values()];
}

export function parseYahooDraftResults(
  payload: unknown,
  context: YahooGameContext,
): YahooDraftSnapshot {
  const leagueKey = toText(findFirstScalar(payload, ["league_key"]));
  if (leagueKey) assertYahooLeagueKey(leagueKey, context);
  const providerStatus = parseYahooProviderStatus(
    findFirstScalar(payload, ["draft_status"]),
  );
  const picksByNumber = new Map<number, YahooDraftPick>();
  const pickOwners = new Map<number, { pickNumber: number; roundNumber: number; yahooTeamKey: string }>();

  for (const entity of collectEntities(payload, "pick")) {
    const pickNumber = toInteger(entityScalar(entity, ["pick"]));
    const yahooPlayerKey = toText(entityScalar(entity, ["player_key"]));
    const yahooTeamKey = toText(entityScalar(entity, ["team_key"]));
    if (!pickNumber || pickNumber < 1 || !yahooTeamKey) continue;
    const slotRound = toInteger(entityScalar(entity, ["round"]));
    if (!slotRound || slotRound < 1) {
      throw new YahooLiveDraftError("Yahoo returned a draft pick without a round number.", 502, "yahoo_draft_response_invalid");
    }
    if (!yahooTeamKeyPattern(context).test(yahooTeamKey)) {
      throw new YahooLiveDraftError("Yahoo returned a draft result from a different game.", 502, "yahoo_draft_response_invalid");
    }
    if ((leagueKey && !yahooTeamKey.startsWith(`${leagueKey}.t.`)) || pickOwners.has(pickNumber)) {
      throw new YahooLiveDraftError("Yahoo returned invalid ownership or duplicate draft pick numbers.", 502, "yahoo_draft_response_invalid");
    }
    pickOwners.set(pickNumber, { pickNumber, roundNumber: slotRound, yahooTeamKey });
    // Unfilled slots carry future ownership, not completed player selections.
    if (!yahooPlayerKey) continue;

    const playerMatch = yahooPlayerKeyPattern(context).exec(yahooPlayerKey);
    if (!playerMatch || !yahooTeamKeyPattern(context).test(yahooTeamKey)) {
      throw new YahooLiveDraftError(
        "Yahoo returned a draft result from a different game.",
        502,
        "yahoo_draft_response_invalid",
      );
    }
    const roundNumber = toInteger(entityScalar(entity, ["round"]));
    if (!roundNumber) {
      throw new YahooLiveDraftError(
        "Yahoo returned a draft pick without a round number.",
        502,
        "yahoo_draft_response_invalid",
      );
    }
    if (picksByNumber.has(pickNumber)) {
      throw new YahooLiveDraftError(
        "Yahoo returned duplicate draft pick numbers.",
        502,
        "yahoo_draft_response_invalid",
      );
    }
    picksByNumber.set(pickNumber, {
      pickNumber,
      roundNumber,
      yahooTeamKey,
      yahooPlayerKey,
      yahooPlayerId: playerMatch[1],
      playerName: toText(entityScalar(entity, ["name", "player_name"])),
      nhlTeamAbbreviation: toText(
        entityScalar(entity, ["editorial_team_abbr", "editorial_team_abbreviation"]),
      ),
      position: toText(entityScalar(entity, ["display_position", "position"])),
      cost: toNumber(entityScalar(entity, ["cost", "auction_cost"])),
    });
  }

  return {
    providerStatus,
    leagueKey,
    pickOwners: [...pickOwners.values()].sort((a, b) => a.pickNumber - b.pickNumber),
    picks: [...picksByNumber.values()].sort(
      (left, right) => left.pickNumber - right.pickNumber,
    ),
  };
}

export function hashYahooDraftSnapshot(
  snapshot: YahooDraftSnapshot,
) {
  const canonical = {
    providerStatus: snapshot.providerStatus,
    ...(snapshot.pickOwners ? { pickOwners: [...snapshot.pickOwners].sort((a, b) => a.pickNumber - b.pickNumber) } : {}),
    picks: [...snapshot.picks]
      .sort((left, right) => left.pickNumber - right.pickNumber)
      .map((pick) => ({
        pickNumber: pick.pickNumber,
        roundNumber: pick.roundNumber,
        yahooTeamKey: pick.yahooTeamKey,
        yahooPlayerKey: pick.yahooPlayerKey,
        cost: pick.cost,
      })),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function parseRetryAfterSeconds(
  value: string | null | undefined,
  now = new Date(),
) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, Math.ceil((timestamp - now.getTime()) / 1000));
}

export function yahooLeagueDraftUrl(
  yahooLeagueKey: string,
  context: YahooGameContext,
) {
  assertYahooLeagueKey(yahooLeagueKey, context);
  const leagueId = yahooLeagueKey.split(".").at(-1);
  return `https://hockey.fantasysports.yahoo.com/hockey/${leagueId}/draft`;
}

export function yahooFantasyResourceUrl(
  yahooLeagueKey: string,
  resource: "settings" | "teams" | "draftresults",
  context: YahooGameContext,
  responseFormat: "standard_json" | "json_f" = "standard_json",
) {
  assertYahooLeagueKey(yahooLeagueKey, context);
  return `${YAHOO_FANTASY_API_BASE_URL}/league/${encodeURIComponent(
    yahooLeagueKey,
  )}/${resource}?format=${responseFormat === "json_f" ? "json_f" : "json"}`;
}
