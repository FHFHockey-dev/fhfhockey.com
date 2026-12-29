import { lineSnapshotFlags } from "lib/lines/types";
import { isNewsRelayAccount } from "lib/newsFeed";
import { tweetPipelineFlags } from "lib/sources/tweetInterpretation";
import { latestReports, readSkaterNotes, SKATER_NEWS_START, type TeamAvailability } from "./availability";

const limit = 301;
type TeamCard = { id: string; published_at: string; updated_at: string; notes: unknown };

/** Page-generation evidence only. The active game and its clock come from the existing Lines response. */
export async function readTeamAvailability(client: { from(table: string): any }, teamId: number): Promise<TeamAvailability | null> {
  const now = Date.now();
  if (!lineSnapshotFlags().entryServing || !tweetPipelineFlags().publishing || !(now >= SKATER_NEWS_START)
    || !Number.isSafeInteger(teamId) || teamId <= 0) return null;
  const asOf = new Date(now).toISOString();
  const since = new Date(Math.max(SKATER_NEWS_START, now - 14 * 86_400_000)).toISOString();
  try {
    const { data, error, count } = await client.from("news_feed_items")
      .select("id,published_at,updated_at,notes:metadata->skaterAvailabilityV1", { count: "exact" })
      .eq("card_status", "published").eq("team_id", teamId)
      .gte("published_at", since).lte("published_at", asOf)
      .order("published_at", { ascending: false }).limit(limit);
    if (error || !Array.isArray(data) || data.length !== count || count >= limit) return null;
    const cards = [];
    let complete = true;
    for (const row of data as TeamCard[]) {
      const notes = readSkaterNotes(row.notes);
      if ((row.notes != null && !notes.length) || notes.some(n => n.teamId !== teamId || isNewsRelayAccount(n.author))) return null;
      if (!notes.length) complete = false;
      cards.push({ id: row.id, published_at: row.published_at, updated_at: row.updated_at, notes });
    }
    const reports = latestReports(cards, asOf, count, limit).filter(report => complete || report.cue !== "practice");
    return reports.length ? { asOf, reports } : null;
  } catch {
    return null;
  }
}
