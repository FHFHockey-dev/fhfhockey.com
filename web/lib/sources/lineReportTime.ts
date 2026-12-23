import { currentStarterHeading } from "./reportedLineupEntry";
import { compareInterpretationVersions } from "./interpretationVersion";
import { teamsInfo } from "lib/teamsInfo";
import { requiresRelativeGameDateReview, type EvidenceSpan, type TweetInterpretation } from "./tweetInterpretation";

// This applies to the date selection only. Keep the classifier version in the immutable report key.
const temporalRevision = "-line-date.2026-11-18.1";

/** Check the game explicitly named in a standalone injury exit, without treating a matchup mention as the subject. */
export function injuryExitConflict(text: string, date: string, teamId: number, gameTeams?: number[]) {
  if (!text || !/\b(?:left|exited)\b/i.test(text)) return null;
  const body = text.replace(/(?:\s+(?:https?:\/\/\S+|pic\.twitter\.com\/\S+))+\s*$/i, "").trim();
  const description = body.replace(/^(?:RT\s+@\w+:\s*)?(?:[\p{L}.’'-]+(?: [\p{L}.’'-]+){0,4}:\s*)?(?:Injury:\s*)?/iu, "");
  const exit = /^[\p{L}’'-]+(?: [\p{L}’'-]+){0,3}(?:\s+\([^()\n]{1,50}\))?\s+(?:left|exited)\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)['’]s\s+game\s+(?:vs\.?|versus|against)\s+(?:the\s+)?(#?[\p{L}. ’'-]+?)\s+and\s+(?:did not|didn['’]t) return[.!]?$/iu.exec(description);
  if (!exit) return null;
  const named = exit[2]!.replace(/^#/, "").toLowerCase();
  const matches = Object.values(teamsInfo).filter(team => [team.abbrev, team.name, team.shortName, team.location]
    .some(label => label?.toLowerCase() === named));
  const opponent = matches.length === 1 ? matches[0]!.id : null;
  if (opponent === teamId) return "assigned_team_named_as_opponent";
  const day = new Date(date + "T12:00:00Z");
  if (Number.isFinite(day.getTime()) && day.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }).toLowerCase() !== exit[1]!.toLowerCase()) {
    return "reported_game_weekday_mismatch";
  }
  if (gameTeams?.length === 2 && opponent != null && !gameTeams.includes(opponent)) return "reported_opponent_mismatch";
  return null;
}

