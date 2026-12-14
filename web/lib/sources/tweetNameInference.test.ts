// @vitest-environment node
import { resolveLinesCccTeam } from "./linesCccIngestion";
import { describe, expect, it } from "vitest";
import { buildTeamDirectory, type RosterNameEntry } from "./lineupSourceIngestion";
import { inferTweetRosterNames, type TweetRosterNameInput } from "./tweetNameInference";
import { resolveTweetRosterIdentity } from "./tweetNameLexicon";
import { interpretTweetUnits } from "./tweetInterpretation";

it("holds only the reviewed spelling using the last roster entry for that player", () => {
  const ordinary = { playerId: 1, fullName: "Alex Smith", lastName: "Smith" };
  const held = { ...ordinary, reviewOnlyNames: ["smith"] };
  expect(resolveTweetRosterIdentity("Smith", [ordinary, held]).status).toBe("missing_player");
  expect(resolveTweetRosterIdentity("Alex Smith", [ordinary, held]).status).toBe("matched");
  expect(resolveTweetRosterIdentity("Smith", [held, ordinary]).status).toBe("matched");
});

const teams = buildTeamDirectory([
  { id: 17, name: "Detroit Red Wings", abbreviation: "DET", logo: "" },
  { id: 5, name: "Pittsburgh Penguins", abbreviation: "PIT", logo: "" },
  { id: 9, name: "Ottawa Senators", abbreviation: "OTT", logo: "" },
]);

it("reuses a confirmed dotted spelling without queuing its surname a second time", () => {
  const club = buildTeamDirectory([{ id: 6, name: "Boston Bruins", abbreviation: "BOS", logo: "" }]);
  const roster = [
    { playerId: 8476854, teamId: 6, fullName: "Hampus Lindholm", lastName: "Lindholm", aliases: ["HLindholm"] },
    { playerId: 8477496, teamId: 6, fullName: "Elias Lindholm", lastName: "Lindholm" },
  ];
  const text = "#Bruins lineup\nH.Lindholm - McAvoy\nLindholm";
  const result = inferTweetRosterNames({ text, teams: club, rosterByTeam: new Map([[6, roster]]) });
  expect(result.review.filter(hit => hit.rawName === "Lindholm").map(hit => hit.start)).toEqual([text.lastIndexOf("Lindholm")]);
  expect(resolveTweetRosterIdentity("H.Lindholm", roster, 6)).toMatchObject({ status: "matched", basis: "alias", player: { playerId: 8476854 } });
});
const player = (playerId: number, fullName: string, lastName: string, teamId: number): RosterNameEntry =>
  ({ playerId, fullName, lastName, teamId });

it("reviews the bare surname but reuses the printed initial in a complete dated lineup cell", () => {
  const clubs = buildTeamDirectory([{ id: 6, name: "Boston Bruins", abbreviation: "BOS", logo: "" }]);
  const hampus = player(8476854, "Hampus Lindholm", "Lindholm", 6);
  const elias = player(8477496, "Elias Lindholm", "Lindholm", 6);
  const text = "Bruins practice lines:\nGeekie-E. Lindholm-Pastrnak\nH. Lindholm-McAvoy\nLindholm";
  const review = (roster: RosterNameEntry[], body = text) => inferTweetRosterNames({
    text: body, teams: clubs, rosterByTeam: new Map([[6, roster]]),
  }).review.filter(item => item.rawName === "Lindholm").map(item => item.start);
  expect(review([hampus, elias])).toEqual([text.lastIndexOf("Lindholm")]);
  expect(review([hampus, elias, player(123, "Henrik Lindholm", "Lindholm", 6)]))
    .toEqual([text.indexOf("H. Lindholm") + 3, text.lastIndexOf("Lindholm")]);
  expect(review([hampus, { ...elias, roleAliases: [{ alias: "H. Lindholm", role: "es_defense" }] }]))
    .toContain(text.indexOf("H. Lindholm") + 3);
  expect(review([hampus, elias], "H. Lindholm spoke this morning")).toHaveLength(1);
});
const det = [player(100, "Michael Brandsegg-Nygård", "Brandsegg-Nygård", 17), player(101, "Dylan Larkin", "Larkin", 17),
  player(102, "Lucas Raymond", "Raymond", 17), player(103, "Alex Smith", "Smith", 17)];
const pit = [player(201, "Trevor van Riemsdyk", "van Riemsdyk", 5), player(202, "Jeff Smith", "Smith", 5)];
const ott = [player(301, "Jacob Bernard-Docker", "Bernard-Docker", 9)];
const rosterByTeam = new Map([[17, det], [5, pit], [9, ott]]);
const read = (text: string, changes: Partial<TweetRosterNameInput> = {}) => inferTweetRosterNames({ text, teams, rosterByTeam, ...changes });

