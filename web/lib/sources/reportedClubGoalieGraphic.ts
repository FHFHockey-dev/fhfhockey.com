import { timestampMicros } from "lib/projections/evidenceTime";
import { teamsInfo } from "lib/teamsInfo";
import { buildRowGoalies, type LinesCccIftttEventInput, type ParsedLinesCccSource } from "./linesCccIngestion";
import type { RosterNameEntry, TeamDirectoryEntry } from "./lineupSourceIngestion";
import { normalizeIdentityName } from "./playerIdentity";
import { sourceLocalDate } from "lib/lines/binding";
import type { TweetInterpretation } from "./tweetInterpretation";
import type { TweetPlayerEvent } from "./tweetPlayerEvents";
import { verifiedFxSnapshotUrl } from "./tweetSourceDirectory";

export type ClubGoalieGraphic = {
  alt: string;
  attachmentKnownAt: string;
  shadowReceiptId: string;
  queueReceiptId: string;
  originalId: string;
  scheduledStart: string;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const original = /^https:\/\/x\.com\/penguins\/status\/(\d{15,25})$/iu;
const account = "gamedaylines";
const teamId = teamsInfo.PIT.id;

export function clubGoalieGraphicWindowOpen(graphic: ClubGoalieGraphic, instant: number): boolean {
  return instant < Date.parse(graphic.scheduledStart);
}

function caption(text: string) {
  const body = text.replace(/^RT @penguins: /i, "").trim();
  const match = /^(?:How we['’]re lining up in ([\p{L} ]+)\.\s+#LetsGoPens|Lines for tonight['’]s game in ([\p{L} ]+)\s+👇|Tonight['’]s lines\s+👇|Hockey\s+🔜!)\s+https:\/\/t\.co\/[A-Za-z\d]+$/iu.exec(body);
  return match ? { body, namedLocation: match[1] ?? match[2] } : null;
}

function readAlt(alt: string) {
  if (typeof alt !== "string" || alt.length > 750) return null;
  const rows = alt.trimEnd().split("\n");
  if (rows.length !== 9 || !/^Lineup that reads:?$/u.test(rows[0]!)) return null;
  const name = String.raw`[\p{L}][\p{L}\p{M}'’ .-]*?`;
  const sides = rows.slice(1, -1);
  if (sides.some((row, i) => row.split("-").length !== (i < 4 ? 3 : 2)
    || !row.split("-").every(part => part.trim() && /^[\p{L}\p{M}'’ .]+$/u.test(part)))) return null;
  const footer = new RegExp(`^(${name}) backed(?: up)? by (${name})$`, "u").exec(rows[8]!);
  if (!footer || normalizeIdentityName(footer[1]!) === normalizeIdentityName(footer[2]!)) return null;
  const start = alt.lastIndexOf(rows[8]!);
  return { names: [footer[1]!, footer[2]!], evidence: { start, end: start + rows[8]!.length, text: rows[8]! } };
}

function matchLocation(location: string | undefined, opponent: number) {
  if (!location) return true;
  const other = Object.values(teamsInfo).find(club => club.id === opponent);
  return [other?.name, other?.shortName].some(name => name && (name === location || name.startsWith(location + " ")));
}

/** Revalidate the exact ordered native role footer separately from the authored post body. */
export function matchesClubGoalieGraphic(text: string, proof: ClubGoalieGraphic, events: readonly TweetPlayerEvent[],
  id: number, date: string, published: string, received: string, url: string | null, opponent: number) {
  const body = caption(text), roles = readAlt(proof?.alt);
  const known = timestampMicros(proof?.attachmentKnownAt ?? ""), seen = timestampMicros(received), posted = timestampMicros(published);
  if (!body || !roles || id !== teamId || !matchLocation(body.namedLocation, opponent)
    || !url || original.exec(url)?.[1] !== proof.originalId || !uuid.test(proof.shadowReceiptId) || !uuid.test(proof.queueReceiptId)
    || seen == null || known == null || posted == null || known < posted || seen < known || sourceLocalDate(published, "America/New_York") !== date
    || events.length !== 2 || events[0]?.playerId === events[1]?.playerId) return false;
  return roles.names.every((printed, index) => {
    const event = events.find(e => e.goalieRole === (index === 0 ? "starter" : "backup"));
    return event?.goalieNamedBackupPair && event.kind === "goalie" && event.state === "confirmed" && event.modality === "affirmative"
      && event.teamId === id && !event.reviewReason && !event.observation && event.effectiveDate === date
      && event.times?.observation === published && event.evidence?.text === roles.evidence.text
      && event.evidence.start === roles.evidence.start && event.evidence.end === roles.evidence.end
      && [event.playerName, event.playerName.split(" ").at(-1)].some(name => name && normalizeIdentityName(name) === normalizeIdentityName(printed));
  });
}

type QueueEvent = LinesCccIftttEventInput & { source_key?: string };
type GraphicStatus = { id?: unknown; url?: unknown; quote?: unknown; reply?: unknown; replying_to?: unknown;
  replying_to_status?: unknown; replying_to_status_id?: unknown; replying_to_handle?: unknown;
  repost_wrapper_id?: unknown; reposted_by?: { screen_name?: string }; author?: { screen_name?: string };
  raw_text?: { text?: unknown }; media?: { all?: { altText?: unknown; alt_text?: unknown }[] } };

/** The same native payload identity is required for fresh qualification and durable recovery. */
export function nativeClubGoalieGraphicInput(source: ParsedLinesCccSource) {
  const url = verifiedFxSnapshotUrl(source), id = url && original.exec(url)?.[1];
  const fx = source.rawPayload?.fx as GraphicStatus | undefined;
  const eventId = source.metadata?.iftttEventId;
  if (!id || typeof eventId !== "string" || !uuid.test(eventId)
    || typeof source.metadata?.iftttSourceAccount !== "string" || source.metadata.iftttSourceAccount.toLowerCase() !== account
    || source.metadata?.iftttSource !== "fxtwitter" || source.primaryTextSource !== "ifttt_text" || source.quotedTweetId
    || source.rawPayload?.quote || fx?.id !== id || fx.quote || fx.reply || fx.replying_to || fx.replying_to_status
    || fx.replying_to_status_id || fx.replying_to_handle || fx.repost_wrapper_id
    || fx.author?.screen_name?.toLowerCase() !== "penguins" || fx.reposted_by?.screen_name?.toLowerCase() !== account
    || timestampMicros(source.observedAt ?? "") == null) return null;
  const text = source.enrichedText ?? source.rawText ?? "";
  const body = caption(text);
  const media = Array.isArray(fx.media?.all) ? fx.media.all : [];
  const alts = media.map(item => item?.altText ?? item?.alt_text)
    .filter((alt): alt is string => typeof alt === "string" && Boolean(alt.trim()));
  return url && body && body.body === fx.raw_text?.text
    ? { id, eventId, url, body, text, alts, mediaCount: media.length } : null;
}

export async function qualifyClubGoalieGraphic(supabase: any, event: QueueEvent, source: ParsedLinesCccSource,
  teams: TeamDirectoryEntry[], dated: Map<number, RosterNameEntry[]> | undefined, rosterPublishedAt: string | undefined,
  gameIdByTeamId: Map<number, number>): Promise<ParsedLinesCccSource> {
  const published = source.tweetPostedAt;
  if (!dated || !published || !rosterPublishedAt || timestampMicros(rosterPublishedAt) !== timestampMicros(published)
    || event.source_key !== account || event.source !== "fxtwitter" || source.observedAt !== event.received_at
    || source.nhlFilterStatus === "rejected_non_nhl") return source;
  const native = nativeClubGoalieGraphicInput(source);
  const reading = source.metadata?.interpretation as TweetInterpretation | undefined;
  if (!native || native.eventId !== event.id || native.url?.toLowerCase() !== event.link_to_tweet?.toLowerCase()
    || !reading || reading.units.length || reading.events?.length || reading.context === "practice"
    || reading.identityContext?.basis !== "publication_roster" || reading.identityContext.sourcePublishedAt !== published
    || sourceLocalDate(published, "America/New_York") !== source.snapshotDate) return source;
  const { id, body, alts, mediaCount } = native;
  const [alt] = alts;
  const roles = alt && readAlt(alt);
  if (mediaCount !== 1 || !alt || alts.length !== 1 || !roles) return source;
  const goalies = roles.names.map(name => [...dated.values()].flat().filter(player => player.position === "G"
    && [player.lastName, player.fullName].some(x => normalizeIdentityName(x) === normalizeIdentityName(name))));
  if (goalies.some(hit => hit.length !== 1 || hit[0]?.teamId !== teamId)) return source;
  const ordered = goalies.map(hits => hits[0]!);
  const team = teams.find(club => club.id === teamId);
  const gameId = gameIdByTeamId.get(teamId);
  if (!gameId || !team || Math.floor(gameId / 10000) % 100 !== 2 || ordered[0]!.playerId === ordered[1]!.playerId) return source;
  const [{data: shadow, error: shadowError}, {data: game, error: gameError}] = await Promise.all([
    supabase.from("x_timeline_shadow_posts").select("id,tweet_id,author_handle,full_text,media_alt_texts,tweet_created_at,first_seen_at")
      .eq("source_key", account).eq("tweet_id", id).maybeSingle(),
    supabase.from("games").select("id,date,type,seasonId,startTime,homeTeamId,awayTeamId").eq("id", gameId).maybeSingle(),
  ]);
  // A failed authoritative read must leave the claimed job retryable.
  if (shadowError) throw shadowError;
  if (gameError) throw gameError;
  const seen = timestampMicros(event.received_at), posted = timestampMicros(published);
  const known = timestampMicros(shadow?.first_seen_at ?? ""), kickoff = timestampMicros(game?.startTime ?? "");
  const firstSeen = timestampMicros(typeof event.raw_payload.first_seen_at === "string" ? event.raw_payload.first_seen_at : "");
  const other = game?.homeTeamId === teamId ? game?.awayTeamId : game?.awayTeamId === teamId ? game?.homeTeamId : null;
  if (!shadow || !game || game.id !== gameId || game.date !== source.snapshotDate
    || game.type !== 2 || !other || gameIdByTeamId.get(other) !== gameId || !matchLocation(body.namedLocation, other)
    || posted == null || known == null || seen == null || kickoff == null || known < posted || seen < known || seen >= kickoff
    || Date.now() < Number(seen) / 1000 || Date.now() >= Number(kickoff) / 1000
    || firstSeen !== known || !uuid.test(shadow.id) || shadow.tweet_id !== id || shadow.author_handle?.toLowerCase() !== "penguins"
    || shadow.full_text !== body.body || timestampMicros(shadow.tweet_created_at) !== posted
    || !Array.isArray(shadow.media_alt_texts) || shadow.media_alt_texts.length !== 1 || shadow.media_alt_texts[0] !== alt) return source;
  const {data: roster, error} = await supabase.from("nhl_api_game_roster_spots")
    .select("player_id,game_id,created_at,updated_at,source_play_by_play_hash").eq("team_id", teamId)
    .in("player_id", ordered.map(player => player.playerId)).eq("season_id", game.seasonId)
    .eq("position_code", "G").lt("game_date", game.date).lte("created_at", published).lte("updated_at", published)
    .order("game_date", { ascending: false }).limit(24);
  if (error) throw error;
  if (!Array.isArray(roster)) throw new Error("Club goalie roster read was incomplete.");
  if (Date.now() >= Number(kickoff) / 1000 || !ordered.every(player => roster.some(row => row.player_id === player.playerId
    && Math.floor(row.game_id / 10000) % 100 === 2 && /^[0-9a-f]{64}$/iu.test(row.source_play_by_play_hash)))) return source;

  const proof = { alt, attachmentKnownAt: shadow.first_seen_at, shadowReceiptId: shadow.id,
    queueReceiptId: event.id, originalId: id, scheduledStart: game.startTime };
  const events = ordered.map((player, i): TweetPlayerEvent => ({
    kind: "goalie", state: "confirmed", goalieRole: i ? "backup" : "starter", goalieNamedBackupPair: true,
    playerId: player.playerId, playerName: player.fullName, teamId, modality: "affirmative",
    evidence: roles.evidence, effectiveDate: game.date, resolutionBasis: "surname", availability: "unknown",
    timeline: null, timelines: [], times: { observation: published, reference: game.date, applicability: "unresolved" },
  }));
  const goalieRows = buildRowGoalies({ interpretation: reading, events, rosterEntries: ordered });
  return { ...source, team, gameId, goalies: goalieRows.goalies, detectedLeague: "NHL", nhlFilterStatus: "accepted",
    nhlFilterReason: null, classification: "goalie_start", sourceLabel: "goalie_start",
    matchedNames: ordered.map(player => player.fullName), matchedPlayerIds: ordered.map(player => player.playerId),
    metadata: { ...source.metadata, interpretation: { ...reading, context: "game", clubGoalieGraphic: proof, events },
      goalieStates: goalieRows.states },
  };
}
