/**
 * LOCAL-DEVELOPMENT SAMPLE for the RSO "Load from Fantrax" panel. It stands in for Fantrax's network answers only, so
 * the real league-ID checks, period rules, normalizer, NHL-id matching (read-only) and per-user limit all still run.
 *
 * On only when FANTRAX_RSO_ROSTER_FIXTURE=true AND NODE_ENV is not "production" AND VERCEL_ENV is unset, so a Vercel
 * deployment (preview or production) never serves it. It needs no Fantrax key and makes no Fantrax request.
 *
 * Pasted league IDs:  fixtureleague1  two teams with real NHL names (one unmatched, one with no eligibility listed);
 *                     fixtureflaky1   one team whose roster loads once, then Fantrax answers 503 (shows how the last
 *                                     good snapshot is kept and labelled);
 *                     fixtureprivate  answers 403 (a private or refused league);
 *                     anything else   answers with an error body (a mistyped ID).
 * Linked (verified) teams are not served: their check needs the stored Fantrax Secret ID, which this mode never reads.
 *
 * Team rosters use real NHL player names so FHFH's own identity tables can match them; nothing here is a real league,
 * account or manager.
 */
import type { getFantraxLeagues } from "./client";

type FetchOptions = NonNullable<Parameters<typeof getFantraxLeagues>[1]>;
type Player = { id: string; name: string; team: string; position: string; eligible: string | null; slot: string; status: "ACTIVE" | "RESERVE" };

export const FANTRAX_FIXTURE_LEAGUE_ID = "fixtureleague1";
export const FANTRAX_FIXTURE_FLAKY_LEAGUE_ID = "fixtureflaky1";
export const FANTRAX_FIXTURE_PRIVATE_LEAGUE_ID = "fixtureprivate";

type Team = { name: string; players: Player[] };
const TEAMS: Record<string, Team> = {
  sample1: { name: "Sample Skaters", players: [
    { id: "fxs-mcdavid", name: "McDavid, Connor", team: "EDM", position: "C", eligible: "C,Skt", slot: "C", status: "ACTIVE" },
    // In the flexible Skt slot this period: the slot is never his eligibility.
    { id: "fxs-draisaitl", name: "Draisaitl, Leon", team: "EDM", position: "C", eligible: "C,LW,Skt", slot: "Skt", status: "ACTIVE" },
    { id: "fxs-pastrnak", name: "Pastrnak, David", team: "BOS", position: "RW", eligible: "RW,Skt", slot: "RW", status: "ACTIVE" },
    { id: "fxs-makar", name: "Makar, Cale", team: "COL", position: "D", eligible: "D,Skt", slot: "D", status: "ACTIVE" },
    { id: "fxs-hughes", name: "Hughes, Quinn", team: "VAN", position: "D", eligible: "D,Skt", slot: "D", status: "RESERVE" },
    { id: "fxs-shesterkin", name: "Shesterkin, Igor", team: "NYR", position: "G", eligible: "G", slot: "G", status: "ACTIVE" },
    // No league eligibility listed for him: shown, never added with a guessed position.
    { id: "fxs-matthews", name: "Matthews, Auston", team: "TOR", position: "C", eligible: null, slot: "C", status: "RESERVE" },
    // Not an NHL player: listed as needing a match.
    { id: "fxs-nobody", name: "Sample, Nobody", team: "EDM", position: "LW", eligible: "LW,Skt", slot: "LW", status: "RESERVE" },
  ] },
  sample2: { name: "Sample Snipers", players: [
    { id: "fxs-mackinnon", name: "MacKinnon, Nathan", team: "COL", position: "C", eligible: "C,Skt", slot: "C", status: "ACTIVE" },
    { id: "fxs-kucherov", name: "Kucherov, Nikita", team: "TBL", position: "RW", eligible: "RW,Skt", slot: "RW", status: "ACTIVE" },
    { id: "fxs-panarin", name: "Panarin, Artemi", team: "NYR", position: "LW", eligible: "LW,Skt", slot: "LW", status: "ACTIVE" },
    { id: "fxs-werenski", name: "Werenski, Zach", team: "CBJ", position: "D", eligible: "D,Skt", slot: "D", status: "RESERVE" },
    { id: "fxs-vasilevskiy", name: "Vasilevskiy, Andrei", team: "TBL", position: "G", eligible: "G", slot: "G", status: "ACTIVE" },
  ] },
};
const FLAKY: Record<string, Team> = {
  flaky: { name: "Sample Flaky (fails after its first load)", players: [
    { id: "fxs-hellebuyck", name: "Hellebuyck, Connor", team: "WPG", position: "G", eligible: "G", slot: "G", status: "ACTIVE" },
    { id: "fxs-kaprizov", name: "Kaprizov, Kirill", team: "MIN", position: "LW", eligible: "LW,Skt", slot: "LW", status: "ACTIVE" },
    { id: "fxs-hedman", name: "Hedman, Victor", team: "TBL", position: "D", eligible: "D,Skt", slot: "D", status: "ACTIVE" },
  ] },
};
const ALL = [...Object.values(TEAMS), ...Object.values(FLAKY)].flatMap((team) => team.players);
let flakyRosterReads = 0;