describe("publication-roster inference", () => {
  it("identifies a numbered PP five from the roster all five share, even when every surname has a namesake", () => {
    const surnames = ["Smith", "Jones", "Miller", "Wilson", "Brown"];
    const home = surnames.map((name, i) => ({ ...player(i + 1, "Alex " + name, name, 17), position: "C" }));
    const rivals = home.map((p, i) => ({ ...p, playerId: 100 + i, fullName: "Other " + p.lastName, teamId: i < 3 ? 5 : 9 }));
    const rosters = new Map([[17, home], [5, rivals.slice(0, 3)], [9, rivals.slice(3)]]);
    const text = "PP2: Smith - Jones - Miller - Wilson - Brown";
    const infer = (body: string) => read(body, { rosterByTeam: rosters, beatTeamIds: [5] });
    const reading = infer(text);
    expect(reading.establishedTeamId).toBe(17);
    expect(reading.scopedNames.map(hit => hit.playerId)).toEqual(home.map(p => p.playerId));
    expect(reading.review).toEqual([]);
    for (const withheld of [text.replace("PP2:", "PP:"), text.replace(" - Brown", ""), text.replace("Brown", "Wilson"), "> " + text]) {
      expect(infer(withheld).establishedTeamId).toBeNull();
    }
  });
  it("keeps a speaker's surname from binding a lineup to a different player", () => {
    const clubs = buildTeamDirectory([
      { id: 6, name: "Boston Bruins", abbreviation: "BOS", logo: "" },
      { id: 30, name: "Minnesota Wild", abbreviation: "MIN", logo: "" },
    ]);
    const rosters = new Map([
      [6, [player(8478401, "Pavel Zacha", "Zacha", 6), player(8477956, "David Pastrnak", "Pastrnak", 6)]],
      [30, [player(8481477, "Nico Sturm", "Sturm", 30)]],
    ]);
    const infer = (text: string) => inferTweetRosterNames({ text, teams: clubs, rosterByTeam: rosters });
    const heading = "Marco Sturm gives update on tonight’s lineup:";
    expect(infer(heading + "\nZacha-Pastrnak").establishedTeamId).toBe(6);
    expect(infer("Marco Sturm confirms Zacha and Pastrnak are in tonight’s lineup.").establishedTeamId).toBe(6);
    expect(infer(heading + "\nZacha-Sturm").establishedTeamId).toBeNull();
    expect(infer("Nico Sturm says he will play.\nZacha-Pastrnak").establishedTeamId).toBeNull();
  });

  it("keeps a sentence-opening 'Back at it.' out of a club's roster anchors", () => {
    const rosters = new Map(rosterByTeam).set(9, [...ott, player(302, "Oskar Bäck", "Bäck", 9)]);
    const lines = "Detroit practice, 11/18:\nRaymond-Larkin-MBN";
    for (const prefix of ["Back at it. ", "RT @reporter: Back at it. "]) {
      expect(read(prefix + lines, { rosterByTeam: rosters }).autoMatches).toMatchObject([{ playerId: 100 }]);
    }
    for (const prefix of ["Oskar Back at it. ", "Bäck at it. ", "Back skated today. "]) {
      expect(read(prefix + lines, { rosterByTeam: rosters }).autoMatches).toEqual([]);
    }
  });
  it.each([
    ["Detroit lines tonight:\nRaymond-Larkin-MBN", "MBN", 100, 17],
    ["Pittsburgh's morning skate: TVR is back.", "TVR", 201, 5],
    ["#Sens lineup: JBD is scratched", "JBD", 301, 9],
    ["🧊 Raymond-Larkin-MBN", "MBN", 100, 17],
    ["Dylan Larkin is skating with MBN.", "MBN", 100, 17],
    ["Larkin-M.B.N.-Raymond", "M.B.N.", 100, 17],
    ["Detroit lines versus Ottawa:\nRaymond - Larkin - MBN", "MBN", 100, 17],
    ["Larkin, Raymond and MBN all missed practice.", "MBN", 100, 17],
    ["Larkin, Raymond and MBN", "MBN", 100, 17],
  ] as const)("resolves an exact name-token initialism in %s", (text, rawName, id, teamId) => {
    const inference = read(text);
    expect(inference.establishedTeamId).toBe(teamId);
    expect(inference.autoMatches).toHaveLength(1);
    expect(inference.autoMatches[0]).toMatchObject({ rawName, teamId, reason: "unique_initials", playerId: id, candidatePlayerIds: [id] });
    const {start, end} = inference.autoMatches[0]!;
    expect(text.slice(start, end)).toBe(rawName);
  });
  it("keeps same-team collisions, incomplete scope, conflicting memberships and beat-only names in review", () => {
    expect(read("MBN starts", { beatTeamIds: [17] })).toMatchObject({ establishedTeamId: null, autoMatches: [],
      review: [{ rawName: "MBN", reason: "beat_only", teamId: 17, candidatePlayerIds: [100] }] });
    expect(read("MBN starts")).toMatchObject({ establishedTeamId: null, autoMatches: [], review: [{ reason: "team_unresolved", teamId: null }] });
    const collision = new Map(rosterByTeam).set(17, [...det, player(104, "Max Brown-Noel", "Brown-Noel", 17)]);
    expect(read("Detroit lineup: MBN", { rosterByTeam: collision })).toMatchObject({ autoMatches: [],
      review: [{ reason: "ambiguous_initials", candidatePlayerIds: [100,104] }] });
    expect(read("Detroit lineup: MBN", { rosterByTeam: new Map(rosterByTeam).set(17, det.slice(1)) }).autoMatches).toEqual([]);
    const conflicting = new Map(rosterByTeam).set(5, [...pit, {...det[0]!, teamId: 5}]);
    expect(read("Detroit lineup: MBN", {rosterByTeam: conflicting})).toMatchObject({ autoMatches: [], review: [{reason:"conflicting_context"}] });
    expect(read("MBN - TVR - JBD", { beatTeamIds: [17,9] }).autoMatches).toEqual([]);
    expect(read("MBN and MBN", { beatTeamIds: [17] }).establishedTeamId).toBeNull();
  });
  it("does not count relayer, venue, trade, opposing lineup, or the other side's player as post evidence", () => {
    for (const text of ["TVR will play in Pittsburgh.", "Trade: Ottawa is sending JBD to Pittsburgh.",
      "AHL projected lineup\nLarkin-Raymond-MBN", "Ontario Reign lines vs. DET:\nLarkin-MBN-Raymond",
      "Detroit vs. Ottawa\nMBN is in net.", "DET @OTT\nMBN is in.", "Detroit at ottawa\nMBN is in.", "Raymond/Larkin\nOpponents:\nMBN",
      "Detroit lines: Larkin / MBN\nPittsburgh lines: TVR / Smith",
      "Detroit will face MBN in goal.", "Detroit is taking on MBN tonight.", "Larkin vs TVR in goal.", "MBN will play against Detroit.", "MBN had lunch at @DET"]) {
      expect(read(text, {beatTeamIds:[17,5,9]}).autoMatches, text).toEqual([]);
    }
    expect(read("TVR will play in Pittsburgh.", {postTeamId:5}).autoMatches).toEqual([]);
  });
  it("allows the same initials on a different club only when the post establishes the subject", () => {
    const collision = new Map(rosterByTeam).set(5, [...pit, player(205,"Milo Brown-Neal","Brown-Neal",5)]);
    expect(read("Detroit lineup: MBN.", {rosterByTeam: collision}).autoMatches[0]?.candidatePlayerIds).toEqual([100]);
    expect(read("MBN", {rosterByTeam: collision, beatTeamIds: [17]})).toMatchObject({autoMatches:[],review:[{reason:"ambiguous_initials",candidatePlayerIds:[100,205]}]});
  });
  it("protects approved aliases, role aliases and canonical surnames; independently verified aliases can anchor a teammate", () => {
    for (const alternate of [
      { ...det[3]!, aliases: ["MBN"] }, { ...det[3]!, roleAliases: [{alias:"MBN", role:"goalie" as const}] },
      { ...det[3]!, fullName: "Alex Mbn", lastName: "Mbn" },
    ]) {
      const dated = new Map(rosterByTeam).set(17, [...det.slice(0, 3), alternate]);
      expect(read("DET lineup: MBN", {rosterByTeam:dated})).toMatchObject({autoMatches: [],
        review:[{reason:"ambiguous_initials",candidatePlayerIds:[100,103]}]});
    }
    const otherClub = new Map(rosterByTeam).set(5, [...pit, {...pit[1]!, aliases:["MBN"]}]);
    expect(read("DET lineup: MBN", {rosterByTeam:otherClub}).autoMatches).toEqual([]);
    const approved = new Map(rosterByTeam).set(17, [det[0]!, {...det[1]!,aliases:["Larks"]}]);
    expect(read("Larks - MBN", {rosterByTeam:approved}).autoMatches[0]?.playerId).toBe(100);
    expect(read("MBN will start in det", {postTeamId:17}).autoMatches).toEqual([]);
    expect(read("MBN will start at @DET", {postTeamId:17}).autoMatches).toEqual([]);
    expect(read("Pittsburgh lineup: TVR paired with Trevor van Riemsdyk.", {
      teams: [...teams, ...buildTeamDirectory([{id:23,name:"Vancouver Canucks",abbreviation:"VAN",logo:""}])],
    }).autoMatches[0]?.playerId).toBe(201);
    expect(read("Detroit lines are on the MBN network.").autoMatches).toEqual([]);
    const falseTypo = new Map(rosterByTeam).set(17, [...det, player(105,"Sam Moring","Moring",17)]);
    expect(read("Morning lines update tonight", {rosterByTeam:falseTypo,beatTeamIds:[17]}).review).toEqual([]);
  });
  it("offers surname alternatives, never fuzzy initials or automatic typo matches", () => {
    expect(read("Smith missed practice.", {beatTeamIds:[17]})).toMatchObject({autoMatches:[],
      review:[{rawName:"Smith",teamId:17,reason:"ambiguous_name",candidatePlayerIds:[103,202]}]});
    expect(read("Larkinn skated.", {beatTeamIds:[17]})).toMatchObject({autoMatches:[],
      review:[{rawName:"Larkinn",teamId:17,reason:"fuzzy_name",candidatePlayerIds:[101]}]});
    expect(read("Ottawa lineup: JBB", {beatTeamIds:[9]})).toMatchObject({autoMatches:[],review:[]});
    expect(read("Dylan Larkin skated.", {beatTeamIds:[17]})).toMatchObject({autoMatches:[],review:[]});
  });
  it("narrows only the subject-side occurrence of a shared exact name by independent post evidence", () => {
    for (const text of ["🧊 Larkin and Smith will miss tonight.", "Raymond - Larkin - Smith", "Detroit lineup: Smith is out."]) {
      const result = read(text);
      const start = text.indexOf("Smith");
      expect(result.scopedNames).toEqual([{ rawName: "Smith", start, end: start + 5, teamId: 17, playerId: 103 }]);
      expect(result.autoMatches).toEqual([]);
      expect(result.review).toEqual([]);
    }
    const both = read("Detroit lines: Smith vs Smith");
    expect(both.scopedNames.map(x => x.start)).toEqual([15]);
    expect(both.review).toMatchObject([{rawName:"Smith", start:24, candidatePlayerIds:[103,202]}]);
    const dated = new Map(rosterByTeam).set(17, [...det.slice(0,3), {...det[3]!, aliases:["Smitty"]}])
      .set(5, [pit[0]!, {...pit[1]!, aliases:["Smitty"]}]);
    expect(read("Smitty missed practice.", {rosterByTeam:dated, beatTeamIds:[17]}).scopedNames).toEqual([]);
    expect(read("Larkin and Smitty missed practice.", {rosterByTeam:dated}).scopedNames)
      .toMatchObject([{rawName:"Smitty", teamId:17, playerId:103}]);
  });
  it("withholds shared names when the slot, membership, or side is disputed", () => {
    const text = "Detroit lines: Smith is out.";
    const role = {...det[1]!, roleAliases:[{alias:"Smith",role:"goalie" as const}]};
    const rosters = [
      new Map(rosterByTeam).set(17,[...det,player(104,"Bob Smith","Smith",17)]),
      new Map(rosterByTeam).set(17,[role,...det.filter(p => p.playerId !== 101)]),
      new Map(rosterByTeam).set(9,[...ott,{...det[3]!,teamId:9}]),
    ];
    for (const roster of rosters) {
      const result = read(text, {rosterByTeam:roster});
      expect(result.scopedNames).toEqual([]);
      expect(result.review[0]?.rawName).toBe("Smith");
    }
    for (const other of ["Smith missed practice.", "Smith will play in Detroit.", "Pittsburgh at Detroit: Smith is out.",
      "Detroit lines: Larkin collided with Smith", "Larkin injured Smith at practice", "Detroit lines: Smith played here last season.",
      "Detroit last season:\nLarkin - Smith",
      "Trade: Detroit acquired Smith.", "Quoted post: Detroit lineup: Smith.", "Detroit lineup: @Smith is out.",
      "Detroit lineup: “Smith is out.”", "AHL lineup: Smith is scratched."]) {
      expect(read(other, {beatTeamIds:[17]}).scopedNames, other).toEqual([]);
    }
  });
  it("identifies a team established by teammates without an inferred name", () => {
    expect(read("Larkin - Raymond")).toMatchObject({teammateTeamId:17,autoMatches:[],scopedNames:[],review:[]});
    expect(read("Detroit lineup: Smith is out.").teammateTeamId).toBeNull();
    expect(read("Smith missed practice.", {beatTeamIds:[17]}).teammateTeamId).toBeNull();
    expect(read("Larkin - Raymond\nPittsburgh lines: Smith").teammateTeamId).toBeNull();
  });
  it("refuses common acronyms and never promotes a spelling that also occurs outside admissible source spans", () => {
    const acronymRoster = new Map(rosterByTeam).set(17,[...det,player(106,"Noah Hall-Lang","Hall-Lang",17), player(107,"Alex Holtz-Lee","Holtz-Lee",17)]);
    expect(read("Detroit lines: NHL/AHL", {rosterByTeam:acronymRoster})).toMatchObject({autoMatches:[],review:[]});
    for (const suffix of ["mbn", "M.b.N.", "@MBN", "#MBN", "https://example.com/MBN", "www.MBN.com", "MBN.ca/roster", "vs MBN", "“MBN”", "> MBN", "MBN17", "video_MBN"]) {
      const found = read("Detroit lines: MBN\n"+suffix);
      expect(found.autoMatches, suffix).toEqual([]);
      expect(found.review.some(r => r.rawName === "MBN" && r.start === 15),suffix).toBe(true);
    }
    expect(read('Detroit lines: MBN\nMBN will skate.').autoMatches).toHaveLength(2);
  });
});

