import type { TweetNewsRosterEvidence } from "./tweetNewsRosterEvidence";
import { normalizeIdentityName } from "./playerIdentity";
import { lineReportTimeScope } from "./lineReportTime";
import { teamsInfo, teamHashtagsByAbbreviation } from "../teamsInfo";
import { disputedPowerPlayText, fiveForwardWorkHeading, reportedPowerPlayPenalty, type TweetInterpretation } from "./tweetInterpretation";

/** Separate the governing PP headings from the player rows without changing their source coordinates. */
export function readNumberedPowerPlayReport(text: string, verifiedRepostAuthor?: string | null) {
  if (disputedPowerPlayText.test(text)) return null;
  const prefix = /^RT @([A-Za-z0-9_]{1,15}):[ \t]*/i.exec(text);
  if (prefix && prefix[1]!.toLowerCase() !== verifiedRepostAuthor?.toLowerCase()) return null;
  const offset = prefix?.[0].length ?? 0;
  const headings = [...text.slice(offset).matchAll(/^[ \t]*(PP[ \t]*([12]))(?:[ \t]*(?::|--|\)|\(2[ \t]+D\)[ \t]*:)|[ \t]+is\b|(?=[ \t]*\r?$))/gim)];
  if (!headings.length || new Set(headings.map(h => h[2])).size !== headings.length) return null;
  const lead = text.slice(offset, offset + headings[0]!.index).trim();
  const penalty = reportedPowerPlayPenalty(text);
  let club: RegExpExecArray | null = null;
  if (penalty) {
    club = /\band the ([\w .'-]+?) PP will get another look[.!]?$/i.exec(lead)
      ?? /\bagainst\s+(#\w+)\b/i.exec(lead)
      ?? /\bso\s+(#\w+)\s+will get the (?:first |next )?power play\b/i.exec(lead)
      ?? /^(?:\d+[-–]\d+\s+)(#\w+)\./i.exec(lead);
  } else if (lead) {
    club = /^(#?[\w .-]+?)(?:['’]s)?\s+power[ -]play\s+(?:units|lines)\s*:?$/i.exec(lead)
      ?? /^PP units for the ([\w .'-]+?) at practice\s*:?$/i.exec(lead)
      ?? fiveForwardWorkHeading(text);
  }
  // These leads supply neither a club nor a session. The bare "1)" never designates a PP1.
  const personnelLead = /^New look power plays with [\p{Lu}][\p{L}’'-]* and [\p{Lu}][\p{L}’'-]* out:$/u.test(lead);
  const unlabelledFive = headings.length === 1 && headings[0]![2] === "2"
    && /^1\)[ \t]*[\p{Lu}][\p{L}’'-]*(?:,[ \t]*[\p{Lu}][\p{L}’'-]*){4}$/u.test(lead);
  if (lead && !club && !personnelLead && !unlabelledFive) return null;
  const label = club?.[1];
  const footer = /\r?\n[ \t]*(#\w+(?:[ \t]+#\w+)*)[ \t]*\s*$/u.exec(text);
  const tags = [...lead.matchAll(/#\w+/g), ...(footer?.[1].matchAll(/#\w+/g) ?? [])].map(m => m[0].toLowerCase());
  const teams = Object.values(teamsInfo).filter(team => {
    if (!label) return false;
    const names = [team.abbrev, team.name, team.shortName];
    if (team.abbrev === "COL") names.push("Avs");
    const hashtags = [`#${team.abbrev}`, ...(teamHashtagsByAbbreviation[team.abbrev] ?? [])].map(t => t.toLowerCase());
    // A market name alone can also describe another league. Require its NHL tag on this report.
    if (team.location && tags.some(t => hashtags.includes(t))) names.push(team.location);
    if (team.abbrev === "COL") hashtags.push("#avs");
    return [...names, ...hashtags].some(n => n.toLowerCase() === label.toLowerCase()) && tags.every(t => hashtags.includes(t));
  });
  if ((label || footer) && teams.length !== 1) return null;
  const phase = penalty ? "in_game" as const : /\bat practice\s*:?$/i.test(lead) ? "practice" as const : "unspecified" as const;
  const sections = headings.map((match, i) => {
    const start = offset + match.index + match[0].indexOf(match[1]!);
    return { number: Number(match[2]), heading: { start, end: start + match[1]!.length, text: match[1]! },
      bodyStart: offset + match.index + match[0].length, end: headings[i + 1] ? offset + headings[i + 1]!.index : footer?.index ?? text.length };
  });
  const start = club && label ? text.indexOf(lead, prefix?.[0].length ?? 0) + club.index + club[0].indexOf(label) : -1;
  return { teamId: teams[0]?.id ?? null, clubSpan: label ? { start, end: start + label.length, text: label } : null, phase, sections };
}

/** Require five distinct, exact printed names accounting for the whole numbered section. */
export function printedPowerPlayUnits(text: string, reading: Pick<TweetInterpretation, "units">, report: NonNullable<ReturnType<typeof readNumberedPowerPlayReport>>) {
  return report.sections.flatMap(section => {
    const units = reading.units.filter(u => u?.situation === "pp" && u.explicitNumber && u.number === section.number);
    const unit = units[0];
    if (units.length !== 1 || !unit?.complete || unit.group || !Array.isArray(unit.evidence) || unit.evidence.length !== 5 || !Array.isArray(unit.players) || unit.players.length !== 5
      || unit.players.some(p => !Number.isSafeInteger(p?.playerId) || typeof p.name !== "string")
      || new Set(unit.players.map(p => p.playerId)).size !== 5) return [];
    let cursor = section.bodyStart;
    const separators = (s: string) => /^[\s,&|\-–—]*$/u.test(s.replace(/&amp;/g, "&"));
    const names = [];
    for (const span of unit.evidence) {
      if (!span || !Number.isInteger(span.start) || !Number.isInteger(span.end) || typeof span.text !== "string" || span.start < cursor || span.end <= span.start || span.end > section.end || text.slice(span.start, span.end) !== span.text
        || !separators(text.slice(cursor, span.start))) return [];
      // Older and current row interpretations may include a spaced dash after the name.
      // Verify the stored span above, then use only the printed name to join the identity occurrence.
      const name = span.text.replace(/\s+[-–—−]$/u, "");
      if (!name) return [];
      names.push({ start: span.start, end: span.start + name.length, text: name });
      cursor = span.start + name.length;
    }
    const remaining = text.slice(cursor, section.end).replace(/\s+https:\/\/t\.co\/[A-Za-z0-9]+\s*$/, "");
    // The Colorado practice original puts a separate PK assignment between the two PP fives.
    const pkAside = report.phase === "practice" && /^[ \t]*\r?\n[ \t]*\p{Lu}[\p{L}’'-]* is on the PK\.?\s*$/u.test(remaining);
    return separators(remaining) || pkAside ? [{ unit: { ...unit, evidence: names }, heading: section.heading }] : [];
  });
}

/** Source-card personnel. The report can establish play in progress independently of a verified game ID. */
export function unboundPowerPlayPersonnel(text: string, reading: Partial<TweetInterpretation> | undefined, team: number | null,
  author: string | null | undefined, publishedAt: string | null, receivedAt: string | null,
  reviewRoster?: Pick<TweetNewsRosterEvidence, "players" | "reviewSpans">, phase: "unspecified" | "in_game" = "unspecified") {
  if (!team || !author || !publishedAt || !receivedAt || !(Date.parse(receivedAt) >= Date.parse(publishedAt))
    || reading?.identityContext?.basis !== "publication_roster"
    || !reading.identityContext.sourcePublishedAt || Math.floor(Date.parse(reading.identityContext.sourcePublishedAt) / 1000) !== Math.floor(Date.parse(publishedAt) / 1000)
    || typeof reading.rosterRevision !== "string" || !Array.isArray(reading.units) || !Array.isArray(reading.unresolved)) return [];
  if (phase === "unspecified" ? reading.context !== "unknown" || reading.lineContext?.context
    : !["unknown", "game"].includes(reading.context ?? "") || reading.lineContext?.context !== "game"
      || reading.lineContext.phase !== "in_game" || reading.units.some(unit => unit?.situation !== "pp")
      || lineReportTimeScope(text)?.historical) return [];
  const report = readNumberedPowerPlayReport(text, author);
  if (!report || report.phase !== phase || (phase === "in_game" || report.teamId !== null) && report.teamId !== team) return [];
  const members = reading.rosterRevision.split("|").map(entry => entry.split(":"))
    .filter(([, , , club, position]) => Number(club) === team && ["C","L","R","LW","RW","F","D"].includes(position ?? ""));
  return printedPowerPlayUnits(text, { units: reading.units }, report).flatMap(({ unit }) => {
    if (reading.unresolved!.some(issue => issue?.situation === "pp" && (issue.number == null || issue.number === unit.number))) return [];
    const supported = unit.players.every((player, i) => {
      const span = unit.evidence[i]!;
      if (reviewRoster) {
        if (reviewRoster.reviewSpans.some(issue => issue.start < span.end && span.start < issue.end)) return false;
        const subject = reviewRoster.players.filter(member => member.id === player.playerId);
        if (subject.length !== 1 || subject[0]!.team_id !== team || subject[0]!.fullName !== player.name) return false;
      }
      const token = normalizeIdentityName(span.text);
      const matches = members.filter(([, fullName, surname]) => {
        if ([fullName, surname].some(name => name && normalizeIdentityName(name) === token)) return true;
        return phase === "in_game" && /^\p{Lu}\.\s+\p{L}/u.test(span.text) && fullName && surname
          && normalizeIdentityName(fullName[0] + " " + surname) === token;
      });
      return matches.length === 1 && Number(matches[0]![0]) === player.playerId && matches[0]![1] === player.name;
    });
    return supported ? [{ number: unit.number!, players: unit.players }] : [];
  });
}