export function isFantraxRsoFixtureEnabled(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.FANTRAX_RSO_ROSTER_FIXTURE === "true" && env.NODE_ENV !== "production" && !env.VERCEL_ENV;
}

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "text/plain" } });
}

/** One roster period per day, a week either side of `now` (UTC dates). */
function periods(now: Date) {
  return Array.from({ length: 15 }, (_, index) => {
    const date = new Date(now.getTime() + (index - 7) * 86_400_000).toISOString().slice(0, 10);
    return { number: 100 + index, startDate: date, endDate: date };
  });
}

function answer(endpoint: string, body: Record<string, unknown>, now: Date): Response {
  if (endpoint === "getPlayerIds") return json(Object.fromEntries(ALL.map((player) => [player.id, { name: player.name, fantraxId: player.id, team: player.team, position: player.position }])));
  if (body.leagueId === FANTRAX_FIXTURE_PRIVATE_LEAGUE_ID) return json({ error: "Sample: this league is private." }, 403);
  const flaky = body.leagueId === FANTRAX_FIXTURE_FLAKY_LEAGUE_ID;
  if (!flaky && body.leagueId !== FANTRAX_FIXTURE_LEAGUE_ID) return json({ error: "Sample: no league has that ID." });
  const teams = flaky ? FLAKY : TEAMS;
  if (endpoint === "getLeagueInfo") {
    return json({
      leagueName: flaky ? "Sample Flaky League (local fixture)" : "Sample League (local fixture)",
      rosterInfo: { positionConstraints: { C: { maxActive: 2 }, LW: { maxActive: 2 }, RW: { maxActive: 2 }, D: { maxActive: 4 }, G: { maxActive: 2 }, Skt: { maxActive: 1 } }, maxTotalPlayers: 16 },
      scoringSystem: { type: "POINTS_BASED", scoringCategorySettings: [] },
      teamInfo: Object.fromEntries(Object.entries(teams).map(([key, team]) => [key, { id: key, name: team.name }])),
      rosterPeriods: periods(now),
      ...(body.excludePlayerInfo ? {} : { playerInfo: Object.fromEntries(ALL.filter((player) => player.eligible).map((player) => [player.id, { eligiblePos: player.eligible, status: "T" }])) }),
    });
  }
  if (endpoint === "getTeamRosters") {
    if (flaky && ++flakyRosterReads > 1) return json({ error: "Sample: Fantrax is unavailable." }, 503);
    const rosters = Object.fromEntries(Object.entries(teams)
      .map(([key, team]) => [key, { teamName: team.name, rosterItems: team.players.map((player) => ({ id: player.id, position: player.slot, status: player.status })) }]));
    return json({ period: Number(body.period), rosters });
  }
  return json({ error: "Sample: endpoint not covered." }, 404);
}

/** Fetch options that answer from the sample instead of Fantrax, or null when the sample is off. */
export function fantraxRsoFixtureFetchOptions(env: Readonly<Record<string, string | undefined>> = process.env, now = () => new Date()): FetchOptions | null {
  if (!isFantraxRsoFixtureEnabled(env)) return null;
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const endpoint = String(url).split("?")[0].split("/").pop() ?? "";
    return answer(endpoint, JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>, now());
  }) as typeof fetch;
  return { fetchImpl, apiKey: "local-sample", maxAttempts: 1 };
}

export function resetFantraxRsoFixtureForTests() { flakyRosterReads = 0; }