describe("dated personnel after a reported penalty", () => {
  const club = buildTeamDirectory([{ id: 21, name: "Colorado Avalanche", abbreviation: "COL", logo: "" },
    { id: 24, name: "Anaheim Ducks", abbreviation: "ANA", logo: "" }, { id: 1, name: "New Jersey Devils", abbreviation: "NJD", logo: "" }]);
  const skaters = [
    player(8486171, "T.J. Hughes", "Hughes", 21), player(8475172, "Nazem Kadri", "Kadri", 21),
    player(8477476, "Artturi Lehkonen", "Lehkonen", 21), player(8480039, "Martin Necas", "Necas", 21),
    player(8478038, "Devon Toews", "Toews", 21),
  ];
  const penalty = "Nikita Nesterenko gets the call for high-sticking and the Avs PP will get another look.";
  const personnel = "PP1: Hughes, Kadri, Lehkonen, Necas, Toews";
  const readPenalty = (text: string, roster = skaters) => inferTweetRosterNames({ text, teams: club, rosterByTeam: new Map([
    [21, roster], [24, [player(8481754, "Nikita Nesterenko", "Nesterenko", 24)]],
    [1, [player(8481559, "Jack Hughes", "Hughes", 1)]],
  ]) });
  it("uses the numbered list's teammates and keeps a local namesake tie for review", () => {
    const text = penalty + "\n\n" + personnel;
    expect(readPenalty(text).scopedNames).toEqual([expect.objectContaining({ rawName: "Hughes", playerId: 8486171,
      teamId: 21, start: text.indexOf("Hughes"), end: text.indexOf("Hughes") + 6 })]);
    const tied = readPenalty(text, [...skaters, player(999, "Other Hughes", "Hughes", 21)]);
    expect(tied.scopedNames).toEqual([]);
    expect(tied.review).toContainEqual(expect.objectContaining({ rawName: "Hughes", reason: "ambiguous_name" }));
  });
  it("withholds the inference for historical, conditional, mixed-club and unsupported lists", () => {
    for (const text of ["Last night: " + penalty + "\n" + personnel, "If " + penalty + "\n" + personnel,
      penalty + "\nPP1: Hughes, Kadri", penalty + "\n" + personnel.replace("Kadri", "Nesterenko")]) {
      expect(readPenalty(text).scopedNames, text).toEqual([]);
    }
  });
});

