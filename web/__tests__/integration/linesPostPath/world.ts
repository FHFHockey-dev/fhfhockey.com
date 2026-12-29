// The ten posts of the live check (LINES-CHOSEN.md, Dec 28, 2026) as intake receives them, and the tables they meet.
// Posts 1, 2, 4, 5, 7 and 9: the reporters' own words, skater parts, from the check's record (AC, REVIEW-LINES-TRACE.md);
// also the first line of 6. Line breaks, and the rows of 9 after the first, are filled in from LINES-CHOSEN.md. The other four are rebuilt from
// that summary. Player ids are made up. No goalie is in here.
import { memoryDatabase } from "./memoryDatabase";

export const SEASON = 20262027;
/** Every post arrives this long after it was posted. */
const DELAY_MS = 3 * 60_000;

export const TEAMS = ([[1, "New Jersey Devils", "NJD"], [2, "New York Islanders", "NYI"], [3, "New York Rangers", "NYR"], [4, "Philadelphia Flyers", "PHI"],
  [5, "Pittsburgh Penguins", "PIT"], [6, "Boston Bruins", "BOS"], [7, "Buffalo Sabres", "BUF"], [8, "Montréal Canadiens", "MTL"], [9, "Ottawa Senators", "OTT"],
  [10, "Toronto Maple Leafs", "TOR"], [12, "Carolina Hurricanes", "CAR"], [13, "Florida Panthers", "FLA"], [14, "Tampa Bay Lightning", "TBL"],
  [15, "Washington Capitals", "WSH"], [16, "Chicago Blackhawks", "CHI"], [17, "Detroit Red Wings", "DET"], [18, "Nashville Predators", "NSH"],
  [19, "St. Louis Blues", "STL"], [20, "Calgary Flames", "CGY"], [21, "Colorado Avalanche", "COL"], [22, "Edmonton Oilers", "EDM"], [23, "Vancouver Canucks", "VAN"],
  [24, "Anaheim Ducks", "ANA"], [25, "Dallas Stars", "DAL"], [26, "Los Angeles Kings", "LAK"], [28, "San Jose Sharks", "SJS"], [29, "Columbus Blue Jackets", "CBJ"],
  [30, "Minnesota Wild", "MIN"], [52, "Winnipeg Jets", "WPG"], [54, "Vegas Golden Knights", "VGK"], [55, "Seattle Kraken", "SEA"], [68, "Utah Mammoth", "UTA"],
] as const).map(([id, name, abbreviation]) => ({ id, name, abbreviation, logo: `/teamLogos/${abbreviation}.png` }));

/** Skaters only: "First Last" is a forward, "First Last*" a defenseman. */
const ROSTERS: Record<string, string> = {
  BUF: "Jiri Kulich, Jason Zucker, Josh Norris, Tage Thompson, Alex Tuch, Ryan McLeod, Peyton Krebs, Zach Benson, Jack Quinn, Josh Doan, Rasmus Dahlin*, Owen Power*, Mattias Samuelsson*",
  CGY: "Jonathan Huberdeau, Martin Pospisil, Matvei Gridin, Joel Farabee, Morgan Frost, Samuel Honzek, Aydar Suniev, Yegor Sharangovich, Mikael Backlund, Matt Coronato, Ryan Strome, Clark Castagna, Adam Klapka, Brennan Othmann, Egor Tsyplakov, Keaton Middleton*, Simon Nemec*, Joel Hanley*, Zach Whitecloud*, Yan Kuznetsov*, Zayne Parekh*, Andreas Englund*, Brayden Pachal*",
  PIT: "Jason Robertson, Sidney Crosby, Bryan Rust, Tommy Novak, Ben Kindel, Evgeni Malkin, Rutger McGroarty, Avery Hayes, Bill Zonnon, Ville Koivunen, Elmer Soderblom, Connor Dewar, Matt Calvert, Yegor Chinakhov, Robbie Lapierre, Spencer Stastney*, Erik Karlsson*, Declan Carlile*, Kevin Korczak*, Trevor van Riemsdyk*, Kris Letang*, Samuel Girard*, Jack Blankenburg*",
  WSH: "Matt Roy*, Jakob Chychrun*, Jordan Kyrou, Alex Ovechkin, Dylan Strome, Tom Wilson, Aliaksei Protas, Ryan Leonard, Rasmus Sandin*, Martin Fehervary*",
  WPG: "Viggo Björck, Gabriel Vilardi, Mark Scheifele, Kyle Connor, Cole Perfetti, Alex Iafallo, Adam Lowry, Josh Morrissey*, Neal Pionk*, Dylan Samberg*",
  CHI: "Anton Frondell, Roman Kantserov, Tyler Bertuzzi, Oliver Moore, Frank Nazar, Ryan Donato, Jordan Greenway, Ryan Greene, Nick Boucher, Craig Smith, Luke Glendening, Andrew Mangiapane, Alex Vlasic*, Sam Rinzel*, Wyatt Kaiser*, Ian Cole*, Ethan Del Mastro*, Artyom Levshunov*, Bowen Byram*, Kevin Korchinski*",
  STL: "Jake Neighbours, Pius Suter, Jimmy Snuggerud, Connor McMichael, Mason McTavish, Jonatan Berggren, Oliver Kaskimaki, Dylan Holloway, Pavel Buchnevich, Alexey Toropchenko, Otto Stenberg, Reese Johnston, Philip Broberg*, Colton Parayko*, Justin Barron*, Logan Mailloux*, Cam Fowler*, Brandon Carlo*",
  SJS: "Ivar Stenberg, Macklin Celebrini, Will Smith, Tyler Toffoli, Alexander Wennberg, Kiefer Sherwood, Mason Marchment, Adam Gaudette, Collin Graf, Barclay Goodrow, Ty Dellandrea, Cam Lund, Darnell Nurse*, Luca Cagnoni*, Sam Dickinson*, Jacob Trouba*, Dmitry Orlov*, Michael Kesselring*",
};
export const teamId = (abbreviation: string) => TEAMS.find(team => team.abbreviation === abbreviation)!.id;
let serial = 9_000_000;
export const PLAYERS = Object.entries(ROSTERS).flatMap(([team, names]) => names.split(", ").map(raw => {
  const fullName = raw.replace("*", "").trim();
  return { id: ++serial, fullName, lastName: fullName.startsWith("Trevor van") ? "van Riemsdyk" : fullName.startsWith("Ethan Del") ? "Del Mastro" : fullName.split(" ").at(-1)!,
    position: raw.endsWith("*") ? "D" : "C", team_id: teamId(team) };
}));
export const playerId = (fullName: string) => PLAYERS.find(player => player.fullName === fullName)!.id;

