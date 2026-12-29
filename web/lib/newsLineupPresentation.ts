import { normalizeNewsCategory } from "lib/newsFeed";

export type NewsLineupRow = {
  kind: "forward" | "defense" | "goalie" | "pp" | "pk" | "scratch" | "injury";
  label: string;
  players: Array<string | null>;
  group: string | null;
  partial: boolean;
  /** Per-slot source notes, e.g. "D listed at F" for a rostered defenseman the post lists in a forward row. */
  notes?: Array<string | null>;
};

export type NewsLineupPresentation = {
  rows: NewsLineupRow[];
  context: string;
  notice: string | null;
  startingGoalie: string | null;
};

/**
 * The public News lineup: the source report's interpreter units, bound to the card's team and (for game posts) the
 * snapshot's NHL game. Tiles render only from units that pass `validatedNewsLineupRows`; raw tweet text never does.
 */
export type NewsLineupSnapshot = {
  version: 1;
  binding: { teamId: number; gameId: number | null; sourceTweetId: string | null;
    /** Indexes of complete units whose every slot is the credited text at its stated offsets, none of it under review. */
    sourceVerifiedUnits?: number[] };
  interpretation: Record<string, unknown>;
};

const ROLES: Record<string, { kind: NewsLineupRow["kind"]; label: string }> = {
  es_forward: { kind: "forward", label: "F" },
  es_defense: { kind: "defense", label: "D" },
  goalie: { kind: "goalie", label: "G" },
  pp: { kind: "pp", label: "PP" },
  pk: { kind: "pk", label: "PK" },
  scratch: { kind: "scratch", label: "Scratch" },
  injury: { kind: "injury", label: "Injured" },
};

const PARTIAL_NOTICE = "Partial snapshot · Some players or roles could not be verified. See the source report.";
const UNAVAILABLE_NOTICE = "Structured lineup unavailable for this report. See the source report.";