it("uses numbered skaters to distinguish an identical club label at publication", () => {
  const clubs = buildTeamDirectory([
    { id: 59, name: "Utah Hockey Club", abbreviation: "UTA", logo: "" },
    { id: 68, name: "Utah Mammoth", abbreviation: "UTA", logo: "" },
    { id: 20, name: "Calgary Flames", abbreviation: "CGY", logo: "" },
  ]);
  const dated = new Map([[68, [player(8479343, "Clayton Keller", "Keller", 68), player(8479410, "Mikhail Sergachev", "Sergachev", 68),
    player(8483431, "Logan Cooley", "Cooley", 68)]], [20, [player(8482445, "Devin Cooley", "Cooley", 20)]]]);
  const text = "Utah's power play units\nPP1: Keller, Sergachev, Cooley\n#TusksUp";
  const infer = (body: string, roster = dated) => inferTweetRosterNames({ text: body, rosterByTeam: roster, teams: clubs });
  expect(infer(text).scopedNames).toContainEqual(expect.objectContaining({ rawName: "Cooley", playerId: 8483431 }));
  expect(infer(text, new Map(dated).set(59, [player(1, "Another Player", "Player", 59)])).establishedTeamId).toBeNull();
  expect(infer(text.replace("Utah's", "Utah Hockey Club's")).establishedTeamId).toBeNull();
  expect(infer(text.replace("Keller, Sergachev, ", "Keller, ")).establishedTeamId).toBeNull();
});

