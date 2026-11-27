import type { TweetPlayerEvent } from "./tweetPlayerEvents";
import { sourceLocalDate } from "../lines/binding";
import { NHL_TEXT_HINTS, teamHashtagsByAbbreviation, teamsInfo } from "../teamsInfo";

export function goalieReportTeamId(label: string | undefined) {
  if (!label) return null;
  const key = label.replace(/^#/u, "").toLowerCase();
  const teams = Object.values(teamsInfo).filter(team => [team.abbrev, team.name, team.shortName, team.location,
    ...(teamHashtagsByAbbreviation[team.abbrev] ?? [])].some(n => n?.replace(/^#/u, "").toLowerCase() === key)
    || NHL_TEXT_HINTS[key] === team.abbrev);
  return teams.length === 1 ? teams[0]!.id : null;
}

/** The reporter quotes a named speaker directly confirming this goalie. Keep the printed matchup separate from game binding. */
export function reportedGoalieStart(text: string, start: number, end: number) {
  const prefix = /^(?:(#[\w]+)[ \t]+)?([\p{Lu}][\p{L}’'-]*(?:[ \t]+[\p{Lu}][\p{L}’'-]*){0,2})[ \t]+confirms(?: that)?[ \t]+$/u.exec(text.slice(0, start));
  if (!prefix || /\b(?:if|unless|assuming|provided|conditional|except|pending|projected|likely|probably|not|never|guess|doubt\w*|speculat\w*|next (?:game|week|night)|last (?:game|night|week)|withdraw\w*|deni\w*|suppos\w*|unconfirmed|no|nobody|nothing|rumou?r|expected|maybe|possibly|practice|warm[- ]?ups?|previous|yesterday|tomorrow|incorrect|false|untrue|misquot\w*|instead|actually|correction|update|retract\w*|disregard|mistake)\b|[?“”"]/iu.test(text)) return null;
  const match = /^[ \t]+((?:will get the start|will start|starts)(?: in (?:net|goal))?(?: (?:today|tonight))?(?: (?:vs\.?|against|for) (?:the )?(#?[\p{L}][\p{L} -]*?)(?: tonight)?)?)([.!]|$)(?=\s|$)/iu.exec(text.slice(end));
  if (!match) return null;
  const after = text.slice(end + match[0].length).trim();
  const surname = text.slice(start, end).trim().split(/\s+/u).at(-1)!;
  // A later sentence about a different skater is independent. A change to this goalie,
  // another starter, or an unresolved pronoun needs review.
  if (after && !/^(?:#\w+\s*)+$/u.test(after)
    && (!/^[\p{Lu}][\p{L}'’-]+\s+[\p{Lu}][\p{L}'’-]+\s/u.test(after)
      || after.toLowerCase().includes(surname.toLowerCase()) || /\b(?:he|she|they|goalie|net|goal|start\w*|backup|back up|mistaken|wrong|deni\w*|scratch\w*)\b/iu.test(after))) return null;
  const forTeam = /\bfor (?:the )?/iu.test(match[1]!);
  const subjectTeamId = goalieReportTeamId(prefix[1]), namedTeam = goalieReportTeamId(match[2]);
  if ((prefix[1] && !subjectTeamId) || (forTeam && (!namedTeam || (subjectTeamId && subjectTeamId !== namedTeam)))) return null;
  const opponent = forTeam ? null : match[2] ?? null;
  const opponentId = opponent ? namedTeam : null;
  if (opponent && !opponentId && (!subjectTeamId || !/^(?:#[\w]+|[\p{Lu}][\p{L}’'-]+)$/u.test(opponent))) return null;
  if (opponentId && opponentId === subjectTeamId) return null;
  const predicateStart = end + match[0].indexOf(match[1]!);
  return { speaker: prefix[2]!, teamId: subjectTeamId ?? (forTeam ? namedTeam : null), opponent, opponentId,
    predicate: { start: predicateStart, end: predicateStart + match[1]!.length, text: match[1]! },
    evidence: { start: 0, end: end + match[0].length, text: text.slice(0, end + match[0].length) } };
}

const pairName = String.raw`\p{Lu}[\p{L}\p{M}'’-]*(?:[ \t]+\p{Lu}[\p{L}\p{M}'’-]*){0,2}`;
const namedBackup = new RegExp(`(${pairName})[ \\t]+(is the backup to|backs up|will back up)[ \\t]+(${pairName})(?:[ \\t]+(today|tonight))?(?:[.!]|(?=\\s+#|\\s*$))(?=\\s|$)`, "gu");
const pairScopeVeto = /\b(?:if|unless|assuming|provided|might|could|would|likely|probably|maybe|expected|projected|possible|rumou?r|guess|not confirmed|no decision|not final|unconfirmed|practice|camp|tomorrow|yesterday|last (?:game|night|week)|previous game|next (?:game|week)|correction|corrected|update|retract\w*|instead|disregard|mistak\w*)\b|[?"“”]/iu;
const independentGoalieText = /\b(?:backups?|backs? up|starting goal(?:ie|tender)|starts?|in (?:net|goal)|gets? the nod|recall\w*)\b/iu;

/** Read an explicit named backup relation, not a ranking, lineup order or quoted assertion. */
export function reportedNamedGoalieBackupPair(source: string) {
  if (pairScopeVeto.test(source)) return null;
  const wrapper = /^\s*RT @[A-Za-z0-9_]{1,15}:\s*/u.exec(source)?.[0].length ?? 0;
  const text = source.slice(wrapper);
  const pairs = [...text.matchAll(namedBackup)].filter(match => {
    const before = text.slice(0, match.index);
    // A completed, separately stated assignment may precede the goalie clause.
    return !before.trim() || /[.!;\n]\s*$/u.test(before)
      || /(?:^|[.!;\n]\s*)[\p{Lu}][\p{L}\p{M}'’-]+ sent to [\p{Lu}][\p{L}\p{M}'’-]+,\s*$/u.test(before);
  });
  if (pairs.length !== 1) return null;
  const [match] = pairs;
  const [clause, backup, relation, starter, relative] = match!;
  const prefix = text.slice(0, match!.index);
  const suffix = text.slice(match!.index! + clause.length);
  if (!backup || !starter || independentGoalieText.test(prefix + " " + suffix)
    || (!relative && (relation === "is the backup to" || !/\b(?:today|tonight)\b/i.test(prefix + " " + suffix)))) return null;
  const surrounding = prefix + " " + suffix;
  const mentionsElsewhere = [backup, starter].some(name => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\p{L}])${escaped}(?![\\p{L}])`, "iu").test(surrounding);
  });
  if (mentionsElsewhere) return null;
  const start = wrapper + match!.index!;
  return { backup, starter, evidence: { start, end: start + clause.length, text: clause },
    standalone: !prefix.trim() && /^(?:\s*#[\p{L}\d_]+)*\s*$/u.test(suffix) };
}

/** Reader revalidation of the pair as one literal assertion with two distinct roster roles. */
export function matchesReportedNamedGoalieBackupPair(source: string, events: readonly TweetPlayerEvent[], teamId: number, date: string, sourceAt: string) {
  const pair = reportedNamedGoalieBackupPair(source);
  const [starter, backup] = [events.find(e => e.goalieRole === "starter"), events.find(e => e.goalieRole === "backup")];
  if (!pair || events.length !== 2 || !starter || !backup || starter.playerId === backup.playerId) return false;
  const named = (event: TweetPlayerEvent, name: string) => event.playerName === name || event.playerName.split(" ").at(-1) === name;
  return named(starter, pair.starter) && named(backup, pair.backup) && [starter, backup].every(event =>
    event.goalieNamedBackupPair && event.kind === "goalie" && event.teamId === teamId && event.state === "confirmed"
    && event.modality === "affirmative" && !event.observation && !event.reviewReason
    && event.effectiveDate === date && event.times?.observation === sourceAt && event.evidence.text === pair.evidence.text
    && (event.evidence.offsetBasis === "unsanitized_source" || event.evidence.start === pair.evidence.start && event.evidence.end === pair.evidence.end));
}

/** An observation may identify the referent of a separate, explicit start sentence. */
export function reportedGoalieObservationConfirmation(source: string, subject: { start: number; end: number; text: string },
  club: number | null | undefined, publishedAt: string | null, gameSides?: readonly number[]) {
  if (!club || (gameSides && (gameSides.length !== 2 || !gameSides.includes(club)))
    || source.slice(subject.start, subject.end) !== subject.text || !/^(?:\s*RT @[A-Za-z0-9_]{1,15}:)?[\s\p{Extended_Pictographic}\uFE0F]*$/u.test(source.slice(0, subject.start))) return null;
  const rest = source.slice(subject.end);
  const sameNight = /^[ \t]+(?:is the first (?:goalie|goaltender) off the ice|leads? (?:the )?(#?[\p{L}][\p{L} .’'-]*?) (?:out for warm[- ]?ups?|onto the ice for warm[- ]?ups?)(?: in ([\p{L}][\p{L} ’'-]*?))?)[.!](?=\s)/iu.exec(rest);
  const weekday = /^[ \t]+leads? (?:the )?(#?[\p{L}][\p{L} .’'-]*?) (?:on|in)to the ice (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) in ([\p{L}][\p{L} ’'-]*?)[.!](?=\s)/iu.exec(rest);
  const observation = sameNight ?? weekday;
  if (!observation || (observation[1] && goalieReportTeamId(observation[1]) !== club)) return null;
  const afterObservation = subject.end + observation[0].length;
  const predicate = weekday
    ? /^(\s+)((?:he|she)(?:['’]ll| will) get the start @ (?:the )?(#?[\p{L}][\p{L} ’'-]*?))([.!]|$)(?=\s|$)/iu
    : /^(\s+)((?:he|she)(?:['’]ll start| will start| starts|['’]s (?:your|the) starter| is (?:your|the) starter)(?: once again)? tonight (?:vs\.?|against) (?:the )?(#?[\p{L}][\p{L} ’'-]*?))([.!]|$)(?=\s|$)/iu;
  const start = predicate.exec(source.slice(afterObservation));
  if (!start) return null;
  const opponentLabel = start[3]!;
  const opponents = Object.values(teamsInfo).filter(team => team.shortName?.split(" ").at(-1)?.toLowerCase() === opponentLabel.toLowerCase());
  const opponent = goalieReportTeamId(opponentLabel) ?? (opponents.length === 1 ? opponents[0]!.id : null);
  if (!opponent || opponent === club || (gameSides && !gameSides.includes(opponent))) return null;
  if (weekday) {
    // Newark is New Jersey's arena city. A stated away venue must also name the rival.
    const venue = weekday[3]!.toLowerCase() === "newark" ? teamsInfo.NJD.id : goalieReportTeamId(weekday[3]);
    const date = sourceLocalDate(publishedAt, "America/New_York");
    if (venue !== opponent || !date || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(publishedAt ?? "")
      || new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }).toLowerCase() !== weekday[2]!.toLowerCase()) return null;
  } else if (sameNight?.[2] && ![club, opponent].includes(goalieReportTeamId(sameNight[2]) ?? -1)) return null;
  const end = afterObservation + start[0].length;
  const trailing = source.slice(end).trim();
  // A different named backup/scratch may follow. Other pronouns, an alternative
  // starter or a correction make the continuation ineligible for automatic credit.
  if (trailing && (trailing.toLowerCase().includes(subject.text.toLowerCase())
    || !/^(?:(?:[\p{Lu}][\p{L}’'-]*[ \t]+){2,4}(?:backs up|is (?:the )?back[- ]?up|is (?:a healthy scratch|scratched))[.!](?:\s+|$))*(?:(?:[#@][\p{L}\d_]+|https:\/\/t\.co\/[A-Za-z0-9]+)\s*)*$/u.test(trailing))) return null;
  const predicateStart = afterObservation + start[1]!.length;
  return { opponentId: opponent, printedWeekday: Boolean(weekday), evidence: { start: subject.start, end, text: source.slice(subject.start, end) },
    predicate: { start: predicateStart, end: predicateStart + start[2]!.length, text: start[2]! } };
}

export function matchesGoalieObservationConfirmation(source: string, event: TweetPlayerEvent, gameSides?: readonly number[]) {
  if (!event.goalieObservationContinuation || event.kind !== "goalie" || event.state !== "confirmed" || event.goalieRole !== "starter"
    || event.modality !== "affirmative" || event.observation || event.reviewReason || event.resolutionBasis !== "full_name"
    || typeof event.playerName !== "string" || !event.playerName.trim() || !event.evidence) return null;
  const { evidence, playerName } = event;
  // Public text strips whitespace from each display line. Validate that copy
  // without treating its visual offsets as offsets into the native original.
  const display = evidence.offsetBasis === "unsanitized_source";
  const start = display ? source.toLowerCase().indexOf(playerName.toLowerCase()) : evidence.start;
  const end = start + playerName.length;
  const subject = { start, end, text: source.slice(start, end) };
  if (subject.text.toLowerCase() !== playerName.toLowerCase()) return null;
  const read = reportedGoalieObservationConfirmation(source, subject, event.teamId, event.times?.observation ?? null, gameSides);
  if (!read) return null;
  const words = (text: string) => text.replace(/\s+/gu, " ").trim();
  return (display ? words(read.evidence.text) === words(evidence.text)
    : read.evidence.end === evidence.end && read.evidence.text === evidence.text) ? read : null;
}
