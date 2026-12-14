import { normalizeIdentityName } from "./playerIdentity";
import type { EvidenceSpan } from "./tweetInterpretation";

type ScratchPlayer = { id: number; fullName: string; team_id: number | null };
export type ScratchOccurrence = {
  subject: EvidenceSpan; predicate: EvidenceSpan; evidence: EvidenceSpan; reason: "healthy" | "unspecified";
};

const namePart = "[\\p{Lu}][\\p{L}\\p{M}’'.-]*";
const fullName = namePart + "(?:[ \\t]+(?:(?:van|de|der|den|von|la|le)[ \\t]+)*" + namePart + "){1,3}";
const warmup = "(?:is not (?:taking part in warmups|warming up) and )?";
// "is scratched" is the plain present-tense report of the same decision.
const predicate = "(?:" + warmup + "(?:will be|is) scratched|(?:will be|is) (?:a|the) healthy scratch|are (?:the )?(?:healthy )?scratches)";
const report = new RegExp("(?:^|(?<=[.!;])\\s+|\\n+)\\s*(?:RT @\\w+:\\s*)?(?:#\\w+\\s+)*(?:[FDG] )?(" + fullName
  + ")(?: and (?:[FDG] )?(" + fullName + "))?(?:, who (?:is|has been) (?:day-to-day|week-to-week),)? (" + predicate
  + ")(?: again)?(?: tonight| today)?(?=[ \\t\\u00a0]*(?:[.!](?=\\s|$)|\\n|$|#\\w+\\s*$))", "gu");

export function reportedScratchOccurrences(text: string): ScratchOccurrence[] {
  if (!/\bscratch(?:ed|es)?\b/iu.test(text) || /\b(?:correction|retraction|disregard|misidentified|scratch that)\b/iu.test(text)
    || /(?:^|\n)\s*(?:yesterday|last (?:game|night)|previous game)\s*:/iu.test(text) || /(?:^|\n)[^\n]*(?:yesterday['’]s|last (?:game|night)['’]s|projected lineup|practice lineup|hypothetical)[^\n]*:\s*/iu.test(text)) return [];
  const rows: ScratchOccurrence[] = [];
  for (const clause of text.matchAll(report)) {
    const first = clause[1]!, second = clause[2], verb = clause[3]!;
    if (Boolean(second) !== verb.startsWith("are ")) continue;
    const firstAt = clause.index! + clause[0].indexOf(first);
    const verbAt = clause.index! + clause[0].lastIndexOf(verb);
    const stop = verbAt + verb.length;
    const evidence = { start: firstAt, end: stop, text: text.slice(firstAt, stop) };
    const phrase = { start: verbAt, end: stop, text: verb };
    const names = [{ text: first, start: firstAt }];
    if (second) names.push({ text: second, start: text.indexOf(second, firstAt + first.length) });
    for (const subject of names) {
      const surname = subject.text.split(/\s+/u).at(-1)!.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
      const reversal = new RegExp("(?:\\b" + surname + "\\b|\\b(?:he|both|they)\\b)\\s+(?:is in tonight|will (?:play|start|dress)|(?:is|are|will be) (?:actually |now )?in the lineup|(?:is not|isn['’]t|will not be|won['’]t be) (?:a healthy scratch|scratched))\\b", "iu");
      if (reversal.test(text)) continue;
      rows.push({ subject: { ...subject, end: subject.start + subject.text.length }, predicate: phrase, evidence,
        reason: verb.includes("healthy") ? "healthy" : "unspecified" });
    }
  }
  return rows;
}

export function selectReportedScratches(mentions: ScratchOccurrence[], roster: readonly ScratchPlayer[], teamId: number | null,
  reviewSpans: readonly Pick<EvidenceSpan, "start" | "end">[] = []) {
  return mentions.flatMap(mention => {
    if (reviewSpans.some(span => span.start < mention.subject.end && mention.subject.start < span.end)) return [];
    const name = normalizeIdentityName(mention.subject.text);
    const matches = roster.filter(p => normalizeIdentityName(p.fullName) === name);
    const player = matches[0];
    if (!player || !Number.isSafeInteger(player.id) || player.id <= 0 || !player.team_id
      || teamId != null && teamId !== player.team_id || matches.some(p => p.id !== player.id || p.team_id !== player.team_id)) return [];
    return [{ ...mention, playerId: player.id, playerName: player.fullName, teamId: player.team_id }];
  });
}

export type ReportedScratch = ReturnType<typeof selectReportedScratches>[number];

export const scratchLabel = (reason: ScratchOccurrence["reason"]) => reason === "healthy" ? "Reported healthy scratch" : "Reported scratch";