describe("complete even-strength rows with dated namesakes", () => {
  const clubs = buildTeamDirectory([
    { id: 23, name: "Vancouver Canucks", abbreviation: "VAN", logo: "" },
    { id: 55, name: "Seattle Kraken", abbreviation: "SEA", logo: "" },
    { id: 21, name: "Colorado Avalanche", abbreviation: "COL", logo: "" },
  ]);
  const forward = { ...player(8480012, "Elias Pettersson", "Pettersson", 23), position: "C" };
  const defense = { ...player(8483678, "Elias Pettersson", "Pettersson", 23), position: "D", aliases: ["DPetey"] };
  const roster = [forward, defense,
    { ...player(8478498, "Jake DeBrusk", "DeBrusk", 23), position: "L" },
    { ...player(8483476, "Jonathan Lekkerimäki", "Lekkerimäki", 23), position: "R" },
    { ...player(8484240, "Tom Willander", "Willander", 23), position: "D" },
  ];
  const line = "DeBrusk-Pettersson-Lekkerimäki";
  const pair = "DPetey-Willander";
  const readRows = (body: string, rosters: Map<number, RosterNameEntry[]> = new Map([[23, roster]])) =>
    inferTweetRosterNames({ text: body, teams: clubs, rosterByTeam: rosters });
  const namesakeReviews = (body: string, rosters?: Map<number, RosterNameEntry[]>) =>
    readRows(body, rosters).review.filter(hit => hit.rawName === "Pettersson");

  it("accepts the Vancouver rush row and the separate named D pair using the normal parser's source spans", () => {
    const text = "#Canucks took rushes with the following line, and this is your projected Thursday line @ SEA.\n\n" + line + "\n\n" + pair;
    const datedVancouver = roster.map(member => member.playerId === defense.playerId
      ? { ...defense, aliases: ["DPetey", "Pettersson"] } : member);
    const datedSeattle = [{ ...player(8484767, "Oskar Pettersson", "Pettersson", 55), position: "R" }];
    const rosters = new Map([[23, datedVancouver], [55, datedSeattle]]);
    const result = readRows(text, rosters);
    expect(result.establishedTeamId).toBe(23);
    expect(result.autoMatches).toEqual([]);
    expect(result.scopedNames).toEqual([]);
    expect(namesakeReviews(text, rosters)).toEqual([]);
    const units = interpretTweetUnits(text, datedVancouver).units;
    const spans = units.flatMap(unit => unit.evidence.flatMap(({ start, end, text: spelling }, index) =>
      ["Pettersson", "DPetey"].includes(spelling) ? [{ situation: unit.situation, spelling: text.slice(start, end), playerId: unit.players[index]?.playerId }] : []));
    expect(spans).toEqual([
      { situation: "es_forward", spelling: "Pettersson", playerId: 8480012 },
      { situation: "es_defense", spelling: "DPetey", playerId: 8483678 },
    ]);
  });

  it("admits an explicit forward triplet and keeps same-spelling prose and special-team mentions ambiguous", () => {
    const text = "#Canucks lineup\nF1: " + line + "\nPettersson spoke.\nPP1: " + line;
    const hits = namesakeReviews(text);
    expect(hits.map(hit => [hit.start, hit.end, hit.candidatePlayerIds])).toEqual([
      [text.indexOf("Pettersson spoke"), text.indexOf("Pettersson spoke") + "Pettersson".length, [8480012, 8483678]],
      [text.lastIndexOf("Pettersson"), text.lastIndexOf("Pettersson") + "Pettersson".length, [8480012, 8483678]],
    ]);
  });

  it("holds unlabelled or incomplete rows and never repurposes a named defenseman listed at forward", () => {
    for (const text of [
      "#Canucks lineup\n" + line,
      "#Canucks lineup\nDeBrusk - Pettersson\n" + pair,
      "#Canucks lineup\n" + line + "\nDeBrusk-DPetey-Lekkerimäki",
      "#Canucks lineup\n" + line + "\nQuoted post:\n" + pair,
      "#Canucks lineup\n" + line + "\n> " + pair,
    ]) expect(namesakeReviews(text), text).toHaveLength(1);
    const named = "#Canucks lineup\nF1: DeBrusk-DPetey-Lekkerimäki";
    expect(readRows(named).autoMatches).toEqual([]);
    const units = interpretTweetUnits(named, roster).units;
    expect(units.flatMap(unit => unit.players).some(p => p.playerId === 8480012)).toBe(false);
  });

  it("keeps literal alias conflicts, same-position candidates and disputed dated memberships in review", () => {
    const text = "#Canucks lineup\nF1: " + line;
    for (const alternateRoster of [
      [...roster, { ...player(300, "Emil Pettersson", "Pettersson", 23), position: "L", onOfficialRoster: false }],
      roster.map(member => member.playerId === defense.playerId ? { ...defense, aliases: ["DPetey", "Pettersson"] } : member),
      roster.map(member => member.playerId === defense.playerId ? { ...defense, position: null } : member),
    ]) expect(namesakeReviews(text, new Map([[23, alternateRoster]]))).toHaveLength(1);
    const roleConflict = roster.map(member => member.playerId === defense.playerId
      ? { ...defense, roleAliases: [{ alias: "Pettersson", role: "es_forward" as const }] } : member);
    expect(namesakeReviews(text + "\n" + pair, new Map([[23, roleConflict]]))).toHaveLength(1);
    const unrelatedAlias = { ...player(301, "Alex Smith", "Smith", 23), position: "D", aliases: ["Pettersson"] };
    expect(namesakeReviews(text + "\n" + pair, new Map([[23, [...roster, unrelatedAlias]]]))).toHaveLength(1);
    expect(namesakeReviews(text, new Map([[23, roster], [55, [{ ...forward, teamId: 55 }]]]))).toHaveLength(1);
    const unknownTeam = "Pettersson-Willander-Lekkerimäki";
    const withoutAnchors = new Map([[23, [forward, defense]]]);
    const beatOnly = inferTweetRosterNames({ text: unknownTeam, teams: clubs, rosterByTeam: withoutAnchors, beatTeamIds: [23] });
    expect(beatOnly.establishedTeamId).toBeNull();
    expect(beatOnly.review).toMatchObject([{ rawName: "Pettersson", reason: "ambiguous_name" }]);
  });

  it("honors a compatible saved defense-only Makar spelling in a complete pair", () => {
    const makar = { ...player(8480069, "Cale Makar", "Makar", 21), position: "D", roleAliases: [{ alias: "Makar", role: "es_defense" as const }] };
    const other = { ...player(8482808, "Taylor Makar", "Makar", 21), position: "L" };
    const toews = { ...player(8478038, "Devon Toews", "Toews", 21), position: "D" };
    const text = "Colorado lineup\nToews-Makar";
    const roster = [makar, other, toews];
    expect(readRows(text, new Map([[21, roster]])).review.filter(hit => hit.rawName === "Makar")).toEqual([]);
    expect(interpretTweetUnits(text, roster).units).toMatchObject([{ situation: "es_defense", complete: true,
      players: [{ playerId: toews.playerId }, { playerId: makar.playerId }] }]);
    expect(readRows("Colorado power play\nPP1: Toews-Makar", new Map([[21, roster]])).review)
      .toMatchObject([{ rawName: "Makar", reason: "ambiguous_name" }]);
  });
});