export type Post = { no: number; account: "GameDayNewsNHL" | "GameDayLines"; team: string; originalId: string; relayId: string; at: string; body: string;
  /** How the relay account posted it: a repost (default), a repost that came in its wrapper form, or a post of its own. */
  form?: "wrapper" | "own";
  /** The reporter who wrote it, where the record names one: intake knows some reporters' clubs. */
  by?: string };
/** A post id that carries its own time, as X makes them: our intake reads the time from it. */
export const idAt = (iso: string, low = 1) => ((BigInt(Date.parse(iso) - 1288834974657) << BigInt(22)) + BigInt(low)).toString();
const post = (no: number, account: Post["account"], team: string, relayId: string, at: string, body: string, by?: string): Post =>
  ({ no, account, team, relayId, at, body, originalId: idAt(at, no), ...(by ? { by } : {}) });

export const TEN: Post[] = [
  post(1, "GameDayNewsNHL", "BUF", "2137576737433071787", "2026-12-28T15:46:00.000Z",
    "#Sabres coach Lindy Ruff said Jiri Kulich and Jason Zucker \"are options for tonight\" against Detroit. Josh Norris -- no further update, he's getting imaging on his right leg \"right now.\"", "rachelmlenzi"),
  post(2, "GameDayNewsNHL", "CGY", "2137584477664641354", "2026-12-28T16:15:00.000Z",
    "Zayne Parekh back practicing for Calgary on Monday morning. He’s missed the last three games with an upper body injury. #Flames", "SteinbergYYC"),
  post(3, "GameDayLines", "PIT", "2137584510023712774", "2026-12-28T16:16:00.000Z",
    "#LetsGoPens practice lines:\n\nRobertson-Crosby-Rust\nNovak-Kindel-Malkin\nMcGroarty-Zonnon-Koivunen\nSoderblom-Dewar-Calvert\n(Lapierre, Chinakhov)\n\nStastney-Karlsson\nCarlile-Korczak\nvan Riemsdyk-Letang\n(Girard-Blankenburg)"),
  post(4, "GameDayNewsNHL", "WSH", "2137584541304840270", "2026-12-28T16:17:00.000Z",
    "Matt Roy will be game time decision for Caps tonight per Spencer Carbery. Jakob Chychrun (upper body) is a possibility. Jordan Kyrou (upper body) remains out.", "TomGulittiNHL"),
  post(5, "GameDayNewsNHL", "WPG", "2137585007082209313", "2026-12-28T16:18:00.000Z",
    "Viggo Björck is taking reps on PP1 in Gabriel Vilardi’s absence.", "ConnorHrabchak1"),
  post(6, "GameDayLines", "CGY", "2137594780364181739", "2026-12-28T16:55:00.000Z",
    "#Flames at practice Monday with Parekh back skating:\n\nHuberdeau-Pospisil-Gridin\nFarabee-Frost-Suniev\nSharangovich-Backlund-Coronato\nStrome-Castagna-Klapka\nOthmann-Tsyplakov\n\nMiddleton-Nemec\nHanley-Whitecloud\nKuznetsov-Parekh\nEnglund-Pachal"),
  post(7, "GameDayLines", "PIT", "2137594839206166948", "2026-12-28T16:56:00.000Z",
    "PP1) Karlsson, Crosby, Malkin, Rust, Novak\nPP2) Letang, Kindel, McGroarty, Soderblom, Koivunen", "PensInsideScoop"),
  post(8, "GameDayLines", "CHI", "2137594909452349944", "2026-12-28T16:57:00.000Z",
    "#Blackhawks practice lines:\n\nFrondell-Kantserov-Bertuzzi\nMoore-Nazar-Donato\nGreenway-Greene-Boucher\nSmith-Glendening-Mangiapane\n\nVlasic-Rinzel\nKaiser-Cole\nDel Mastro-Levshunov\nByram-Korchinski"),
  post(9, "GameDayLines", "STL", "2137615238706938199", "2026-12-28T18:18:00.000Z",
    "#stlblues practice lines (12/27):\n\nNeighbours-*Suter-Snuggerud\nMcMichael-McTavish-Berggren\nKaskimaki-Holloway-Buchnevich\nToropchenko-Stenberg-Johnston\n\nBroberg-Parayko\nBarron-Mailloux\nFowler-Carlo\n\n* Thomas not practicing today", "lkorac10"),
  post(10, "GameDayLines", "SJS", "2137618139730903341", "2026-12-28T18:30:00.000Z",
    "#SJSharks practice lines:\n\nStenberg-Celebrini-Smith\nToffoli-Wennberg-Sherwood\nMarchment-Gaudette-Graf\nGoodrow-Dellandrea-Lund\n\nNurse-Cagnoni\nDickinson-Trouba\nOrlov-Kesselring"),
];

