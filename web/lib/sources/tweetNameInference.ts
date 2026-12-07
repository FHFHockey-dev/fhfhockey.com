import { reportedWarmupMatchup } from "./reportedWarmupMatchup";
import { teamsInfo } from "lib/teamsInfo";
import type { RosterNameEntry, TeamDirectoryEntry } from "./lineupSourceIngestion";
import { breakIdentityTieByRole, normalizeIdentityName } from "./playerIdentity";
import { boundedDistance, canonicalAcronymMatches, resolveTweetRosterIdentity } from "./tweetNameLexicon";
import { interpretTweetUnits, printedPowerPlayListHeading, beginsSecondaryRosterBlock, disputedPowerPlayPersonnel, reportedPowerPlayPenalty, surnameReadsAsPhrase } from "./tweetInterpretation";
import { isNonPlayerNameUse } from "./playerNameInProse";
import { reportedAbsenceDuration } from "./tweetAbsenceDuration";

export type TweetRosterNameMatch = {
  rawName: string; start: number; end: number; teamId: number | null; candidatePlayerIds: number[];
  reason: "unique_initials" | "ambiguous_initials" | "ambiguous_name" | "beat_only" | "fuzzy_name" | "team_unresolved" | "conflicting_context" | "no_dated_match";
};
export type TweetRosterAutoMatch = TweetRosterNameMatch & { reason: "unique_initials"; playerId: number };
export type TweetRosterScopedName = { rawName: string; start: number; end: number; teamId: number; playerId: number };
export type TweetRosterNameInference = {
  establishedTeamId: number | null; teammateTeamId: number | null;
  autoMatches: TweetRosterAutoMatch[]; scopedNames: TweetRosterScopedName[]; review: TweetRosterNameMatch[];
};
export type TweetRosterNameInput = {
  text: string; teams: readonly TeamDirectoryEntry[]; rosterByTeam: ReadonlyMap<number, readonly RosterNameEntry[]>;
  /** Caller-established subject of this post, independently of the reporter and inferred names. */
  postTeamId?: number | null; beatTeamIds?: readonly number[];
};

type Member = { player: RosterNameEntry; teamId: number; surname: string };
type Mention = { rawName: string; start: number; end: number; exact: Member[] };
const reserved = new Set(("NHL AHL ECHL OHL WHL QMJHL NCAA KHL SHL USHL CHL IIHF NHLPA USA CAN SWE FIN CZE GER RUS SUI SVK DEN NOR LAT "
  + "PP PK PPG PPA SHG GWG ENG TOI ATOI AAV IR LTIR DTD GTD UFA RFA PTO ELC OT OTL SO SOG GAA SV FO FOW "
  + "ESPN TSN TNT MSG NBC CBC SN USD EST EDT PST PDT CST CDT MST MDT ET PT AM PM TBD TBA MVP HOF CBA GM AGM UBI LBI ACL MCL PCL SCF LHD RHD LHS RHS PDO NHLER NHLERS "
  + "LINES LINEUP TONIGHT TODAY MORNING UPDATE PROJECTED PRACTICE WARMUPS WARMUP SCRATCH SCRATCHES INJURED INJURY STARTING EXPECTED SKATING SKATED SKATES RETURNS RETURNED PLAYING PLAYED DRAWING REPLACES FORWARDS DEFENCE DEFENSE GOALIES OFFICIAL CAPTAIN COACH REPORT PREGAME OPTIONAL STARTER EXTRAS STATUS HEALTHY TRAINING THURSDAY FRIDAY MONDAY SATURDAY WEDNESDAY TUESDAY SUNDAY "
  + "THE WAS HAS HIS HER HIM FOR AND ARE BUT WHO OUT OFF ICE NET DAY ONE TWO NEW").toLowerCase().split(" "));