it("keeps an independently established club when a defenseman's surname is a rosterless location", () => {
  const clubs = buildTeamDirectory([
    { id: 1, name: "New Jersey Devils", abbreviation: "NJD", logo: "" },
    { id: 8, name: "Montreal Canadiens", abbreviation: "MTL", logo: "" },
    { id: 37, name: "Hamilton Tigers", abbreviation: "HAM", logo: "" },
  ]);
  const devils = [
    { ...player(8478399, "Jonas Siegenthaler", "Siegenthaler", 1), position: "D" },
    { ...player(8476462, "Dougie Hamilton", "Hamilton", 1), position: "D" },
    { ...player(8481559, "Jack Hughes", "Hughes", 1), position: "C" },
    { ...player(8482684, "Luke Hughes", "Hughes", 1), position: "D" },
  ];
  const rosters = new Map<number, RosterNameEntry[]>([[1, devils]]);
  const probe = (line: string, roster = rosters, heading = "New Jersey lineup vs. MTL") =>
    inferTweetRosterNames({ text: heading + "\n" + line + "\nHughes", teams: clubs, rosterByTeam: roster });
  for (const row of ["Siegenthaler - Hamilton", "Hamilton–Siegenthaler"]) {
    const report = probe(row);
    expect(report.establishedTeamId).toBe(1);
    expect(report.review.find(hit => hit.rawName === "Hughes")).toMatchObject({
      teamId: 1, reason: "ambiguous_name", candidatePlayerIds: [8481559, 8482684],
    });
  }
  expect(probe("Siegenthaler - Hamilton", rosters, "Hamilton and New Jersey lineups").establishedTeamId).toBeNull();
  expect(probe("Hamilton - Siegenthaler", rosters, "Tonight").establishedTeamId).not.toBe(1);
  for (const line of ["The game is in Hamilton", "At Hamilton - Siegenthaler"]) {
    const report = probe(line);
    expect(report.establishedTeamId).toBe(1);
    expect(report.scopedNames.some(hit => hit.rawName === "Hamilton")).toBe(false);
  }
  for (const line of ["Hamilton - Unidentified",
    "Hamilton - Hamilton", "Hughes - Hamilton"]) {
    expect(probe(line).establishedTeamId, line).not.toBe(1);
  }
  for (const other of [
    new Map(rosters).set(37, [player(15, "Hamilton Tiger", "Tiger", 37)]),
    new Map(rosters).set(8, [{ ...devils[0]!, teamId: 8 }]),
    new Map(rosters).set(8, [{ ...player(20, "Other Player", "Player", 8), aliases: ["Hamilton"] }]),
    new Map(rosters).set(1, devils.map(p => p.playerId === 8476462 ? { ...p, position: "F" } : p)),
  ]) expect(probe("Siegenthaler - Hamilton", other).establishedTeamId).toBeNull();
});

