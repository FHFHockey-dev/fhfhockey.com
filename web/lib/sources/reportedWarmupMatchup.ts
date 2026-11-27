import { teamsInfo } from "lib/teamsInfo";

/** The team owning the lineup and the team it faces occupy different slots in this heading. */
export function reportedWarmupMatchup(text: string) {
  const heading = /^(?:RT @[\w]{1,15}:[ \t]+)?(#?[\p{L}\p{N} ]+?) (lines? in warm[- ]?ups? (before facing|at) (?:the )?([^\r\n]+?))[.:]?[ \t]*(?:\r?\n|$)/iu.exec(text);
  if (!heading) return null;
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