/** One post as FxTwitter's profile feed lists it. A repost carries the original's id, author and time. */
export const fxStatus = (item: Post) => ({
  id: item.originalId, url: `https://x.com/${authorOf(item)}/status/${item.originalId}`, text: item.body, raw_text: { text: item.body },
  author: { id: "4242", screen_name: authorOf(item), name: `Fixture ${item.team}` },
  reposted_by: item.form === "own" ? null : { id: "9", screen_name: item.account }, quote: null, replying_to: null, media: {},
  created_at: new Date(item.at).toUTCString(), created_timestamp: Date.parse(item.at) / 1000,
  ...(item.form === "wrapper" ? { repost_wrapper_id: item.relayId } : {}),
});
const authorOf = (item: Post) => item.form === "own" ? item.account : item.by ?? `FixtureBeat${item.team}`;
export const arrivesAt = (item: Post) => new Date(Date.parse(item.at) + DELAY_MS).toISOString();

const OCTOBER = "2026-10-01T12:00:00.000Z";
/** BUF and WSH play tonight; the others practise and play on December 29. */
export const GAMES = [
  { id: 2026029001, date: "2026-12-28", startTime: "2026-12-29T00:00:00Z", homeTeamId: 7, awayTeamId: 17, seasonId: SEASON, type: 2 },
  { id: 2026029002, date: "2026-12-28", startTime: "2026-12-29T00:00:00Z", homeTeamId: 15, awayTeamId: 1, seasonId: SEASON, type: 2 },
  ...([[5, 20], [52, 16], [19, 28]] as const).map(([homeTeamId, awayTeamId], index) => (
    { id: 2026029003 + index, date: "2026-12-29", startTime: "2026-12-30T00:00:00Z", homeTeamId, awayTeamId, seasonId: SEASON, type: 2 })),
];

const REVIEW_METADATA = ["primaryTextSource", "originalPrimaryTextSource", "preferredQuotedAttribution", "tweetPostedLabel", "sourceRowStatus",
  "wrapperAuthorName", "wrapperAuthorHandle", "quotedAuthorName", "quotedAuthorHandle", "quotedTweetId", "quotedTweetUrl",
  "retainedInterpretation", "intakeRosterEvidence", "retainedGameId", "createdAtLabel", "sourceProcessingStatus"];