it("keeps the printed lineup team when the closing sentence names the opponent's goalie", () => {
  const teams = buildTeamDirectory([
    { id: 17, name: "Detroit Red Wings", abbreviation: "DET", logo: "" },
    { id: 23, name: "Vancouver Canucks", abbreviation: "VAN", logo: "" },
    { id: 16, name: "Chicago Blackhawks", abbreviation: "CHI", logo: "" },
  ]);
  const entry = (id: number, fullName: string, teamId: number, position: string) =>
    ({ playerId: id, fullName, lastName: fullName.split(" ").at(-1)!, teamId, position });
  const rosterByTeam = new Map([
    [17, [entry(8475279, "Ben Chiarot", 17, "D"), entry(8481542, "Moritz Seider", 17, "D"), entry(8480193, "Daniil Tarasov", 17, "G")]],
    [23, [entry(8482447, "Leevi Meriläinen", 23, "G")]],
    [16, [entry(8485635, "Gabriel Chiarot", 16, "R")]],
  ]);
  const text = "#RedWings lines in warmups before facing Canucks:\nChiarot-Seider\nTarasov starting. Merilainen for VAN.";
  const team = resolveLinesCccTeam({ text, teams, classification: "lineup" });
  expect(team?.id).toBe(17);
  const read = (input: string) => inferTweetRosterNames({ text: input, teams, rosterByTeam, postTeamId: team?.id });
  expect(read(text).scopedNames).toContainEqual(expect.objectContaining({ rawName: "Chiarot", playerId: 8475279 }));
  expect(read(text).review).toEqual([]);
  expect(read(text.replace("for VAN.", "for CHI.")).review.some(row => row.rawName === "Chiarot")).toBe(true);
});

