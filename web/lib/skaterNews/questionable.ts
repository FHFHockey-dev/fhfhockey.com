import { normalizeIdentityName } from "lib/sources/playerIdentity";
import type { TweetNewsAutomationReviewRow } from "lib/sources/tweetNewsAutomation";
import type { TweetNewsRosterEvidence } from "lib/sources/tweetNewsRosterEvidence";
import type { TweetInterpretation } from "lib/sources/tweetInterpretation";
import { reasons, type Cue, type SkaterNote } from "./availability";
import { skaterOriginal } from "./original";

// Match a whole clause. An unrecognized subject or qualifier holds the entire new reading.
const phrases: [Cue, RegExp][] = [
  ["decision", /^(?:is |are )?(?:a )?game[- ]time decisions?(?: with an injury)?$/i],
  ["questionable", /^(?:is |are )?questionable(?: (?:for )?tonight)?$/i],
  ["option", /^(?:is |are )?(?:an )?options? (?:for )?tonight$/i],
  ["day_to_day", /^(?:is |are )?day[- ]to[- ]day$/i],
  ["practice", /^(?:(?:is |are )?back at practice|returned to practice)(?: today)?$/i],
  ["out", /^(?:will not|won['’]t) play(?: tonight)?$/i],
  ["out", /^(?:is |are |remains? |(?:is |are )?still |(?:is |are )?ruled )out(?: tonight| for (?:the |tonight's )?game)?$/i],
  ["ir", /^(?:is |are |was |were )?(?:placed )?on (?:IR|injured reserve)$/i],
  ["return", /^(?:(?:is |are )?(?:returning|returns?) to (?:the )?lineup|(?:was |were )?activated (?:from|off) IR)(?: tonight)?$/i],
];
export function skaterNotes(row: TweetNewsAutomationReviewRow, roster: TweetNewsRosterEvidence, sourceUrl: string | null,
  nowIso: string, verifiedUnits: number[], moves: { move: string; playerId: number }[] = []): SkaterNote[] {
  const original = skaterOriginal(row, roster, sourceUrl, nowIso);
  if (!original) return [];
  const reading = row.metadata?.retainedInterpretation as TweetInterpretation;
  if (reading.unresolved?.length || reading.unreadRows?.length || reading.excludedUnits?.length) return [];
  const notes: SkaterNote[] = [];
  const add = (player: typeof roster.players[number], cue: Cue) => {
    notes.push({ playerId: player.id, name: player.fullName, position: player.position!, teamId: original.teamId,
      club: original.club, cue, reason: reasons[cue], id: original.id, author: original.author, url: original.url,
      publishedAt: original.publishedAt, date: original.date, gameId: original.gameId, endRule: original.gameId ? "game" : "historical" });
  };

  if (moves.length) {
    // Only the club moves the existing writer already verified and linked.
    for (const move of moves) {
      const player = roster.players.find(p => p.id === move.playerId);
      if (player && move.move === "placed_on_ir") add(player, "ir");
      if (player && move.move === "activated_off_ir") add(player, "return");
    }
    return notes;
  }
  if (reading.units?.length) {
    if (!original.gameId || reading.context !== "game" || reading.lineContext?.context === "practice"
      || reading.lineContext?.phase === "in_game" || verifiedUnits.length !== reading.units.length
      || /\b(?:practice|morning skate|yesterday|tomorrow|last night)\b/i.test(roster.text)) return [];
    for (const unit of reading.units) {
      const size = unit.situation === "pp" ? 5 : unit.situation === "es_forward" ? 3 : unit.situation === "es_defense" ? 2 : 0;
      if (!size || unit.players.length !== size) return [];
      for (const slot of unit.players) {
        const player = roster.players.find(p => p.id === slot.playerId);
        if (!player || notes.some(n => n.playerId === player.id)) return [];
        add(player, unit.situation === "pp" ? "power_play" : "line");
      }
    }
  } else {
    if (roster.clubFromFullNames) return [];
    for (const part of roster.text.split(/[.;!\n]+|,\s+(?:and |but )?/i).map(s => s.trim()).filter(Boolean)) {
      const words = part.split(/\s+/);
      let cue: Cue | undefined;
      let split = 1;
      for (; split < words.length; split++) {
        const remainder = words.slice(split).join(" ");
        cue = phrases.find(([, pattern]) => pattern.test(remainder))?.[0];
        if (cue) break;
      }
      if (!cue) return [];
      for (const subject of words.slice(0, split).join(" ").split(/ (?:and|&) /i)) {
        const name = normalizeIdentityName(subject);
        const matches = original.dated.filter(([, full, last, , , ...aliases]) =>
          [full, last, ...aliases].some(value => value && normalizeIdentityName(value) === name));
        if (!name || matches.length !== 1) return [];
        const player = roster.players.find(p => String(p.id) === matches[0]![0]);
        if (!player || notes.some(n => n.playerId === player.id)) return [];
        add(player, cue);
      }
    }
  }
  return notes.length === roster.players.length ? notes : [];
}