function name(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Build the stored snapshot from a source report's retained interpretation; null when it cannot be bound. */
export function buildNewsLineupSnapshot(args: {
  interpretation: unknown; teamId: number | null; gameId: number | null; sourceTweetId: string | null;
}): NewsLineupSnapshot | null {
  const interpretation = record(args.interpretation);
  if (!interpretation || !Number.isSafeInteger(args.teamId) || !Array.isArray(interpretation.units)) return null;
  const picked = Object.fromEntries(["version", "context", "certainty", "lineContext", "rosterRevision", "units", "unresolved", "events"]
    .filter((key) => key in interpretation).map((key) => [key, interpretation[key]]));
  return { version: 1, binding: { teamId: args.teamId!, gameId: Number.isSafeInteger(args.gameId) ? args.gameId : null,
    sourceTweetId: args.sourceTweetId }, interpretation: picked };
}

/** Roster position by player id on the bound team, from the roster the interpreter resolved against. */
function rosterPositions(rosterRevision: unknown, teamId: number): Map<number, string> {
  const positions = new Map<number, string>();
  if (typeof rosterRevision !== "string") return positions;
  for (const entry of rosterRevision.split("|")) {
    const [playerId, , , team, position] = entry.split(":");
    if (Number(team) === teamId && Number.isSafeInteger(Number(playerId))) positions.set(Number(playerId), (position ?? "").toUpperCase());
  }
  return positions;
}

const FORWARD_POSITIONS = new Set(["C", "L", "R", "LW", "RW", "F"]);
const playerIdsOf = (unit: Record<string, unknown>) => (Array.isArray(unit.players) ? unit.players : []).map((player) => record(player)?.playerId);

/**
 * A forward row the interpreter held back only because a rostered defenseman is listed in it. The post reports where
 * he was listed, not where he played: accepted for News as reported, never as a roster or forecast change. The row
 * must be one resolved team D with two team forwards, the D listed in no defense pair, and the row's only flag the
 * position rejection naming exactly these players.
 */
function defenseListedAtForward(unit: Record<string, unknown>, units: Record<string, unknown>[], unresolved: Record<string, unknown>[],
  positions: Map<number, string>): Record<string, unknown> | null {
  const ids = playerIdsOf(unit);
  if (unit.situation !== "es_forward" || unit.complete !== false || ids.length !== 3 || new Set(ids).size !== 3
    || !ids.every((id) => Number.isSafeInteger(id) && positions.has(id as number))) return null;
  const roles = ids.map((id) => positions.get(id as number)!);
  // Exactly one D among rostered forwards; two would more likely be a mis-merged pair than a deployment.
  if (roles.filter((role) => role === "D").length !== 1 || !roles.every((role) => role === "D" || FORWARD_POSITIONS.has(role))) return null;
  const defensePlayers = new Set(units.filter((other) => other.situation === "es_defense").flatMap(playerIdsOf));
  if (ids.some((id, index) => roles[index] === "D" && defensePlayers.has(id))) return null;
  const flags = unresolved.filter((issue) => issue.situation === "es_forward" && (issue.number == null || issue.number === unit.number));
  const flag = flags[0];
  const candidates = Array.isArray(flag?.candidates) ? flag!.candidates : [];
  return flags.length === 1 && flag!.reason === "invalid_extraction" && candidates.length === 3
    && ids.every((id) => candidates.includes(id)) ? flag! : null;
}

/**
 * An extra pair printed after the lines ("Othmann-Tsyplakov"): a row without a number whose players the interpreter all
 * identified. It says nothing against the numbered lines above it. Before or between them the same row may be a line that
 * lost a name, and then the lines after it are counted one too low, unless the post prints their numbers itself. A player
 * of it who also stands in a line, or isn't on the club, leaves the reading in doubt.
 */
function listedExtras(issue: Record<string, unknown>, units: Record<string, unknown>[], positions: Map<number, string>): boolean {
  if (issue.situation !== "es_forward" && issue.situation !== "es_defense" || issue.number != null || issue.reason !== "invalid_extraction") return false;
  const ids = Array.isArray(issue.candidates) ? issue.candidates : [], lines = units.filter((unit) => unit.situation === issue.situation);
  const above = (unit: Record<string, unknown>) => {
    const start = Array.isArray(unit.evidence) ? record(unit.evidence[0])?.start : undefined;
    return unit.explicitNumber === true || typeof start === "number" && typeof issue.start === "number" && start < issue.start;
  };
  const lined = new Set(lines.flatMap(playerIdsOf));
  return ids.length > 0 && ids.every((id) => positions.has(id) && !lined.has(id)) && lines.every(above);
}

/**
 * Validate a stored snapshot against the card. Units pass only when the binding names the card's team, a game post is
 * bound to an NHL game, and every player is a resolved member of that team's roster in a complete, unflagged unit.
 *
 * A report that states no session has no game and no phase, and none is inferred from its clock. When the caller names
 * the card's credited post and the snapshot is bound to that same post, its complete even-strength rows are shown as
 * reported with the session unspecified. Nothing else in such a report is shown, and nothing here reaches Lines.
 */
export function validatedNewsLineupRows(snapshot: unknown, teamId: number | null, creditedTweetId?: string | null): {
  rows: NewsLineupRow[]; partial: boolean; startingGoalie: string | null; context: string; reported: boolean; unspecified?: boolean;
} | null {
  const lineup = record(snapshot);
  const binding = record(lineup?.binding);
  const interpretation = record(lineup?.interpretation);
  if (lineup?.version !== 1 || !binding || !interpretation || !Number.isSafeInteger(teamId) || binding.teamId !== teamId) return null;
  const lineContext = record(interpretation.lineContext)?.context;
  // Lines reads the session from lineContext, which knows more words for practice ("practiced", "optional skate"). Follow
  // it when the shorter list found none, or took "today" for a game the post isn't bound to.
  const kind = lineContext === "practice" && (interpretation.context === "unknown"
    || interpretation.context === "game" && !Number.isSafeInteger(binding.gameId)) ? "practice" : interpretation.context;
  // Game and warm-up posts need the snapshot's own NHL game; practice and camp posts have none.
  const unspecified = kind === "unknown" && lineContext == null && binding.gameId == null
    && typeof creditedTweetId === "string" && creditedTweetId.length > 0 && binding.sourceTweetId === creditedTweetId;
  if (kind === "game" ? !Number.isSafeInteger(binding.gameId) : kind !== "practice" && kind !== "camp" && !unspecified) return null;
  if (!Array.isArray(interpretation.units)) return null;
  const verifiedUnits = Array.isArray(binding.sourceVerifiedUnits) ? binding.sourceVerifiedUnits : [];
  const positions = rosterPositions(interpretation.rosterRevision, teamId!);
  const unresolved = Array.isArray(interpretation.unresolved) ? interpretation.unresolved.map(record).filter(Boolean) as Record<string, unknown>[] : [];
  const units = interpretation.units.map(record).filter(Boolean) as Record<string, unknown>[];
  const rows: NewsLineupRow[] = [];
  const accepted = new Set<Record<string, unknown>>();
  let rejected = false;
  for (const unit of units) {
    const role = typeof unit.situation === "string" ? ROLES[unit.situation] : null;
    const players = Array.isArray(unit.players) ? unit.players.map(record) : [];
    const resolved = role && players.length > 0 && players.every((player) => player && Number.isSafeInteger(player.playerId)
      && positions.has(player.playerId as number) && name(player.name));
    const listedAtForward = resolved ? defenseListedAtForward(unit, units, unresolved, positions) : null;
    const valid = resolved && (listedAtForward || (unit.complete === true
      && !unresolved.some((issue) => issue.situation === unit.situation && (issue.number == null ? !listedExtras(issue, units, positions) : issue.number === unit.number))));
    if (!valid) { rejected = true; continue; }
    // Only an ordinary forward line or defence pair that the snapshot's builder checked, slot by slot, against the
    // credited text. A unit carried in from another report has no such mark and is never shown here.
    if (unspecified && (listedAtForward || (role!.kind !== "forward" && role!.kind !== "defense")
      || !verifiedUnits.includes(interpretation.units.indexOf(unit)))) { rejected = true; continue; }
    if (listedAtForward) accepted.add(listedAtForward);
    const number = Number.isSafeInteger(unit.number) && Number(unit.number) > 0 ? unit.number : "";
    rows.push({ ...role!, label: `${role!.label}${number}`, players: players.map((player) => name(player!.name)), group: name(unit.group), partial: false,
      ...(listedAtForward ? { notes: players.map((player) => positions.get(player!.playerId as number) === "D" ? "D listed at F" : null) } : {}) });
  }
  if (unresolved.some((issue) => !accepted.has(issue))) rejected = true;
  // A starter label needs an explicit goalie claim ("in goal", "starts"); order or "A | B" is not one.
  const goalieNames = new Set(rows.filter((row) => row.kind === "goalie").flatMap((row) => row.players));
  const starterHeld = unresolved.some(issue => issue.situation === "goalie" && issue.number === 1 && issue.goalieStarterHold);
  const starter = (starterHeld || !Array.isArray(interpretation.events) ? [] : interpretation.events).map(record)
    .find((event) => event?.kind === "goalie" && event.state === "confirmed" && event.goalieRole === "starter"
      && positions.has(event.playerId as number) && goalieNames.has(name(event.playerName)));
  // With no qualified row, a session-unspecified report shows exactly what it showed before: nothing.
  if (unspecified && !rows.length) return null;
  if (unspecified) return { rows, partial: rejected, startingGoalie: null, context: "Reported · session unspecified", reported: false, unspecified: true };
  const context = kind === "practice" ? "Practice snapshot" : kind === "camp" ? "Camp snapshot"
    : lineContext === "warmup" ? "Warm-up snapshot" : "Game snapshot";
  return { rows, partial: rejected, startingGoalie: name(starter?.playerName), context,
    // Warm-up rushes are a report of intent, never a confirmed lineup, whatever words the post uses.
    reported: lineContext === "warmup" };
}

/**
 * Display only the article's retained, validated snapshot. Never look up today's roster and never split raw text.
 * `reviewDraft` is the internal review editor's own preview of the lineup it is editing; public cards never set it.
 */
export function readNewsLineupPresentation(args: {
  metadata: Record<string, unknown> | null | undefined;
  subcategory?: string | null;
  teamId?: number | null;
  reviewDraft?: boolean;
  reportedUnboundPP?: import("./newsFeed").NewsFeedItem["reported_unbound_pp"];
  reportedInGamePP?: import("./newsFeed").NewsFeedItem["reported_in_game_pp"];
  /** The card's credited post. Needed only for a report with no stated session. */
  sourceUrl?: string | null;
}): NewsLineupPresentation {
  const { metadata } = args;
  const subcategory = normalizeNewsCategory(args.subcategory);
  const fallbackContext = subcategory === "WARMUP LINES" ? "Warm-up snapshot" : subcategory.includes("PRACTICE") ? "Practice snapshot" : subcategory.includes("GAME") ? "Game snapshot" : "Lineup snapshot";
  if (args.reviewDraft) return readReviewDraft(metadata, fallbackContext);
  const validated = validatedNewsLineupRows(metadata?.newsLineup, args.teamId ?? null, args.sourceUrl?.match(/\/status(?:es)?\/(\d+)/)?.[1] ?? null);
  // Session-unspecified rows never displace a reported power play: that display is unchanged.
  const reported = args.reportedInGamePP ?? (!validated || validated.unspecified ? args.reportedUnboundPP : undefined);
  if (reported?.length) return {
    rows: reported.map(unit => ({ kind: "pp", label: `PP${unit.number}`, players: unit.players.map(player => player.name), group: null, partial: false })),
    context: args.reportedInGamePP ? "In-game power play · reported" : "Session unspecified · reported", startingGoalie: null, notice: null,
  };
  if (!validated) return { rows: [], context: fallbackContext, startingGoalie: null, notice: UNAVAILABLE_NOTICE };
  const context = validated.reported ? `${validated.context} · reported` : validated.context;
  return { rows: validated.rows, context, startingGoalie: validated.startingGoalie,
    notice: !validated.rows.length ? UNAVAILABLE_NOTICE : validated.partial ? PARTIAL_NOTICE : null };
}

/** The review editor's draft card: reviewer-entered names, shown only inside the internal review page. */
function readReviewDraft(metadata: Record<string, unknown> | null | undefined, context: string): NewsLineupPresentation {
  const card = record(metadata?.lineupCard);
  const rows: NewsLineupRow[] = [];
  for (const [key, kind, prefix] of [["forwards", "forward", "F"], ["defensePairs", "defense", "D"]] as const) {
    const grid = card?.[key];
    if (!Array.isArray(grid)) continue;
    grid.forEach((raw, index) => {
      if (!Array.isArray(raw)) return;
      const players = raw.map(name);
      if (!players.some(Boolean)) return;
      rows.push({ kind, label: `${prefix}${index + 1}`, players, group: null,
        partial: players.some((player) => !player) || players.length < (kind === "forward" ? 3 : 2) });
    });
  }
  if (Array.isArray(card?.goalies)) card.goalies.forEach((player, index) => {
    const suppliedName = name(player);
    if (suppliedName) rows.push({ kind: "goalie", label: `G${index + 1}`, players: [suppliedName], group: null, partial: false });
  });
  return { rows, context, startingGoalie: name(card?.startingGoalie),
    notice: rows.some((row) => row.partial) ? "Partial snapshot · Only supplied players are shown."
      : rows.length ? null : "Structured lineup unavailable for this report." };
}