describe("historical cue scoped to its own sentence (Dec 4 2026 Bruins injury posts)", () => {
  const clubs = buildTeamDirectory([
    { id: 6, name: "Boston Bruins", abbreviation: "BOS", logo: "" },
    { id: 8, name: "Montréal Canadiens", abbreviation: "MTL", logo: "" },
  ]);
  const casey = player(8479999, "Casey Mittelstadt", "Mittelstadt", 6);
  // Synthetic id. Luke Mittelstadt on Montréal is the dated namesake control.
  const luke = player(9000001, "Luke Mittelstadt", "Mittelstadt", 8);
  const boston = [player(8477956, "David Pastrnak", "Pastrnak", 6), casey, player(8480280, "Jeremy Swayman", "Swayman", 6)];
  const montreal = [luke, player(8480018, "Nick Suzuki", "Suzuki", 8)];
  const dated = new Map([[6, boston], [8, montreal]]);
  // Tweet 2128895358356934913 (dfofantasy). Tweet 2128894258883219906 (gamedaynewsnhl) glues the hashtag to the last sentence.
  const dfo = "David Pastrnak says the injury was not a groin injury, which is what he dealt with last year.\n"
    + "Marco Sturm says he’s hoping Pastrnak and Mittelstadt play tomorrow.\nSwayman will start in net.\n\n#NHLBruins";
  const gdn = dfo.replace("net.\n\n#", "net.#");
  const afterCue = dfo.slice(dfo.indexOf("\n") + 1);
  // Intake passes the club its text resolver reads from the whole post, cue sentence included.
  const infer = (text: string, rosters: Map<number, RosterNameEntry[]> = dated) => inferTweetRosterNames({ text, teams: clubs,
    rosterByTeam: rosters, postTeamId: resolveLinesCccTeam({ text, teams: clubs, classification: "injury" })?.id });
  const resolved = (text: string, rosters?: Map<number, RosterNameEntry[]>) =>
    infer(text, rosters).scopedNames.filter(hit => hit.rawName === "Mittelstadt").map(hit => hit.playerId);
  const expectHeld = (text: string) => {
    const result = infer(text);
    expect(result.scopedNames.filter(hit => hit.rawName === "Mittelstadt"), text).toEqual([]);
    expect(result.autoMatches, text).toEqual([]);
    expect(result.review.filter(hit => hit.rawName === "Mittelstadt"), text).toContainEqual(expect.objectContaining({
      reason: "ambiguous_name", teamId: null, candidatePlayerIds: [8479999, 9000001] }));
  };

  it.each([["dfofantasy", dfo], ["gamedaynewsnhl", gdn]])("resolves Mittelstadt to Casey in the %s post", (_, text) => {
    const result = infer(text);
    const start = text.indexOf("Mittelstadt");
    expect(result.establishedTeamId).toBe(6);
    expect(result.scopedNames).toEqual([{ rawName: "Mittelstadt", start, end: start + "Mittelstadt".length, teamId: 6, playerId: 8479999 }]);
    expect(result.autoMatches).toEqual([]);
    expect(result.review).toEqual([]);
  });

  it("holds a mention whose own sentence or player carries the cue, or whose club only the cue sentence supports", () => {
    expect(resolved(dfo)).toEqual([8479999]);
    for (const text of [
      dfo.replace("David Pastrnak says", "Mittelstadt says").replace("Pastrnak and Mittelstadt play", "Pastrnak plays"),
      "Mittelstadt played here last season.\n" + afterCue,
      dfo.replace("Swayman will start in net.", "Mittelstadt was formerly a Sabre."),
      dfo.replace("\n\n#NHLBruins", ""),
      "Boston’s David Pastrnak dealt with a groin injury last year.\nMarco Sturm says he’s hoping Mittelstadt plays tomorrow.",
    ]) expectHeld(text);
  });

  it("holds Mittelstadt when opponent or mixed-club context contradicts the Boston hashtag", () => {
    expect(resolved(dfo)).toEqual([8479999]);
    for (const text of [
      dfo.replace("Pastrnak and Mittelstadt play tomorrow", "Pastrnak plays tomorrow against Mittelstadt"),
      dfo.replace("#NHLBruins", "#NHLBruins #GoHabsGo"),
      dfo.replace("Swayman will start in net.", "Suzuki skated this morning."),
      dfo.replace("dealt with last year.", "dealt with in Montréal last year."),
    ]) expectHeld(text);
  });

  it("holds Mittelstadt when Casey's dated Boston membership is missing or disputed", () => {
    expect(resolved(dfo)).toEqual([8479999]);
    const missing = infer(dfo, new Map([[6, boston.filter(member => member !== casey)], [8, montreal]]));
    expect(missing.establishedTeamId).toBeNull();
    expect(missing.scopedNames).toEqual([]);
    expect(missing.autoMatches).toEqual([]);
    const disputed = infer(dfo, new Map([[6, boston], [8, [...montreal, { ...casey, teamId: 8 }]]]));
    expect(disputed.scopedNames).toEqual([]);
    expect(disputed.review).toMatchObject([{ rawName: "Mittelstadt", reason: "conflicting_context", teamId: 6,
      candidatePlayerIds: [8479999, 9000001] }]);
  });

  it("keeps a genuine Boston namesake tie in review", () => {
    expect(resolved(dfo)).toEqual([8479999]);
    const tie = infer(dfo, new Map([[6, [...boston, player(9000002, "Other Mittelstadt", "Mittelstadt", 6)]], [8, montreal]]));
    expect(tie.scopedNames).toEqual([]);
    expect(tie.review).toMatchObject([{ rawName: "Mittelstadt", reason: "ambiguous_name", teamId: 6,
      candidatePlayerIds: [8479999, 9000001, 9000002] }]);
  });

  it("binds names outside a cue sentence of ordinary prose with intake's arguments and holds the sentence's own names", () => {
    // linesCccIngestion passes the dated roster, the author's beat clubs and the club its text resolver reads.
    const rosters = new Map([[6, [...boston, player(8476854, "Hampus Lindholm", "Lindholm", 6)]],
      [8, [...montreal, player(9000003, "Other Lindholm", "Lindholm", 8)]]]);
    const text = "Mittelstadt dealt with a groin injury last year.\n"
      + "Marco Sturm says he’s hoping Pastrnak and Lindholm play tomorrow.\nSwayman will start in net.\n\n#NHLBruins";
    const lindholm = text.indexOf("Lindholm");
    for (const classification of ["lineup", "practice_lines", "power_play", "goalie_start", "injury", "other", null] as const) {
      for (const beatTeamIds of [[], [6]]) {
        const result = inferTweetRosterNames({ text, teams: clubs, rosterByTeam: rosters, beatTeamIds,
          postTeamId: resolveLinesCccTeam({ text, teams: clubs, classification })?.id });
        expect(result.establishedTeamId).toBe(6);
        expect(result.scopedNames).toEqual([{ rawName: "Lindholm", start: lindholm, end: lindholm + "Lindholm".length, teamId: 6, playerId: 8476854 }]);
        expect(result.autoMatches).toEqual([]);
        expect(result.review).toEqual([{ rawName: "Mittelstadt", start: 0, end: "Mittelstadt".length, teamId: null,
          candidatePlayerIds: [8479999, 9000001], reason: "ambiguous_name" }]);
      }
    }
  });

  it("keeps the post-wide hold when the cue frames a list, opens a heading, names no player or is unpunctuated", () => {
    const rows = "David Pastrnak skated with these two tonight.\nPastrnak - Mittelstadt\n#NHLBruins";
    expect(resolved(rows)).toEqual([8479999]);
    expect(resolved(dfo)).toEqual([8479999]);
    for (const text of [
      rows.replace("tonight.", "last year."), rows.replace("tonight.", "last year:"), "Last season:\n" + afterCue,
      "What a difference from last year.\n" + afterCue, dfo.replace("last year.", "last year"),
    ]) expectHeld(text);
  });
});
