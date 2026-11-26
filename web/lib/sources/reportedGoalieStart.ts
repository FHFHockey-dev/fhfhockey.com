import type { TweetPlayerEvent } from "./tweetPlayerEvents";
import { NHL_TEXT_HINTS, teamHashtagsByAbbreviation, teamsInfo } from "../teamsInfo";

function teamId(label: string | undefined) {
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
  const subjectTeamId = teamId(prefix[1]), namedTeam = teamId(match[2]);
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
