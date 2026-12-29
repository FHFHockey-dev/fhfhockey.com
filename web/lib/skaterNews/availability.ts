import { timestampMicros } from "lib/projections/evidenceTime";
import { REMAINS_OUT_SINCE } from "lib/sources/remainsOutStart";
import { tweetPublicationFromUrl } from "lib/sources/tweetPublicationTime";
import { teamsInfo } from "lib/teamsInfo";

// RC moves activation forward before a later launch. Never admit an older original on a later relay.
export const SKATER_NEWS_START = Math.max(Date.parse("2027-01-01T05:00:00.000Z"), Date.parse(REMAINS_OUT_SINCE));
export const skaterPositions = ["C", "L", "R", "LW", "RW", "D"];

export const reasons = {
  out: "Reported out", ir: "Injured reserve", return: "Confirmed return", line: "Game lines", power_play: "Power play",
  decision: "Game-time decision", option: "An option tonight", questionable: "Questionable",
  day_to_day: "Day-to-day", practice: "Back at practice",
};
export type Cue = keyof typeof reasons;
export type SkaterNote = {
  playerId: number; name: string; position: string; teamId: number; club: string;
  id: string; author: string; url: string; publishedAt: string; date: string;
  gameId: number | null; endRule: "game" | "historical"; cue: Cue; reason: string;
};

export function tentative(cue: Cue) {
  return cue === "decision" || cue === "questionable" || cue === "option" || cue === "practice" || cue === "day_to_day";
}

export type HistoryCard = { id: string; published_at: string | null; updated_at: string; notes: SkaterNote[] };
export type TeamAvailability = { asOf: string; reports: StatusReport[] };
export type StatusReport = SkaterNote & { status: "Out" | "Back" | "Questionable" };
const eastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

// Treat the JSON field as untrusted. Never forward a metadata object, arbitrary text or an unverified link.
export function readSkaterNotes(value: unknown): SkaterNote[] {
  if (!Array.isArray(value)) return [];
  const notes: SkaterNote[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || entry.revoked || entry.disputed) return [];
    const { playerId, name, position, teamId, club, id, author, url, publishedAt, date, gameId, endRule, cue, reason } = entry as SkaterNote;
    if (!Number.isSafeInteger(playerId) || playerId <= 0 || typeof name !== "string" || !/^[\p{L}\p{M} .’'-]{2,90}$/u.test(name)
      || !skaterPositions.includes(position) || typeof club !== "string" || !Number.isSafeInteger(teamId) || teamsInfo[club]?.id !== teamId
      || typeof id !== "string" || !/^\d{15,20}$/.test(id) || typeof author !== "string" || !/^\w{1,15}$/.test(author)
      || typeof url !== "string" || url.toLowerCase() !== "https://x.com/" + author + "/status/" + id
      || typeof publishedAt !== "string" || tweetPublicationFromUrl(url) !== publishedAt || !(Date.parse(publishedAt) >= SKATER_NEWS_START)
      || date !== eastern.format(new Date(publishedAt)) || typeof cue !== "string" || !Object.hasOwn(reasons, cue) || reason !== reasons[cue]
      || !(gameId === null ? endRule === "historical" : Number.isSafeInteger(gameId) && gameId > 0 && endRule === "game")
      || notes.some(n => n.id !== id || n.teamId !== teamId || n.gameId !== gameId || n.playerId === playerId)) return [];
    notes.push({ playerId, name, position, teamId, club, id, author, url, publishedAt, date, gameId, endRule, cue, reason });
  }
  return notes;
}

function status(cue?: Cue) {
  if (cue === "out" || cue === "ir") return "Out";
  if (cue === "line" || cue === "power_play" || cue === "return") return "Back";
  if (cue && cue !== "practice") return "Questionable";
  return null;
}

// Only the latest distinct original can speak for a skater. A practice report consumes
// the preceding state, even if uncertainty prevents us from showing anything in its place.
export function latestReports(cards: HistoryCard[], asOf: string, count: number | null, limit: number): StatusReport[] {
  const cutoff = timestampMicros(asOf);
  if (cutoff == null || cards.length !== count || cards.length >= limit || new Set(cards.map(c => c.id)).size !== count) return [];
  const groups = new Map<string, Map<string, SkaterNote>>();
  const originals = new Map<string, string>();
  for (const card of cards) {
    const published = timestampMicros(card.published_at ?? ""), updated = timestampMicros(card.updated_at);
    if (!card.id || published == null || updated == null || published > updated || updated > cutoff) return [];
    const identity = JSON.stringify(card.notes);
    for (const note of card.notes) {
      if (timestampMicros(note.publishedAt)! > published) return [];
      if (originals.has(note.id) && originals.get(note.id) !== identity) return [];
      originals.set(note.id, identity);
      if (note.gameId == null) continue;
      const key = [note.teamId, note.date, note.gameId, note.playerId].join("/");
      const entries = groups.get(key) ?? new Map<string, SkaterNote>();
      entries.set(note.id, note);
      groups.set(key, entries);
    }
  }
  const result: StatusReport[] = [];
  for (const group of groups.values()) {
    const [last, prior, third] = [...group.values()].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
    if (!last || last.publishedAt === prior?.publishedAt) continue;
    // A game unit can reverse an availability concern, but listing someone who
    // never had one is not a return. Keep the entire unit in the history above.
    if ((last.cue === "line" || last.cue === "power_play") && ![...group.values()].some(n =>
      status(n.cue) === "Out" || status(n.cue) === "Questionable")) continue;
    const current = status(last.cue);
    if (current) result.push({ ...last, status: current });
    else if (prior && prior.publishedAt !== third?.publishedAt && status(prior.cue) === "Out") {
      result.push({ ...last, status: "Questionable" });
    }
  }
  return result;
}
