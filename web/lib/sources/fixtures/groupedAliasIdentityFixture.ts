import type { ReviewQueueRow } from "../aliasReview/contracts";

export const CASEY_ID = 8479999;
export const LUKE_MITTELSTADT_ID = 9480001;
export const JACK_HUGHES_ID = 8481559;
export const LUKE_HUGHES_ID = 8482684;
export const identitySeason = 20262027;
export const membershipStart = "2026-07-01T04:00:00Z";
export const caseyCompact = "David Pastrnak says the injury was not a groin injury, which is what he dealt with last year.Marco Sturm says he’s hoping Pastrnak and Mittelstadt play tomorrow.Swayman will start in net.#NHLBruins";
export const caseyMultiline = caseyCompact.replace(/\.(?=Marco|Swayman|#NHLBruins)/g, ".\n\n");
export const caseyOriginals = [
  { body: caseyCompact, literal: "Mittelstadt", start: 135, end: 146, hash: "0c88ddd3a13278bb66d15241086cc5b5e5e6629cac91a6cc849773b4180ce24e" },
  { body: caseyMultiline, literal: "Mittelstadt", start: 137, end: 148, hash: "56aee5021561e166b12af9debfb10b258add707da5573f027c054c0f7ab7c98d" },
] as const;

export const fixtureIdentityPlayers = [
  { id: CASEY_ID, fullName: "Casey Mittelstadt", lastName: "Mittelstadt", position: "C", club: 6 },
  { id: LUKE_MITTELSTADT_ID, fullName: "Luke Mittelstadt", lastName: "Mittelstadt", position: "D", club: 8 },
  { id: 8477956, fullName: "David Pastrnak", lastName: "Pastrnak", position: "R", club: 6 },
  { id: 8480280, fullName: "Jeremy Swayman", lastName: "Swayman", position: "G", club: 6 },
  { id: JACK_HUGHES_ID, fullName: "Jack Hughes", lastName: "Hughes", position: "C", club: 1 },
  { id: LUKE_HUGHES_ID, fullName: "Luke Hughes", lastName: "Hughes", position: "D", club: 1 },
  { id: 8480009, fullName: "Jesper Bratt", lastName: "Bratt", position: "L", club: 1 },
  { id: 8478414, fullName: "Timo Meier", lastName: "Meier", position: "R", club: 1 },
  { id: 8474567, fullName: "Dougie Hamilton", lastName: "Hamilton", position: "D", club: 1 },
];

export function fixtureIdentityMembership(playerId: number, teamId: number, ended_at: string | null = null, created_at = membershipStart) {
  return { playerId, teamId, seasonId: identitySeason, created_at, ended_at, is_current: ended_at == null };
}

export function fixtureStatusId(publishedAt: string, sequence: number) {
  return (((BigInt(Date.parse(publishedAt)) - BigInt(1288834974657)) << BigInt(22)) + BigInt(sequence)).toString();
}

export function fixtureAliasOriginal(body: string, literal: string, sequence: number, publishedAt = "2026-12-04T16:53:01.052Z", start = body.indexOf(literal)) {
  const id = fixtureStatusId(publishedAt, sequence);
  const URL = `https://x.com/fixture${sequence}/status/${id}`;
  const observedAt = "2026-12-05T17:00:00Z";
  const capture = { capture_key: `fixture-capture-${sequence}`, source: "fixture_original", tweet_id: id, tweet_url: URL,
    source_handle: `fixture${sequence}`, source_url: URL, quoted_tweet_id: null as string | null, quoted_tweet_url: null as string | null,
    quoted_author_handle: null as string | null, primary_text_source: "ifttt_text", raw_text: body, enriched_text: body,
    quoted_raw_text: null as string | null, quoted_enriched_text: null as string | null, detected_league: null,
    nhl_filter_status: "rejected_ambiguous", tweet_posted_at: publishedAt as string | null, observed_at: observedAt,
    updated_at: `2026-12-05T17:00:00.${String(sequence).padStart(6, "0")}Z`, metadata: {}, raw_payload: {} };
  const row: ReviewQueueRow = {
    id: `99999999-02db-4b81-bd1b-${String(sequence).padStart(12, "0")}`, updated_at: observedAt, created_at: observedAt,
    raw_name: literal, normalized_name: literal.toLowerCase(), status: "pending", resolved_player_id: null, resolved_alias_id: null,
    tweet_id: id, source: capture.source, source_url: URL, team_id: null, team_abbreviation: null, context_text: body,
    metadata: { captureKey: capture.capture_key, primaryTweetId: id, occurrenceOnly: true, evidence: { start, end: start + literal.length, text: literal } },
  };
  return { row, capture };
}
