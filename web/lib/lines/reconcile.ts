import { createHash } from "node:crypto";
import { compareInterpretationVersions } from "lib/sources/interpretationVersion";
import { trustworthyState } from "./gameState";
import type { EventMembership } from "./identity";
import { instant, LINE_SELECTOR_VERSION, sameScheduleIdentity, SINGLE_GAME_DAY, unitKey, type EntryRevision, type LineClaim, type LineConflict, type LineGame, type PPDecision, type PPDerivation, type PPEndReason, type PPPracticeNote, type SelectedLineUnit } from "./types";

export function evidenceKey(value: unknown): string { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
const claimTime = (claim: LineClaim) => instant(claim.time.effectiveAt) ?? instant(claim.time.originalPublishedAt);
const signature = (claim: LineClaim) => claim.unit?.players.map((player) => player.playerId).sort((a, b) => a - b).join(",") ?? "";
const availableAt = (claim: LineClaim, now: string) => instant(now) != null
  && (instant(claim.time.ingestedAt) ?? Infinity) <= instant(now)!
  && (instant(claim.time.interpretedAt) ?? Infinity) <= instant(now)!
  && (instant(claim.time.originalPublishedAt) ?? Infinity) <= instant(now)!;

export function eligibleClaim(claim: LineClaim): boolean {
  return claim.accepted && claim.explicit && !claim.reviewReasons.length && claim.identityStatus === "resolved_at_event"
    && claim.binding.status === "bound" && claim.gameId != null && claimTime(claim) != null
    && instant(claim.time.ingestedAt) != null && instant(claim.time.interpretedAt) != null;
}

export function mayReplace(claim: LineClaim, target: LineClaim): boolean {
  return eligibleClaim(claim) && claim.teamId === target.teamId && claim.gameId === target.gameId
    && (claimTime(claim) ?? -Infinity) >= (claimTime(target) ?? Infinity)
    && (claim.relationAuthority === "reviewed" || claim.relationAuthority === "original_author" && !!claim.author && claim.author === target.author);
}

const statusId = (value: string | null | undefined) => value?.match(/\/status\/(\d+)/)?.[1] ?? value ?? null;
/**
 * One identity per original post. IFTTT keys a repost on the relay wrapper id, FxTwitter on the
 * original id (keeping the wrapper id): any claim naming a relay id that another claim resolved
 * collapses onto that original, so a relay never counts as independent confirmation.
 */
export function captureIdentity(claims: LineClaim[]): (claim: LineClaim) => string {
  const originalsByRelay = new Map<string, string>();
  for (const claim of claims) {
    const relay = claim.provenance?.relayTweetId, original = statusId(claim.provenance?.originalTweetId ?? claim.originalIdentity);
    if (relay && original && relay !== original) originalsByRelay.set(relay, original);
  }
  return (claim) => {
    const relay = claim.provenance?.relayTweetId ?? null, original = statusId(claim.provenance?.originalTweetId ?? claim.originalIdentity);
    return (relay ? originalsByRelay.get(relay) : undefined) ?? (original ? originalsByRelay.get(original) : undefined) ?? original ?? relay ?? claim.captureId;
  };
}

/**
 * An earlier reading of the same post may have skipped an unread row and numbered every later line one too low. Once a reading that
 * names its unread rows puts the same players at another number, that earlier reading's rows from there on are wrong and go.
 * Rows the two readings agree on stay, so a later reading that lost a row never empties a fuller one.
 */
function withoutShiftedRows(claims: LineClaim[]): LineClaim[] {
  const row = (claim: LineClaim) => claim.unit && ["es_forward", "es_defense"].includes(claim.unit.situation) ? `${claim.unit.situation}:${claim.unit.group}:${signature(claim)}` : null;
  const numbered = claims.filter((claim) => claim.unreadUnits && row(claim)).sort((a, b) => (instant(a.time.interpretedAt) ?? 0) - (instant(b.time.interpretedAt) ?? 0));
  if (!numbered.length) return claims;
  const places = new Map(numbered.map((claim) => [row(claim), claim.unit!.number]));
  const reading = (claim: LineClaim) => `${claim.time.interpretedAt}:${claim.unit?.situation}:${claim.unit?.group}`;
  const shiftedFrom = new Map<string, number>();
  for (const claim of claims) {
    const place = places.get(row(claim)), number = claim.unit?.number;
    if (!claim.unreadUnits && place != null && number != null && place !== number) shiftedFrom.set(reading(claim), Math.min(number, shiftedFrom.get(reading(claim)) ?? Infinity));
  }
  const unread = numbered.at(-1)!.unreadUnits!;
  return claims.filter((claim) => {
    const from = claim.unreadUnits || !row(claim) ? undefined : shiftedFrom.get(reading(claim));
    return from == null || (claim.unit!.number ?? Infinity) < from && !unread.some(({ situation, number }) => situation === claim.unit!.situation && number === claim.unit!.number);
  });
}

// The processor parses the full primary text for one team before splitting it into claims.
// A newer parser of those exact bytes replaces the old extraction, even when a slot disappeared.
// A different text (including a partial relay) or a targeted correction has its own scope.
export function currentSourceReadings(claims: LineClaim[], identity: (claim: LineClaim) => string): LineClaim[] {
  // A later replay of the same unranked substitution must preserve its trainer ruling,
  // including an explicit practice ruling that removes an earlier automatic game binding.
  const bulletinKey = (claim: LineClaim, carrier?: string | null) => claim.lineupChange && claim.relationship && (claim.decisionEvidence?.bulletinReviewedAt
    || claim.decisionEvidence?.decisionId.endsWith(":current_bulletin_swap"))
    ? JSON.stringify([claim.teamId, identity(claim), claim.relationship.evidence.text, carrier ?? null]) : null;
  const reviewed = new Map<string, number>();
  for (const claim of claims) {
    const at = instant(claim.decisionEvidence?.bulletinReviewedAt);
    const key = at != null && claim.accepted ? bulletinKey(claim, claim.decisionEvidence?.bulletinDeliveryReview ? claim.provenance?.relayTweetId : null) : null;
    if (key && at != null) reviewed.set(key, Math.max(at, reviewed.get(key) ?? -Infinity));
  }
  const readings = new Map<string, LineClaim[]>();
  const retained: LineClaim[] = [];
  for (const claim of claims) {
    if (reviewed.size) {
      const original = bulletinKey(claim);
      if (original) {
        const delivery = bulletinKey(claim, claim.provenance?.relayTweetId);
        const reviewedAt = reviewed.get(original) ?? (delivery ? reviewed.get(delivery) : undefined);
        if (reviewedAt != null && instant(claim.decisionEvidence?.bulletinReviewedAt) !== reviewedAt) continue;
      }
    }
    if (!claim.text || claim.kind === "entry_correction" || claim.kind === "retraction" || claim.supersedes.length || claim.retracts.length) {
      retained.push(claim);
      continue;
    }
    const key = JSON.stringify([claim.teamId, identity(claim), claim.text]);
    const group = readings.get(key);
    if (group) group.push(claim);
    else readings.set(key, [claim]);
  }
  for (const group of readings.values()) {
    // The suffix after ':' is the snapshot selector version, independent of the tweet parser.
    const current: LineClaim[] = [];
    const versions = [...new Set(group.filter(claim => claim.accepted).map(claim => claim.version.split(":")[0]!))];
    for (const claim of group) {
      const version = claim.version.split(":")[0]!;
      if (!versions.some(other => other !== version && compareInterpretationVersions(other, version) > 0)) current.push(claim);
    }
    retained.push(...withoutShiftedRows(current));
  }
  return retained;
}

/** A corroboration-bound PP claim (PPCF P1: penalty clue or period time) and an unbound reading it upgrades: same team, slot and five; the target is unbound. */
export function isBindingUpgrade(claim: LineClaim, target: LineClaim): boolean {
  return claim.kind === "pp" && target.kind === "pp" && claim.binding.status === "bound" && claim.gameId != null
    && claim.binding.evidence.some((item) => item.startsWith("nhl_penalty:") || item === "binding_basis:period_time") && target.gameId == null && target.binding.status !== "bound"
    && claim.teamId === target.teamId && !!claim.unit && !!target.unit && unitKey(claim.unit) === unitKey(target.unit) && signature(claim) === signature(target);
}

/** Keep all versions in history. Count one active contribution per original and slot. */
export function activeLineClaims(claims: LineClaim[]): LineClaim[] {
  const versions = new Map<string, LineClaim>();
  const identity = captureIdentity(claims);
  for (const claim of currentSourceReadings(claims, identity).sort((a, b) => (instant(b.time.interpretedAt) ?? 0) - (instant(a.time.interpretedAt) ?? 0) || a.id.localeCompare(b.id))) {
    const slot = claim.unit ? unitKey(claim.unit) : claim.relationship ? evidenceKey(claim.relationship) : claim.kind;
    // A targeted change must pass mayReplace before it can displace even its own original.
    const key = JSON.stringify([claim.teamId, claim.gameId, identity(claim), slot, claim.supersedes, claim.retracts]);
    if (!versions.has(key)) versions.set(key, claim);
  }
  const current = [...versions.values()];
  const inactive = new Set<string>();
  // Resolve targets against all retained versions; a correction cannot acquire relay authority.
  for (const claim of current) for (const targetId of [...claim.supersedes, ...claim.retracts]) {
    const target = claims.find((candidate) => candidate.id === targetId);
    // A binding upgrade retires the unbound readings of the same original, never another source's claim.
    if (target && identity(target) === identity(claim) && isBindingUpgrade(claim, target)) {
      for (const candidate of current) if (candidate.id === targetId || !candidate.supersedes.length && identity(candidate) === identity(target) && isBindingUpgrade(claim, candidate)) inactive.add(candidate.id);
      continue;
    }
    if (target && mayReplace(claim, target)) {
      for (const candidate of current) {
        const sameUnit = !candidate.supersedes.length && !candidate.retracts.length && candidate.teamId === target.teamId
          && candidate.gameId === target.gameId && identity(candidate) === identity(target) && candidate.unit && target.unit && unitKey(candidate.unit) === unitKey(target.unit);
        if (candidate.id === targetId || sameUnit) inactive.add(candidate.id);
      }
    }
  }
  return current.filter((claim) => !inactive.has(claim.id) && claim.kind !== "retraction");
}

function validUnitClaim(claim: LineClaim): boolean {
  return eligibleClaim(claim) && !!claim.unit && claim.unit.players.length > 0
    && claim.unit.players.every((player) => Number.isSafeInteger(player.playerId) && player.playerId > 0)
    && new Set(claim.unit.players.map((player) => player.playerId)).size === claim.unit.players.length;
}

const workedOutGame = (claim: LineClaim) => claim.decisionEvidence?.sourceReferences.includes(SINGLE_GAME_DAY) === true;
/** Context ranking: warmup > game > practice > projected. Claims stored before `context` rank by specificity. */
export function contextRank(claim: LineClaim): number {
  const context = claim.context ?? (claim.specificity === "warmup" ? "warmup" : claim.specificity === "game" ? "game" : "practice");
  const rank = { warmup: 3, game: 2, practice: 1, projected: 0 }[context];
  // A game worked out from the schedule only fills a line that no post with its own game evidence covers.
  return workedOutGame(claim) ? rank - 10 : rank;
}
const specificity = contextRank;
function selectUnits(claims: LineClaim[], priority: (claim: LineClaim) => LineClaim = (claim) => claim): { units: SelectedLineUnit[]; conflicts: LineConflict[] } {
  const groups = new Map<string, LineClaim[]>();
  for (const claim of claims.filter(validUnitClaim)) {
    const key = unitKey(claim.unit!); groups.set(key, [...groups.get(key) ?? [], claim]);
  }
  const units: SelectedLineUnit[] = [], conflicts: LineConflict[] = [];
  for (const [key, candidates] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    candidates.sort((a, b) => specificity(priority(b)) - specificity(priority(a)) || priority(b).authority - priority(a).authority || (claimTime(b) ?? 0) - (claimTime(a) ?? 0) || a.id.localeCompare(b.id));
    const best = candidates[0]!;
    const peers = candidates.filter((claim) => specificity(priority(claim)) === specificity(priority(best)) && priority(claim).authority === priority(best).authority);
    if (new Set(peers.map(signature)).size > 1) { conflicts.push({ unitKey: key, claimIds: peers.map((claim) => claim.id).sort(), reason: "Contradictory applicable reports require review" }); continue; }
    const designation = best.certainty === "confirmed" && best.confirmationEvidence.length ? "confirmed" : best.certainty === "projected" ? "projected" : "reported";
    units.push({ unit: best.unit!, claims: peers.filter((claim) => signature(claim) === signature(best)), designation, originGameId: best.gameId });
  }
  // A worked-out line must not put a player on two lines beside another post's line.
  const evenStrength = units.filter(({ unit }) => unit.situation.startsWith("es_"));
  const doubled = evenStrength.filter((entry) => entry.claims.every(workedOutGame) && evenStrength.some((other) => other !== entry && other.unit.players.some((player) => entry.unit.players.some((own) => own.playerId === player.playerId))));
  for (const { unit, claims: own } of doubled) conflicts.push({ unitKey: unitKey(unit), claimIds: own.map((claim) => claim.id).sort(), reason: "Contradictory applicable reports require review" });
  return { units: units.filter((entry) => !doubled.includes(entry)), conflicts };
}

/**
 * Retrieved at or after the start, whenever it was published: we cannot show it is pregame (TJ #384).
 * The listed start stands in only while the real one is unknown, so a delayed game keeps its late posts once the NHL gives the time.
 */
export function retrievedLate(claim: LineClaim, game: LineGame): boolean {
  const start = instant(game.actualStart) ?? instant(game.scheduledStart);
  return start != null && (instant(claim.time.ingestedAt) ?? Infinity) >= start;
}

export function reconcileEntry(args: { game: LineGame; teamId: number; claims: LineClaim[]; previous: EntryRevision | null; now: string }): EntryRevision {
  const { game, teamId, previous, now } = args;
  const frozen = previous?.status === "frozen" || previous?.status === "corrected";
  const canFreeze = trustworthyState(game, now) && (game.phase === "live" || game.phase === "final" && instant(game.actualStart) != null);
  const cutoff = frozen ? previous!.cutoff : canFreeze ? game.actualStart ?? game.observedAt : null;
  const scoped = args.claims.filter((claim) => claim.gameId === game.id && claim.teamId === teamId && sameScheduleIdentity(claim.binding.scheduleIdentity, game.scheduleIdentity));
  const active = activeLineClaims(args.claims.filter((claim) => claim.teamId === teamId && availableAt(claim, cutoff ?? now)))
    .filter((claim) => claim.gameId === game.id && sameScheduleIdentity(claim.binding.scheduleIdentity, game.scheduleIdentity));
  // A post already in the stored lineup stays; the rule decides only what may newly enter.
  const stored = new Set(previous?.units.flatMap((unit) => unit.claims.map((claim) => claim.id)));
  const candidates = active.filter((claim) => (stored.has(claim.id) || !retrievedLate(claim, game)) && (claim.kind === "entry" || claim.kind === "pp" || claim.kind === "entry_correction" && claim.supersedes.some((id) => scoped.some((target) => target.id === id && mayReplace(claim, target)))) && claim.phase === "pregame"
    && (claim.time.effectiveUntil == null || (instant(claim.time.effectiveUntil) ?? -Infinity) > (instant(cutoff ?? now) ?? Infinity))
    && (cutoff == null || (claimTime(claim) ?? Infinity) <= instant(cutoff)! && (instant(claim.time.ingestedAt) ?? Infinity) <= instant(cutoff)! && (instant(claim.time.interpretedAt) ?? Infinity) <= instant(cutoff)!));
  let selected = selectUnits(candidates);
  let correctionClaimIds: string[] = [];
  let evidenceClaims = candidates;
  let reason = canFreeze ? `Entry frozen at ${game.actualStart ? "actual start" : "first observed live transition"}` : "Applicable pregame evidence";
  if (frozen) {
    // Older snapshots retain selected claims and conflict IDs. Only those known IDs may
    // be recovered; a normal late claim is never admitted into the frozen evidence set.
    const retainedIds = new Set([...previous!.units.flatMap((unit) => unit.claims.map((claim) => claim.id)),
      ...previous!.conflicts.flatMap((conflict) => conflict.claimIds), ...previous!.correctionClaimIds]);
    const retained = previous!.evidenceClaims ?? [...previous!.units.flatMap((unit) => unit.claims), ...scoped.filter((claim) => retainedIds.has(claim.id))];
    const known = new Map(retained.map((claim) => [claim.id, claim]));
    const pending = scoped.filter((claim) => !known.has(claim.id) && availableAt(claim, now) && (claimTime(claim) ?? Infinity) <= (instant(now) ?? -Infinity)
      && (claim.kind === "retraction" && eligibleClaim(claim) || claim.kind === "entry_correction" && validUnitClaim(claim) && claim.phase === "pregame"))
      .sort((a, b) => (instant(a.time.interpretedAt) ?? 0) - (instant(b.time.interpretedAt) ?? 0) || a.id.localeCompare(b.id));
    const changes: LineClaim[] = [];
    for (let pass = 0; pass < pending.length; pass++) {
      let added = false;
      for (const claim of pending) {
        if (known.has(claim.id)) continue;
        const ids = claim.kind === "retraction" ? claim.retracts : claim.supersedes;
        if (!ids.length || !ids.every((id) => {
          const target = known.get(id);
          return target && mayReplace(claim, target) && (claim.kind === "retraction" || target.unit && unitKey(target.unit) === unitKey(claim.unit!));
        })) continue;
        known.set(claim.id, claim); changes.push(claim); added = true;
      }
      if (!added) break;
    }
    if (!changes.length) return previous!;
    evidenceClaims = [...known.values()].sort((a, b) => a.id.localeCompare(b.id));
    // A correction replaces its targets' place in the frozen selection. Its own
    // ranking cannot silently resolve an opposing claim it did not supersede.
    const priority = (claim: LineClaim, seen = new Set<string>()): LineClaim => {
      if (claim.kind !== "entry_correction" || seen.has(claim.id)) return claim;
      const visited = new Set([...seen, claim.id]);
      const targets = claim.supersedes.flatMap((id) => known.has(id) ? [priority(known.get(id)!, visited)] : []);
      return targets.sort((a, b) => specificity(b) - specificity(a) || b.authority - a.authority || a.id.localeCompare(b.id))[0] ?? claim;
    };
    selected = selectUnits(activeLineClaims(evidenceClaims), priority);
    correctionClaimIds = [...previous!.correctionClaimIds, ...changes.map((claim) => claim.id)].sort();
    reason = changes.some((claim) => claim.kind === "retraction") ? "Entry evidence retracted" : "Entry lineup corrected";
  }
  const status = frozen ? "corrected" : canFreeze ? "frozen" : "expected";
  const fingerprint = evidenceKey([game.id, teamId, status, cutoff, selected, correctionClaimIds, LINE_SELECTOR_VERSION]);
  if (previous && evidenceKey([game.id, teamId, previous.status, previous.cutoff, { units: previous.units, conflicts: previous.conflicts }, previous.correctionClaimIds, previous.selectorVersion]) === fingerprint) return previous;
  return { id: evidenceKey([fingerprint, previous?.id ?? null]), gameId: game.id, teamId, revision: (previous?.revision ?? 0) + 1, previousId: previous?.id ?? null,
    status, ...selected, cutoff, frozenState: frozen ? previous!.frozenState : canFreeze ? game : null,
    selectorVersion: LINE_SELECTOR_VERSION, createdAt: now, reason, correctionClaimIds, evidenceClaims };
}

const ppUnit = (claim: LineClaim, number: number) => validUnitClaim(claim) && claim.unit!.situation === "pp" && claim.unit!.explicitNumber && claim.unit!.number === number
  && claim.unit!.complete && claim.unit!.players.length === 5 && claim.unit!.group == null;
const ppSwap = (claim: LineClaim, number: number) => eligibleClaim(claim) && !claim.unit && claim.ppSwap?.unitNumber === number
  && claim.ppSwap.playersIn.length > 0 && claim.ppSwap.playersIn.length === claim.ppSwap.playersOut.length
  && [...claim.ppSwap.playersIn, ...claim.ppSwap.playersOut].every((id) => Number.isSafeInteger(id) && id > 0);
export const PP_STALE_GAMES = 3;

/** Apply the newest swap to an accepted 5-player base. Nothing is invented: a swap that does not fit leaves the base. */
function deriveSwap(base: SelectedLineUnit, swaps: LineClaim[]): { selection: SelectedLineUnit; derivation: PPDerivation } | null {
  const baseTime = Math.max(...base.claims.map((claim) => claimTime(claim) ?? -Infinity));
  const swap = swaps.filter((claim) => (claimTime(claim) ?? -Infinity) >= baseTime)
    .sort((a, b) => (claimTime(b) ?? 0) - (claimTime(a) ?? 0) || a.id.localeCompare(b.id))[0];
  if (!swap) return null;
  const ids = base.unit.players.map((player) => player.playerId);
  const { playersIn, playersOut } = swap.ppSwap!;
  if (!playersOut.every((id) => ids.includes(id)) || playersIn.some((id) => ids.includes(id))) return null;
  const players = base.unit.players.map((player) => {
    const index = playersOut.indexOf(player.playerId);
    return index < 0 ? player : { playerId: playersIn[index]!, name: swap.ppSwap!.names?.[String(playersIn[index])] ?? `Player ${playersIn[index]}` };
  });
  return { selection: { unit: { ...base.unit, players, evidence: [...swap.relationship ? [swap.relationship.evidence] : []] }, claims: [...base.claims, swap], designation: "projected", originGameId: base.originGameId },
    derivation: { baseClaimIds: base.claims.map((claim) => claim.id).sort(), swapClaimIds: [swap.id], playersIn, playersOut } };
}

const effectiveContext = (claim: LineClaim) => claim.context ?? (claim.specificity === "warmup" ? "warmup" : claim.specificity === "game" ? "game" : "practice");
/**
 * PPCF P3: the newest practice report after a carried unit, when its units differ. Unbound practice evidence neither replaces
 * nor suppresses the carried unit; a report with any unresolved or incomplete unit is withheld rather than shown in part.
 */
function practiceNote(carried: SelectedLineUnit, number: number, readings: LineClaim[], game: LineGame, now: string, identity: (claim: LineClaim) => string): PPPracticeNote | null {
  const newest = Math.max(...carried.claims.map((claim) => claimTime(claim) ?? -Infinity));
  const practice = readings.filter((claim) => claim.kind === "pp" && claim.unit?.situation === "pp" && effectiveContext(claim) === "practice"
    && (claimTime(claim) ?? -Infinity) > newest && (claimTime(claim) ?? Infinity) <= (instant(now) ?? -Infinity) && !(eligibleClaim(claim) && claim.gameId === game.id));
  if (!practice.length) return null;
  const latest = [...practice].sort((a, b) => (claimTime(b) ?? 0) - (claimTime(a) ?? 0) || a.id.localeCompare(b.id))[0]!;
  const source = practice.filter((claim) => identity(claim) === identity(latest)).sort((a, b) => (a.unit!.number ?? 0) - (b.unit!.number ?? 0) || a.id.localeCompare(b.id));
  const complete = (claim: LineClaim) => claim.identityStatus === "resolved_at_event" && claim.unit!.explicitNumber && (claim.unit!.number === 1 || claim.unit!.number === 2)
    && claim.unit!.complete && claim.unit!.players.length === 5 && claim.unit!.players.every((player) => Number.isSafeInteger(player.playerId) && player.playerId > 0)
    && new Set(claim.unit!.players.map((player) => player.playerId)).size === 5;
  if (!source.every(complete) || new Set(source.map((claim) => claim.unit!.number)).size !== source.length) return null;
  const carriedFive = carried.unit.players.map((player) => player.playerId).sort((a, b) => a - b).join(",");
  // The note compares like with like: the practice unit with this decision's number against the carried five.
  const same = source.find((claim) => claim.unit!.number === number);
  if (!same || signature(same) === carriedFive) return null;
  return { claimIds: source.map((claim) => claim.id).sort(), sourceUrl: latest.sourceUrl, author: latest.originalAuthor ?? latest.author, postedAt: latest.time.originalPublishedAt,
    units: source.map((claim) => ({ number: claim.unit!.number as 1 | 2, players: claim.unit!.players.map((player) => ({ playerId: player.playerId, name: player.name })) })) };
}

export function reconcilePP(args: { game: LineGame; teamId: number; games: LineGame[]; claims: LineClaim[]; previous?: PPDecision[]; now: string; carryForward: boolean; memberships?: EventMembership[] }): PPDecision[] {
  const { game, teamId, now } = args;
  const games = new Map(args.games.map((candidate) => [candidate.id, candidate]));
  const dateOf = (claim: LineClaim) => games.get(claim.gameId!)!.date;
  const currentReadings = activeLineClaims(args.claims.filter((claim) => claim.teamId === teamId && availableAt(claim, now)
    && (claim.gameId === game.id && claim.phase === "pregame" && claim.kind !== "retraction" || (claimTime(claim) ?? Infinity) <= (instant(now) ?? -Infinity))));
  const active = currentReadings.filter((claim) => eligibleClaim(claim) && claim.kind === "pp" && !!games.get(claim.gameId!) && sameScheduleIdentity(games.get(claim.gameId!)!.scheduleIdentity, claim.binding.scheduleIdentity)
    && (claim.time.effectiveUntil == null || (instant(claim.time.effectiveUntil) ?? -Infinity) > instant(now)!)
    && (claim.gameId === game.id && claim.phase === "pregame" || (claimTime(claim) ?? Infinity) <= instant(now)!));
  // Scratches / ruled-out reports, from any eligible claim kind.
  const absences = currentReadings.filter((claim) => eligibleClaim(claim)
    && !!claim.unit && ["scratch", "injury"].includes(claim.unit.situation) && (claimTime(claim) ?? Infinity) <= (instant(now) ?? -Infinity));
  const at = instant(game.scheduledStart) ?? instant(`${game.date}T12:00:00Z`)!;
  const teamGames = args.games.filter((candidate) => [candidate.homeTeamId, candidate.awayTeamId].includes(teamId) && candidate.phase !== "postponed");
  const identityOf = captureIdentity(args.claims);
  return [1, 2].map((number) => {
    const current = active.filter((claim) => claim.gameId === game.id && ppUnit(claim, number) && ["pregame", "in_game"].includes(claim.phase));
    const swaps = active.filter((claim) => claim.gameId === game.id && ppSwap(claim, number));
    let selected = selectUnits(current);
    let selection: SelectedLineUnit | null = selected.units[0] ?? null;
    let conflict = selected.conflicts[0] ?? null;
    let endReason: PPEndReason | null = null, derivation: PPDerivation | null = null;
    let reason = conflict ? "Conflicting PP evidence" : current.length ? "Applicable game-specific PP evidence" : "No applicable PP evidence";
    if (!current.length && args.carryForward) {
      const carried = active.filter((claim) => ppUnit(claim, number) && claim.gameId !== game.id && claim.phase === "in_game" && dateOf(claim) < game.date)
        .sort((a, b) => dateOf(b).localeCompare(dateOf(a)) || (claimTime(b) ?? 0) - (claimTime(a) ?? 0));
      const origin = carried[0];
      if (origin) {
        selected = selectUnits(carried.filter((claim) => claim.gameId === origin.gameId));
        conflict = selected.conflicts[0] ?? null;
        const base = selected.units[0];
        if (conflict) reason = "Conflicting PP evidence";
        if (base) {
          const signatureOf = signature(base.claims[0]!);
          const newest = Math.max(...base.claims.map((claim) => claimTime(claim) ?? -Infinity));
          const later = active.filter((claim) => claim.gameId !== origin.gameId && claim.gameId !== game.id && dateOf(claim) > dateOf(origin) && dateOf(claim) < game.date
            && (ppUnit(claim, number) || ppSwap(claim, number)));
          const superseding = later.filter((claim) => !ppUnit(claim, number) || signature(claim) !== signatureOf);
          const anchor = [dateOf(origin), ...later.filter((claim) => !superseding.includes(claim)).map(dateOf)].sort().at(-1)!;
          const elapsed = teamGames.filter((candidate) => candidate.date > anchor && candidate.date < game.date).length;
          const absent = base.unit.players.flatMap((player) => {
            const reports = absences.filter((claim) => (claimTime(claim) ?? -Infinity) > newest && claim.unit!.players.some((candidate) => candidate.playerId === player.playerId));
            if (reports.length) return [{ playerId: player.playerId, evidence: reports.map((claim) => `claim:${claim.id}`) }];
            const rows = args.memberships?.filter((row) => row.playerId === player.playerId) ?? [];
            const onTeam = rows.some((row) => row.teamId === teamId && (instant(row.from) ?? Infinity) <= at && (!row.until || (instant(row.until) ?? -Infinity) > at));
            return rows.length && !onTeam ? [{ playerId: player.playerId, evidence: rows.map((row) => row.evidenceId) }] : [];
          });
          if (superseding.length) endReason = { kind: "superseded", claimIds: superseding.map((claim) => claim.id).sort(), detail: "A newer report for this unit replaced the carried unit" };
          else if (absent.length) endReason = { kind: "player_unavailable", playerIds: absent.map((item) => item.playerId), evidence: [...new Set(absent.flatMap((item) => item.evidence))], detail: "A carried player was ruled out, scratched or left the roster" };
          else if (elapsed >= PP_STALE_GAMES) endReason = { kind: "stale", gamesElapsed: elapsed, detail: `${elapsed} team games passed without reaffirmation` };
          if (endReason) { selection = null; reason = `Carried PP ended: ${endReason.detail}`; }
          else { selection = { ...base, designation: "carried" }; reason = "Carried forward from accepted in-game PP evidence"; }
        }
      }
    }
    if (swaps.length && !conflict) {
      const derived = selection ? deriveSwap(selection, swaps) : null;
      if (derived) { selection = derived.selection; derivation = derived.derivation; reason = "PP swap applied to the accepted base unit"; }
      else if (!selection) reason = "PP swap observed; no accepted base unit to apply it to";
    }
    const practiceDiffers = selection?.designation === "carried" ? practiceNote(selection, number, currentReadings, game, now, identityOf) : null;
    const previous = args.previous?.find((decision) => decision.unitNumber === number);
    // A note is part of the fingerprint only when present, so decisions stored before PPCF are not re-revised.
    const fingerprint = evidenceKey([game.id, teamId, number, selection, conflict, endReason, derivation, LINE_SELECTOR_VERSION, ...practiceDiffers ? [practiceDiffers] : []]);
    if (previous && evidenceKey([game.id, teamId, number, previous.selection, previous.conflict, previous.endReason ?? null, previous.derivation ?? null, previous.selectorVersion, ...previous.practiceDiffers ? [previous.practiceDiffers] : []]) === fingerprint) return previous;
    const id = evidenceKey([fingerprint, previous?.id ?? null]);
    return { id, revision: (previous?.revision ?? 0) + 1, gameId: game.id, teamId, unitNumber: number, selection, conflict, replacesId: previous?.id ?? null,
      reason, decidedAt: now, selectorVersion: LINE_SELECTOR_VERSION, endReason, derivation, practiceDiffers };
  });
}
