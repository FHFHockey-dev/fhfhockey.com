/** The team owning the lineup and the team it faces occupy different slots in this heading. */
export function reportedWarmupMatchup(text: string) {
  const heading = /^(?:RT @[\w]{1,15}:[ \t]+)?(#?[\p{L}\p{N} ]+?) (lines? in warm[- ]?ups? before facing (?:the )?([^\r\n]+?))[.:]?[ \t]*(?:\r?\n|$)/iu.exec(text);
  if (!heading) return null;
  const start = heading[0].lastIndexOf(heading[2]!);
  return { subject: heading[1]!, opponent: heading[3]!.trim(),
    span: { start, end: start + heading[2]!.length, text: heading[2]! } };
}

export function warmupTeamLabelMatches(label: string, ...names: Array<string | null | undefined>) {
  const normalized = (name: string) => name.toLowerCase().replace(/[\s#]+/g, "");
  return names.some(name => name && normalized(label) === normalized(name));
}