const word = /(?:\p{L}\.){2,4}\p{L}\.?|[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
const initialism = /^(?:\p{Lu}\p{M}*\.?){3,5}$/u;
const league = /\b(?:AHL|ECHL|OHL|WHL|QMJHL|NCAA|USHL|KHL|Ontario Reign|Colorado Eagles|ReignInsider)\b/i;
const transaction = /\b(?:trade[ds]?|trading|acquir\w*|recall(?:ed|s)?|assign(?:ed|s)?|loan(?:ed|s)?|opponents?|visitors?)\b/i;
const opponent = /\b(?:vs\b\.?|versus|against|fac(?:e[sd]?|ing)|(?:takes?|taking) on|(?:lost|loses?) to|hosts?|hosting|visiting|opposing)\s+|(?:^|\s)@\s+/i;
const teammate = /\b(?:lines?|lineups?|pair(?:s|ed|ing)?|linemates?|rushes|alongside|skating with|skates with|with|replaces?|centers?|centres?)\b/i;
const historical = /\b(?:former(?:ly)?|previously|last (?:season|year))\b/i;
// A sentence ends at a line break or at terminal punctuation before a capital or hashtag,
// never after an initial or a common abbreviation such as "vs." or "St.".
const sentenceEnd = /[.!?]+["'”’)\]]*(?=\s*#\p{L}|\s+["'“‘(@]?\p{Lu}|\s*$)/gu;
const abbreviated = /(?:^|[^\p{L}])(?:\p{Lu}|[Vv][Ss]?|St|Ste|Mt|Ft|Dr|Jr|Sr|Mr|Mrs|Ms)$/u;
const otherSide = /\b(?:opposing|opposition|collid(?:ed|es) with|fought|fights|fight with|hit by|checked by|injured by|elbowed|cross[- ]checked)\b/i;
function isNameRow(row: string): boolean {
  const cells = row.replace(printedPowerPlayListHeading, "").replace(/^(?:[LFD][1-9]|PP[12]|PK[12])\s*:\s*/i, "").split(/[-–—/+,\s]+/u);
  return cells.length >= 2 && cells.length <= 6
    && /[-–—/+,]/u.test(row)
    && cells.every(cell => /^(?:[\p{Lu}][\p{L}\p{M}.'’]*|and|van|de|der|den|la)$/u.test(cell));
}
const unique = <T>(values: T[]) => [...new Set(values)];
const mask = (value: string) => " ".repeat(value.length);
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The roster map must contain only memberships valid at publication. Returned spans address the original, unsanitized text. */
export function inferTweetRosterNames(args: TweetRosterNameInput): TweetRosterNameInference {
  const members: Member[] = [];
  const names = new Map<string, Member[]>(), roleAliases = new Map<string, Member[]>();
  const memberships = new Map<number, Set<number>>();
  const teamIds = new Set(args.teams.map(team => team.id));
  for (const [teamId, roster] of args.rosterByTeam) {
    if (!teamIds.has(teamId)) continue;
    for (const player of roster) {
      if (!player.fullName || !player.lastName || (player.teamId != null && player.teamId !== teamId)) continue;
      const member = { player, teamId, surname: normalizeIdentityName(player.lastName) };
      members.push(member);
      const teams = memberships.get(player.playerId) ?? new Set<number>();
      teams.add(teamId);
      memberships.set(player.playerId, teams);
      for (const key of unique([player.fullName, player.lastName, ...(player.aliases ?? [])].map(normalizeIdentityName))) {
        const entries = names.get(key) ?? [];
        entries.push(member);
        names.set(key, entries);
      }
      for (const { alias } of player.roleAliases ?? []) {
        const key = normalizeIdentityName(alias);
        roleAliases.set(key, [...(roleAliases.get(key) ?? []), member]);
      }
    }
  }

  function mentions(line: string, offset: number): Mention[] {
    const words = [...line.matchAll(word)];
    const result: Mention[] = [];
    for (let i = 0; i < words.length; i++) {
      const first = words[i]!;
      let last = i, exact: Member[] = [];
      // Prefer the full canonical name over a substring, including multi-word surnames.
      for (let j = i; j < Math.min(i + 6, words.length); j++) {
        const item = words[j]!;
        if (j > i) {
          const previous = words[j - 1]!;
          const gap = line.slice(previous.index + previous[0].length, item.index);
          const dottedInitial = j === i + 1 && /^\p{Lu}$/u.test(first[0]) && gap === ".";
          if (!dottedInitial && !/^[\s‐‑–—-]+$/u.test(gap)) break;
        }
        const raw = line.slice(first.index, item.index + item[0].length);
        const players = names.get(normalizeIdentityName(raw));
        if (players && !surnameReadsAsPhrase(raw, line.slice(item.index + item[0].length), line.slice(0, first.index))) {
          last = j; exact = players;
        }
      }
      const end = words[last]!.index + words[last]![0].length;
      const rawName = line.slice(first.index, end);
      if (!isNonPlayerNameUse(rawName, line.slice(end), line.slice(0, first.index)))
        result.push({ rawName, start: offset + first.index, end: offset + end, exact });
      i = last;
    }
    return result;
  }

  const teamLabels = args.teams.map(team => {
    const labels = unique([team.name, team.shortName, team.abbreviation, team.location, ...team.hashtags, ...team.hashtags.flatMap(tag => tag.match(/^#go([a-z]{3,})go$/i)?.slice(1) ?? [])]
      .filter((label): label is string => !!label).map(label => label.replace(/^#/, "")));
    return { id: team.id, location: team.location, abbreviation: team.abbreviation, pattern: new RegExp(`(?<![\\p{L}\\p{N}_])#?(?:${labels.sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "giu") };
  });
  const ignored = new Set([...reserved, ...Object.keys(teamsInfo).map(normalizeIdentityName), ...args.teams.map(team => normalizeIdentityName(team.abbreviation))]);
  const subjects = new Set<number>(), opponents = new Set<number>(), anchors = new Set<number>(), mentionedTeams = new Set<number>();
  const penalty = reportedPowerPlayPenalty(args.text);
  const penaltyTakers = penalty ? names.get(normalizeIdentityName(penalty.player)) ?? [] : [];
  const taker = penaltyTakers[0];
  const penalizedTeam = taker && penaltyTakers.every(member => member.player.playerId === taker.player.playerId)
    && memberships.get(taker.player.playerId)?.size === 1 ? taker.teamId : null;
  const ppTeammates = new Set<number>();
  const numberedSkaters = new Set<number>();
  const clubMentions: Array<{ id: number; abbreviation: string; start: number; end: number }> = [];
  const lines: { start: number; end: number; items: Mention[]; blocked: boolean; historical: boolean; opponentStart: number; labelSpans: [number, number][]; disputedSide: boolean }[] = [];
  let quoted = false, neutralMatchup = false;
  const warmup = reportedWarmupMatchup(args.text);
  const body = args.text.replace(/“[^”]*”|"[^"]*"/g, quote => quote.replace(/[^\r\n]/g, " "));
  // A historical cue ("last season") withdraws team context from its own sentence. The rest of the post
  // keeps its evidence only if that sentence is a closed claim that names a player and frames no list.
  const claims: { start: number; end: number; closed: boolean }[] = [];
  for (const line of body.matchAll(/[^\r\n]+/g)) {
    let from = 0;
    for (const stop of line[0].matchAll(sentenceEnd)) {
      if (abbreviated.test(line[0].slice(0, stop.index))) continue;
      claims.push({ start: line.index + from, end: line.index + stop.index + stop[0].length, closed: true });
      from = stop.index + stop[0].length;
    }
    if (line[0].slice(from).trim()) claims.push({ start: line.index + from, end: line.index + line[0].length, closed: false });
  }
  const cues = claims.filter(claim => historical.test(body.slice(claim.start, claim.end)));
  const inCue = (start: number, end: number) => cues.some(cue => start < cue.end && end > cue.start);
  let framedHistory = cues.some(cue => {
    const next = claims[claims.indexOf(cue) + 1];
    return !cue.closed || (next != null && isNameRow(body.slice(next.start, next.end)
      .replace(/[@#][\p{L}\p{N}_]+/gu, "").replace(/^\s*[^\p{L}\p{N}]+/u, "").trim()));
  });
  const historicalTeams = new Set<number>();

  // A rosterless club's location can also be the surname of a defenseman in a reported pair.
  // Both printed surnames must independently identify distinct defensemen on the established club.
  function isReportedDefensePair(line: string, location: string): boolean {
    const cells = line.trim().split(/\s*(?:--|[-–—−])\s*/u).map(normalizeIdentityName);
    if (cells.length !== 2 || !cells.includes(location) || names.has(normalizeIdentityName(line))) return false;
    const players = cells.map(cell => {
      const owners = names.get(cell);
      if (owners?.length !== 1) return null;
      const owner = owners[0]!;
      if (owner.surname !== cell || owner.player.position !== "D" || memberships.get(owner.player.playerId)?.size !== 1
        || roleAliases.get(cell)?.some(other => other.player.playerId !== owner.player.playerId)) return null;
      return owner;
    });
    const [first, second] = players;
    return !!first && !!second && first.teamId === second.teamId && first.player.playerId !== second.player.playerId
      && (subjects.has(first.teamId) || anchors.has(first.teamId) || args.postTeamId === first.teamId);
  }

  for (const line of body.matchAll(/[^\r\n]+/g)) {
    if (beginsSecondaryRosterBlock(line[0], line.index)) quoted = true;
    const blocked = quoted || /^\s*>/.test(line[0]);
    const historicalLine = inCue(line.index, line.index + line[0].length);
    // Only the numbered rows describe PP teammates. The lead can name the penalized skater,
    // the player who drew the penalty, or the opposing goalie who faced the shots.
    const penaltyLead = penalty != null && penalizedTeam != null && line.index < penalty.firstUnitStart;
    const visible = line[0].replace(/(?:https?:\/\/|\bwww\.)\S+|\b(?:[\w-]+\.)+(?:com|ca|org|net|co|io|tv|news|hockey)\b(?:\/\S*)?/gi, mask);
    const playerText = visible.replace(/[@#][\p{L}\p{N}_]+/gu, mask);
    // A reporting verb identifies the speaker. A partial surname match there cannot identify another player.
    const speaker = /^[ \t]*([\p{Lu}][\p{L}’'-]+[ \t]+[\p{Lu}][\p{L}’'-]+)(?=[ \t]+(?:says|confirms|gives (?:an? )?update on)\b)/u.exec(playerText);
    const nameText = speaker && !names.has(normalizeIdentityName(speaker[1]!))
      ? mask(speaker[0]) + playerText.slice(speaker[0].length) : playerText;
    // A lineup can close with "Tarasov starting. Merilainen for VAN." The second goalie
    // belongs to the printed opponent. Use this boundary only after the heading named both sides.
    const footer = /^([\p{L}’'-]+) starting\.[ \t]+([\p{L}’'-]+) for ([A-Z]{2,3})\.[ \t]*$/u.exec(visible.trimEnd());
    let goalieOpponentAt = Infinity;
    if (warmup && footer && anchors.size === 1 && opponents.size === 1 && !blocked) {
      const [subject] = anchors, [rival] = opponents;
      const goalieOn = (token: string, teamId: number) => (names.get(normalizeIdentityName(token)) ?? [])
        .some(member => member.teamId === teamId && member.player.position === "G");
      if (subject !== rival && args.teams.some(team => team.id === rival && team.abbreviation === footer[3])
        && goalieOn(footer[1]!, subject!) && goalieOn(footer[2]!, rival!)) {
        goalieOpponentAt = visible.lastIndexOf(footer[2]! + " for ");
      }
    }
    const divide = Math.min(goalieOpponentAt, opponent.exec(visible)?.index ?? Infinity);
    const labelSpans: [number, number][] = [];
    for (const team of teamLabels) for (const label of visible.matchAll(team.pattern)) {
      // "Hamilton" in a numbered personnel list can be Dougie Hamilton. The historical
      // Hamilton club has no skaters on this date and contributes no competing team evidence.
      if (!args.rosterByTeam.get(team.id)?.length && label[0].toLowerCase() === team.location?.toLowerCase()
        && names.has(normalizeIdentityName(label[0]))
        && ((penalty && line.index >= penalty.firstUnitStart)
          || (!blocked && divide === Infinity && isReportedDefensePair(visible, normalizeIdentityName(label[0]))))) continue;
      const prefix = visible.slice(0, label.index);
      const penaltyVictim = penaltyLead && /\bwas called for [\w-]+ against\s+$/i.test(prefix);
      const place = !penaltyVictim && (label.index >= divide || /(?:\b(?:in|at|from|to|over|visit(?:s|ing)?|hosting|against|vs|versus)\.?\s+(?:the\s+)?|@\s*)$/i.test(prefix));
      if (!place && !label[0].startsWith("#") && label[0].toUpperCase() === team.abbreviation && label[0] !== team.abbreviation) continue;
      labelSpans.push([line.index + label.index, line.index + label.index + label[0].length]);
      if (blocked) continue;
      // A club named inside a historical claim is no subject, but a different club there still conflicts.
      if (inCue(line.index + label.index, line.index + label.index + label[0].length)) {
        historicalTeams.add(team.id);
        continue;
      }
      (place ? opponents : subjects).add(team.id);
      if (!place) clubMentions.push({ id: team.id, abbreviation: team.abbreviation, start: line.index + label.index,
        end: line.index + label.index + label[0].length });
    }
    labelSpans.sort((a, b) => a[0] - b[0]);
    const pairedTeams = labelSpans.some(([start], index) => index > 0
      && /^\s*(?:at|@|in|vs\.?|versus|against)\s*$/i.test(args.text.slice(labelSpans[index - 1]![1], start)));
    if (pairedTeams || (divide !== Infinity && labelSpans.length >= 2 && !teammate.test(visible.slice(0, divide)))) neutralMatchup = true;
    const items = mentions(nameText, line.index);
    const row = visible.replace(/^RT @[A-Za-z0-9_]{1,15}:[ \t]*(?=PP\s*[12]\))/i, "").replace(/^\s*[^\p{L}\p{N}]+/u, "").trim();
    const named = items.filter(item => item.exact.length);
    const disputedSide = otherSide.test(visible) || named.some((item, index) => index > 0
      && /^\s+(?:injured|hits?|checked|boarded|slashed|tripped)\s+$/i.test(args.text.slice(named[index - 1]!.end, item.start)));
    const playerRow = penalty && penalizedTeam != null ? row.replace(/^PP\s*[12]\s+is\s+/i, "").replace(/\s&(?:amp;)?\s/g, ", ") : row;
    const sameTeam = !blocked && !disputedSide && divide === Infinity && (isNameRow(playerRow) || teammate.test(visible)
      || (named.length >= 2 && /\b(?:skated|practice|warmups|scratched|lineup|out (?:today|tonight)|injured|absent|day.to.day|will (?:play|dress|miss))\b/i.test(visible)));
    for (const item of items) {
      if (!item.exact.length || !/^\p{Lu}/u.test(item.rawName) || ignored.has(normalizeIdentityName(item.rawName))
        || labelSpans.some(([a, b]) => item.start < b && item.end > a) || blocked || penaltyLead) continue;
      const owners = unique(item.exact.map(m => m.teamId));
      if (owners.length !== 1 || unique(item.exact.map(m => m.player.playerId)).length !== 1) continue;
      const anchorId = item.exact[0]!.player.playerId;
      if (memberships.get(anchorId)!.size !== 1 || roleAliases.get(normalizeIdentityName(item.rawName))?.some(m => m.player.playerId !== anchorId)) continue;
      // A historical alias cannot establish the team if these same letters could name someone else.
      if (initialism.test(item.rawName) && members.some(m => m.player.playerId !== item.exact[0]!.player.playerId
        && canonicalAcronymMatches(item.rawName, m.player.fullName))) continue;
      if (item.start >= line.index + goalieOpponentAt) continue;
      mentionedTeams.add(owners[0]!);
      if (historicalLine) continue;
      if (penalizedTeam != null && penalty && line.index >= penalty.firstUnitStart) ppTeammates.add(anchorId);
      const namedAbsence = !disputedSide && item.start < line.index + divide
        && normalizeIdentityName(item.rawName) === normalizeIdentityName(item.exact[0]!.player.fullName)
        && reportedAbsenceDuration(args.text, item.start, item.end);
      if (sameTeam && (/^PP\s*[12]\s*:/i.test(row) || printedPowerPlayListHeading.test(row))) numberedSkaters.add(anchorId);
      if (sameTeam || namedAbsence) anchors.add(owners[0]!);
    }
    lines.push({ start: line.index, end: line.index + line[0].length, items, blocked: blocked || penaltyLead, historical: historicalLine,
      opponentStart: line.index + divide, labelSpans, disputedSide });
  }
  // The cue's own named players stay held wherever else the post mentions them.
  const cueNames = lines.flatMap(line => line.items).filter(item => inCue(item.start, item.end) && /^\p{Lu}/u.test(item.rawName)
    && (item.exact.length > 0 || initialism.test(item.rawName)) && !ignored.has(normalizeIdentityName(item.rawName)));
  framedHistory ||= lines.some(line => line.blocked && inCue(line.start, line.end))
    || cues.some(cue => !cueNames.some(item => item.exact.length > 0 && item.start < cue.end && item.end > cue.start));
  const heldSpellings = new Set(cueNames.map(item => normalizeIdentityName(item.rawName)));
  const heldPlayers = new Set(cueNames.flatMap(item => [...item.exact, ...(roleAliases.get(normalizeIdentityName(item.rawName)) ?? []),
    ...(initialism.test(item.rawName) ? members.filter(m => canonicalAcronymMatches(item.rawName, m.player.fullName)) : [])])
    .map(member => member.player.playerId));

  // A shared label such as "Utah" can match both franchise records. Require independent
  // PP skaters on one club and identical source spans before dropping a rosterless duplicate.
  if (subjects.size > 1 && numberedSkaters.size >= 2 && anchors.size === 1 && mentionedTeams.size === 1) {
    const [anchor] = anchors;
    const active = clubMentions.filter(hit => hit.id === anchor);
    for (const id of subjects) {
      if (id === anchor || args.rosterByTeam.get(id)?.length) continue;
      const duplicate = clubMentions.filter(hit => hit.id === id).every(hit => active.some(other =>
        other.abbreviation === hit.abbreviation && other.start === hit.start && other.end === hit.end));
      if (duplicate) subjects.delete(id);
    }
  }
  // A caller's club read only from a historical claim is no evidence for the rest of the post.
  const proposed = args.postTeamId && teamIds.has(args.postTeamId) && (subjects.has(args.postTeamId)
    || anchors.has(args.postTeamId) || !historicalTeams.has(args.postTeamId)) ? args.postTeamId : null;
  // A numbered five can establish its own team before individual surnames are put on hold.
  if (!proposed && !subjects.size && !anchors.size && !neutralMatchup && /\b(?:pp|power[ -]?play)\s*[12]\b/i.test(body)
    && !disputedPowerPlayPersonnel.test(args.text)) {
    const spellingsByTeam = new Map<number, Set<string>>();
    const eligibleMentions = new Map<number, Mention>();
    for (const line of lines) {
      if (line.blocked || line.historical || line.disputedSide || line.opponentStart < line.end) continue;
      for (const item of line.items) {
        if (!item.exact.length || line.labelSpans.some(([start, end]) => item.start < end && item.end > start)) continue;
        eligibleMentions.set(item.start, item);
        const key = normalizeIdentityName(item.rawName);
        for (const member of item.exact) {
          const spellings = spellingsByTeam.get(member.teamId) ?? new Set<string>();
          spellings.add(key);
          spellingsByTeam.set(member.teamId, spellings);
        }
      }
    }
    for (const [teamId, spellings] of spellingsByTeam) {
      if (spellings.size < 5) continue;
      const reading = interpretTweetUnits(body, [...args.rosterByTeam.get(teamId)!]);
      for (const unit of reading.units) {
        if (unit.situation !== "pp" || !unit.complete || !unit.explicitNumber || (unit.number !== 1 && unit.number !== 2)
          || unit.group !== null || unit.evidence.length !== 5 || unit.players.length !== 5 || new Set(unit.players.map(player => player.playerId)).size !== 5
          || reading.unresolved.some(hit => hit.situation === "pp" && hit.number === unit.number)) continue;
        const slots = unit.evidence.map(span => {
          const mention = eligibleMentions.get(span.start);
          // A unit's evidence span can include the dash after a printed name.
          if (!mention || mention.end > span.end || !/^[\s–—−-]*$/u.test(body.slice(mention.end, span.end))) return [];
          return [...mention.exact, ...(roleAliases.get(normalizeIdentityName(mention.rawName)) ?? [])];
        });
        // A rival roster covering all five remains plausible even if it has a namesake of its own.
        const otherTeamFits = slots[0]!.some(member => member.teamId !== teamId && slots.every(slot => slot.some(owner => owner.teamId === member.teamId)));
        if (otherTeamFits) continue;
        const exactFive = slots.every((slot, index) => {
          const id = unit.players[index]!.playerId;
          const local = slot.filter(owner => owner.teamId === teamId);
          return local.length > 0 && local.every(owner => owner.player.playerId === id) && memberships.get(id)?.size === 1;
        });
        if (exactFive) anchors.add(teamId);
      }
    }
  }
  const evidence = unique([...subjects, ...anchors, ...(proposed ? [proposed] : [])]);
  const team = evidence.length === 1 ? evidence[0]! : null;
  const conflict = neutralMatchup || evidence.length > 1 || mentionedTeams.size > 1 || (team !== null && [...mentionedTeams].some(id => id !== team))
    || (penalizedTeam != null && (team === penalizedTeam || ppTeammates.size < 2))
    || transaction.test(args.text) || league.test(args.text) || framedHistory || [...historicalTeams].some(id => id !== team);
  const establishedTeamId = !conflict && team !== null && (!opponents.has(team) || subjects.has(team)) ? team : null;
  const beats = new Set(args.beatTeamIds?.filter(id => teamIds.has(id)));
  const teammateTeamId = establishedTeamId !== null && anchors.has(establishedTeamId) ? establishedTeamId : null;
  const result: TweetRosterNameInference = { establishedTeamId, teammateTeamId, autoMatches: [], scopedNames: [], review: [] };

  for (const { items, blocked, opponentStart, labelSpans, disputedSide } of lines) for (const item of items) {
    const { rawName, start, end } = item, key = normalizeIdentityName(rawName);
    if (/[\p{L}\p{N}_]/u.test(args.text.charAt(start - 1)) || /[\p{L}\p{N}_]/u.test(args.text.charAt(end))
      || ignored.has(key) || labelSpans.some(([a, b]) => start < b && end > a)) continue;
    const nonPlayerUse = /\b(?:via|according to|presented by|sponsored by)\s*$/i.test(args.text.slice(0, start))
      || /^\s+(?:network|television|TV|broadcast|foundation|agency|media)\b/i.test(args.text.slice(end));
    const historyHeld = inCue(start, end) || heldSpellings.has(key)
      || [...item.exact, ...(roleAliases.get(key) ?? [])].some(m => heldPlayers.has(m.player.playerId))
      || (initialism.test(rawName) && members.some(m => heldPlayers.has(m.player.playerId) && canonicalAcronymMatches(rawName, m.player.fullName)));
    const unsafe = blocked || start >= opponentStart || conflict || nonPlayerUse || disputedSide || historyHeld;
    const scoped = unsafe ? null : establishedTeamId;
    let candidates: Member[], reason: TweetRosterNameMatch["reason"];
    const roles = roleAliases.get(key) ?? [];
    const exactOwners = [...item.exact, ...roles];
    if (scoped !== null && item.exact.length && exactOwners.some(m => m.teamId !== scoped)
      && unique(exactOwners.map(m => m.player.playerId)).length > 1) {
      const initials = initialism.test(rawName) ? members.filter(m => m.teamId === scoped && canonicalAcronymMatches(rawName, m.player.fullName)) : [];
      candidates = [...exactOwners, ...initials];
      const localIds = unique(candidates.filter(m => m.teamId === scoped).map(m => m.player.playerId));
      const exact = item.exact.find(m => m.teamId === scoped);
      const disputedMembership = exact && memberships.get(exact.player.playerId)!.size !== 1;
      if (exact && localIds.length === 1 && !disputedMembership) {
        result.scopedNames.push({ rawName, start, end, teamId: scoped, playerId: exact.player.playerId });
        continue;
      }
      reason = disputedMembership ? "conflicting_context" : "ambiguous_name";
    } else if (initialism.test(rawName)) {
      candidates = members.filter(m => (scoped === null || m.teamId === scoped) && canonicalAcronymMatches(rawName, m.player.fullName));
      // An established spelling is already handled by the ordinary resolver. A generated
      // alias may never overwrite a different player, even when the alias has a slot restriction.
      const known = [...item.exact, ...(roleAliases.get(key) ?? [])];
      if (known.length) {
        candidates = [...candidates, ...known];
        if (unique(candidates.map(m => m.player.playerId)).length < 2) continue;
        reason = "ambiguous_initials";
      } else {
        if (!candidates.length) continue;
        const ids = unique(candidates.map(m => m.player.playerId));
        if (unsafe || memberships.get(ids[0]!)!.size > 1 || (scoped === null && candidates.every(m => opponents.has(m.teamId)))) reason = "conflicting_context";
        else if (ids.length > 1) reason = "ambiguous_initials";
        else if (scoped !== null) reason = "unique_initials";
        else reason = candidates.some(m => beats.has(m.teamId)) ? "beat_only" : "team_unresolved";
      }
    } else if (item.exact.length) {
      candidates = item.exact.filter(m => scoped === null || m.teamId === scoped);
      if (unique(candidates.map(m => m.player.playerId)).length < 2) continue;
      reason = "ambiguous_name";
    } else {
      if (blocked || start >= opponentStart || !/^\p{Lu}[\p{Ll}\p{M}'’]{4,}$/u.test(rawName)) continue;
      candidates = members.filter(m => (scoped === null ? !beats.size || beats.has(m.teamId) : m.teamId === scoped)
        && boundedDistance(key, m.surname, 1) === 1);
      if (!candidates.length) continue;
      reason = "fuzzy_name";
    }
    // The lineup parser reads a complete "H. Lindholm" cell. A second pass
    // over its surname must not queue a namesake the printed initial rules out.
    if (reason === "ambiguous_name" && scoped !== null) {
      const before = args.text.slice(args.text.lastIndexOf("\n", start - 1) + 1, start);
      const prefix = /(?:^|[,:&|/–—−-])[ \t]*(?:and[ \t]+)?(\p{Lu}\.[ \t]*)$/u.exec(before)?.[1];
      if (prefix && /^[ \t]*(?:$|[\r\n,:&|/–—−-]|and\b)/u.test(args.text.slice(end))) {
        const qualified = normalizeIdentityName(prefix[0] + " " + rawName);
        const spelling = normalizeIdentityName(prefix + rawName);
        const named = candidates.filter(m => m.teamId === scoped && m.surname === key
          && normalizeIdentityName(m.player.fullName[0] + " " + m.player.lastName) === qualified);
        const aliases = [...(names.get(spelling) ?? []), ...(roleAliases.get(spelling) ?? [])];
        const id = named[0]?.player.playerId;
        if (id != null && named.every(m => m.player.playerId === id) && memberships.get(id)?.size === 1
          && aliases.every(m => m.teamId !== scoped || m.player.playerId === id)) {
          const match = resolveTweetRosterIdentity(prefix + rawName, [...(args.rosterByTeam.get(scoped) ?? [])], scoped);
          if (match.status === "matched" && match.player.playerId === id) continue;
        }
      }
    }
    const ids = unique(candidates.map(m => m.player.playerId)).sort((a, b) => a - b);
    const suggested = !unsafe && beats.size === 1 && candidates.some(m => beats.has(m.teamId) && !opponents.has(m.teamId));
    const teamId = scoped ?? (suggested ? [...beats][0]! : null);
    const reading = { rawName, start, end, teamId, candidatePlayerIds: ids, reason };
    if (reason === "unique_initials") result.autoMatches.push({ ...reading, reason, playerId: ids[0]! });
    else result.review.push(reading);
  }

  // A review hold applies to a spelling throughout intake. Avoid emitting it for an
  // occurrence already proven by the ordinary ES parser, without teaching a post alias.
  if (establishedTeamId !== null && result.review.some(hit => hit.reason === "ambiguous_name" && hit.teamId === establishedTeamId)) {
    const roster = (args.rosterByTeam.get(establishedTeamId) ?? []).filter(player => player.teamId === establishedTeamId);
    const units = interpretTweetUnits(body, roster).units.flatMap(unit => {
      const role = unit.situation;
      if (!unit.complete || unit.group !== null || (role !== "es_forward" && role !== "es_defense")) return [];
      const size = role === "es_forward" ? 3 : 2;
      if (unit.players.length !== size || unit.evidence.length !== size) return [];
      const source = lines.find(line => line.start <= unit.evidence[0]!.start && line.end >= unit.evidence.at(-1)!.end);
      if (!source || source.blocked || source.historical || source.disputedSide || source.opponentStart < source.end) return [];
      const printed = body.slice(source.start, source.end).trim();
      if (/[\/|]/u.test(printed) || !/[-–—−]/u.test(printed)) return [];
      const explicitRole = /^(?:F[1-9]?|Forwards?)\s*:/i.test(printed) ? "es_forward"
        : /^(?:D[1-9]?|Defen[cs]e(?: pairs?)?)\s*:/i.test(printed) ? "es_defense" : null;
      return [{ unit, role, explicitRole }];
    });
    result.review = result.review.filter(hit => {
      if (hit.reason !== "ambiguous_name" || hit.teamId !== establishedTeamId) return true;
      const key = normalizeIdentityName(hit.rawName);
      const localIds = hit.candidatePlayerIds.filter(id => memberships.get(id)?.has(establishedTeamId));
      const namesakes = roster.filter(player => normalizeIdentityName(player.lastName) === key);
      if (namesakes.length !== localIds.length || namesakes.some(player =>
        !localIds.includes(player.playerId) || memberships.get(player.playerId)?.size !== 1)) return true;
      return !units.some(({ unit, role, explicitRole }) => {
        const index = unit.evidence.findIndex(span => span.start === hit.start && span.end === hit.end
          && span.text === hit.rawName && args.text.slice(span.start, span.end) === span.text);
        if (index < 0) return false;
        const selected = breakIdentityTieByRole(namesakes, role);
        if (!selected || selected.playerId !== unit.players[index]!.playerId) return false;
        const otherOwners = roster.filter(player => player.playerId !== selected.playerId);
        if (otherOwners.some(player => player.roleAliases?.some(alias => alias.role === role && normalizeIdentityName(alias.alias) === key))) return false;
        const otherAliasOwners = otherOwners.filter(player => player.aliases?.some(alias => normalizeIdentityName(alias) === key));
        if (otherAliasOwners.some(player => normalizeIdentityName(player.lastName) !== key)) return false;
        const approvedForSlot = selected.roleAliases?.some(alias => alias.role === role && normalizeIdentityName(alias.alias) === key);
        if (!otherAliasOwners.length && (explicitRole === role || approvedForSlot)) return true;
        // An unlabelled row or a rival's unrestricted alias for the shared surname
        // requires that the post separately names the rival in a complete opposite unit.
        return namesakes.every(player => player.playerId === selected.playerId || units.some(({ unit: other, role: otherRole }) =>
          otherRole !== role && other.players.some((member, otherIndex) => {
            if (member.playerId !== player.playerId) return false;
            const spelling = normalizeIdentityName(other.evidence[otherIndex]!.text);
            if (spelling === key) return false;
            const owners = [...(names.get(spelling) ?? []), ...(roleAliases.get(spelling) ?? [])]
              .filter(owner => owner.teamId === establishedTeamId);
            return owners.length > 0 && owners.every(owner => owner.player.playerId === player.playerId);
          })));
      });
    });
  }

  // Downstream aliases apply to the entire post. Every equivalent spelling in the original
  // bytes must be an admitted, standalone occurrence, including masked URLs and quoted text.
  const unsafeSpellings = new Set<string>();
  for (const key of unique(result.autoMatches.map(m => normalizeIdentityName(m.rawName)))) {
    const matches = result.autoMatches.filter(m => normalizeIdentityName(m.rawName) === key);
    const occurrences = normalizeIdentityName(args.text).match(new RegExp(escape(key), "gu"))?.length ?? 0;
    if (occurrences !== matches.length || unique(matches.map(m => m.rawName)).length !== 1
      || unique(matches.map(m => m.playerId)).length !== 1) unsafeSpellings.add(key);
  }
  result.autoMatches = result.autoMatches.filter(m => {
    if (!unsafeSpellings.has(normalizeIdentityName(m.rawName))) return true;
    result.review.push({ rawName: m.rawName, start: m.start, end: m.end, candidatePlayerIds: m.candidatePlayerIds, teamId: m.teamId, reason: "conflicting_context" });
    return false;
  });
  result.review.sort((a, b) => a.start - b.start);
  return result;
}
