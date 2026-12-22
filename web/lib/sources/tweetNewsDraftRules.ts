import type { TweetInterpretation } from "./tweetInterpretation";

/**
 * Names what an unplaced post is about, for the person who reviews its draft (TJ #369). Only
 * buildTweetNewsAmbiguousCandidate calls this, and its card is always a draft: a rule here cannot publish.
 * Each rule answers only when the whole reading is clear. Otherwise the draft stays OTHER / AMBIGUOUS.
 */
export type TweetNewsDraftSuggestion = {
  ruleId: "listed-lineup" | "single-starter" | "dfo-player-heading" | "roster-account-move";
  category: string;
  subcategory: string;
  players: Array<{ playerId: number | null; playerName: string }>;
};

type DraftRuleInput = {
  text: string;
  teamId: number | null;
  filterStatus: string | null;
  classification: string | null;
  sourceHandle: string | null;
  interpretation: Partial<TweetInterpretation> | undefined;
  players: Array<{ id: number; fullName: string; team_id: number | null; position: string | null }>;
};

const RELAY = /^\s*RT @\w{1,15}:\s*/u;
/** Wording that makes a start a guess or a denial. */
const UNSURE_START = /\b(?:could|may|might|if|whether|would|hope(?:s|ful)?|possib\w*|not|won['’]t|isn['’]t|unlikely|backup|emergency)\b|\?/iu;

function listedLineup(input: DraftRuleInput): TweetNewsDraftSuggestion | null {
  if (input.interpretation?.lineContext?.phase === "in_game") return null;
  const units = (input.interpretation?.units ?? []).filter((unit) => unit.complete);
  const forwards = units.filter((unit) => unit.situation === "es_forward" && unit.players.length === 3);
  const pairs = units.filter((unit) => unit.situation === "es_defense" && unit.players.length === 2);
  // Three trios alone can be shifts someone saw during a game. A lineup also lists its pairs.
  if (forwards.length < 3 || pairs.length < 2) return null;
  const listed = [...forwards, ...pairs].flatMap((unit) => unit.players);
  const ids = new Set(listed.map((player) => player.playerId));
  if (ids.size !== listed.length) return null;
  const known = new Map(input.players.map((player) => [player.id, player]));
  if (listed.some((player) => known.has(player.playerId) && known.get(player.playerId)!.team_id !== input.teamId)) return null;
  return {
    ruleId: "listed-lineup", category: "LINE COMBINATION",
    subcategory: input.classification === "practice_lines" ? "PRACTICE LINES" : "FORWARD LINES",
    players: listed.map((player) => ({ playerId: player.playerId, playerName: player.name })),
  };
}

/** A goalie change during a game is not a start. */
const IN_GAME = /\b(?:first|second|third|1st|2nd|3rd) period\b|\bintermission\b|\bovertime\b/iu;

/** Only for a post about that goalie alone; one that names other players carries more news than a start. */
function singleStarter(input: DraftRuleInput): TweetNewsDraftSuggestion | null {
  const goalies = (input.interpretation?.events ?? []).filter((event) => event.kind === "goalie");
  const ids = new Set(goalies.map((event) => event.playerId));
  const event = goalies[0];
  if (ids.size !== 1 || !event || IN_GAME.test(input.text) || input.players.length !== 1 || goalies.some((goalie) => goalie.goalieRole !== "starter" || goalie.reviewReason ||
    (goalie.state !== "confirmed" && goalie.state !== "projected") || UNSURE_START.test(goalie.evidence.text))) return null;
  const player = input.players.find((candidate) => candidate.id === event.playerId);
  if (!player || player.position !== "G" || player.team_id !== input.teamId) return null;
  // Always "expected": the reviewer decides whether the report is a confirmation.
  return { ruleId: "single-starter", category: "GOALIE START", subcategory: "EXPECTED STARTER",
    players: [{ playerId: player.id, playerName: player.fullName }] };
}

const DFO_HEADINGS: Record<string, [string, string]> = {
  "injury": ["INJURY", "INJURY UPDATE"],
  "line change": ["LINE CHANGE", "PROJECTED ROLE"],
};

/** DFOFantasy's own bulletin: "Full Name: Injury: ..." or "Full Name: Line Change: ...". */
function dfoHeading(input: DraftRuleInput): TweetNewsDraftSuggestion | null {
  if (input.sourceHandle?.replace(/^@/, "").toLowerCase() !== "dfofantasy") return null;
  const match = /^([\p{Lu}][^:\n]{2,40}): (Injury|Line Change): \S/u.exec(input.text);
  if (!match) return null;
  const named = input.players.filter((player) => player.fullName === match[1] && player.team_id === input.teamId);
  if (named.length !== 1) return null;
  const [category, subcategory] = DFO_HEADINGS[match[2]!.toLowerCase()]!;
  return { ruleId: "dfo-player-heading", category, subcategory, players: [{ playerId: named[0]!.id, playerName: named[0]!.fullName }] };
}

/** NHL_Rosters' own post: "Philadelphia has assigned Full Name to Lehigh Valley." The player is often not on the NHL roster. */
function rosterAccountMove(input: DraftRuleInput): TweetNewsDraftSuggestion | null {
  if (input.sourceHandle?.replace(/^@/, "").toLowerCase() !== "nhl_rosters" || RELAY.test(input.text)) return null;
  const match = /^[\p{Lu}][\p{L}. ]{2,24} has (?:assigned|recalled) ([\p{Lu}][\p{L}.'’-]+(?: [\p{Lu}][\p{L}.'’-]+){1,2}) (?:to|from) [^\n]{3,60}\.(?:\s*#\w+)?\s*$/u.exec(input.text.trim());
  if (!match) return null;
  const named = input.players.filter((player) => player.fullName === match[1]);
  return { ruleId: "roster-account-move", category: "TRANSACTION", subcategory: "ROSTER MOVE",
    players: [{ playerId: named.length === 1 ? named[0]!.id : null, playerName: match[1]! }] };
}

export function suggestTweetNewsDraft(input: DraftRuleInput): TweetNewsDraftSuggestion | null {
  if (input.teamId == null || input.filterStatus !== "accepted") return null;
  return listedLineup(input) ?? dfoHeading(input) ?? rosterAccountMove(input) ?? singleStarter(input);
}
