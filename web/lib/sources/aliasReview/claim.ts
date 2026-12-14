import { teamsInfo } from "lib/teamsInfo";
import { isNonPlayerNameUse } from "../playerNameInProse";
import { normalizeIdentityName, positionSlotRole, type PlayerIdentity, type PlayerSlotRole } from "../playerIdentity";

const previous = /\b(?:former(?:ly)?|previously|last (?:season|year|week|month|game)|years? ago|back in 20\d\d|in (?:19\d\d|20\d\d)(?:[–-]\d\d)?|yesterday)\b/iu;
const nonNhl = /\b(?:AHL|ECHL|OHL|WHL|QMJHL|NCAA|USHL|KHL|PWHL|IIHF|World Juniors)\b/iu;
const otherSide = /\b(?:vs\.?|versus|against|oppon(?:ent|ents|ents')|opposing|visitors?|visiting|collid(?:ed|es) with|hit by|traded|acquired|recalled|assigned|loaned)\b/iu;
const negatedLink = /\b(?:not (?:with|on|for|listed as|known as)|(?:wasn['’]t|isn['’]t) (?:with|on|for)|neither|nor)\b/iu;
const prediction = /\b(?:hop(?:e|es|ing)|expect\w*|appear\w*|might|may|should|could)\b/iu;
const compatiblePredicate = /\b(?:play(?:s|ing)?|skate(?:s|d)?|practice(?:s|d)?|dress(?:es|ed)?|return(?:s|ed)?|(?:is|are) (?:out|in|back|available|injured|healthy))\b/iu;
const playerToken = /^(?:[\p{Lu}][\p{L}\p{M}.'’\u2010-]*)(?:[ \t]+(?:[\p{Lu}][\p{L}\p{M}.'’\u2010-]*|van|de|der|den|la)){0,4}$/u;
const lineupLabel = /^(?:(?:projected|expected|practice|warmup|morning skate|even strength)\s+)*(?:lines?|lineups?|forwards?|defen[cs]e(?:men)?|defen[cs]ive pairs?|goalies?|rushes|combinations)(?:\s+(?:today|tonight|at practice|at warmups?))?\s*:?$/iu;
const specialTeams = /\b(?:PP[ \t]*[12]?|PK[ \t]*[12]?|power play|penalty kill|scratches|extras|injuries)\b/iu;
const stripDecorations = (text: string) => text.replace(/(?:https?:\/\/\S+|[@#][\p{L}\p{N}_]+)/giu, value => " ".repeat(value.length));
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clubs = Object.values(teamsInfo).map(team => ({
  id: team.id,
  words: [team.name, team.abbrev, team.shortName, team.location].filter((word): word is string => Boolean(word)),
}));
function clubLabels(text: string) {
  return [...new Set(clubs.filter(club => club.words.some(word => {
    // Abbreviations such as LA, MIN and COL are meaningful only as printed abbreviations.
    const flags = word === word.toUpperCase() && word.length <= 3 ? "u" : "iu";
    return new RegExp(`(?<![\\p{L}\\p{N}_])${escape(word)}(?![\\p{L}\\p{N}_])`, flags).test(text);
  })).map(club => club.id))];
}

function claimBounds(body: string, start: number, end: number) {
  const bounds = [0];
  for (const delimiter of body.matchAll(/[\r\n;!?]+|\./g)) {
    const at = delimiter.index;
    const before = body.slice(0, at);
    // Initials and decimals stay within their claim. Sentence-terminal periods do not require a space.
    if (delimiter[0] === "." && (/(?:^|[^\p{L}])\p{Lu}$/u.test(before)
      || (/\d$/u.test(before) && /^\d/u.test(body.slice(at + 1))))) continue;
    if (at >= start && at < end) continue;
    bounds.push(at + delimiter[0].length);
  }
  const first = bounds.filter(index => index <= start).at(-1) ?? 0;
  const last = bounds.find(index => index >= end) ?? body.length;
  return { start: first, end: last };
}

function printedLineup(body: string, start: number, end: number) {
  const rowStart = body.lastIndexOf("\n", start - 1) + 1;
  const nextLine = body.indexOf("\n", end);
  const rowEnd = nextLine < 0 ? body.length : nextLine;
  const row = stripDecorations(body.slice(rowStart, rowEnd));
  const prefix = /^(?:[ \t]*(?:(?:Line|Pair)[ \t]*[1-9]|[LFD][1-9])\s*:[ \t]*)/iu.exec(row);
  const rowBody = row.slice(prefix?.[0].length ?? 0);
  const cells: Array<{ start: number; end: number; name: string }> = [];
  let offset = rowStart + (prefix?.[0].length ?? 0);
  for (const lexeme of rowBody.split(/(\s*[-–—]\s*|\s*\/\s*)/u)) {
    const name = lexeme.trim();
    if (name && !/^[-–—/]$/u.test(name)) {
      const cellStart = offset + lexeme.indexOf(name);
      cells.push({ start: cellStart, end: cellStart + name.length, name });
    }
    offset += lexeme.length;
  }
  const chosen = cells.findIndex(cell => cell.start === start && cell.end === end);
  if (chosen < 0 || (cells.length !== 2 && cells.length !== 3) || !cells.every(cell => playerToken.test(cell.name))) return null;
  const headings: string[] = [];
  const priorRows = body.slice(0, rowStart).split("\n").slice(-12).reverse();
  for (const prior of priorRows) {
    const line = stripDecorations(prior).trim();
    if (!line) continue;
    if (previous.test(line) || nonNhl.test(line) || specialTeams.test(line) || otherSide.test(line)) {
      return { blocked: true as const };
    }
    const labels = clubLabels(line);
    const clean = clubs.filter(club => labels.includes(club.id)).flatMap(club => club.words)
      .sort((a, b) => b.length - a.length).reduce((text, name) => text.replace(new RegExp(`(?<![\\p{L}])${escape(name)}(?![\\p{L}])`, "giu"), ""), line)
      .replace(/['’]s\b|[:,]/gu, "").trim();
    if (lineupLabel.test(clean) || (labels.length && !clean)) {
      headings.unshift(line);
      if (labels.length) break;
    } else if (!/[-–—/]/u.test(line)) {
      break;
    }
  }
  const headingsText = headings.join(" ");
  // In prose, a dash can separate subjects; only a named section or explicitly numbered row makes a lineup role reliable.
  if (!headings.length && !prefix) return null;
  const role: PlayerSlotRole = cells.length === 3 ? "es_forward" : "es_defense";
  if ((/\b(?:forwards?|[LF][1-9]|Line[ \t]*[1-9])\b/iu.test(headingsText + " " + (prefix?.[0] ?? "")) && role !== "es_forward")
    || (/\b(?:defen[cs]e|pairs?|D[1-9])\b/iu.test(headingsText + " " + (prefix?.[0] ?? "")) && role !== "es_defense")) return { blocked: true as const };
  return { blocked: false as const, role, cells: cells.filter((_, index) => index !== chosen).map(cell => cell.name), teamIds: clubLabels(headingsText) };
}

export function aliasCanonicalBasis(rawName: string, player: PlayerIdentity): "full_name" | "initial" | "surname" | null {
  const key = normalizeIdentityName(rawName);
  if (key === normalizeIdentityName(player.fullName)) return "full_name";
  const initial = normalizeIdentityName(rawName.replace(/^(\s*\p{L})\.(?!\p{L}\.)(?=\p{L})/u, "$1 "));
  if (initial === normalizeIdentityName(`${player.fullName[0]} ${player.lastName}`)) return "initial";
  return key === normalizeIdentityName(player.lastName) ? "surname" : null;
}

export function aliasCompactInitial(rawName: string, player: PlayerIdentity) {
  return /^\p{Lu}\p{Lu}[\p{L}\p{M}'’]+$/u.test(rawName) && normalizeIdentityName(rawName) ===
    normalizeIdentityName(`${player.fullName[0]}${player.lastName}`);
}

export function definedAlias(body: string, spelling: string, name: string) {
  // An explicit full-name/printed-spelling relationship can establish a new spelling. A copied string or typo resemblance cannot.
  const pattern = new RegExp(`(?<![\\p{L}])${escape(name)}(?:[ \\t]*[(,][ \\t]*|[ \\t]+is[ \\t]+)(?:listed|printed|shown)[ \\t]+as[ \\t]+[‘“"']?${escape(spelling)}(?![\\p{L}])`, "giu");
  return [...body.matchAll(pattern)].some(match => {
    const bounds = claimBounds(body, match.index, match.index + match[0].length);
    const claim = body.slice(bounds.start, bounds.end);
    return !previous.test(claim) && !otherSide.test(claim) && !negatedLink.test(claim)
      && !/["“][^"”]*$/u.test(body.slice(bounds.start, match.index));
  });
}

type Claim = { reason: string; role: PlayerSlotRole | null; teamId: number | null; conditional: boolean; needsPeerEvidence?: boolean };

/** Team must be printed or independently established by compatible co-subjects of this claim. */
export function qualifyAliasClaim(args: { body: string; start: number; end: number; activePlayers: PlayerIdentity[] }): Claim {
  const { body, start, end, activePlayers } = args;
  const bounds = claimBounds(body, start, end);
  const clause = stripDecorations(body.slice(bounds.start, bounds.end));
  const prefix = clause.slice(0, start - bounds.start);
  const suffix = clause.slice(end - bounds.start);
  const literal = body.slice(start, end);
  const lineup = printedLineup(body, start, end);
  const printedPosition = /\b(forward|winger|center|centre|defen[cs]eman|goalie)\s+$/iu.exec(prefix)?.[1]?.toLowerCase();
  const proseRole: PlayerSlotRole | null = !printedPosition ? null : printedPosition === "goalie" ? "goalie"
    : printedPosition.startsWith("defen") ? "es_defense" : "es_forward";
  const role = lineup && !lineup.blocked ? lineup.role : proseRole ?? ( /^\s+(?:(?:will|should|may)\s+)?start(?:s|ing)?\s+in\s+(?:net|goal)\b/iu.test(suffix)
    ? "goalie" : null);
  const conditional = prediction.test(clause);
  const hold = (reason: string): Claim => ({ reason, role, teamId: null, conditional });
  if (nonNhl.test(clause) || lineup?.blocked) return hold("The target is in a non-NHL, historical or unsupported printed lineup block.");
  if (previous.test(clause)) return hold("The target claim refers to an earlier period. Its original membership still needs review.");
  if (otherSide.test(clause) || negatedLink.test(clause)) return hold("The target is in an opposing, mixed-side or negated club claim.");
  if (isNonPlayerNameUse(literal, suffix, prefix) || /["“][^"”]*$/u.test(prefix)) return hold("The selected letters do not establish the claim’s player subject.");

  const mentionedClubs = clubLabels(clause);
  const clubRelationship = clubs.filter(club => mentionedClubs.includes(club.id)).some(club => club.words.some(word => {
    const label = escape(word);
    return new RegExp(`(?:^\\s*${label}(?:[ \\t]+(?:update|notes?|report|lines?|skate|lineup|news|practice))?[ \\t]*:|\\b${label}['’]s\\b|\\b${label}[ \\t]+(?:forward|defen[cs]eman|goalie|winger|cent(?:er|re))\\b|\\b(?:for|with|on)[ \\t]+(?:the[ \\t]+)?${label}(?![\\p{L}]))`, "iu").test(clause);
  }));
  const labels = new Set([...(clubRelationship ? mentionedClubs : []), ...(lineup?.blocked === false ? lineup.teamIds : [])]);
  const teammates: string[] = lineup?.blocked === false ? lineup.cells : [];
  if (!lineup && (compatiblePredicate.test(suffix) || compatiblePredicate.test(clause.slice(0, start - bounds.start)))) {
    const coordinated = /([\p{Lu}][\p{L}\p{M}.'’\u2010-]*(?:[ \t]+[\p{Lu}][\p{L}\p{M}.'’\u2010-]*){0,3})[ \t]+(?:and|&)[ \t]*$/u.exec(prefix)?.[1]
      ?? /^[ \t]*(?:and|&)[ \t]+([\p{Lu}][\p{L}\p{M}.'’\u2010-]*(?:[ \t]+[\p{Lu}][\p{L}\p{M}.'’\u2010-]*){0,3})/u.exec(suffix)?.[1];
    if (coordinated) teammates.push(coordinated);
  }
  const peerTeams = new Set<number>();
  for (const peer of teammates) {
    const hits = activePlayers.filter(player => aliasCanonicalBasis(peer, player) && (role == null || positionSlotRole(player.position) === role));
    const owners = new Set(hits.map(player => player.playerId));
    const teamIds = new Set(hits.map(player => player.teamId));
    if (owners.size === 1 && teamIds.size === 1 && hits[0]?.teamId != null) peerTeams.add(hits[0].teamId);
  }
  const scoped = new Set([...labels, ...peerTeams]);
  if (scoped.size !== 1) return hold(scoped.size ? "The target’s club label and dated co-subjects name different teams. Resolve the conflicting sides."
    : "There is no independent NHL club or compatible dated teammate on this target claim. Check the original’s team evidence.");
  return { reason: "The target claim independently identifies one dated NHL club.", role, teamId: [...scoped][0]!, conditional,
    needsPeerEvidence: teammates.length > 0 };
}