export function lineReportTimeScope(text: string) {
  function priorHeading(line: string): boolean {
    // "From Saturday's game" is retrospective. Another Saturday does not identify that game.
    return /^\s*(?:projected\s+)?(?:lines?|lineups?|pairings?|units?)\s+from\s+(?:the\s+)?(?:(?:last|previous)\s+(?:game|night|\w+day)\b|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:['’]s)?\s+game\b)/i.test(line);
  }
  const sections: { start: number; prior: boolean }[] = [];
  for (const line of text.matchAll(/[^\n]+/g)) {
    const prior = priorHeading(line[0]);
    if (prior || /^\s*(?:(?:today|tonight)(?:['’]s)?\s+(?:projected\s+)?(?:lines?|lineup|matchup|units?|starters?)\b|(?:lines?|lineup|units?|starters?)\s+(?:for\s+)?(?:today|tonight)\b)/i.test(line[0])) {
      sections.push({ start: line.index, prior });
    }
  }
  const historical = sections.some(section => section.prior);
  if (!historical && !requiresRelativeGameDateReview(text)) return null;

  // A later historical heading ends a current lineup, even if the document header says "tonight".
  function current(span: EvidenceSpan, structured: boolean): boolean {
    if (span.start < 0 || span.end <= span.start || text.slice(span.start, span.end) !== span.text) return false;
    if (requiresRelativeGameDateReview(span.text) || span.text.split("\n").some(priorHeading)) return false;
    if (historical && sections.filter(section => section.start <= span.start).at(-1)?.prior) return false;
    if (/\b(today|tonight)\b/i.test(span.text)) return true;
    if (!structured) return false;
    const heading = text.slice(0, span.start).split("\n").filter(line =>
      priorHeading(line) || /\b(today|tonight|tomorrow|yesterday)\b/i.test(line)).at(-1) ?? "";
    return !priorHeading(heading) && !requiresRelativeGameDateReview(heading) && /\b(today|tonight)\b/i.test(heading)
      && /\b(lines?|lineup|units?|pp[12]?|power[ -]?play|pairings?)\b/i.test(heading);
  }

  // A current game bulletin can cite a past practice as the basis for a tentative omission.
  // Carry only the adjoining, fully identified lineup clauses with the explicitly dated starter.
  function currentBulletin(original: TweetInterpretation) {
    if (historical || !/based on yesterday['’]s practice,/iu.test(text)) return null;
    const heading = currentStarterHeading(text);
    if (!heading) return null;
    const events = original.events ?? [];
    const starter = events.find(e => e.kind === "goalie" && e.goalieRole === "starter" && e.teamId
      && (e.state === "projected" || e.state === "confirmed") && current(e.evidence, false)
      && e.evidence.text === heading.text && e.playerName === heading.subject && e.evidence.end === heading.end);
    const omission = events.find(e => e.kind === "participation" && e.modality === "tentative" && e.availability === "uncertain"
      && e.teamId === starter?.teamId && /^Based on yesterday['’]s practice, /iu.test(e.evidence.text));
    if (!starter || !omission || !/^(?:RT @\w+:\s*)?$/u.test(text.slice(0, starter.evidence.start))
      || omission.evidence.start <= starter.evidence.end || text.slice(omission.evidence.start,omission.evidence.end) !== omission.evidence.text) return null;
    const between = text.slice(starter.evidence.end, omission.evidence.start).trim();
    const returning = events.find(e => e.kind === "participation" && e.state === "will_play" && e.teamId === starter.teamId
      && e.evidence.text === between && e.evidence.start > starter.evidence.end && e.evidence.end < omission.evidence.start);
    if (between && !returning) return null;
    const swap = original.changes?.find(c => c.kind === "in_for" && c.situation === "lineup" && !c.unresolved.length
      && c.playersIn.length === 1 && c.playersOut.length === 1 && c.playersIn[0]!.playerId !== c.playersOut[0]!.playerId
      && c.evidence.start > omission.evidence.end && /^\.\s+$/u.test(text.slice(omission.evidence.end,c.evidence.start))
      && text.slice(c.evidence.start,c.evidence.end) === c.evidence.text
      && /^[. ]*(?:(?:https?:\/\/t\.co\/|pic\.twitter\.com\/)[\w]+)?\s*$/u.test(text.slice(c.evidence.end))
      && c.evidence.text === c.playersIn[0]!.evidence.text + " slots in for " + c.playersOut[0]!.evidence.text);
    if (!swap) return null;
    return { heading, teamId: starter.teamId, opening: starter.evidence, swap: swap.evidence,
      spans: [omission.evidence, swap.evidence, ...(returning ? [returning.evidence] : [])] };
  }

  function select(original: TweetInterpretation): TweetInterpretation {
    const spans = currentBulletin(original)?.spans ?? [];
    const admitted = (span: EvidenceSpan) => current(span, false) || spans.some(s => s.start === span.start && s.end === span.end && s.text === span.text);
    const supported = (unit: TweetInterpretation["units"][number]) => Array.isArray(unit.evidence) && unit.evidence.length > 0
      && unit.evidence.every(span => current(span, true));
    const baseVersion = original.version.replace(/-line-date\.\d{4}-\d{2}-\d{2}\.\d+$/, "");
    const revision = baseVersion + temporalRevision;
    return { ...original, version: compareInterpretationVersions(original.version, revision) > 0 ? original.version : revision,
      units: original.units.filter(supported), excludedUnits: original.excludedUnits?.filter(supported),
      events: original.events?.filter(event => admitted(event.evidence)) ?? [],
      changes: original.changes?.filter(change => admitted(change.evidence)),
      unresolved: (original.unresolved ?? []).filter(span => current(span, true)),
      ...(original.unreadRows ? { unreadRows: original.unreadRows.filter(span => current(span, true)) } : {}),
      relationships: original.relationships?.filter(relation => current(relation.evidence, false)) ?? [],
      // A confirmation elsewhere in the document cannot confirm a retained lineup.
      certainty: original.certainty === "confirmed" ? "reported" : original.certainty,
    };
  }
  return { historical, select, current, currentBulletin };
}