/** The two database functions on the way, as their migrations define them (20260919005608, 20261224190000). */
const functions = {
  // Stores the decisions it is given (as lib/lines/testDatabase.ts does).
  append_line_decisions: ({ p_entry, p_pp, p_team_id, p_game_id }: any, db: Record<string, any[]>) => {
    (db.line_entry_revisions ??= []).push({ entry_id: p_entry.id, team_id: p_team_id, game_id: p_game_id, revision: p_entry.revision, payload: p_entry, created_at: new Date().toISOString() });
    for (const d of p_pp) (db.line_pp_decisions ??= []).push({ decision_id: d.id, revision: d.revision, unit_number: d.unitNumber, team_id: d.teamId, game_id: d.gameId, payload: d, created_at: new Date().toISOString() });
    return true;
  },
  claim_tweet_pipeline_job: ({ p_key, p_owner, p_reprocess }: any, db: Record<string, any[]>) => {
    const jobs = (db.tweet_pipeline_jobs ??= []), now = Date.now(), job = jobs.find(row => row.job_key === p_key);
    const lease = { status: "running", owner: p_owner, lease_expires_at: new Date(now + 300_000).toISOString(), updated_at: new Date(now).toISOString() };
    if (!job) { jobs.push({ job_key: p_key, attempts: 1, payload: {}, failure_stage: null, next_attempt_at: new Date(now).toISOString(), ...lease }); return true; }
    if ((job.status === "complete" && !p_reprocess) || (job.status === "running" && Date.parse(job.lease_expires_at) >= now)
      || (job.attempts >= 8 && !p_reprocess) || Date.parse(job.next_attempt_at) > now) return false;
    Object.assign(job, lease, { attempts: job.attempts + 1 });
    return true;
  },
  sync_tweet_review_sources_v1: ({ p_rows }: any, db: Record<string, any[]>) => {
    const items = (db.tweet_pattern_review_items ??= []), raw = ["lines_ccc_ifttt_events", "line_source_ifttt_events"];
    for (const { review_status: _s, reviewed_category: _c, reviewed_subcategory: _d, selected_highlights: _h, review_assignments: _a, notes: _n, reviewed_at: _r, source_priority: _p, ...row } of p_rows) {
      const metadata = Object.fromEntries(Object.entries(row.metadata ?? {}).filter(([key]) => REVIEW_METADATA.includes(key)));
      const stored = items.find(item => item.dedupe_key === row.dedupe_key), now = new Date().toISOString();
      if (!stored) {
        items.push({ id: `00000000-0000-4000-9000-${String(items.length + 1).padStart(12, "0")}`, ...structuredClone(row), metadata: structuredClone(metadata), review_status: "pending", reviewed_category: null,
          reviewed_subcategory: null, selected_highlights: [], review_assignments: [], notes: null, reviewed_at: null, created_at: now, updated_at: now });
      } else if (!(raw.includes(row.source_table) && !raw.includes(stored.source_table))) {
        const { intakeRosterEvidence: _e, ...kept } = stored.metadata;
        Object.assign(stored, structuredClone(row), { metadata: { ...kept, ...structuredClone(metadata) }, updated_at: now });
      }
    }
    return null;
  },
};

export const world = (extra: Record<string, any[]> = {}) => memoryDatabase({
  teams: TEAMS, players: PLAYERS, games: GAMES,
  rosters: PLAYERS.map(player => ({ playerId: player.id, teamId: player.team_id, seasonId: SEASON, is_current: true, created_at: OCTOBER, ended_at: null,
    official_seen_at: "2026-12-28T08:00:00.000Z" })),
  tweet_intake_providers: ["gamedaylines", "gamedaynewsnhl"].map(source_key => ({ source_key, provider: "fxtwitter", switched_at: "2026-12-06T12:00:00.000Z" })),
  ...extra,
}, functions);

/** X's oEmbed answer for a stored post; every other address is refused. */
export const offlineFetch = (items: Post[]) => async (input: any) => {
  const url = new URL(String(input?.url ?? input)), item = items.find(entry => url.searchParams.get("url")?.includes(entry.originalId));
  const game = GAMES.find(entry => url.href === `https://api-web.nhle.com/v1/gamecenter/${entry.id}/landing`);
  if (game) return new Response(JSON.stringify({ id: game.id, gameDate: game.date, startTimeUTC: game.startTime, gameState: "FUT", gameScheduleState: "OK",
    homeTeam: { id: game.homeTeamId }, awayTeam: { id: game.awayTeamId } }), { status: 200, headers: { "content-type": "application/json" } });
  if (url.hostname !== "publish.twitter.com" || !item) throw new Error(`network denied: ${url.href}`);
  const author = authorOf(item), link = `https://twitter.com/${author}/status/${item.originalId}`;
  return new Response(JSON.stringify({ url: link, author_name: `Fixture Beat ${item.team}`, author_url: `https://twitter.com/${author}`, provider_name: "Twitter", type: "rich",
    html: `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">${item.body.replace(/\n/g, "<br>")}</p>&mdash; Fixture Beat ${item.team} (@${author}) <a href="${link}">December 28, 2026</a></blockquote>` }),
    { status: 200, headers: { "content-type": "application/json" } });
};
