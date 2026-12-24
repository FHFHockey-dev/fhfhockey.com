// Until the goalie study is evaluated (Feb 2, 2027 or later), goalie rows must stay exactly as release 16 read them, on every post.
// These are the study owner's 1,612 invented posts through the full intake, 716 of them with printed row numbers. The fixture holds
// one fingerprint of every goalie field per post, made with release 16's reader. A difference here is a finding, not a snapshot to update.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { assignmentsFor } from "lib/player-forecasts/sourceObservations";
import { teamsInfo } from "lib/teamsInfo";
import { buildTeamDirectory } from "./lineupSourceIngestion";
import { buildLinesCccSourceFromIftttEvent, toLinesCccRow } from "./linesCccIngestion";

const F = "Connor Scheifele Vilardi Perfetti Lowry Iafallo Barron Namestnikov Niederreiter Toews Nyquist Pearson Kupari Koepke Barlow".split(" ");
const D = "Morrissey DeMelo Samberg Pionk Stanley Schenn Miller Fleury".split(" ");
const p = (lastName: string, playerId: number, position: string) => ({ playerId, teamId: 52, fullName: `X ${lastName}`, lastName, position, aliases: [], onOfficialRoster: true });
const roster: any[] = [...F.map((n, i) => p(n, 100 + i, "C")), ...D.map((n, i) => p(n, 200 + i, "D")), { ...p("Hellebuyck", 300, "G"), fullName: "Connor Hellebuyck" }, { ...p("Comrie", 301, "G"), fullName: "Eric Comrie" }];
const teams = buildTeamDirectory(Object.values(teamsInfo).filter((t: any) => t.id && t.abbrev !== "TBD").map((t: any) => ({ id: t.id, name: t.name, abbreviation: t.abbrev, logo: "" })) as any);
const rosterByTeam = new Map<number, any[]>([[52, roster]]);
const L = [F.slice(0, 3), F.slice(3, 6), F.slice(6, 9), F.slice(9, 12)], P = [D.slice(0, 2), D.slice(2, 4), D.slice(4, 6)];
const joins: Record<string, (r: string[]) => string> = { dash: r => r.join(" - "), tight: r => r.join("-"), space: r => r.join(" ") };
const oddF = [null, "K - G - Z", "K.G. G.M. Z.B.", "81 - 55 - 13", "81-55-13", "TBD", "?", "Kap Goon Zed"], oddD = [null, "M - D", "44 - 2", "TBD", "Moose Bear", "D - Tyrel Bauer"];
const layouts = ["plain", "headings", "headings+blank", "printed", "headings+printed", "headings+printed+blank", "FD letters", "11-7", "firstprinted"];
const tails: string[][] = [["Hellebuyck"], ["Hellebuyck", "Comrie"], ["Comrie", "Hellebuyck"], ["Hellebuyck - Comrie"], ["Hellebuyck/Comrie"], ["G: Hellebuyck"], ["Goalies:", "Hellebuyck", "Comrie"], ["Goalie: TBD"], ["TBD"], ["Hellebuyck starts"], ["Hellebuyck (confirmed)"], ["🥅: Hellebuyck ✅"], ["Connor Hellebuyck"], ["Extras: Kupari", "Hellebuyck"], ["Skarek"], ["Line 5: Hellebuyck"], []];
const heads = ["#NHLJets warmup lines vs. #mnwild:", "Jets lines tonight vs. Wild"];
function body(layout: string, f: string | null, d: string | null, at: number, join: (r: string[]) => string) {
  let fl = L.map(join), dl = P.map(join);
  if (layout === "11-7") { fl = [...L.slice(0, 3).map(join), join(["Toews", "Nyquist"])]; dl = [...dl, "Miller"]; }
  if (f) fl[at] = f; if (d) dl[Math.min(at, 2)] = d;
  const pr = layout.includes("printed");
  if (layout === "firstprinted") { fl[0] = `Line 1: ${fl[0]}`; dl[0] = `Pair 1: ${dl[0]}`; } else if (pr) { fl = fl.map((x, i) => `Line ${i + 1}: ${x}`); dl = dl.map((x, i) => `Pair ${i + 1}: ${x}`); }
  const blank = layout.includes("blank") ? [""] : [];
  if (layout === "FD letters") return [`F: ${fl[0]}`, ...fl.slice(1), `D: ${dl[0]}`, ...dl.slice(1)];
  if (layout.includes("headings")) return ["Forwards:", ...fl, ...blank, "Defense:", ...dl, ...blank];
  if (layout === "11-7") return ["11 forwards and 7 defensemen", ...fl, ...dl];
  return [...fl, ...blank, ...dl, ...blank];
}

