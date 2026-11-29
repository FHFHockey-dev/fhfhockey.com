import type { TweetUnit } from "./tweetInterpretation";
import { NHL_TEXT_HINTS, teamHashtagsByAbbreviation, teamsInfo } from "lib/teamsInfo";

// Match complete labels so a second club or an ambiguous city keeps the heading unresolved.
function matchupClub(label: string) {
  const key = label.replace(/^#/, "").toLowerCase();
  const matches = Object.values(teamsInfo).filter(club =>
    warmupTeamLabelMatches(label, club.name, club.shortName, club.abbrev, club.location)
    || NHL_TEXT_HINTS[key] === club.abbrev
    || (club.abbrev === "TOR" && key === "leafs")
    || teamHashtagsByAbbreviation[club.abbrev]?.some(tag => tag.toLowerCase() === label.toLowerCase()));
  return matches.length === 1 ? matches[0] : null;
}

/** These headings establish a lineup's session without supplying game-binding authority. */
export function reportedSkaterWarmupTeam(text: string, units: ReadonlyArray<TweetUnit>): number | null {
  let firstLine = text.split(/\r?\n/, 1)[0]!.trim().replace(/^RT @[\w]{1,15}:\s+/i, "");
  const returnNote = /:\s+([\p{L}’'-]+) returns[.!]?$/iu.exec(firstLine);
  if (returnNote) {
    const surname = returnNote[1]!.toLowerCase();
    const inPrintedLine = units.some(unit => unit?.complete && (unit.situation === "es_forward" || unit.situation === "es_defense")
      && unit.players?.some(player => player.name?.toLowerCase().split(/\s+/).at(-1) === surname));
    if (!inPrintedLine) return null;
    firstLine = firstLine.slice(0, returnNote.index);
  }
  const fromWarmups = /^(?:a look at (?:the )?)?(#?[\p{L}\p{N} ]+?) (?:lines(?:\/pairs| and (?:D|defense) pair(?:s|ings))? (?:in|from|during|per) warm[- ]?ups?|warm[- ]?up lines)(?: against (?:the )?(#?[\p{L}\p{N} ]+?))?[:.]?$/iu.exec(firstLine);
  if (fromWarmups) {
    const subject = matchupClub(fromWarmups[1]!);
    if (!subject) return null;
    if (!fromWarmups[2]) return subject.id;
    const opponent = matchupClub(fromWarmups[2]);
    return opponent && opponent.id !== subject.id ? subject.id : null;
  }
  const datedRushes = /^(#?[\p{L}\p{N} ]+?) warm[- ]?up line rushes \d{1,2}\/\d{1,2} @ (#?[\p{L}\p{N} ]+?)[:.]?$/iu.exec(firstLine);
  if (!datedRushes) return null;
  const subject = matchupClub(datedRushes[1]!), opponent = matchupClub(datedRushes[2]!);
  return subject && opponent && subject.id !== opponent.id ? subject.id : null;
}

function versusWarmup(text: string) {
  const firstLine = text.split(/\r?\n/, 1)[0]!;
  const heading = /^(?:RT @[\w]{1,15}:[ \t]+)?(#?[\p{L}\p{N} ]+?) ((?:line(?:s| rushes)? in warm[- ]?ups?|warm[- ]?up lines(?: and pairings)?) (?:vs\.?|versus) (?:the )?(#?[\p{L}\p{N} ]+?))(?:[ \t]+@[\w]{1,15})?[:.]?[ \t]*$/iu.exec(firstLine);
  if (!heading) return null;
  const subject = matchupClub(heading[1]!), opponent = matchupClub(heading[3]!);
  if (!subject || !opponent || subject.id === opponent.id) return null;
  const matched = heading[2]!, start = firstLine.indexOf(matched, heading[0].indexOf(heading[1]!)+heading[1]!.length);
  return { subject: subject.shortName, opponent: opponent.shortName, away: false,
    span: { start, end: start + matched.length, text: matched } };
}

/** The team owning the lineup and the team it faces occupy different slots in this heading. */
export function reportedWarmupMatchup(text: string) {
  const heading = /^(?:RT @[\w]{1,15}:[ \t]+)?(#?[\p{L}\p{N} ]+?) (lines? in warm[- ]?ups? (before facing|at) (?:the )?([^\r\n]+?))[.:]?[ \t]*(?:\r?\n|$)/iu.exec(text);
  if (!heading) return versusWarmup(text);
  let subject = heading[1]!, opponent = heading[4]!.trim();
  const away = heading[3]!.toLowerCase() === "at";
  if (away) {
    const clubs = Object.values(teamsInfo);
    const named = (label: string) => clubs.filter(club =>
      warmupTeamLabelMatches(label, club.name, club.shortName, club.abbrev, club.location));
    const visitors = named(subject), hosts = named(opponent);
    if (visitors.length !== 1 || hosts.length !== 1 || visitors[0]!.id === hosts[0]!.id) return null;
    subject = visitors[0]!.shortName;
    opponent = hosts[0]!.shortName;
  }
  const start = heading[0].lastIndexOf(heading[2]!);
  return { subject, opponent, away,
    span: { start, end: start + heading[2]!.length, text: heading[2]! } };
}

export function warmupTeamLabelMatches(label: string, ...names: Array<string | null | undefined>) {
  const normalized = (name: string) => name.toLowerCase().replace(/[\s#]+/g, "");
  return names.some(name => name && normalized(label) === normalized(name));
}
