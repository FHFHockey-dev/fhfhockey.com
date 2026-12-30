import * as cheerio from "cheerio";

import { sanitizePublicNewsText } from "lib/newsFeed";

import { teamsInfo } from "lib/teamsInfo";

const BELL_MEDIA_INJURIES_URL =
  "https://stats.sports.bellmedia.ca/sports/hockey/leagues/nhl/playerInjuries?brand=tsn&type=json";
const RETURNING_STATUS_TTL_DAYS = 7;

export type PlayerStatusState = "injured" | "returning";
export type InjurySeverityTier = "minor" | "moderate" | "severe" | "unknown";
export type InjuryBodyRegion =
  | "upper_body"
  | "lower_body"
  | "head"
  | "illness"
  | "undisclosed"
  | "unknown";
export type InjuryExpectedReturnWindow =
  | "same_day"
  | "day_to_day"
  | "week_to_week"
  | "multi_week"
  | "indefinite"
  | "season"
  | "unknown";
export type InjuryReturnLimitation =
  | "game_time_decision"
  | "limited_practice"
  | "non_participant_practice"
  | "no_contact"
  | "maintenance"
  | "will_not_travel"
  | "ruled_out"
  | "returning_to_lineup"
  | "practice_participant";
export type InjuryAttributeConfidence = "high" | "medium" | "low";
export type GameDayTweetsNewsClassification =
  | "injury"
  | "returning"
  | "questionable"
  | "transaction"
  | "other";

export type TeamStatusDirectoryEntry = {
  id: number;
  abbreviation: string;
  name: string;
  shortName: string;
  location: string | null;
};

export type RosterStatusEntry = {
  playerId: number;
  fullName: string;
  lastName: string;
  teamId: number | null;
};

export type ParsedGameDayTweetsNewsItem = {
  classification: GameDayTweetsNewsClassification;
  playerId: number | null;
  playerName: string;
  teamId: number | null;
  teamAbbreviation: string | null;
  sourceHandle: string | null;
  sourceUrl: string;
  tweetUrl: string | null;
  postedLabel: string | null;
  text: string;
};

export type PlayerStatusHistoryRow = {
  capture_key: string;
  snapshot_date: string;
  observed_at: string;
  player_id: number | null;
  player_name: string;
  team_id: number | null;
  team_abbreviation: string | null;
  status_state: PlayerStatusState;
  raw_status: string | null;
  status_detail: string | null;
  source_name: string;
  source_url: string | null;
  source_rank: number;
  status_expires_at: string | null;
  metadata: Record<string, unknown>;
  updated_at: string;
};

export type InjuryAttributeInference = {
  severityTier: InjurySeverityTier;
  bodyRegion: InjuryBodyRegion;
  expectedReturnWindow: InjuryExpectedReturnWindow;
  returnLimitations: InjuryReturnLimitation[];
  confidence: InjuryAttributeConfidence;
  evidencePhrases: string[];
  inferredFrom: string[];
};

export type CurrentPlayerStatusRow = {
  snapshot_date: string;
  observed_at: string;
  player_id: number | null;
  player_name: string;
  team_id: number | null;
  team_abbreviation: string | null;
  status_state: PlayerStatusState;
  raw_status: string | null;
  status_detail: string | null;
  source_name: string;
  source_url: string | null;
  source_rank: number;
  status_expires_at: string | null;
  updated_at: string;
};

export type HomepagePlayerStatusRow = {
  date: string;
  team: string | null;
  player: {
    id: number | null;
    displayName: string;
  };
  status: string;
  description: string | null;
  statusState: PlayerStatusState;
};

type SelectCurrentPlayerStatusArgs = {
  rows: Array<CurrentPlayerStatusRow | Record<string, unknown>>;
  now?: string | number | Date;
};

type BellMediaInjuryTeam = {
  competitor?: {
    shortName?: string | null;
    name?: string | null;
  } | null;
  playerInjuries?: Array<{
    date?: string | null;
    status?: string | null;
    description?: string | null;
    player?: {
      displayName?: string | null;
    } | null;
  }> | null;
};

function normalizeKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDisplayText(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function addEvidence(
  target: string[],
  normalizedText: string,
  pattern: RegExp,
  evidence: string
): boolean {
  if (!pattern.test(normalizedText)) return false;
  target.push(evidence);
  return true;
}

export function inferInjuryAttributes(args: {
  rawStatus?: string | null;
  statusDetail?: string | null;
  text?: string | null;
  classification?: GameDayTweetsNewsClassification | null;
}): InjuryAttributeInference {
  const sourceText = [args.rawStatus, args.statusDetail, args.text]
    .filter((value): value is string => Boolean(value))
    .join(" ");
  const normalized = normalizeKey(sourceText);
  const positiveReturn = !/\b(could|might|may|if|possible|expected)\b/i.test(sourceText) && !/\b(?:not|never|won't|will not|cannot|can't)\b[^.;\n]{0,35}\b(?:return|play|available|cleared|back in)\b/i.test(sourceText);
  const evidencePhrases: string[] = [];
  const inferredFrom: string[] = [];

  const hasBodyRegion =
    addEvidence(evidencePhrases, normalized, /\bupper[- ]body\b/, "upper body") ||
    addEvidence(evidencePhrases, normalized, /\blower[- ]body\b/, "lower body") ||
    addEvidence(evidencePhrases, normalized, /\b(head|concussion|concussion protocol)\b/, "head/concussion") ||
    addEvidence(evidencePhrases, normalized, /\b(illness|sick|flu|virus)\b/, "illness") ||
    addEvidence(evidencePhrases, normalized, /\bundisclosed\b/, "undisclosed");

  const bodyRegion: InjuryBodyRegion = /\bupper[- ]body\b/.test(normalized)
    ? "upper_body"
    : /\blower[- ]body\b/.test(normalized)
      ? "lower_body"
      : /\b(head|concussion|concussion protocol)\b/.test(normalized)
        ? "head"
        : /\b(illness|sick|flu|virus)\b/.test(normalized)
          ? "illness"
          : /\bundisclosed\b/.test(normalized)
            ? "undisclosed"
            : "unknown";

  const returnLimitations = new Set<InjuryReturnLimitation>();
  if (addEvidence(evidencePhrases, normalized, /\b(game[- ]time decision|gtd)\b/, "game-time decision")) {
    returnLimitations.add("game_time_decision");
  }
  if (addEvidence(evidencePhrases, normalized, /\blimited (practice|participant)|skated in a limited\b/, "limited practice")) {
    returnLimitations.add("limited_practice");
  }
  if (addEvidence(evidencePhrases, normalized, /\b(did not practice|not practicing|non[- ]participant)\b/, "non-participant practice")) {
    returnLimitations.add("non_participant_practice");
  }
  if (addEvidence(evidencePhrases, normalized, /\bno[- ]contact\b/, "no-contact")) {
    returnLimitations.add("no_contact");
  }
  if (addEvidence(evidencePhrases, normalized, /\bmaintenance\b/, "maintenance")) {
    returnLimitations.add("maintenance");
  }
  if (addEvidence(evidencePhrases, normalized, /\b(will not travel|won't travel|did not travel|not travel)\b/, "will not travel")) {
    returnLimitations.add("will_not_travel");
  }
  if (addEvidence(evidencePhrases, normalized, /\b(ruled out|confirmed out|will not play|won't play|out tonight|out for)\b/, "ruled out")) {
    returnLimitations.add("ruled_out");
  }
  if (positiveReturn && addEvidence(evidencePhrases, normalized, /\b(will play|returns? to the lineup|back in the lineup|available|good to go)\b/, "returning to lineup")) {
    returnLimitations.add("returning_to_lineup");
  }
  if (addEvidence(evidencePhrases, normalized, /\b(returned to practice|practiced|full participant)\b/, "practice participant")) {
    returnLimitations.add("practice_participant");
  }

  const expectedReturnWindow: InjuryExpectedReturnWindow =
    /\b(out for the season|season-ending|season ending)\b/.test(normalized)
      ? "season"
      : /\b(indefinite|no timetable|ltir|long[- ]term injured reserve)\b/.test(normalized)
        ? "indefinite"
        : /\b(month[- ]to[- ]month|multiple weeks|several weeks|long[- ]term|surgery)\b/.test(normalized)
          ? "multi_week"
          : /\b(week[- ]to[- ]week|weeks?)\b/.test(normalized)
            ? "week_to_week"
            : /\b(day[- ]to[- ]day|questionable|game[- ]time decision|gtd)\b/.test(normalized)
              ? "day_to_day"
              : positiveReturn && /\b(will play|returns? to the lineup|back in the lineup|available|good to go)\b/.test(normalized)
                ? "same_day"
                : "unknown";

  if (expectedReturnWindow !== "unknown") {
    inferredFrom.push(`expected_return_window:${expectedReturnWindow}`);
  }
  if (hasBodyRegion) {
    inferredFrom.push(`body_region:${bodyRegion}`);
  }
  if (returnLimitations.size > 0) {
    inferredFrom.push("return_limitation_phrase");
  }

  const severe =
    expectedReturnWindow === "season" ||
    expectedReturnWindow === "indefinite" ||
    expectedReturnWindow === "multi_week" ||
    /\b(surgery|torn|tear|fracture|broken|ltir)\b/.test(normalized);
  const moderate = expectedReturnWindow === "week_to_week";
  const minor =
    expectedReturnWindow === "same_day" ||
    expectedReturnWindow === "day_to_day" ||
    returnLimitations.has("maintenance") ||
    returnLimitations.has("game_time_decision");
  const severityTier: InjurySeverityTier = severe
    ? "severe"
    : moderate
      ? "moderate"
      : minor
        ? "minor"
        : "unknown";

  const confidence: InjuryAttributeConfidence =
    severityTier !== "unknown" && (bodyRegion !== "unknown" || returnLimitations.size > 0)
      ? "high"
      : severityTier !== "unknown" || bodyRegion !== "unknown" || returnLimitations.size > 0
        ? "medium"
        : args.classification === "injury" || args.classification === "questionable"
          ? "low"
          : "low";

  return {
    severityTier,
    bodyRegion,
    expectedReturnWindow,
    returnLimitations: Array.from(returnLimitations).sort(),
    confidence,
    evidencePhrases: Array.from(new Set(evidencePhrases)),
    inferredFrom,
  };
}

function addDaysIso(value: string, days: number): string {
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
}

export function buildTeamStatusDirectory(): TeamStatusDirectoryEntry[] {
  return Object.entries(teamsInfo).map(([abbreviation, entry]) => ({
    id: entry.id,
    abbreviation: entry.abbrev ?? abbreviation,
    name: entry.name,
    shortName: entry.shortName,
    location: entry.location ?? null
  }));
}

function resolveTeamDirectoryEntry(
  value: string | null | undefined,
  directory: TeamStatusDirectoryEntry[]
): TeamStatusDirectoryEntry | null {
  const normalizedValue = normalizeKey(value ?? "");
  if (!normalizedValue) return null;

  return (
    directory.find((team) => {
      const candidates = [
        team.abbreviation,
        team.name,
        team.shortName,
        team.location,
        `${team.location ?? ""} ${team.shortName ?? ""}`.trim()
      ]
        .filter((item): item is string => Boolean(item))
        .map((item) => normalizeKey(item));

      return candidates.includes(normalizedValue);
    }) ?? null
  );
}

function resolveRosterEntry(
  playerName: string,
  rosterEntries: RosterStatusEntry[]
): RosterStatusEntry | null {
  const normalizedName = normalizeKey(playerName);
  const byFullName =
    rosterEntries.find((entry) => normalizeKey(entry.fullName) === normalizedName) ?? null;
  if (byFullName) return byFullName;

  const lastName = normalizedName.split(" ").pop() ?? normalizedName;
  const lastNameMatches = rosterEntries.filter(
    (entry) => normalizeKey(entry.lastName) === lastName
  );
  return lastNameMatches.length === 1 ? lastNameMatches[0] : null;
}

function resolveRosterEntryFromLeagueTweet(
  tweetText: string,
  rosterEntries: RosterStatusEntry[]
): RosterStatusEntry | null {
  const normalizedTweet = normalizeKey(tweetText);
  const fullNameMatches = rosterEntries
    .map((entry) => ({
      entry,
      index: normalizedTweet.indexOf(normalizeKey(entry.fullName))
    }))
    .filter((candidate) => candidate.index >= 0)
    .sort((left, right) => left.index - right.index);

  if (fullNameMatches.length > 0) {
    return fullNameMatches[0]?.entry ?? null;
  }

  const lastNameMatches = rosterEntries
    .map((entry) => ({
      entry,
      index: normalizedTweet.indexOf(normalizeKey(entry.lastName))
    }))
    .filter((candidate) => candidate.index >= 0)
    .sort((left, right) => left.index - right.index);

  const firstIndex = lastNameMatches[0]?.index;
  if (typeof firstIndex !== "number") {
    return null;
  }

  const firstWave = lastNameMatches.filter((candidate) => candidate.index === firstIndex);
  return firstWave.length === 1 ? firstWave[0]?.entry ?? null : null;
}

function classifyGameDayTweetsNewsItem(
  value: string
): GameDayTweetsNewsClassification {
  const normalized = normalizeKey(value);
  if (/\b(?:not|never|won't|will not|cannot|can't)\b[^.;\n]{0,35}\b(?:return|play|available|cleared|back in)\b/i.test(value)) return "injury";
  if (/\b(could|might|may|if|possible|expected)\b[^.;\n]{0,65}\b(return|play|available)\b/i.test(value)) return "questionable";

  if (
    /\b(will play|will be in|returns tonight|returns? to the lineup|back in the lineup|available tonight|good to go|set to return|confirmed in)\b/i.test(
      normalized
    )
  ) {
    return "returning";
  }

  if (
    /\b(out|still out|injur|surgery|underwent|tear|torn|ltir|ir|won't play|will not play|ruled out|confirmed out|missed .* with)\b/i.test(
      normalized
    )
  ) {
    return "injury";
  }

  if (
    /\b(game[- ]time decision|gtd|questionable|day[- ]to[- ]day|close|not sure|limited practice|non[- ]participant|no[- ]contact)\b/i.test(
      normalized
    )
  ) {
    return "questionable";
  }

  if (
    /\b(recalled|reassigned|assigned|loaned|claimed|waived|trade|traded|signed|retire|retirement|called up)\b/i.test(
      normalized
    )
  ) {
    return "transaction";
  }

  return "other";
}

function buildStatusCaptureKey(args: {
  snapshotDate: string;
  teamId: number | null;
  playerId: number | null;
  playerName: string;
  statusState: PlayerStatusState;
  sourceName: string;
}): string {
  return [
    args.snapshotDate,
    args.teamId ?? "team-null",
    args.playerId ?? normalizeKey(args.playerName),
    args.statusState,
    args.sourceName
  ].join(":");
}

export async function fetchBellMediaInjuries(): Promise<BellMediaInjuryTeam[]> {
  const response = await fetch(BELL_MEDIA_INJURIES_URL, {
    headers: {
      Accept: "application/json",
      "User-Agent": "fhfhockey/1.0 (+https://fhfhockey.com)"
    },
    cache: "no-store"
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(`Bell Media injuries request failed (${response.status}).`);
  }
  if (!Array.isArray(payload)) {
    throw new Error("Bell Media injuries response was not an array.");
  }

  return payload as BellMediaInjuryTeam[];
}

export function parseGameDayTweetsNewsPage(args: {
  html: string;
  sourceUrl: string;
  rosterEntries: RosterStatusEntry[];
  directory: TeamStatusDirectoryEntry[];
}): ParsedGameDayTweetsNewsItem[] {
  const root = cheerio.load(args.html);

  return root("blockquote.tweet")
    .map((_, element) => {
      const tweetRoot = root(element);
      const text = normalizeDisplayText(tweetRoot.text());
      if (!text) return null;

      const rosterMatch = resolveRosterEntryFromLeagueTweet(text, args.rosterEntries);
      const team = rosterMatch
        ? args.directory.find((entry) => entry.id === rosterMatch.teamId) ?? null
        : null;

      return {
        classification: classifyGameDayTweetsNewsItem(text),
        playerId: rosterMatch?.playerId ?? null,
        playerName: rosterMatch?.fullName ?? "",
        teamId: team?.id ?? rosterMatch?.teamId ?? null,
        teamAbbreviation: team?.abbreviation ?? null,
        sourceHandle: tweetRoot.find("a.handle").attr("href") ?? null,
        sourceUrl: args.sourceUrl,
        tweetUrl:
          tweetRoot.find('a[href*="twitter.com/GameDayNewsNHL/status/"]').attr("href") ??
          tweetRoot.find('a[href*="twitter.com/GameDayStatsNHL/status/"]').attr("href") ??
          null,
        postedLabel:
          tweetRoot
            .find('a[href*="twitter.com/GameDayNewsNHL/status/"], a[href*="twitter.com/GameDayStatsNHL/status/"]')
            .last()
            .text()
            .trim() || null,
        text
      } satisfies ParsedGameDayTweetsNewsItem;
    })
    .get()
    .filter((item): item is ParsedGameDayTweetsNewsItem => Boolean(item && item.playerId != null));
}

export function normalizeBellMediaInjuryRows(args: {
  rawTeams: BellMediaInjuryTeam[];
  snapshotDate: string;
  observedAt?: string;
  directory: TeamStatusDirectoryEntry[];
  rosterByTeam: Map<number, RosterStatusEntry[]>;
}): PlayerStatusHistoryRow[] {
  const observedAt = args.observedAt ?? new Date().toISOString();

  return args.rawTeams.flatMap((teamEntry) => {
    const team = resolveTeamDirectoryEntry(
      teamEntry.competitor?.shortName ?? teamEntry.competitor?.name ?? null,
      args.directory
    );

    return (teamEntry.playerInjuries ?? []).flatMap((injury) => {
      const playerName = injury.player?.displayName?.trim() ?? "";
      if (!playerName) return [];

      const rosterMatch = team ? resolveRosterEntry(playerName, args.rosterByTeam.get(team.id) ?? []) : null;
      return [
        {
          capture_key: buildStatusCaptureKey({
            snapshotDate: args.snapshotDate,
            teamId: team?.id ?? rosterMatch?.teamId ?? null,
            playerId: rosterMatch?.playerId ?? null,
            playerName,
            statusState: "injured",
            sourceName: "bell-tsn"
          }),
          snapshot_date: args.snapshotDate,
          observed_at: observedAt,
          player_id: rosterMatch?.playerId ?? null,
          player_name: playerName,
          team_id: team?.id ?? rosterMatch?.teamId ?? null,
          team_abbreviation: team?.abbreviation ?? null,
          status_state: "injured" as const,
          raw_status: injury.status?.trim() ?? null,
          status_detail: injury.description?.trim() ?? null,
          source_name: "bell-tsn",
          source_url: BELL_MEDIA_INJURIES_URL,
          source_rank: 1,
          status_expires_at: null,
          metadata: {
            sourceTeamLabel: teamEntry.competitor?.shortName ?? teamEntry.competitor?.name ?? null,
            injuryAttributes: inferInjuryAttributes({
              rawStatus: injury.status,
              statusDetail: injury.description,
              classification: "injury"
            })
          },
          updated_at: observedAt
        }
      ];
    });
  });
}

export function normalizeGameDayTweetsNewsStatusRows(args: {
  items: ParsedGameDayTweetsNewsItem[];
  snapshotDate: string;
  observedAt?: string;
}): PlayerStatusHistoryRow[] {
  const observedAt = args.observedAt ?? new Date().toISOString();

  return args.items.flatMap((item) => {
    const statusState: PlayerStatusState | null =
      item.classification === "injury"
        ? "injured"
        : item.classification === "questionable"
          ? "injured"
        : item.classification === "returning"
          ? "returning"
          : null;

    if (!statusState || item.playerId == null) {
      return [];
    }

    return [
      {
        capture_key: buildStatusCaptureKey({
          snapshotDate: args.snapshotDate,
          teamId: item.teamId,
          playerId: item.playerId,
          playerName: item.playerName,
          statusState,
          sourceName: "gamedaytweets-news"
        }),
        snapshot_date: args.snapshotDate,
        observed_at: observedAt,
        player_id: item.playerId,
        player_name: item.playerName,
        team_id: item.teamId,
        team_abbreviation: item.teamAbbreviation,
        status_state: statusState,
        raw_status:
          item.classification === "questionable"
            ? "Questionable"
            : statusState === "injured"
              ? "Out"
              : "Returning",
        status_detail: item.text,
        source_name: "gamedaytweets-news",
        source_url: item.tweetUrl ?? item.sourceUrl,
        source_rank: 2,
        status_expires_at:
          statusState === "returning"
            ? addDaysIso(observedAt, 3)
            : item.classification === "questionable"
              ? addDaysIso(observedAt, 2)
              : null,
        metadata: {
          classification: item.classification,
          postedLabel: item.postedLabel,
          sourceHandle: item.sourceHandle,
          injuryAttributes: inferInjuryAttributes({
            rawStatus: item.classification === "questionable" ? "Questionable" : null,
            text: item.text,
            classification: item.classification
          })
        },
        updated_at: observedAt
      }
    ];
  });
}

export function detectReturningStatusRows(args: {
  snapshotDate: string;
  observedAt?: string;
  latestStatuses: Array<{
    player_id: number | null;
    player_name: string;
    team_id: number | null;
    team_abbreviation: string | null;
    status_state: PlayerStatusState;
    raw_status: string | null;
  }>;
  currentInjuredRows: PlayerStatusHistoryRow[];
  confirmedReturningPlayerIds?: number[];
}): PlayerStatusHistoryRow[] {
  const observedAt = args.observedAt ?? new Date().toISOString();
  const currentKeys = new Set(
    args.currentInjuredRows.map((row) =>
      `${row.team_id ?? "team-null"}:${row.player_id ?? normalizeKey(row.player_name)}`
    )
  );

  return args.latestStatuses.flatMap((row) => {
    if (row.status_state !== "injured") return [];
    // Feed omissions, offseason resets and fetch gaps are not return confirmations.
    if (row.player_id == null || !args.confirmedReturningPlayerIds?.includes(row.player_id)) return [];

    const key = `${row.team_id ?? "team-null"}:${row.player_id ?? normalizeKey(row.player_name)}`;
    if (currentKeys.has(key)) return [];

    return [
      {
        capture_key: buildStatusCaptureKey({
          snapshotDate: args.snapshotDate,
          teamId: row.team_id,
          playerId: row.player_id,
          playerName: row.player_name,
          statusState: "returning",
          sourceName: "bell-tsn"
        }),
        snapshot_date: args.snapshotDate,
        observed_at: observedAt,
        player_id: row.player_id,
        player_name: row.player_name,
        team_id: row.team_id,
        team_abbreviation: row.team_abbreviation,
        status_state: "returning",
        raw_status: "Returning",
        status_detail: "Return confirmed by player-specific evidence.",
        source_name: "bell-tsn",
        source_url: BELL_MEDIA_INJURIES_URL,
        source_rank: 1,
        status_expires_at: addDaysIso(observedAt, RETURNING_STATUS_TTL_DAYS),
        metadata: {
          previousRawStatus: row.raw_status
        },
        updated_at: observedAt
      }
    ];
  });
}

export function mapPlayerStatusRowsToHomepageRows(
  rows: Array<{
    snapshot_date: string;
    player_id: number | null;
    player_name: string;
    team_abbreviation: string | null;
    status_state: PlayerStatusState;
    raw_status: string | null;
    status_detail: string | null;
  }>
): HomepagePlayerStatusRow[] {
  return rows.map((row) => ({
    date: row.snapshot_date,
    team: row.team_abbreviation,
    player: {
      id: row.player_id,
      displayName: row.player_name
    },
    status:
      sanitizePublicNewsText(
        row.status_state === "returning"
          ? "Returning"
          : row.raw_status ?? "Out",
      ) || "Out",
    description:
      sanitizePublicNewsText(
        row.status_state === "returning"
          ? row.status_detail ?? "No longer listed on the injury report."
          : row.status_detail,
      ) || null,
    statusState: row.status_state
  }));
}

function homeStatusKey(row: CurrentPlayerStatusRow): string | null {
  const name = row.player_name?.trim().toLowerCase();
  const day = Date.parse(row.snapshot_date);
  if (!name || !Number.isSafeInteger(row.player_id) || (row.player_id ?? 0) <= 0) return null;
  if (!Number.isSafeInteger(row.team_id) || (row.team_id ?? 0) <= 0) return null;
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== row.snapshot_date) return null;
  return [row.player_id, row.team_id, name].join(":");
}

function olderHomeInjuries(current: CurrentPlayerStatusRow[], history: CurrentPlayerStatusRow[], now: number) {
  const injuries = new Map<string, CurrentPlayerStatusRow>();
  for (const row of current) {
    if (row.status_state !== "injured") continue;
    const key = homeStatusKey(row);
    if (key) injuries.set(key, row);
  }

  const closed = new Set<CurrentPlayerStatusRow>();
  for (const row of history) {
    if (row.status_state !== "returning" || !row.status_expires_at) continue;
    const expiry = Date.parse(row.status_expires_at);
    const observed = Date.parse(row.observed_at);
    if (!Number.isFinite(expiry) || expiry > now || !Number.isFinite(observed) || expiry <= observed) continue;
    const key = homeStatusKey(row);
    const injury = key && injuries.get(key);
    if (!injury || row.snapshot_date < injury.snapshot_date || Date.parse(row.snapshot_date) > expiry) continue;
    if (row.team_abbreviation && injury.team_abbreviation && row.team_abbreviation !== injury.team_abbreviation) {
      continue;
    }

    // A requested snapshot date can differ from when the job actually saw the report.
    const injuryObserved = Date.parse(injury.observed_at);
    if (!Number.isFinite(injuryObserved) || observed <= injuryObserved) continue;
    if (row.snapshot_date === injury.snapshot_date && !(row.source_rank <= injury.source_rank)) continue;
    // Snapshot order and source priority can hide a more recent injury from Home.
    const stillInjured = history.some(report => {
      if (report.status_state !== "injured" || Date.parse(report.observed_at) < observed) return false;
      if (report.status_expires_at && Date.parse(report.status_expires_at) <= now) return false;
      return homeStatusKey(report) === key;
    });
    if (!stillInjured) closed.add(injury);
  }
  return closed;
}

export async function fetchCurrentHomepagePlayerStatuses(args: {
  supabase: any;
}): Promise<HomepagePlayerStatusRow[] | null> {
  const history = await fetchPlayerStatusHistory(args);
  const now = Date.now();
  const current = selectCurrentPlayerStatusRows({ rows: history, now });
  // Only a feed that was already empty can fall back to Bell. A closed list stays empty.
  if (current.length === 0) return null;

  const older = olderHomeInjuries(current, history, now);
  if (!older.size) return mapPlayerStatusRowsToHomepageRows(current);
  const ids = [...new Set(Array.from(older, row => row.player_id))];
  const positions = new Map<number, string | null>();
  try {
    const { data, error } = await args.supabase.from("players").select("id,position").in("id", ids);
    if (error) return mapPlayerStatusRowsToHomepageRows(current);
    for (const { id, position } of data ?? []) {
      positions.set(id, positions.has(id) ? null : position);
    }
  } catch {
    // An unavailable position must never clear an injury.
    return mapPlayerStatusRowsToHomepageRows(current);
  }

  const skaterPositions = new Set(["C", "L", "R", "LW", "RW", "D"]);
  return mapPlayerStatusRowsToHomepageRows(current.filter(row =>
    !older.has(row) || row.player_id == null || !skaterPositions.has(positions.get(row.player_id) ?? "")
  ));
}

export function selectCurrentPlayerStatusRows(
  args: SelectCurrentPlayerStatusArgs
): CurrentPlayerStatusRow[] {
  const now =
    args.now instanceof Date
      ? args.now.getTime()
      : typeof args.now === "string"
        ? Date.parse(args.now)
        : typeof args.now === "number"
          ? args.now
          : Date.now();
  const currentRows = new Map<string, CurrentPlayerStatusRow>();

  const rows = [...(args.rows as any[])].sort((left, right) => {
    const leftSnapshot = String(left.snapshot_date ?? "");
    const rightSnapshot = String(right.snapshot_date ?? "");
    if (leftSnapshot !== rightSnapshot) {
      return rightSnapshot.localeCompare(leftSnapshot);
    }

    const leftRank = Number(left.source_rank ?? 999);
    const rightRank = Number(right.source_rank ?? 999);
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }

    const leftObserved = Date.parse(String(left.observed_at ?? ""));
    const rightObserved = Date.parse(String(right.observed_at ?? ""));
    if (Number.isFinite(leftObserved) || Number.isFinite(rightObserved)) {
      return (Number.isFinite(rightObserved) ? rightObserved : 0) - (Number.isFinite(leftObserved) ? leftObserved : 0);
    }

    const leftUpdated = Date.parse(String(left.updated_at ?? ""));
    const rightUpdated = Date.parse(String(right.updated_at ?? ""));
    return (Number.isFinite(rightUpdated) ? rightUpdated : 0) - (Number.isFinite(leftUpdated) ? leftUpdated : 0);
  });

  for (const rawRow of rows) {
    const expiresAt = rawRow.status_expires_at ? Date.parse(String(rawRow.status_expires_at)) : null;
    if (expiresAt != null && Number.isFinite(expiresAt) && expiresAt <= now) {
      continue;
    }

    const playerId = rawRow.player_id == null ? null : Number(rawRow.player_id);
    const teamId = rawRow.team_id == null ? null : Number(rawRow.team_id);
    const key = [
      playerId ?? -1,
      String(rawRow.player_name ?? "").trim().toLowerCase(),
      teamId ?? -1
    ].join(":");

    if (currentRows.has(key)) continue;

    currentRows.set(key, {
      snapshot_date: String(rawRow.snapshot_date ?? ""),
      observed_at: String(rawRow.observed_at ?? ""),
      player_id: playerId,
      player_name: String(rawRow.player_name ?? ""),
      team_id: teamId,
      team_abbreviation: rawRow.team_abbreviation ? String(rawRow.team_abbreviation) : null,
      status_state: rawRow.status_state as PlayerStatusState,
      raw_status: rawRow.raw_status ? String(rawRow.raw_status) : null,
      status_detail: rawRow.status_detail ? String(rawRow.status_detail) : null,
      source_name: String(rawRow.source_name ?? ""),
      source_url: rawRow.source_url ? String(rawRow.source_url) : null,
      source_rank: Number(rawRow.source_rank ?? 999),
      status_expires_at: rawRow.status_expires_at ? String(rawRow.status_expires_at) : null,
      updated_at: String(rawRow.updated_at ?? "")
    });
  }

  return Array.from(currentRows.values()).sort((a, b) => {
    if (a.snapshot_date !== b.snapshot_date) {
      return b.snapshot_date.localeCompare(a.snapshot_date);
    }
    return a.player_name.localeCompare(b.player_name);
  });
}

export async function fetchCurrentPlayerStatusRows(args: {
  supabase: any;
}): Promise<CurrentPlayerStatusRow[]> {
  return selectCurrentPlayerStatusRows({ rows: await fetchPlayerStatusHistory(args) });
}

async function fetchPlayerStatusHistory(args: { supabase: any }): Promise<CurrentPlayerStatusRow[]> {
  const { data, error } = await args.supabase
    .from("player_status_history" as any)
    .select(
      [
        "snapshot_date",
        "observed_at",
        "player_id",
        "player_name",
        "team_id",
        "team_abbreviation",
        "status_state",
        "raw_status",
        "status_detail",
        "source_name",
        "source_url",
        "source_rank",
        "status_expires_at",
        "updated_at"
      ].join(", ")
    )
    .order("snapshot_date", { ascending: false })
    .order("source_rank", { ascending: true })
    .order("observed_at", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(2000);

  if (error) throw error;
  return data ?? [];
}

export function toInjurySourceProvenanceRows(
  rows: PlayerStatusHistoryRow[],
  gameIdByTeamId: Map<number, number>
): Array<{
  snapshot_date: string;
  source_type: string;
  entity_type: string;
  entity_id: number;
  game_id: number;
  source_name: string;
  source_url: string | null;
  source_rank: number;
  is_official: boolean;
  status: string;
  observed_at: string;
  freshness_expires_at: string | null;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  updated_at: string;
}> {
  return rows
    .filter((row) => row.player_id != null && row.team_id != null)
    .map((row) => ({
      snapshot_date: row.snapshot_date,
      source_type: "injury",
      entity_type: "player",
      entity_id: Number(row.player_id),
      game_id: Number(gameIdByTeamId.get(Number(row.team_id))),
      source_name: row.source_name,
      source_url: row.source_url,
      source_rank: row.source_rank,
      is_official: false,
      status: "observed",
      observed_at: row.observed_at,
      freshness_expires_at: row.status_expires_at,
      payload: {
        statusState: row.status_state,
        rawStatus: row.raw_status,
        statusDetail: row.status_detail
      },
      metadata: row.metadata,
      updated_at: row.updated_at
    }))
    .filter((row) => Number.isFinite(row.game_id));
}

export function toGameDayTweetsNewsProvenanceRows(
  items: ParsedGameDayTweetsNewsItem[],
  snapshotDate: string,
  observedAt: string,
  gameIdByTeamId: Map<number, number>
): Array<{
  snapshot_date: string;
  source_type: string;
  entity_type: string;
  entity_id: number;
  game_id: number;
  source_name: string;
  source_url: string | null;
  source_rank: number;
  is_official: boolean;
  status: string;
  observed_at: string;
  freshness_expires_at: string | null;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  updated_at: string;
}> {
  return items
    .filter((item) => item.playerId != null && item.teamId != null)
    .map((item) => ({
      snapshot_date: snapshotDate,
      source_type: "news",
      entity_type: "player",
      entity_id: Number(item.playerId),
      game_id: Number(gameIdByTeamId.get(Number(item.teamId))),
      source_name: "gamedaytweets-news",
      source_url: item.tweetUrl ?? item.sourceUrl,
      source_rank: 2,
      is_official: false,
      status: "observed",
      observed_at: observedAt,
      freshness_expires_at: null,
      payload: {
        classification: item.classification,
        text: item.text,
        postedLabel: item.postedLabel
      },
      metadata: {
        sourceHandle: item.sourceHandle,
        teamAbbreviation: item.teamAbbreviation
      },
      updated_at: observedAt
    }))
    .filter((row) => Number.isFinite(row.game_id));
}