const posts = () => {
  const out: string[] = [];
  let seen = 0;
  for (const layout of layouts) for (const join of Object.values(joins)) for (const f of oddF) for (const d of oddD) for (const at of [0, 1]) for (const tail of tails) for (const first of [false, true]) {
    if (first && (tail.length !== 1 || at)) continue;
    if (seen++ % 37) continue;
    const rows = body(layout, f, d, at, join);
    out.push([heads[(at + tail.length) % 2]!, ...(first ? [...tail, ...rows] : [...rows, ...tail])].join("\n"));
  }
  return out;
};
const AT = "2026-11-20T23:30:00.000Z", ID = String((BigInt(Date.parse(AT)) - BigInt("1288834974657")) << BigInt(22)), URL_ = `https://x.com/GameDayLines/status/${ID}`;
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, sorted(item)])) : value;
/** Every goalie field intake makes from the post: slots, names it could not read, events, states, the stored columns and FORGE's rows. */
function goalieFields(text: string) {
  const event: any = { id: "e", source: "fxtwitter", source_account: "GameDayLines", username: "GameDayLines", text, link_to_tweet: URL_, tweet_id: ID, tweet_created_at: AT, created_at_label: null, received_at: AT,
    raw_payload: { provider: "fxtwitter", first_seen_at: AT, fx: { id: ID, url: URL_, author: { screen_name: "GameDayLines" }, text, raw_text: { text }, created_timestamp: Date.parse(AT) / 1000 } } };
  const source: any = buildLinesCccSourceFromIftttEvent({ event, snapshotDate: "2026-11-20", teams, rosterByTeam, inferenceRosterByTeam: rosterByTeam, inferencePublishedAt: AT, gameIdByTeamId: new Map([[52, 2026020300], [30, 2026020300]]) } as any);
  const reading = source.metadata?.interpretation, isGoalie = (item: any) => item?.situation === "goalie";
  const row: any = toLinesCccRow({ source, rosterEntries: roster } as any);
  return { version: reading?.version, units: reading?.units.filter(isGoalie), excluded: (reading?.excludedUnits ?? []).filter(isGoalie), unresolved: reading?.unresolved.filter(isGoalie),
    events: (reading?.events ?? []).filter((item: any) => item.kind === "goalie"), states: source.metadata?.goalieStates, goalies: source.goalies,
    columns: Object.fromEntries(Object.entries(row).filter(([name]) => name.startsWith("goalie"))),
    forge: reading ? assignmentsFor({ team_id: 52, metadata: source.metadata } as any).filter((item) => item.unit_type === "goalie_order") : null };
}
const fingerprint = (fields: unknown) => createHash("sha256").update(JSON.stringify(sorted(fields))).digest("hex").slice(0, 12);

afterEach(() => vi.unstubAllEnvs());

it("reads the goalies of 1,612 posts exactly as release 16 did", () => {
  vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
  const before: string[] = JSON.parse(readFileSync("lib/sources/fixtures/goalieRowsRelease16.json", "utf8")), all = posts(), now = all.map(goalieFields);
  expect(all).toHaveLength(1612);
  expect(before).toHaveLength(1612);
  expect(all.filter((text) => /^(?:Line|Pair) \d:/m.test(text)).length).toBeGreaterThan(700);
  // Not a comparison of nothing: the reader is on, and most posts hold a goalie.
  expect(now.every((fields) => fields.version)).toBe(true);
  expect(now.filter((fields) => fields.units.length || fields.events.length || fields.unresolved.length).length).toBe(925);
  expect(all.filter((_, index) => fingerprint(now[index]) !== before[index])).toEqual([]);
}, 60_000);
