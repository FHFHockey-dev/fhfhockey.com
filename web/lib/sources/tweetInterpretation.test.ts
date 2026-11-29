import { unboundPowerPlayPersonnel } from "./reportedPowerPlay";
import { lineReportTimeScope } from "./lineReportTime";
import { reportedNamedGoalieBackupPair } from "./reportedGoalieStart";
import { qualifyStoredReturn, reportedLineupExpectation } from "./lineupReturnEvidence";
// @vitest-environment node
import { bilingualGameEvents, readBilingualGameReport } from "./bilingualGameReport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { classifyGameDayTweet } from "./lineupSourceIngestion";
import { surnameMentionPresent, completeEvenStrengthUnits, detectTweetLineContext, extractTweetUnitChanges, interpretTweetUnits, requiresRelativeGameDateReview, segmentPlayerRow } from "./tweetInterpretation";
import { classifyInjuryEvent, extractInjuryTimeline, extractInjuryTimelines, extractTweetPlayerEvents, injuryAvailability } from "./tweetPlayerEvents";
import { assignmentsFor } from "../player-forecasts/sourceObservations";
import { buildLinesCccSourceFromIftttEvent, omissionReportTeam } from "./linesCccIngestion";
import { reconcileAlias } from "./tweetAliasReconciliation";
import type { PlayerIdentity } from "./playerIdentity";
import { edmontonSectionRoster, edmontonSectionText, explicit11F7DText, seattleSectionRoster, seattleSectionText } from "../../__tests__/fixtures/lineupSectionFixtures";
import claimContextCases from "./fixtures/claimContextCases.json";
import iftttComparison from "./fixtures/iftttComparisonObservations.json";
import { buildNewsLineupSnapshot, validatedNewsLineupRows } from "../newsLineupPresentation";

it("reads a numbered in-game five without a scheduled game and respects unresolved player occurrences", () => {
  const text = "Hyman to the box for hooking, so #GoBolts will get the first power play of the night.\nPP1 is Point, Guentzel, Kucherov, Carlson, O'Reilly";
  const roster = ["Brayden Point", "Jake Guentzel", "Nikita Kucherov", "John Carlson", "Sam O'Reilly"].map((fullName, i) =>
    ({ fullName, playerId: i + 1, lastName: fullName.split(" ")[1]!, teamId: 14, position: "C" }));
  const reading = interpretTweetUnits(text, roster);
  const posted = "2026-11-20T00:51:18Z", received = "2026-11-20T00:56:16Z";
  reading.identityContext = { basis: "publication_roster", sourcePublishedAt: posted, eventRosterRevision: reading.rosterRevision! };
  const review = { players: roster.map(p => ({ ...p, id: p.playerId, team_id: 14 })), reviewSpans: [] };
  const pick = (value = reading, original = text, evidence: Parameters<typeof unboundPowerPlayPersonnel>[6] = review) =>
    unboundPowerPlayPersonnel(original, value, 14, "EddieInTheYard", posted, received, evidence, "in_game");
  expect(pick().map(unit => [unit.number, unit.players.map(p => p.playerId)])).toEqual([[1, [1, 2, 3, 4, 5]]]);
  expect(pick({ ...reading, context: "unknown" })).toHaveLength(1);
  expect(pick({ ...reading, context: "practice" })).toEqual([]);
  expect(pick(reading, text.replace("PP1 is", "1)"))).toEqual([]);
  expect(pick(reading, text.replace("#GoBolts", "#NJDevils"))).toEqual([]);
  expect(pick(reading, text, { ...review, reviewSpans: [reading.units[0]!.evidence[2]!] })).toEqual([]);
  expect(pick({ ...reading, lineContext: undefined })).toEqual([]);
});

it("reads only the complete printed Rangers unit with its own source spans and no session or game", () => {
  const text = "RT @ColinSNewsday: New look power plays with Dorofeyev and Bjorkstrand out:\nPP1 -- Fox-Gabe-J.T.-Mika-Laf\nPP2 (2 D): Morrow-Durzi-Tolvanen-Cuylle-Kartye";
  const posted = "2026-11-21T16:23:09Z", received = "2026-11-21T16:30:12Z";
  const names = ["Scott Morrow", "Sean Durzi", "Eeli Tolvanen", "Will Cuylle", "Tye Kartye"];
  const ids = [8482666, 8480434, 8480009, 8482157, 8481789];
  const roster = names.map((name, i) => ({ playerId: ids[i]!, teamId: 3, fullName: name, lastName: name.split(" ")[1]!, position: i < 2 ? "D" : "L" }));
  const reading = interpretTweetUnits(text, roster);
  reading.identityContext = { basis: "publication_roster", sourcePublishedAt: posted, eventRosterRevision: reading.rosterRevision! };
  const select = (original = text, author = "ColinSNewsday", club = 3, seen = received) => unboundPowerPlayPersonnel(original, reading, club, author, posted, seen);
  expect(select()).toEqual([{ number: 2, players: names.map((name, i) => ({ playerId: ids[i], name })) }]);
  expect(select(text, "OtherAuthor")).toEqual([]);
  expect(select(text, "ColinSNewsday", 5)).toEqual([]);
  expect(select(text, "ColinSNewsday", 3, "2026-11-15T12:00:00Z")).toEqual([]);
  expect(select(text.replace("Morrow", "Hughes"))).toEqual([]);
  const players = roster.map(p => ({ id: p.playerId, team_id: p.teamId, fullName: p.fullName, lastName: p.lastName, position: p.position }));
  const fromReview = (evidence: Parameters<typeof unboundPowerPlayPersonnel>[6]) =>
    unboundPowerPlayPersonnel(text, reading, 3, "ColinSNewsday", posted, received, evidence);
  expect(fromReview({ players, reviewSpans: [] })).toEqual(select());
  expect(fromReview({ players: players.slice(1), reviewSpans: [] })).toEqual([]);
  const start = text.indexOf("Morrow");
  expect(fromReview({ players, reviewSpans: [{ start, end: start + 6 }] })).toEqual([]);
  const unit = reading.units.find(u => u.number === 2)!;
  expect(unit.evidence.map(span => text.slice(span.start, span.end))).toEqual(roster.map(p => p.lastName));
  reading.unresolved.push({ number: 2, situation: "pp", reason: "ambiguous", ...unit.evidence[0]! });
  expect(select()).toEqual([]);
});

it("distinguishes a second-period goalie change from the original game start", () => {
  const goalies = [
    { playerId: 101, teamId: 52, position: "G", fullName: "Nico Daws", lastName: "Daws" },
    { playerId: 102, teamId: 52, position: "G", fullName: "Stuart Skinner", lastName: "Skinner" },
  ];
  const read = (text: string, players = goalies) => extractTweetPlayerEvents({ text, players, publishedAt: "2026-11-14T21:34:55Z" });
  const change = "#NHLJets G Nico Daws has replaced Stuart Skinner to start the 2nd period.";
  const events = read(change + " Skinner allowed three goals on 8 SOG in the first.");
  expect(events.map(e => [e.playerId, e.kind, e.state, e.goalieSubstitution, e.goalieRole])).toEqual([
    [101, "participation", "observed", "entered", undefined], [102, "participation", "observed", "left", undefined],
  ]);
  for (const e of events) expect(change.slice(e.evidence.start, e.evidence.end)).toBe(e.evidence.text);
  for (const text of [change.replace("#NHLJets", "#GoKingsGo"), change + " Correction: the change never happened.", "If " + change, change.replace("has replaced", "may replace")]) {
    expect(read(text).filter(e => e.goalieRole === "starter" || e.goalieSubstitution)).toEqual([]);
  }
  expect(read(change, goalies.map((p,i) => i ? {...p,teamId:19} : p)).some(e => e.goalieSubstitution || e.goalieRole === "starter")).toBe(false);
  expect(read("Stuart Skinner gets the start for Winnipeg.")).toMatchObject([{ playerId: 102, goalieRole: "starter", state: "confirmed" }]);
});

it("keeps reported lineup omissions distinct from medical absence and preserves the subject's uncertainty", () => {
  const players = [
    { playerId: 8482511, teamId: 6, fullName: "Mason Lohrei", lastName: "Lohrei", position: "D" },
    { playerId: 8480762, teamId: 12, fullName: "Eric Robinson", lastName: "Robinson", position: "L" },
  ];
  const read = (text: string) => extractTweetPlayerEvents({ players, text, publishedAt: "2026-11-14T22:26:07Z" });
  const text = "RT @GlobeKPD: Lohrei odd man out tonight vs. MSP Wild.";
  expect(read(text)).toMatchObject([{ kind: "participation", state: "ruled_out", availability: "out", teamId: 6,
    evidence: { text: "Lohrei odd man out tonight" }, claimAnchor: { subjectSpan: { text: "Lohrei" } } }]);
  const conditional = "Based on yesterday's practice, Eric Robinson may be the odd man out.";
  expect(read(conditional)).toMatchObject([{ playerId: 8480762, kind: "participation", modality: "tentative",
    availability: "uncertain", evidence: { text: conditional.slice(0, -1) } }]);
  for (const held of ["If cleared, Lohrei odd man out tonight.", "Lohrei odd man out tonight if cleared.",
    "Lohrei odd man out tonight?", "Lohrei was the odd man out tonight.", "Lohrei is not the odd man out tonight.",
    "Lohrei odd man out tonight vs. Minnesota unless cleared.", "Correction: Lohrei odd man out tonight."]) {
    expect(read(held)).toEqual([]);
  }
  expect(read(text + " Eric Robinson is out tonight with a shoulder injury.").map(e => [e.playerId, e.kind, e.availability]))
    .toEqual([[8482511, "participation", "out"], [8480762, "injury", "out"]]);
});

it("binds the pair report to three dated teammates and keeps contradictory ownership open", () => {
  const clubs = [
    { id: 6, name: "Boston Bruins", shortName: "Bruins", abbreviation: "BOS", location: "Boston", hashtags: [], slug: "boston", logo: "" },
    { id: 30, name: "Minnesota Wild", shortName: "Wild", abbreviation: "MIN", location: "Minnesota", hashtags: [], slug: "minnesota", logo: "" },
  ];
  const roster = ["Lohrei", "Clifton", "Brunet"].map((name, id) => ({ fullName: name, lastName: name, playerId: 100 + id, teamId: 6, position: "D" }));
  const text = "RT @GlobeKPD: Lohrei odd man out tonight vs. MSP Wild. Clifton to pair with Brunet, per @globejimmcbride";
  const read = (body = text, players = roster, games = new Map([[6, 1234], [30, 1234]]), author = "globekpd") =>
    omissionReportTeam(body, clubs, new Map([[6, players]]), games, [], author);
  expect(read()?.id).toBe(6);
  expect(read(text, roster, new Map())).toBeNull();
  expect(read(text, [...roster, { ...roster[0]!, teamId: 30, playerId: 201 }])).toBeNull();
  expect(read(text.replace("MSP Wild", "BOS Wild"))).toBeNull();
  expect(read(text, roster, undefined, "differentauthor")).toBeNull();
  expect(read(text.replace("to pair with", "may pair with"))).toBeUndefined();
});

it("reads the named sides of a substitution without making a verb or a qualifier into a player", () => {
  const roster = [
    { playerId: 1, fullName: "Trey Taylor", lastName: "Taylor", teamId: 25 },
    { playerId: 2, fullName: "Miro Heiskanen", lastName: "Heiskanen", teamId: 25 },
  ];
  const change = (text: string) => extractTweetUnitChanges(text, roster).filter(c => c.kind === "in_for");
  for (const text of ["Trey Taylor will slot in for Heiskanen.", "Trey Taylor slots in for Miro Heiskanen.",
    "Coach says Trey Taylor draws in for Miro Heiskanen in tonight’s game.", "Trey Taylor draws back in for Heiskanen (illness)."]) {
    const records = change(text);
    expect(records, text).toHaveLength(1);
    const [record] = records;
    expect(record).toMatchObject({ number: null, playersIn: [{ playerId: 1 }], playersOut: [{ playerId: 2 }], unresolved: [] });
    for (const p of [...record!.playersIn,...record!.playersOut]) expect(text.slice(p.evidence.start,p.evidence.end)).toBe(p.evidence.text);
  }
  for (const text of ["The coach didn’t say who would draw in for Heiskanen.", "If cleared, Taylor slots in for Heiskanen.",
    "Would Taylor slot in for Heiskanen?", "Taylor might slot in for Heiskanen.", "Taylor slots in for Heiskanen if cleared."]) {
    expect(change(text), text).toEqual([]);
  }
});

it("dates a named substitution alongside the projected starter and the possible omission", () => {
  const players = [
    { playerId: 1, fullName: "Pyotr Kochetkov", lastName: "Kochetkov", position: "G", teamId: 12 },
    { playerId: 2, fullName: "Jordan Staal", lastName: "Staal", position: "C", teamId: 12 },
    { playerId: 3, fullName: "Eric Robinson", lastName: "Robinson", position: "L", teamId: 12 },
    { playerId: 4, fullName: "Alexander Nikishin", lastName: "Nikishin", position: "D", teamId: 12 },
    { playerId: 5, fullName: "Juuso Välimäki", lastName: "Välimäki", position: "D", teamId: 12 },
  ];
  const text = "Pyotr Kochetkov is expected to start for the #Canes today in Helsinki.\n\nJordan Staal returns for the first time since Oct. 10. Based on yesterday's practice, Eric Robinson may be the odd man out.\n\nAlexander Nikishin slots in for Juuso Välimäki.";
  function read(body: string) {
    const parsed = interpretTweetUnits(body, players);
    parsed.events = extractTweetPlayerEvents({ text: body, players, publishedAt: "2026-11-14T16:25:49Z" });
    return lineReportTimeScope(body)!.select(parsed);
  }
  const dated = read(text);
  expect(dated.changes).toMatchObject([{ playersIn: [{ playerId: 4 }], playersOut: [{ playerId: 5 }], number: null }]);
  expect(dated.events?.map(e => [e.playerId,e.kind,e.state,e.availability])).toEqual([
    [1,"goalie","projected","unknown"],[2,"participation","will_play","available"],[3,"participation","unknown","uncertain"],
  ]);
  for (const other of [text.replace("today", "tomorrow"), text.replace("may be", "was"), text.replace("slots in", "might slot in"),
    text.replace("Alexander Nikishin", "Tomorrow's lineup: Alexander Nikishin"), text + " Correction: neither will play."]) {
    const selected = read(other);
    expect(selected.changes ?? [], other).toEqual([]);
    expect(selected.events?.some(e => e.playerId === 3), other).toBe(false);
  }
});

it("binds each named Toronto skater to announced participation and withholds unsupported returns", () => {
  const players = [{ playerId: 8484287, fullName: "Cole McWard", lastName: "McWard", teamId: 10 },
    { playerId: 8477541, fullName: "Dakota Mermis", lastName: "Mermis", teamId: 10 }];
  const line = "McWard and Mermis will play tonight for Toronto";
  const read = (text: string, roster = players, gameTeamIds = [10, 1]) =>
    extractTweetPlayerEvents({ text, players: roster, gameTeamIds, publishedAt: "2026-11-08T21:53:31.000Z" });
  const claims = read("Additional Leafs updates:\n\n" + line + "\n\nNo further update on Rielly (lower body)");
  expect(claims.map(e => [e.playerId, e.kind, e.state, e.modality, e.availabilityScope, e.evidence.text])).toEqual(
    players.map(p => [p.playerId, "participation", "will_play", "affirmative", "game", line]));
  for (const events of [read(line, players, []), read(line, players, [8, 1]), read(line.replace("Toronto", "Boston")),
    read("If cleared, " + line), read(line.replace("McWard", "Unknown")), read(line, [players[0]!, { ...players[1]!, teamId: 8 }])]) {
    expect(events.filter(e => e.state === "will_play" || e.state === "confirmed_return")).toEqual([]);
  }
  const conflict = read(line + "\nMcWard will not play tonight.");
  expect(conflict.filter(e => e.playerId === 8484287).map(e => e.reviewReason)).toEqual(["conflicting_claims", "conflicting_claims"]);
  expect(conflict.find(e => e.playerId === 8477541)?.state).toBe("will_play");
});

it("keeps start-forecast pronouns out of surname-only roster evidence", () => {
  expect(surnameMentionPresent("Daws in the starter net. Looks like he gets the call.", "He")).toBe(false);
  expect(surnameMentionPresent("Skinner is taking warm-up. Looks like he starts.", "He")).toBe(false);
  expect(surnameMentionPresent("Looks like He starts on the wing.", "He")).toBe(true);
  expect(surnameMentionPresent("Looks like Kevin He starts on the wing.", "He")).toBe(true);
  expect(surnameMentionPresent("Perfetti-He-Vilardi", "He")).toBe(true);
  expect(surnameMentionPresent("Daws in net. Looks like he starts. Kevin He skated, too.", "He")).toBe(true);
});

describe("reviewed critical corpus extraction gaps", () => {
  it("binds the club's bilingual ranges once per player and holds a disputed translation", () => {
    const players = [{ playerId: 8476981, teamId: 8, fullName: "Josh Anderson", lastName: "Anderson" },
      { playerId: 8476875, teamId: 8, fullName: "Mike Matheson", lastName: "Matheson" }];
    const fr = "L'attaquant Josh Anderson (bas du corps) sera à l'écart du jeu pour approximativement 3 à 4 semaines et le défenseur Mike Matheson (bas du corps) sera à l'écart du jeu pour approximativement 2 à 3 semaines.";
    const en = "Forward Josh Anderson (lower body) will be out for approximately 3 to 4 weeks and defenseman Mike Matheson (lower body) will be out for approximately 2 to 3 weeks.";
    const read = (text: string) => extractTweetPlayerEvents({ players, text, publishedAt: "2026-11-15T22:05:13Z" });
    const post = fr + "\n\n" + en;
    const claims = read(post);
    expect(claims).toMatchObject([{ playerId: 8476981, availability: "out", timeline: { minimum: 3, maximum: 4, approximate: true } },
      { playerId: 8476875, availability: "out", timeline: { minimum: 2, maximum: 3, approximate: true } }]);
    for (const claim of claims) for (const span of [claim.evidence, claim.claimAnchor!.subjectSpan, claim.claimAnchor!.predicateSpan]) {
      expect(post.slice(span.start, span.end)).toBe(span.text);
    }
    expect(read(post.replace("3 à 4", "2 à 3")).map(c => c.playerId)).toEqual([8476875]);
    expect(read(post.replace("Josh Anderson (bas", "Mike Matheson (bas"))).toEqual([]);
    expect(read(post + " Correction: both are available.")).toEqual([]);
    const separate = extractTweetPlayerEvents({ players: [...players,
      { playerId: 8478470, teamId: 8, fullName: "Samuel Montembeault", lastName: "Montembeault", position: "G" }],
      text: post + " Samuel Montembeault starts tonight.", publishedAt: "2026-11-15T22:05:13Z" });
    expect(separate.some(e => e.kind === "goalie" && e.playerName === "Samuel Montembeault")).toBe(true);
  });
  it("keeps the two Colorado absence windows scoped to their named players without a return date", () => {
    const players = [{ playerId: 8477492, teamId: 21, fullName: "Nathan MacKinnon", lastName: "MacKinnon" },
      { playerId: 8480069, teamId: 21, fullName: "Cale Makar", lastName: "Makar" },
      { playerId: 8482953, teamId: 21, fullName: "Taylor Makar", lastName: "Makar" }];
    const read = (text: string) => extractTweetPlayerEvents({ players, text, publishedAt: "2026-11-14T17:21:56Z" });
    const raw = "Avs coach Jared Bednar confirms that Nathan MacKinnon is out at least a month. Cale Makar will be out approximately two weeks.";
    expect(read(raw)).toMatchObject([{ playerId: 8477492, availability: "out", timeline: {
      minimum: 1, maximum: null, unit: "months", text: "at least a month", targetDate: null } },
      { playerId: 8480069, availability: "out", timeline: { minimum: null, maximum: null, estimate: 2, approximate: true, unit: "weeks", targetDate: null } }]);
    for (const event of read(raw)) {
      for (const span of [event.evidence, event.claimAnchor!.subjectSpan, event.claimAnchor!.predicateSpan]) {
        expect(raw.slice(span.start, span.end)).toBe(span.text);
      }
    }
    expect(read("Makar is out at least a month.")).toEqual([]);
    for (const text of ["If cleared, Nathan MacKinnon is out at least a month.", "Last season:\nCale Makar will be out approximately two weeks.",
      "Cale Makar will be out approximately two weeks if surgery is needed.", "Is Cale Makar out approximately two weeks?"]) {
      expect(read(text).filter(e => e.timeline?.estimate || e.timeline?.text === "at least a month")).toEqual([]);
    }
    expect(read("Cale Makar is expected to miss about a month.")).toMatchObject([{ modality: "tentative", availability: "uncertain",
      timeline: { estimate: 1, minimum: null, maximum: null } }]);
  });
  const fixture = (id: string) => claimContextCases.cases.find(item => item.id === id)!;
  const events = (id: string) => extractTweetPlayerEvents({ ...fixture(id), claimAware: true });
  it("retains the exact three source hashes as development regression evidence", () => {
    for (const item of claimContextCases.cases) expect(createHash("sha256").update(item.text).digest("hex")).toBe(item.text_sha256);
  });
  it("keeps legacy payload identities unchanged while the claim-aware rollout is off", () => {
    expect(extractTweetPlayerEvents({ ...fixture("G003095"), claimAware: false })).toEqual([]);
    expect(extractTweetPlayerEvents({ ...fixture("G003366"), claimAware: false })).toEqual([]);
    expect(extractTweetPlayerEvents({ ...fixture("G005040"), claimAware: false })).toMatchObject([{ evidence: { start: 73, end: 126 } }]);
    expect(extractTweetPlayerEvents({ ...fixture("G005040"), claimAware: false })[0]!).not.toHaveProperty("claimAnchor");
  });
  it("extracts G003095 as witnessed practice absence without inferring injury or game exclusion", () => {
    expect(events("G003095")).toMatchObject([{ playerId: 8481641, kind: "participation", state: "observed", modality: "negated", observation: "practice", availability: "unknown" }]);
    expect(events("G003095")[0]!.evidence.text).toContain("Don’t see Kiviranta");
  });
  it("preserves G003366's not-optimistic qualifier as uncertain availability, never OUT", () => {
    const extracted = events("G003366");
    expect(extracted.some(event => event.playerId === 8476923 && event.kind === "injury" && event.availability === "uncertain" && event.evidence.text.includes("not optimistic"))).toBe(true);
    expect(extracted.some(event => event.availability === "out" || event.availability === "available")).toBe(false);
  });
  it("keeps G005040 UNKNOWN and retains the reviewed governing-without evidence span", () => {
    expect(events("G005040")).toMatchObject([{ kind: "injury", state: "unknown", availability: "unknown", evidence: { start: 65, end: 126 } }]);
    expect(events("G005040")[0]!.evidence.text).toBe(fixture("G005040").text.slice(65, 126));
    const anchored = extractTweetPlayerEvents({ ...fixture("G005040"), includeClaimAnchors: true })[0]!;
    expect(anchored.claimAnchor).toEqual({ subjectSpan: { start: 73, end: 85, text: "Jordan Staal" }, predicateSpan: { start: 65, end: 72, text: "without" } });
  });
});

describe("source sections and positive role admission", () => {
  const checkSpans = (text: string, result: ReturnType<typeof interpretTweetUnits>) => {
    for (const unit of [...result.units, ...(result.excludedUnits ?? [])]) for (const span of unit.evidence) expect(text.slice(span.start, span.end)).toBe(span.text);
    for (const issue of result.unresolved) expect(text.slice(issue.start, issue.end)).toBe(issue.text);
  };
  it("parses the supplied slash rows and keeps explicit extras out of active units", () => {
    const result = interpretTweetUnits(seattleSectionText, seattleSectionRoster);
    expect(completeEvenStrengthUnits(result)).toHaveLength(7);
    expect(result.units.filter((unit) => unit.situation === "scratch").flatMap((unit) => unit.players.map((player) => player.playerId))).toEqual([2, 3]);
    expect(result.units.filter((unit) => unit.situation === "goalie")).toEqual([]);
    expect(result.relationships).toBeUndefined();
    checkSpans(seattleSectionText, result);
  });
  it.each(["Leafs warm-up lines", "RT @markhmasters: Lines in Leafs warm-up"])("keeps a warm-up title out of defense slots and identity review: %s", title => {
    const names = ["McCabe", "Raddysh", "Ekman-Larsson", "Tanev", "Rielly", "Stecher"];
    const roster = names.map((lastName, index) => ({ playerId: index + 1, fullName: "Fixture " + lastName, lastName, teamId: 10, position: "D" }));
    const rows = ["McCabe - Raddysh", "Ekman-Larsson - Tanev", "Rielly - Stecher"];
    const parse = (sourceRows: string[]) => {
      const text = [title, ...sourceRows].join("\n");
      const parsed = interpretTweetUnits(text, roster);
      checkSpans(text, parsed);
      expect(parsed.lineContext?.context).toBe("warmup");
      return parsed;
    };
    const intact = parse(rows);
    expect(intact.unresolved).toEqual([]);
    expect(intact.units.map(u => [u.number, u.players.map(p => p.playerId)])).toEqual([[1, [1, 2]], [2, [3, 4]], [3, [5, 6]]]);
    const gap = parse(["Unresolved - Raddysh", ...rows.slice(1)]);
    expect(gap.unresolved).toContainEqual(expect.objectContaining({ text: "Unresolved", situation: "es_defense", number: 1 }));
    expect(gap.units.map(u => u.number)).toEqual([2, 3]);
  });
  it("does not let short forward extras shift defense ordinals or a lone defenseman become a goalie", () => {
    const result = interpretTweetUnits(edmontonSectionText, edmontonSectionRoster);
    expect(result.context).toBe("practice");
    expect(completeEvenStrengthUnits(result)).toHaveLength(7);
    expect(result.units.filter((unit) => unit.situation === "es_defense").map((unit) => [unit.number, unit.players.map((player) => player.name)])).toEqual([
      [1, ["Fixture Ekholm", "Fixture Bouchard"]], [2, ["Fixture Shea", "Fixture Murphy"]], [3, ["Fixture Mukhamadullin", "Fixture Emberson"]],
    ]);
    expect(result.units.filter((unit) => unit.situation === "goalie").flatMap((unit) => unit.players.map((player) => player.name))).toEqual(["Fixture Levi", "Fixture Jarry"]);
    expect(result.excludedUnits?.map((unit) => unit.players.map((player) => player.name))).toEqual([["Fixture Jones", "Fixture Hyman"], ["Fixture Walman"]]);
    checkSpans(edmontonSectionText, result);
  });
  it.each(["The #GoBolts opt for the 11&amp;7 look tonight at WPG", "Tonight’s 11&7 lines for the #GoBolts"])(
    "keeps the short forward and defense rows in a declared lineup: %s", (heading) => {
      const text = explicit11F7DText.replace("11F 7D", heading);
      const read = interpretTweetUnits(text, edmontonSectionRoster);
      expect(completeEvenStrengthUnits(read).map(unit => unit.players.length)).toEqual([3, 3, 3, 2, 2, 2, 2, 1]);
      checkSpans(text, read);
    });

  it.each(["Shots were 11 & 7", "Could the #GoBolts opt for the 11&7 look tonight?",
    "Tonight’s 11&7 lines if Point sits", "Last week’s 11&7 lines", "Lines\nQuoted post: Tonight’s 11&7 lines"])(
    "requires a current formation declaration in the heading: %s", (heading) => {
      const read = interpretTweetUnits(explicit11F7DText.replace("11F 7D", heading), edmontonSectionRoster);
      expect(read.formation).toBeUndefined();
    });

  it("preserves the explicitly declared 11F-7D exception", () => {
    const result = interpretTweetUnits(explicit11F7DText, edmontonSectionRoster);
    expect(completeEvenStrengthUnits(result)).toHaveLength(8);
    expect(result.units.filter((unit) => unit.situation === "es_forward").map((unit) => unit.players.length)).toEqual([3, 3, 3, 2]);
    expect(result.units.filter((unit) => unit.situation === "es_defense").map((unit) => unit.players.length)).toEqual([2, 2, 2, 1]);
    checkSpans(explicit11F7DText, result);
  });
  it.each(["unknown position", "conflicting team"])("reserves an invalid full source row's ordinal: %s", (condition) => {
    const players = edmontonSectionRoster.map((player, index) => ({ ...player,
      position: condition === "unknown position" && index === 0 ? null : player.position,
      teamId: condition === "conflicting team" && index === 0 ? 30 : player.teamId }));
    const result = interpretTweetUnits(edmontonSectionText, players);
    expect(result.units.filter((unit) => unit.situation === "es_forward").map((unit) => [unit.number, unit.complete])).toEqual([[1, false], [2, true], [3, true], [4, true]]);
    expect(result.unresolved.find((issue) => issue.text === "Podkolzin-McDavid-Draisaitl")?.number).toBe(1);
    checkSpans(edmontonSectionText, result);
  });
  it.each(["Forwards:", "F1:"])("reserves a headed position contradiction's slot: %s", (heading) => {
    const text = `${heading}\nEkholm-McDavid-Draisaitl\nHallander-Dickinson-Kapanen`;
    const result = interpretTweetUnits(text, edmontonSectionRoster);
    expect(result.units.map((unit) => [unit.number, unit.complete])).toEqual([[1, false], [2, true]]);
    expect(result.unresolved[0]?.number).toBe(1);
    checkSpans(text, result);
  });
  it.each(["pp", "pk"] as const)("interrupts %s assembly at an invalid fragment", (situation) => {
    for (const position of [null, "G"]) {
      const players = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"].map((name, index) => ({
        playerId: index + 1, fullName: name, lastName: name, teamId: 22,
        position: index === 3 ? position : index < 3 ? "F" : "D" }));
      const text = `${situation.toUpperCase()}1:\n${situation === "pp" ? "Alpha-Beta-Gamma" : "Alpha-Beta"}\nDelta\nEpsilon-Zeta`;
      const result = interpretTweetUnits(text, players);
      expect(result.units.map((unit) => [unit.situation, unit.number, unit.complete, unit.players.map((player) => player.playerId)])).toEqual([
        [situation, 1, false, situation === "pp" ? [1, 2, 3] : [1, 2]],
        [situation, 1, false, [4]], [situation, 1, false, [5, 6]],
      ]);
      expect(result.unresolved).toMatchObject([{ text: "Delta", situation, number: 1, reason: "invalid_extraction" }]);
      checkSpans(text, result);
    }
  });
  it.each(["missing positions", "missing identities", "conflicting team"])("withholds role admission for %s", (condition) => {
    const players = condition === "missing identities" ? [] : edmontonSectionRoster.map((player, index) => ({ ...player, position: condition === "missing positions" ? null : player.position, teamId: condition === "conflicting team" && index === 0 ? 30 : player.teamId }));
    const result = interpretTweetUnits(edmontonSectionText, players);
    expect(completeEvenStrengthUnits(result)).toEqual([]);
    expect(result.unresolved.length).toBeGreaterThan(0);
    if (condition === "missing positions") expect(result.units.some((unit) => unit.complete)).toBe(false);
    checkSpans(edmontonSectionText, result);
  });
  it("keeps explicit section labels authoritative and incomplete contradictions reviewable", () => {
    const text = "Defense:\nJones-Hyman\n\nD1: Ekholm-Bouchard\nGoalies:\nWalman";
    const result = interpretTweetUnits(text, edmontonSectionRoster);
    expect(result.units.filter((unit) => unit.complete).map((unit) => unit.players.map((player) => player.name))).toEqual([["Fixture Ekholm", "Fixture Bouchard"]]);
    expect(result.unresolved.map((issue) => issue.text)).toEqual(["Jones-Hyman", "Walman"]);
    checkSpans(text, result);
  });
  it("retains a negated ice-absence observation without a game OUT or starter claim", () => {
    const result = extractTweetPlayerEvents({ text: seattleSectionText, players: seattleSectionRoster, publishedAt: null });
    expect(result).toMatchObject([{ playerId: 1, kind: "participation", state: "observed", availability: "unknown", modality: "negated", times: { observation: null, applicability: "unresolved" } }]);
    expect(result[0]?.observation).toBeUndefined();
    expect(result.some((event) => event.kind === "goalie" || event.availability === "out")).toBe(false);
    for (const event of result) expect(seattleSectionText.slice(event.evidence.start, event.evidence.end)).toBe(event.evidence.text);
  });
  it("keeps explicit practice absence observational while retaining an explicit game-OUT statement separately", () => {
    const result = extractTweetPlayerEvents({ text: "Joey Daccord is not on the ice at practice.", players: seattleSectionRoster, publishedAt: null });
    expect(result).toMatchObject([{ kind: "participation", observation: "practice", modality: "negated", availability: "unknown" }]);
    expect(extractTweetPlayerEvents({ text: "Joey Daccord will not play tonight.", players: seattleSectionRoster, publishedAt: null })).toMatchObject([{ kind: "injury", availability: "out" }]);
  });
});

describe("BOS standard lineup identity regression", () => {
  afterEach(() => vi.unstubAllEnvs());
  // Identities/positions retained with the Oct. 8 source; the bare alias caused the error.
  const bruins = [
    [8479987, "Morgan Geekie", "Geekie", "C"], [8478401, "Pavel Zacha", "Zacha", "C"],
    [8477956, "David Pastrnak", "Pastrnak", "R"], [8482177, "Marat Khusnutdinov", "Khusnutdinov", "C"],
    [8483489, "Fraser Minten", "Minten", "C"], [8482175, "JJ Peterka", "Peterka", "R"],
    [8485395, "James Hagens", "Hagens", "C"], [8477496, "Elias Lindholm", "Lindholm", "C"],
    [8479999, "Casey Mittelstadt", "Mittelstadt", "C"], [8479661, "Tanner Jeannot", "Jeannot", "L"],
    [8483505, "Matthew Poitras", "Poitras", "C"], [8480355, "Mark Kastelic", "Kastelic", "C"],
    [8476374, "Sean Kuraly", "Kuraly", "C"], [8476867, "Brendan Gaunce", "Gaunce", "C"],
    [8479591, "Michael Eyssimont", "Eyssimont", "C"], [8476854, "Hampus Lindholm", "Lindholm", "D"],
    [8478840, "Will Borgen", "Borgen", "D"], [8477507, "Nikita Zadorov", "Zadorov", "D"],
    [8477365, "Connor Clifton", "Clifton", "D"], [8483017, "Frederic Brunet", "Brunet", "D"],
    [8482511, "Mason Lohrei", "Lohrei", "D"], [8481219, "Jonathan Aspirot", "Aspirot", "D"],
    [8479325, "Charlie McAvoy", "McAvoy", "D"], [8480280, "Jeremy Swayman", "Swayman", "G"],
    [8480022, "Michael DiPietro", "DiPietro", "G"],
  ].map(([playerId, fullName, lastName, position]) => ({
    playerId: Number(playerId), fullName: String(fullName), lastName: String(lastName),
    position: String(position), teamId: 6,
    aliases: playerId === 8476854 ? ["Hampus Lindholm", "HLindholm", "Lindholm"] : [],
  }));
  const priorText = "RT @smclaughlin9: Bruins lines in warmups:\n\nGeekie-Zacha-Pastrnak\nKhusnutdinov-Minten-Peterka\nMittelstadt-Lindholm-Hagens\nJeannot-Poitras-Kastelic\n\nLindholm-Borgen\nZadorov-Clifton\nBrunet-Lohrei\n\nSwayman";
  const practiceText = "Bruins practice lines:\nGeekie-Zacha-Pastrnak\nKhusnutdinov-Minten-Peterka\nHagens-E. Lindholm-Mittelstadt\nJeannot-Poitras-Kastelic\nKuraly\n\nH. Lindholm-Borgen\nZadorov-Clifton\nBrunet-Lohrei\nAspirot-McAvoy\n\nSwayman\nDiPietro";
  const spansMatch = (text: string, units: ReturnType<typeof interpretTweetUnits>["units"]) => {
    for (const unit of units) for (const span of unit.evidence) expect(text.slice(span.start, span.end)).toBe(span.text);
  };

  it("resolves the actual Oct. 8 forward Lindholm as Elias, retaining the raw source identity", () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const tweetId = "2108326534352429473";
    const source = buildLinesCccSourceFromIftttEvent({
      event: { id: "fd3e6f2d-a469-4a60-94a9-b37f89ac28ea", source: "ifttt",
        source_account: "GameDayLines", username: "GameDayLines", text: priorText,
        link_to_tweet: `https://x.com/GameDayLines/status/${tweetId}`, tweet_id: tweetId,
        tweet_created_at: "2026-10-08T22:39:00Z", created_at_label: null,
        raw_payload: { text: priorText }, received_at: "2026-10-08T22:45:45.080289Z" },
      snapshotDate: "2026-10-08",
      teams: [{ id: 6, abbreviation: "BOS", name: "Boston Bruins", shortName: "Bruins",
        location: "Boston", slug: "boston-bruins", logo: "/teamLogos/BOS.png", hashtags: ["NHLBruins"] }],
      rosterByTeam: new Map([[6, bruins]]), gameIdByTeamId: new Map([[6, 2026020056]]),
    });
    expect(source.forwards![2]).toEqual(["Casey Mittelstadt", "Elias Lindholm", "James Hagens"]);
    expect(source.defensePairs![0]).toEqual(["Hampus Lindholm", "Will Borgen"]);
    expect(source).toMatchObject({ tweetId, rawText: priorText, team: { id: 6 }, gameId: 2026020056 });
    expect(source).toMatchObject({ rawPayload: { text: priorText }, observedAt: "2026-10-08T22:45:45.080289Z", tweetPostedAt: "2026-10-08T22:39:00.000Z" });
    const interpretation = source.metadata!.interpretation as ReturnType<typeof interpretTweetUnits>;
    spansMatch(priorText, interpretation.units);
  });

  it("keeps four forward triplets, three defense pairs and ordered goalies while preserving excluded evidence", () => {
    const result = interpretTweetUnits(practiceText, bruins);
    expect(result.context).toBe("practice");
    expect(result.units.filter((u) => u.situation === "es_forward")).toHaveLength(4);
    expect(result.units.filter((u) => u.situation === "es_defense")).toHaveLength(3);
    expect(result.units.filter((u) => u.situation === "goalie").flatMap((u) => u.players.map((p) => p.playerId))).toEqual([8480280, 8480022]);
    expect(result.units.flatMap((u) => u.players.map((p) => p.playerId)).filter((id) => [8476374, 8481219, 8479325].includes(id))).toEqual([]);
    expect(result.excludedUnits).toMatchObject([{ situation: "es_defense", number: 4,
      players: [{ playerId: 8481219 }, { playerId: 8479325 }] }]);
    spansMatch(practiceText, [...result.units, ...(result.excludedUnits ?? [])]);
  });

  it("keeps practice dates out of player alternatives and preserves an actual rotation", () => {
    const text = practiceText.replace("Bruins practice lines:", "Back at it. Bruins practice, 11/18:");
    const dated = interpretTweetUnits(text, bruins);
    expect(dated.relationships ?? []).toEqual([]);
    expect(dated.excludedUnits).toMatchObject([{ situation: "es_defense", number: 4, complete: true }]);
    const alternate = interpretTweetUnits(text.replace("Jeannot-Poitras-Kastelic", "Jeannot-Poitras-Kastelic/Kuraly"), bruins);
    expect(alternate.relationships?.filter(r => r.kind === "alternatives").map(r => r.evidence.text)).toEqual(["Jeannot-Poitras-Kastelic/Kuraly"]);
  });

  it("excludes a fifth standard forward triplet without renumbering or discarding its spans", () => {
    const text = practiceText.replace("\nKuraly\n", "\nKuraly-Gaunce-Eyssimont\n");
    const result = interpretTweetUnits(text, bruins);
    expect(result.units.filter((u) => u.situation === "es_forward").map((u) => u.number)).toEqual([1, 2, 3, 4]);
    expect(result.excludedUnits).toEqual(expect.arrayContaining([expect.objectContaining({ situation: "es_forward", number: 5 })]));
    spansMatch(text, [...result.units, ...(result.excludedUnits ?? [])]);
  });

  it.each(["11F/7D", "11 forwards and 7 defensemen", "Defense rotation", "Correction to the lines", "Contradictory lineup reports"])(
    "retains explicit %s evidence instead of silently capping it", (note) => {
      const result = interpretTweetUnits(`${note}\n${practiceText}`, bruins);
      expect(result.units.filter((u) => u.situation === "es_defense")).toHaveLength(4);
      expect(result.excludedUnits).toBeUndefined();
    });

  it("keeps scratches separate from the active standard lineup and leaves camp groups uncapped", () => {
    const text = `${practiceText}\nScratches: Kuraly`;
    const result = interpretTweetUnits(text, bruins);
    expect(result.units.filter((u) => u.situation === "scratch")).toMatchObject([{ players: [{ playerId: 8476374 }] }]);
    expect(result.units.filter((u) => u.situation === "es_defense")).toHaveLength(3);
    expect(interpretTweetUnits(`Camp group A\n${practiceText}`, bruins).units.filter((u) => u.situation === "es_defense")).toHaveLength(4);
  });

  it.each(["unknown positions", "unknown team", "conflicting teams", "two forwards"])(
    "preserves surname ambiguity with %s", (missing) => {
      const players = bruins.map((p) => p.lastName !== "Lindholm" ? p : {
        ...p, position: missing === "unknown positions" ? null : missing === "two forwards" ? "C" : p.position,
        teamId: missing === "unknown team" ? null : missing === "conflicting teams" && p.playerId === 8476854 ? 8 : p.teamId,
      });
      const result = interpretTweetUnits(priorText, players);
      expect(result.units.filter((u) => u.situation === "es_forward").some((u) => u.players.some((p) => p.playerId === 8476854 || p.playerId === 8477496))).toBe(false);
      expect(result.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Lindholm", reason: "ambiguous", candidates: expect.arrayContaining([8476854, 8477496]) })]));
    });
  it("retains conflicting scratch and duplicate-player rows instead of applying the standard cap", () => {
    for (const text of [`${practiceText}\nScratches: McAvoy`, `${practiceText}\nLindholm-Borgen`]) {
      const result = interpretTweetUnits(text, bruins);
      expect(result.units.filter((u) => u.situation === "es_defense").length).toBeGreaterThan(3);
      expect(result.excludedUnits).toBeUndefined();
      spansMatch(text, result.units);
    }
  });
  it("preserves an explicitly named player instead of replacing him using row position", () => {
    const result = interpretTweetUnits("Bruins lines:\nMittelstadt-Hampus Lindholm-Hagens", bruins);
    expect(result.units[0]?.players.map((p) => p.playerId)).toEqual([8479999, 8476854, 8485395]);
  });
});

const names = ["Ryan McLeod", "Josh Norris", "Konsta Helenius", "Zach Aston-Reese", "Pierre Olivier-Joseph", "Noah Dower Nilsson", "Dylan Guenther", "Logan Cooley", "Nick Schmaltz", "Clayton Keller", "Mikhail Sergachev", "Anders Lee", "Vincent Trocheck", "Kailer Yamamoto", "Barrett Hayton", "John Marino"];
const roster = names.map((fullName, index) => ({ playerId: index + 1, fullName, lastName: fullName.slice(fullName.indexOf(" ") + 1), position: "C" }));

const audited = JSON.parse(readFileSync(resolve(__dirname, "./fixtures/tweetClassificationSeeds.json"), "utf8"));
const seed = (id: string): string => audited.events.find((event: any) => event.tweet_id === id).text;
const seedRoster = (id: string) => {
  const revision = audited.snapshots.find((snapshot: any) => snapshot.tweet_id === id).metadata.interpretation?.rosterRevision ?? "";
  return revision.split("|").filter(Boolean).map((entry: string) => {
    const [playerId, fullName, lastName, teamId, position, ...aliases] = entry.split(":");
    return { playerId: Number(playerId), fullName, lastName, teamId: Number(teamId), position, aliases };
  });
};

describe("structured tweet interpretation", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("checks frozen source hashes and reports bounded semantic holdout classifications", () => {
    const labels = JSON.parse(readFileSync(resolve(__dirname, "./fixtures/tweetClassificationLabels.json"), "utf8"));
    const counts: Record<string, { truePositive: number; predicted: number; labeled: number }> = {};
    let matched = 0, denominator = 0;
    for (const label of labels.records) {
      const source = audited.events.find((event: any) => event.tweet_id === label.tweetId)?.text ?? audited.holdoutCandidates.find((event: any) => event.tweet_id === label.tweetId)?.raw_text;
      expect(createHash("sha256").update(source).digest("hex")).toBe(label.sourceSha256);
      for (const claim of label.claims ?? []) expect(source.slice(claim.start, claim.end)).toBe(claim.text);
      if (label.split !== "semantic_holdout_candidate") continue;
      const predicted = classifyGameDayTweet(source), expected = label.expectedClassification;
      counts[predicted] ??= { truePositive: 0, predicted: 0, labeled: 0 };
      counts[expected] ??= { truePositive: 0, predicted: 0, labeled: 0 };
      counts[predicted]!.predicted++; counts[expected]!.labeled++;
      if (predicted === expected) { matched++; counts[predicted]!.truePositive++; }
      denominator++;
    }
    expect(denominator).toBe(19);
    console.info("Frozen semantic evaluation (not blind/identity/full-route accuracy)", JSON.stringify({ matched, denominator, counts }));
  });
  it("withholds false availability in the exact warmup and hopeful return seeds", () => {
    for (const id of ["2105434836500680857", "2105370362964004937"]) {
      const text = seed(id);
      const events = extractTweetPlayerEvents({ text, players: seedRoster(id), publishedAt: null });
      expect(events.some((event) => event.availability === "available" || event.availability === "out")).toBe(false);
      for (const event of events) expect(text.slice(event.evidence.start, event.evidence.end)).toBe(event.evidence.text);
      if (id === "2105434836500680857") {
        expect(events).toMatchObject([{ kind: "goalie", observation: "warmup", state: "observed", modality: "observation" }]);
        expect(events[0]!.goalieRole).toBeUndefined();
        expect(events[0]!.evidence.text).not.toContain("Stolarz");
      } else {
        expect(events.find((event) => event.playerName.includes("Sanderson"))).toMatchObject({ state: "possible_return", availability: "uncertain" });
        expect(events.find((event) => event.playerName.includes("Burakovsky"))).toMatchObject({ modality: "negated" });
        expect(events.find((event) => event.playerName.includes("Foegele"))).toMatchObject({ kind: "participation", availability: "uncertain" });
      }
    }
  });
  it.each(["2105378254983205114", "2105375596687843639", "2105366758089695718"])("retains two PP units and original offsets for %s", (id) => {
    const text = seed(id), result = interpretTweetUnits(text, seedRoster(id));
    const numbers = id === "2105375596687843639" ? [null, null] : [1, 2];
    expect(result.units.map(unit => [unit.situation, unit.number, unit.players.length, unit.complete])).toEqual(numbers.map(number => ["pp", number, 5, true]));
    for (const unit of result.units) for (const span of unit.evidence) expect(text.slice(span.start, span.end)).toBe(span.text);
  });
  it("preserves CBJ row ordinals and slash uncertainty without combining identities", () => {
    const result = interpretTweetUnits(seed("2105336355915985057"), seedRoster("2105336355915985057"));
    expect(result.units.filter((unit) => unit.situation === "es_forward").map((unit) => unit.number)).toEqual([2]);
    expect(result.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Sillinger-Coyle-Olivier" })]));
    expect(result.relationships).toMatchObject([{ kind: "alternatives", number: 4, reviewReason: "ambiguous_identity" }]);
    expect(result.relationships![0]!.subjects?.map((subject) => subject.text)).toEqual(["Lomberg", "Heinen", "LDBB", "Voronkov"]);
    expect(result.units.some((unit) => unit.players.some((player) => player.name.includes("Lomberg-Heinen")))).toBe(false);
  });
  it("stores partial relations without inventing complete units or canonical identities", () => {
    for (const [id, kind] of [["2104977788142850499", "substitution"], ["2105466270070264224", "swap"]]) {
      const result = interpretTweetUnits(seed(id!), []);
      expect(result.units).toEqual([]);
      expect(result.relationships).toMatchObject([{ kind, playerIds: [], reviewReason: "ambiguous_identity" }]);
      expect(assignmentsFor({ metadata: { interpretation: result } } as any)).toEqual([]);
    }
  });
  it("retains resolved subjects of partial changes without assigning unsupported slots", () => {
    const players = [{ playerId: 1, fullName: "Matias Maccelli", lastName: "Maccelli" }, { playerId: 2, fullName: "Anthony Duclair", lastName: "Duclair" }];
    expect(interpretTweetUnits(seed("2105466270070264224"), players)).toMatchObject({ units: [], relationships: [{ kind: "swap", playerIds: [1, 2], certainty: "projected", reviewReason: "unresolved_reference" }] });
    const ppPlayers = [{ playerId: 3, fullName: "Vasily Podkolzin", lastName: "Podkolzin" }, { playerId: 4, fullName: "Ryan Nugent-Hopkins", lastName: "Nugent-Hopkins", aliases: ["RNH"] }];
    expect(interpretTweetUnits(seed("2104977788142850499"), ppPlayers)).toMatchObject({ units: [], relationships: [{ kind: "substitution", playerIds: [3, 4], number: 1, reviewReason: "incomplete_replacement" }] });
  });
  it("keeps the retained IFTTT replacement ordered as synthetic PP1 identities without a lineup update", () => {
    const source = iftttComparison.records.find((record) => record.id === "S06")!;
    const syntheticRoster = [
      { playerId: 990001, fullName: "Fixture Podkolzin", lastName: "Podkolzin" },
      { playerId: 990002, fullName: "Fixture Nugent-Hopkins", lastName: "Nugent-Hopkins", aliases: ["RNH"] },
    ];
    const result = interpretTweetUnits(source.text, syntheticRoster);
    expect(result.units).toEqual([]);
    expect(result.relationships).toMatchObject([{ kind: "substitution", playerIds: [990001, 990002], situation: "pp", number: 1, certainty: "reported", reviewReason: "incomplete_replacement" }]);
    expect(result.relationships?.[0]?.evidence.text).toContain("Podkolzin will take RNH’s spot on the first unit powerplay");
    expect(assignmentsFor({ metadata: { interpretation: result } } as any)).toEqual([]);
    expect(source.gameId).toBeNull();
    expect(source.effectiveAt).toBeNull();
  });
  it("recognizes DTD and first-goaltender-off without confirming absence or a start", () => {
    const dtd = seed("2104668922113052956"), firstOff = seed("2105000410809512101");
    expect(classifyGameDayTweet(dtd)).toBe("injury");
    expect(classifyGameDayTweet(firstOff)).toBe("goalie_start");
    expect(classifyGameDayTweet(seed("2104672980634886326"))).not.toBe("injury");
    expect(extractTweetPlayerEvents({ text: dtd, players: [{ playerId: 1, fullName: "Joel Edmundson", lastName: "Edmundson" }], publishedAt: null })).toMatchObject([{ state: "ongoing", availability: "uncertain" }]);
    expect(extractTweetPlayerEvents({ text: firstOff, players: [{ playerId: 2, fullName: "Carter Hart", lastName: "Hart", position: "G" }], publishedAt: null })).toMatchObject([{ kind: "goalie", state: "projected", observation: "first_off" }]);
  });
  it("retains questions without promoting their subjects to confirmed availability or starts", () => {
    expect(extractTweetPlayerEvents({ text: "Norris will play tonight? McLeod will play tonight.", players: roster, publishedAt: null })).toMatchObject([{ playerId: 2, state: "unknown", availability: "uncertain" }, { playerId: 1, state: "confirmed_return", availability: "available" }]);
    expect(extractTweetPlayerEvents({ text: "Hart will start tonight?", players: [{ playerId: 100, fullName: "Carter Hart", lastName: "Hart", position: "G" }], publishedAt: null })).toMatchObject([{ playerId: 100, state: "projected" }]);
    expect(extractTweetPlayerEvents({ text: "The org is hopeful Hart will start tonight.", players: [{ playerId: 100, fullName: "Carter Hart", lastName: "Hart", position: "G" }], publishedAt: null })).toMatchObject([{ playerId: 100, state: "projected" }]);
    expect(classifyInjuryEvent("Norris will play tonight https://example.com/?source=tweet")).toBe("confirmed_return");
    expect(classifyInjuryEvent("Norris will return tonight if healthy.")).toBe("possible_return");
    expect(extractTweetPlayerEvents({ text: 'Speculation: "Hart will start tonight."', players: [{ playerId: 100, fullName: "Carter Hart", lastName: "Hart", position: "G" }], publishedAt: null })).toMatchObject([{ playerId: 100, state: "projected", evidence: { text: 'Speculation: "Hart will start tonight."' } }]);
    expect(extractTweetPlayerEvents({ text: 'Speculation: "Norris will play tonight."', players: roster, publishedAt: null })).toMatchObject([{ playerId: 2, state: "possible_return", availability: "uncertain" }]);
  });
  it("distinguishes historical comparison from historical or future applicability", () => {
    expect(requiresRelativeGameDateReview(seed("2105366758089695718"))).toBe(false);
    expect(requiresRelativeGameDateReview("Yesterday's PP1: Keller Cooley Schmaltz")).toBe(true);
    expect(requiresRelativeGameDateReview("Lines tomorrow: Keller Cooley Schmaltz")).toBe(true);
  });
  it("retains opposing same-post claims for review without publishing either availability", () => {
    const text = "Norris will play tonight. Correction: Norris will not play tonight.";
    const events = extractTweetPlayerEvents({ text, players: roster, publishedAt: null });
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.state === "unknown" && event.availability === "uncertain" && event.reviewReason === "conflicting_claims")).toBe(true);
    for (const event of events) expect(text.slice(event.evidence.start, event.evidence.end)).toBe(event.evidence.text);
  });
  it("keeps opponent events out of the primary team's forecast assignments", () => {
    const events = extractTweetPlayerEvents({ text: "Sorokin will start tonight. Stolarz will start tonight.", players: [
      { playerId: 1, fullName: "Ilya Sorokin", lastName: "Sorokin", position: "G", teamId: 2 },
      { playerId: 2, fullName: "Anthony Stolarz", lastName: "Stolarz", position: "G", teamId: 10 },
    ], publishedAt: null });
    const result = assignmentsFor({ team_id: 2, metadata: { interpretation: { units: [], events, unresolved: [], context: "game" } } } as any);
    expect(events).toHaveLength(2);
    expect(result.map((entry) => entry.player_id)).toEqual([1]);
  });
  it("retains modality before the named subject and abstains on a separate pronoun sentence", () => {
    const events = extractTweetPlayerEvents({ text: "The org is hopeful Norris will play tonight.", players: roster, publishedAt: null });
    expect(events).toMatchObject([{ state: "possible_return", availability: "uncertain", evidence: { text: "The org is hopeful Norris will play tonight." } }]);
    expect(extractTweetPlayerEvents({ text: "Norris remains out. He will return tonight.", players: roster, publishedAt: null })).toMatchObject([{ state: "ongoing", availability: "out" }]);
  });
  it("binds a shared predicate to coordinated subjects without borrowing distinct predicates", () => {
    const text = "Norris and McLeod still day to day.";
    const events = extractTweetPlayerEvents({ text, players: roster, publishedAt: null });
    expect(events).toHaveLength(2);
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ playerId: 2, state: "ongoing", availability: "uncertain" }), expect.objectContaining({ playerId: 1, state: "ongoing", availability: "uncertain" })]));
    for (const event of events) expect(text.slice(event.evidence.start, event.evidence.end)).toBe(text);
    expect(extractTweetPlayerEvents({ text: "Norris remains out and McLeod will play tonight.", players: roster, publishedAt: null })).toMatchObject([{ playerId: 2, availability: "out" }, { playerId: 1, availability: "available" }]);
    expect(extractTweetPlayerEvents({ text: "Norris\nMcLeod will play tonight.", players: roster, publishedAt: null })).toMatchObject([{ playerId: 1, availability: "available" }]);
  });
  it("does not borrow an unresolved subject's return or resolve unsupported pronouns", () => {
    expect(extractTweetPlayerEvents({ text: "Norris remains out. Unknown Player will play tonight. He returns tomorrow.", players: roster, publishedAt: null })).toMatchObject([{ playerId: 2, state: "ongoing", availability: "out" }]);
    expect(extractTweetPlayerEvents({ text: "He will play tonight.", players: roster, publishedAt: null })).toEqual([]);
    for (const text of ["Norris remains out and Unknown Player will play tonight.", "Norris remains out but he will return tonight.", "Norris remains out; Unknown Player will play tonight.", "Norris remains out, unknown player will play tonight.", "Norris remains out — Unknown Player will play tonight.", "Norris remains out AND Unknown Player will play tonight."]) {
      expect(extractTweetPlayerEvents({ text, players: roster, publishedAt: null })).toMatchObject([{ playerId: 2, state: "ongoing", availability: "out" }]);
    }
    expect(extractTweetPlayerEvents({ text: "Norris and Unknown Player will play tonight.", players: roster, publishedAt: null })).toEqual([]);
    const ambiguousRoster = [...roster, { playerId: 100, fullName: "Cole Sillinger", lastName: "Sillinger" }, { playerId: 101, fullName: "Owen Sillinger", lastName: "Sillinger" }];
    expect(extractTweetPlayerEvents({ text: "Norris remains out, Sillinger will play tonight.", players: ambiguousRoster, publishedAt: null })).toMatchObject([{ playerId: 2, state: "ongoing", availability: "out" }]);
    expect(extractTweetPlayerEvents({ text: "Cole Sillinger will play tonight.", players: ambiguousRoster, publishedAt: null })).toMatchObject([{ playerId: 100, availability: "available" }]);
    expect(extractTweetPlayerEvents({ text: "Norris could return and McLeod will play tonight.", players: roster, publishedAt: null })).toMatchObject([{ playerId: 2, availability: "uncertain" }, { playerId: 1, availability: "available" }]);
    expect(extractTweetPlayerEvents({ text: "Norris remains out and unknown player will play tonight.", players: roster, publishedAt: null })).toMatchObject([{ playerId: 2, availability: "out" }]);
    expect(extractTweetPlayerEvents({ text: "Norris will play tonight, org is hopeful.", players: roster, publishedAt: null })).toMatchObject([{ playerId: 2, availability: "uncertain" }]);
  });
  it("retains explicit absence durations without inventing a new injury from healthy scratches", () => {
    expect(classifyGameDayTweet("Norris is out for two weeks")).toBe("injury");
    expect(extractTweetPlayerEvents({ text: "Norris is out for two weeks", players: roster, publishedAt: null })).toMatchObject([{ availability: "out" }]);
    expect(classifyInjuryEvent("Norris out tonight as a healthy scratch", "healthy")).toBe("unknown");
  });
  it("keeps injury certainty, history and timeframes separate", () => {
    expect(classifyInjuryEvent("will not return to the lineup tonight", "injured")).toBe("ongoing");
    expect(classifyInjuryEvent("could return in 4–6 weeks")).toBe("possible_return");
    expect(extractInjuryTimeline("could return in 4–6 weeks", null)).toMatchObject({ purpose: "return", minimum: 4, maximum: 6, unit: "weeks" });
    expect(extractInjuryTimeline("will be re-evaluated in two weeks", null)).toMatchObject({ purpose: "reassessment", minimum: 2 });
    expect(extractInjuryTimeline("will play tomorrow", "2026-09-19T02:00:00Z")?.targetDate).toBe("2026-09-19");
    expect(extractInjuryTimelines("Out for 4–6 weeks and reassessed in two weeks", null)).toMatchObject([{ purpose: "absence", minimum: 4, maximum: 6 }, { purpose: "reassessment", minimum: 2 }]);
    expect(extractInjuryTimeline("could return Monday", "2026-09-18T15:00:00Z")?.targetDate).toBe("2026-09-21");
    expect(classifyInjuryEvent("is not injured")).toBe("unknown");
  });
  it("does not apply one player's return to another player's injury", () => {
    expect(extractTweetPlayerEvents({ text: "McLeod will play tonight. Norris remains out.", players: roster, publishedAt: null }))
      .toMatchObject([{ playerId: 1, state: "confirmed_return" }, { playerId: 2, state: "ongoing" }]);
  });
  it("keeps an expected entry out of lineup changes and sends only a missing subject for review", () => {
    const kev = { playerId: 8483466, fullName: "Kevin Korchinski", lastName: "Korchinski", teamId: 16 };
    for (const modal of ["is expected to", "is not expected to"]) {
      const text = `Korchinski ${modal} draw back into the lineup.`;
      expect(extractTweetUnitChanges(text, [kev])).toEqual([]);
      expect(interpretTweetUnits(text, [kev]).unresolved).toEqual([]);
    }
    const text = "Wolcott is expected to draw back into the lineup.";
    expect(interpretTweetUnits(text, [kev]).unresolved).toMatchObject([{ text: "Wolcott", start: 0, end: 7, reason: "missing_player" }]);
  });
  it("binds only the full-name bulletin's own subject, day, opponent and occurrence", async () => {
    const { expectedLineupEvent } = await import("./reportedLineupEntry");
    const subject = { playerId: 8482726, fullName: "Samuel Helenius", lastName: "Helenius", teamId: 26 };
    const other = { playerId: 8484797, fullName: "Konsta Helenius", lastName: "Helenius", teamId: 7 };
    const text = "Samuel Helenius: Line Change: Helenius is expected to draw back into the lineup vs. Toronto on Thursday.";
    const hit = { reason: "ambiguous_name" as const, rawName: "Helenius", start: 30, end: 38, teamId: null, candidatePlayerIds: [subject.playerId, other.playerId] };
    const args = { rosters: new Map([[26, [subject]], [7, [other]]]), teamId: 26, opponentId: 10, postId: "2123468483476459931",
      publishedAt: "2026-11-19T17:28:33Z", gameDate: "2026-11-19", review: [hit] };
    const event = expectedLineupEvent(text + " https://t.co/gmb2lizmSJ", args);
    expect(event).toMatchObject({ playerId: subject.playerId, teamId: 26, kind: "participation", state: "projected",
      modality: "tentative", availability: "uncertain", evidence: { start: 0, end: text.length, text } });
    for (const changed of [text.replace("Samuel ", ""), text.replace("Thursday", "Friday"), text.replace("Toronto", "Dallas"),
      text.replace("is expected", "is not expected"), text + " Correction: scratched.", "At practice: " + text, text.replace("Thursday.", "Thursday?")]) {
      expect(expectedLineupEvent(changed, args), changed).toBeNull();
    }
    for (const change of [{ publishedAt: "2026-11-19T17:28:35Z" }, { postId: "1" }, { gameDate: "2026-11-20" },
      { opponentId: 7 }, { rosters: new Map([[26, [subject]], [7, [{ ...subject, teamId: 7 }]]]) },
      { review: [{ ...hit, reason: "conflicting_context" as const }] }, { review: [{ ...hit, end: 39 }] },
      { review: [{ ...hit, candidatePlayerIds: [other.playerId] }] }]) {
      expect(expectedLineupEvent(text, { ...args, ...change })).toBeNull();
    }
  });
  it("binds a directly reported lineup entry without upgrading a practice, conditional or conflicting report", async () => {
    const { reportedLineupEntries } = await import("./reportedLineupEntry");
    const { extractTweetUnitChanges } = await import("./tweetInterpretation");
    const player = { playerId: 8483424, fullName: "Owen Beck", lastName: "Beck", teamId: 8 };
    const sentence = "Owen Beck draws back into the line-up";
    const entries = (text: string) => reportedLineupEntries(text, extractTweetUnitChanges(text, [player]), extractTweetPlayerEvents({ text, players: [player], publishedAt: null }), 3);
    expect(entries("Tonight vs. #NYR\n" + sentence + " for the injured Josh Anderson")).toMatchObject([{ playerId: player.playerId }]);
    for (const text of ["If cleared, " + sentence, sentence + " if cleared", "At practice\n" + sentence,
      "Expected lineup\n" + sentence, "Yesterday\n" + sentence, sentence + "?",
      sentence + " tonight against the Leafs", sentence + ". Correction: Beck is out.", sentence + ". He will not play.",
      sentence + ". Owen Beck draws out of the lineup.", "Does " + sentence + "?", "Last game\n" + sentence, "It looks like:\n" + sentence, "Owen Beck will not play tonight. " + sentence]) {
      expect(entries(text), text).toEqual([]);
    }
    const substitution = sentence + " for the injured Josh Anderson";
    const injury = extractTweetPlayerEvents({ text: substitution, players: [player, { playerId: 8476981, teamId: 8, fullName: "Josh Anderson", lastName: "Anderson" }], publishedAt: null });
    expect(injury.map(e => [e.playerId, e.kind, e.evidence.text, e.availability])).toEqual([[8476981, "injury", "injured Josh Anderson", "unknown"]]);
    expect(interpretTweetUnits(substitution, [player]).unresolved.some(u => u.situation === "es_defense")).toBe(false);
    const changed = extractTweetUnitChanges(sentence, [player]);
    changed[0]!.playersIn[0]!.evidence.end--;
    expect(reportedLineupEntries(sentence, changed, [], 3)).toEqual([]);
  });
  it("keeps a lineup return's missing timeline and the reporter's hedge separate from announced availability", () => {
    const clause = "Norris (upper-body) is without a timeline to return to the lineup.";
    expect(classifyInjuryEvent(clause)).toBe("unknown");
    expect(injuryAvailability(clause)).toBe("unknown");
    expect(classifyInjuryEvent("It looks like Norris returns to the lineup tonight.")).toBe("possible_return");
    const text = "The coach says it looks like Norris will return to the lineup tonight. McLeod will play tonight.";
    const events = extractTweetPlayerEvents({ text, players: roster, publishedAt: null });
    expect(events.map(e => [e.playerId, e.state, e.availability])).toEqual([
      [2, "possible_return", "uncertain"], [1, "confirmed_return", "available"],
    ]);
    expect(events[0]!.evidence.text).toContain("looks like Norris");
    for (const event of events) expect(text.slice(event.evidence.start, event.evidence.end)).toBe(event.evidence.text);
  });
  it("preserves source spans for accents and repeated surname mentions", () => {
    const text = "Emile O’Connor suffered an injury. Norris remains out. O'Connor will be re-evaluated Monday.";
    const events = extractTweetPlayerEvents({ text, players: [...roster, { playerId: 100, fullName: "Émile O'Connor", lastName: "O'Connor", position: "C" }], publishedAt: "2026-09-18T15:00:00Z" });
    expect(events.map((event) => event.playerId)).toEqual([100, 2, 100]);
    for (const event of events) expect(text.slice(event.evidence.start, event.evidence.end)).toBe(event.evidence.text);
    expect(events[2]?.timeline).toMatchObject({ purpose: "reassessment", targetDate: "2026-09-21" });
  });
  it("segments whitespace names and preserves compound surnames", () => {
    expect(segmentPlayerRow("McLeod Norris Helenius", roster)?.map((hit) => hit.player.fullName)).toEqual(names.slice(0, 3));
    for (const name of names.slice(3, 6)) expect(segmentPlayerRow(name, roster)).toHaveLength(1);
  });
  it("rejects prose, headings and skaters masquerading as goalies", () => {
    for (const text of ["IT'S SO NOT O-VER, BABES!!", "Montreal", "News", "GM", "President", "Utah", "McLeod", "Edmonton", "Colorado", "Los Angeles", "Star", "All", "Vegas", "Toronto", "Islanders", "Nashville"]) {
      expect(interpretTweetUnits(text, roster).units).toEqual([]);
    }
  });
  it("parses the Utah 3+2 power-play example without creating ES pairs", () => {
    const text = "Utah power play units\nGuenther - Cooley - Schmaltz\nKeller - Sergachev\n\nLee - Trocheck - Yamamoto\nHayton - Marino";
    const result = interpretTweetUnits(text, roster);
    expect(result.units.map((unit) => [unit.situation, unit.number, unit.players.length, unit.complete])).toEqual([["pp", null, 5, true], ["pp", null, 5, true]]);
    for (const unit of result.units) for (const span of unit.evidence) expect(text.slice(span.start, span.end)).toBe(span.text);
  });
  it("supports explicit PP units and PK pairs, keeping camp groups separate", () => {
    const result = interpretTweetUnits("Camp group A\nPP1: Guenther-Cooley-Schmaltz-Keller-Sergachev\nGroup B\nPK1: McLeod-Norris\nHayton-Marino", roster);
    expect(result.units).toMatchObject([{ situation: "pp", number: 1, explicitNumber: true, group: "a", complete: true }, { situation: "pk", number: 1, group: "b", complete: true }]);
  });
  it("supports 1+3+1 PP layouts and separates scratches from active units", () => {
    const result = interpretTweetUnits("PP1\nKeller\nGuenther Cooley Schmaltz\nSergachev\nScratches: McLeod Norris", roster);
    expect(result.units).toMatchObject([{ situation: "pp", number: 1, complete: true }, { situation: "scratch", players: [{ playerId: 1 }, { playerId: 2 }] }]);
  });
  it("does not apply a later PP heading to earlier even-strength rows", () => {
    const result = interpretTweetUnits("Today's lines\nMcLeod Norris Helenius\nPP1\nGuenther Cooley Schmaltz\nKeller Sergachev", roster);
    expect(result.units).toMatchObject([{ situation: "es_forward", players: [{ playerId: 1 }, { playerId: 2 }, { playerId: 3 }] }, { situation: "pp", number: 1, complete: true }]);
  });
  it("does not confirm conditional starts or assign a skater goalie status", () => {
    const players = [...roster, { playerId: 100, fullName: "Jake Oettinger", lastName: "Oettinger", position: "G" }];
    expect(extractTweetPlayerEvents({ text: "Oettinger will start if healthy. McLeod will start at center.", players, publishedAt: null })).toMatchObject([{ playerId: 100, state: "projected" }]);
  });
  it("keeps partial ES reports and camp groups out of forecast assignments", () => {
    const partial = interpretTweetUnits("Tonight\nMcLeod Norris Helenius", roster);
    expect(assignmentsFor({ metadata: { interpretation: partial } } as any)).toEqual([]);
    const camp = interpretTweetUnits("Camp group A\nPP1: Guenther Cooley Schmaltz Keller Sergachev\nPP2: Lee Trocheck Yamamoto Hayton Marino", roster);
    expect(assignmentsFor({ metadata: { interpretation: camp } } as any)).toEqual([]);
  });
  it("reconciles bad tokenization separately from missing membership", () => {
    const row = { id: "1", raw_name: "McLeod Norris Helenius", context_text: "McLeod Norris Helenius" } as any;
    expect(reconcileAlias(row, roster, roster)).toMatchObject({ disposition: "invalid_extraction", playerIds: [1, 2, 3] });
    expect(reconcileAlias({ ...row, raw_name: "Trocheck" }, roster, [])).toMatchObject({ disposition: "review", reason: "missing_membership", candidates: [13] });
    expect(reconcileAlias({ ...row, raw_name: "Dower Nilsson" }, roster, roster)).toMatchObject({ disposition: "resolved", playerId: 6 });
  });
  it("uses the new parser through the receiver's shared source builder", () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const source = buildLinesCccSourceFromIftttEvent({
      event: { id: "test", source: "ifttt", source_account: "gamedaylines", username: "gamedaylines", text: "Utah power play units\nGuenther-Cooley-Schmaltz\nKeller-Sergachev\n\nLee-Trocheck-Yamamoto\nHayton-Marino", link_to_tweet: null, tweet_id: "123", tweet_created_at: "2026-09-18T15:00:00Z", created_at_label: null, raw_payload: {}, received_at: "2026-09-18T15:01:00Z" },
      snapshotDate: "2026-09-18", teams: [{ id: 59, abbreviation: "UTA", name: "Utah Mammoth", shortName: "Mammoth", location: "Utah", slug: "utah-mammoth", hashtags: ["TusksUp"] }],
      rosterByTeam: new Map([[59, roster]]), gameIdByTeamId: new Map(),
    } as any);
    expect(source.metadata?.interpretation).toMatchObject({ units: [{ situation: "pp", complete: true }, { situation: "pp", complete: true }] });
    expect(source.defensePairs).toEqual([]);
    expect(source.goalies).toEqual([]);
  });
});

// Exact retained public receipt bodies; identities are only those present in the
// receipt's retained roster context. No membership is invented for missing names.
const auditReceipts = {
  "2108961243746771167": {
    text: "RT @wmjsports: #Flyers lines & pairs in warmups @ Bruins 10/10: \n\nZegras-Dvorak-Foerster\nTippett-Couturier-Michkov\nBarkey-Cates-Martone\nWilson-Acciari-Bunting\n\nSanheim-Drysdale\nSeeler-Jiricek\nGrans-Benoit\n\nVladar in goal, Woll backs him up https://t.co/5HwH1dB0Av",
    publishedAt: "2026-10-10 16:41:00+00",
    players: [

    ],
    eventPlayers: [
      {"playerId": 8475253,"fullName": "Garrett Wilson","lastName": "Wilson","teamId": 4,"position": "L","aliases": ["Garrett Wilson"]},
      {"playerId": 8476372,"fullName": "Nick Seeler","lastName": "Seeler","teamId": 4,"position": "D","aliases": ["Nick Seeler"]},
      {"playerId": 8476461,"fullName": "Sean Couturier","lastName": "Couturier","teamId": 4,"position": "C","aliases": ["Sean Couturier"]},
      {"playerId": 8477948,"fullName": "Travis Sanheim","lastName": "Sanheim","teamId": 4,"position": "D","aliases": ["Travis Sanheim"]},
      {"playerId": 8477989,"fullName": "Christian Dvorak","lastName": "Dvorak","teamId": 4,"position": "C","aliases": ["Christian Dvorak"]},
      {"playerId": 8478435,"fullName": "Dan Vladar","lastName": "Vladar","teamId": 4,"position": "G","aliases": ["Dan Vladar"]},
      {"playerId": 8478569,"fullName": "Noel Acciari","lastName": "Acciari","teamId": 4,"position": "C","aliases": ["Noel Acciari"]},
      {"playerId": 8479361,"fullName": "Joseph Woll","lastName": "Woll","teamId": 4,"position": "G","aliases": ["Joseph Woll"]},
      {"playerId": 8480015,"fullName": "Owen Tippett","lastName": "Tippett","teamId": 4,"position": "R","aliases": ["Owen Tippett"]},
      {"playerId": 8480220,"fullName": "Noah Cates","lastName": "Cates","teamId": 4,"position": "L","aliases": ["Noah Cates"]},
      {"playerId": 8481122,"fullName": "Simon Benoit","lastName": "Benoit","teamId": 4,"position": "D","aliases": ["Simon Benoit"]},
      {"playerId": 8481533,"fullName": "Trevor Zegras","lastName": "Zegras","teamId": 4,"position": "C","aliases": ["Trevor Zegras"]},
      {"playerId": 8482142,"fullName": "Jamie Drysdale","lastName": "Drysdale","teamId": 4,"position": "D","aliases": ["Jamie Drysdale"]},
      {"playerId": 8482159,"fullName": "Tyson Foerster","lastName": "Foerster","teamId": 4,"position": "R","aliases": ["Tyson Foerster"]},
      {"playerId": 8482169,"fullName": "Helge Grans","lastName": "Grans","teamId": 4,"position": "D","aliases": ["Helge Grans"]},
      {"playerId": 8482728,"fullName": "Nate Benoit","lastName": "Benoit","teamId": 30,"position": "D","aliases": ["Nate Benoit"]},
      {"playerId": 8483460,"fullName": "David Jiricek","lastName": "Jiricek","teamId": 4,"position": "D","aliases": ["David Jiricek"]},
      {"playerId": 8484142,"fullName": "Denver Barkey","lastName": "Barkey","teamId": 4,"position": "C","aliases": ["Denver Barkey"]},
      {"playerId": 8484163,"fullName": "Jakub Dvorak","lastName": "Dvorak","teamId": 26,"position": "D","aliases": ["Jakub Dvorak"]},
      {"playerId": 8484387,"fullName": "Matvei Michkov","lastName": "Michkov","teamId": 4,"position": "R","aliases": ["Matvei Michkov"]},
      {"playerId": 8484790,"fullName": "Adam Jiricek","lastName": "Jiricek","teamId": 19,"position": "D","aliases": ["Adam Jiricek"]},
      {"playerId": 8485406,"fullName": "Porter Martone","lastName": "Martone","teamId": 4,"position": "R","aliases": ["Porter Martone"]}
    ],
  },
  "2108961062892568787": {
    text: "RT @NHLFlyers: Injury updates:\n\n• Travis Konecny (lower-body) and Cam York (upper-body) are day-to-day.\n• Rasmus Ristolainen has been placed on IR (upper-body) retroactive to Oct. 3.\n• Helge Grans has been activated from Injured, Non-Roster.\n• Nikita Grebenkin underwent successful back surgery and will be out a minimum of four months. https://t.co/mYCalD0677",
    publishedAt: "2026-10-10 16:41:00+00",
    players: [

    ],
    eventPlayers: [
      {"playerId": 8477499,"fullName": "Rasmus Ristolainen","lastName": "Ristolainen","teamId": 4,"position": "D","aliases": ["Rasmus Ristolainen"]},
      {"playerId": 8478439,"fullName": "Travis Konecny","lastName": "Konecny","teamId": 4,"position": "R","aliases": ["Travis Konecny"]},
      {"playerId": 8480840,"fullName": "Oskar Bäck","lastName": "Bäck","teamId": 25,"position": "C","aliases": ["Oskar Bäck"]},
      {"playerId": 8481546,"fullName": "Cam York","lastName": "York","teamId": 4,"position": "D","aliases": ["Cam York"]},
      {"playerId": 8482169,"fullName": "Helge Grans","lastName": "Grans","teamId": 4,"position": "D","aliases": ["Helge Grans"]},
      {"playerId": 8483733,"fullName": "Nikita Grebenkin","lastName": "Grebenkin","teamId": 4,"position": "R","aliases": ["Nikita Grebenkin"]},
      {"playerId": 8484455,"fullName": "Nathaniel Day","lastName": "Day","teamId": 22,"position": "G","aliases": ["Nathaniel Day"]}
    ],
  },
  "2108946348364153181": {
    text: "Flyers Starting Goalie: Dan Vladar\nVs\nBruins Starting Goalie: Jeremy Swayman\nPer @NHLFlyers & @JoeyMacHockey",
    publishedAt: "2026-10-10 15:42:00+00",
    players: [

    ],
    eventPlayers: [
      {"playerId": 8478435,"fullName": "Dan Vladar","lastName": "Vladar","teamId": 4,"position": "G","aliases": ["Dan Vladar"]},
      {"playerId": 8480280,"fullName": "Jeremy Swayman","lastName": "Swayman","teamId": 6,"position": "G","aliases": ["Jeremy Swayman"]}
    ],
  },
  "2108958735309865096": {
    text: "Confirmed Bruins Starting Goalie: Jeremy Swayman \nConfirmed Flyers Starting Goalie: Dan Vladar https://t.co/4hXg9xv9LV",
    publishedAt: "2026-10-10 16:31:00+00",
    players: [

    ],
    eventPlayers: [
      {"playerId": 8478435,"fullName": "Dan Vladar","lastName": "Vladar","teamId": 4,"position": "G","aliases": ["Dan Vladar"]},
      {"playerId": 8480280,"fullName": "Jeremy Swayman","lastName": "Swayman","teamId": 6,"position": "G","aliases": ["Jeremy Swayman"]}
    ],
  },
  "2108968319835603270": {
    text: "RT @mark_scheig: Good morning from St. Louis. First road game and first back-to-back for #CBJ this season.\n\nJet Greaves in net per Rick Bowness. \nThey have some gametime decisions and will skate all 22 skaters in warmups. https://t.co/ukvRZRu3pL",
    publishedAt: "2026-10-10 17:10:00+00",
    players: [

    ],
    eventPlayers: [
      {"playerId": 8480840,"fullName": "Oskar Bäck","lastName": "Bäck","teamId": 25,"position": "C","aliases": ["Oskar Bäck"]},
      {"playerId": 8482982,"fullName": "Jet Greaves","lastName": "Greaves","teamId": 29,"position": "G","aliases": ["Jet Greaves"]}
    ],
  },
  "2108974712621805603": {
    text: "RT @Real_Max_Miller: Celebrini will take warmups but still considered a GTD. #SJSharks\n\nSherwood will do the same. \n\nAskarov starts",
    publishedAt: "2026-10-10 17:35:00+00",
    players: [

    ],
    eventPlayers: [
      {"playerId": 8480748,"fullName": "Kiefer Sherwood","lastName": "Sherwood","teamId": 28,"position": "L","aliases": ["Kiefer Sherwood"]},
      {"playerId": 8480817,"fullName": "K'Andre Miller","lastName": "Miller","teamId": 12,"position": "D","aliases": ["K'Andre Miller"]},
      {"playerId": 8482137,"fullName": "Yaroslav Askarov","lastName": "Askarov","teamId": 28,"position": "G","aliases": ["Yaroslav Askarov"]},
      {"playerId": 8484388,"fullName": "Daniil But","lastName": "But","teamId": 68,"position": "L","aliases": ["Daniil But"]},
      {"playerId": 8484416,"fullName": "Quentin Miller","lastName": "Miller","teamId": 8,"position": "G","aliases": ["Quentin Miller"]},
      {"playerId": 8484449,"fullName": "Aiden Celebrini","lastName": "Celebrini","teamId": 23,"position": "D","aliases": ["Aiden Celebrini"]},
      {"playerId": 8484801,"fullName": "Macklin Celebrini","lastName": "Celebrini","teamId": 28,"position": "C","aliases": ["Macklin Celebrini"]},
      {"playerId": 8485608,"fullName": "Ryan Miller","lastName": "Miller","teamId": 5,"position": "C","aliases": ["Ryan Miller"]}
    ],
  },
  "2101333176509686110": {
    text: "RT @RyanHenkel_: Power play groupings \n\nPP1: Gostisbehere, Aho, Ehlers, Svechnikov, Blake\n\nPP2: Miller, Walker, Hall, Jankowski, Stankoven\n\n*Jarvis sitting with the powe play guys, just not participating in run throughs",
    publishedAt: "2026-09-19 15:30:00+00",
    players: [
      {"playerId": 8475791,"fullName": "Taylor Hall","lastName": "Hall","teamId": 12,"position": "L","aliases": ["Taylor Hall"]},
      {"playerId": 8476873,"fullName": "Mark Jankowski","lastName": "Jankowski","teamId": 12,"position": "L","aliases": ["Mark Jankowski"]},
      {"playerId": 8476906,"fullName": "Shayne Gostisbehere","lastName": "Gostisbehere","teamId": 12,"position": "D","aliases": ["Shayne Gostisbehere"]},
      {"playerId": 8477940,"fullName": "Nikolaj Ehlers","lastName": "Ehlers","teamId": 12,"position": "L","aliases": ["Nikolaj Ehlers"]},
      {"playerId": 8478427,"fullName": "Sebastian Aho","lastName": "Aho","teamId": 12,"position": "C","aliases": ["Sebastian Aho"]},
      {"playerId": 8480336,"fullName": "Sean Walker","lastName": "Walker","teamId": 12,"position": "D","aliases": ["Sean Walker"]},
      {"playerId": 8480817,"fullName": "K'Andre Miller","lastName": "Miller","teamId": 12,"position": "D","aliases": ["K'Andre Miller"]},
      {"playerId": 8480830,"fullName": "Andrei Svechnikov","lastName": "Svechnikov","teamId": 12,"position": "R","aliases": ["Andrei Svechnikov"]},
      {"playerId": 8482093,"fullName": "Seth Jarvis","lastName": "Jarvis","teamId": 12,"position": "R","aliases": ["Seth Jarvis"]},
      {"playerId": 8482702,"fullName": "Logan Stankoven","lastName": "Stankoven","teamId": 12,"position": "C","aliases": ["Logan Stankoven"]},
      {"playerId": 8482809,"fullName": "Jackson Blake","lastName": "Blake","teamId": 12,"position": "R","aliases": ["Jackson Blake"]}
    ],
    eventPlayers: [

    ],
  },
  "2106513524029821025": {
    text: "RT @Gabby_Shirley_: a look at the #Bolts lines and D pairings from warmups … they will be going with 11 forwards and 7 defensemen: \n\nGoncalves - Point - Kucherov\nHagel - Cirelli - Guentzel\nMikheyev - Girgensons - Holmberg\nViel - Geekie \n\nMoser - Carlson\nMcDonagh - Cernak\nHedman - Lilleberg \nD’Astous \n\n🥅 Vasilevskiy \nHildeby",
    publishedAt: "2026-10-03 22:35:00+00",
    players: [
      {"playerId": 8474151,"fullName": "Ryan McDonagh","lastName": "McDonagh","teamId": 14,"position": "D","aliases": ["Ryan McDonagh","McDonagh"]},
      {"playerId": 8474590,"fullName": "John Carlson","lastName": "Carlson","teamId": 14,"position": "D","aliases": ["John Carlson"]},
      {"playerId": 8475167,"fullName": "Victor Hedman","lastName": "Hedman","teamId": 14,"position": "D","aliases": ["Victor Hedman"]},
      {"playerId": 8476453,"fullName": "Nikita Kucherov","lastName": "Kucherov","teamId": 14,"position": "R","aliases": ["Nikita Kucherov","Kucherov"]},
      {"playerId": 8476878,"fullName": "Zemgus Girgensons","lastName": "Girgensons","teamId": 14,"position": "C","aliases": ["Zemgus Girgensons","Girgensons"]},
      {"playerId": 8476883,"fullName": "Andrei Vasilevskiy","lastName": "Vasilevskiy","teamId": 14,"position": "G","aliases": ["Andrei Vasilevskiy","Vasilevskiy"]},
      {"playerId": 8477404,"fullName": "Jake Guentzel","lastName": "Guentzel","teamId": 14,"position": "C","aliases": ["Jake Guentzel","Guentzel"]},
      {"playerId": 8478010,"fullName": "Brayden Point","lastName": "Point","teamId": 14,"position": "C","aliases": ["Brayden Point","Point"]},
      {"playerId": 8478416,"fullName": "Erik Cernak","lastName": "Cernak","teamId": 14,"position": "D","aliases": ["Erik Cernak","Cernak"]},
      {"playerId": 8478519,"fullName": "Anthony Cirelli","lastName": "Cirelli","teamId": 14,"position": "C","aliases": ["Anthony Cirelli","Cirelli"]},
      {"playerId": 8479542,"fullName": "Brandon Hagel","lastName": "Hagel","teamId": 14,"position": "L","aliases": ["Brandon Hagel","Hagel"]},
      {"playerId": 8479705,"fullName": "Jeffrey Viel","lastName": "Viel","teamId": 14,"position": "L","aliases": ["Jeffrey Viel"]},
      {"playerId": 8480426,"fullName": "Charle-Edouard D'Astous","lastName": "D'Astous","teamId": 14,"position": "D","aliases": ["Charle-Edouard D'Astous"]},
      {"playerId": 8480995,"fullName": "Pontus Holmberg","lastName": "Holmberg","teamId": 14,"position": "R","aliases": ["Pontus Holmberg"]},
      {"playerId": 8481624,"fullName": "Ilya Mikheyev","lastName": "Mikheyev","teamId": 14,"position": "R","aliases": ["Ilya Mikheyev"]},
      {"playerId": 8482201,"fullName": "Gage Goncalves","lastName": "Goncalves","teamId": 14,"position": "C","aliases": ["Gage Goncalves","Goncalves"]},
      {"playerId": 8482655,"fullName": "J.J. Moser","lastName": "Moser","teamId": 14,"position": "D","aliases": ["J.J. Moser","Moser"]},
      {"playerId": 8482929,"fullName": "Emil Lilleberg","lastName": "Lilleberg","teamId": 14,"position": "D","aliases": ["Emil Lilleberg","Lilleberg"]},
      {"playerId": 8483447,"fullName": "Conor Geekie","lastName": "Geekie","teamId": 14,"position": "C","aliases": ["Conor Geekie"]},
      {"playerId": 8483710,"fullName": "Dennis Hildeby","lastName": "Hildeby","teamId": 14,"position": "G","aliases": ["Dennis Hildeby"]}
    ],
    eventPlayers: [
      {"playerId": 8474151,"fullName": "Ryan McDonagh","lastName": "McDonagh","teamId": 14,"position": "D","aliases": ["Ryan McDonagh","McDonagh"]},
      {"playerId": 8474590,"fullName": "John Carlson","lastName": "Carlson","teamId": 14,"position": "D","aliases": ["John Carlson"]},
      {"playerId": 8475167,"fullName": "Victor Hedman","lastName": "Hedman","teamId": 14,"position": "D","aliases": ["Victor Hedman"]},
      {"playerId": 8476453,"fullName": "Nikita Kucherov","lastName": "Kucherov","teamId": 14,"position": "R","aliases": ["Nikita Kucherov","Kucherov"]},
      {"playerId": 8476878,"fullName": "Zemgus Girgensons","lastName": "Girgensons","teamId": 14,"position": "C","aliases": ["Zemgus Girgensons","Girgensons"]},
      {"playerId": 8476883,"fullName": "Andrei Vasilevskiy","lastName": "Vasilevskiy","teamId": 14,"position": "G","aliases": ["Andrei Vasilevskiy","Vasilevskiy"]},
      {"playerId": 8477404,"fullName": "Jake Guentzel","lastName": "Guentzel","teamId": 14,"position": "C","aliases": ["Jake Guentzel","Guentzel"]},
      {"playerId": 8478010,"fullName": "Brayden Point","lastName": "Point","teamId": 14,"position": "C","aliases": ["Brayden Point","Point"]},
      {"playerId": 8478416,"fullName": "Erik Cernak","lastName": "Cernak","teamId": 14,"position": "D","aliases": ["Erik Cernak","Cernak"]},
      {"playerId": 8478519,"fullName": "Anthony Cirelli","lastName": "Cirelli","teamId": 14,"position": "C","aliases": ["Anthony Cirelli","Cirelli"]},
      {"playerId": 8479542,"fullName": "Brandon Hagel","lastName": "Hagel","teamId": 14,"position": "L","aliases": ["Brandon Hagel","Hagel"]},
      {"playerId": 8479705,"fullName": "Jeffrey Viel","lastName": "Viel","teamId": 14,"position": "L","aliases": ["Jeffrey Viel"]},
      {"playerId": 8479987,"fullName": "Morgan Geekie","lastName": "Geekie","teamId": 6,"position": "C","aliases": ["Morgan Geekie"]},
      {"playerId": 8480426,"fullName": "Charle-Edouard D'Astous","lastName": "D'Astous","teamId": 14,"position": "D","aliases": ["Charle-Edouard D'Astous"]},
      {"playerId": 8480995,"fullName": "Pontus Holmberg","lastName": "Holmberg","teamId": 14,"position": "R","aliases": ["Pontus Holmberg"]},
      {"playerId": 8481624,"fullName": "Ilya Mikheyev","lastName": "Mikheyev","teamId": 14,"position": "R","aliases": ["Ilya Mikheyev"]},
      {"playerId": 8482201,"fullName": "Gage Goncalves","lastName": "Goncalves","teamId": 14,"position": "C","aliases": ["Gage Goncalves","Goncalves"]},
      {"playerId": 8482655,"fullName": "J.J. Moser","lastName": "Moser","teamId": 14,"position": "D","aliases": ["J.J. Moser","Moser"]},
      {"playerId": 8482929,"fullName": "Emil Lilleberg","lastName": "Lilleberg","teamId": 14,"position": "D","aliases": ["Emil Lilleberg","Lilleberg"]},
      {"playerId": 8483447,"fullName": "Conor Geekie","lastName": "Geekie","teamId": 14,"position": "C","aliases": ["Conor Geekie"]},
      {"playerId": 8483710,"fullName": "Dennis Hildeby","lastName": "Hildeby","teamId": 14,"position": "G","aliases": ["Dennis Hildeby"]}
    ],
  }
};

describe("retained audit claim regressions", () => {
  const events = (id: keyof typeof auditReceipts) => {
    const fixture = auditReceipts[id];
    return extractTweetPlayerEvents({ text: fixture.text, players: fixture.eventPlayers, publishedAt: fixture.publishedAt });
  };
  it("binds coordinated DTD and surgery to full subjects, preserving IR and minimum duration", () => {
    const claims = events("2108961062892568787");
    expect(claims.map((event) => event.playerId)).not.toContain(8480840);
    expect(claims).toEqual(expect.arrayContaining([
      expect.objectContaining({ playerId: 8478439, availability: "uncertain" }),
      expect.objectContaining({ playerId: 8481546, availability: "uncertain" }),
      expect.objectContaining({ playerId: 8477499, availability: "out", effectiveDate: "2026-10-03" }),
      expect.objectContaining({ playerId: 8483733, availability: "out", timeline: expect.objectContaining({ minimum: 4, maximum: null, unit: "months" }) }),
    ]));
    expect(claims.find((event) => event.playerId === 8482169)?.availability).not.toBe("available");
    const text = auditReceipts["2108961062892568787"].text;
    for (const claim of claims) expect(text.slice(claim.evidence.start, claim.evidence.end)).toBe(claim.evidence.text);
  });
  it("keeps distinct parenthetical availability predicates with their own subjects", () => {
    const text = "Konecny (will play tonight) and Couturier (ruled out tonight)";
    const players = [auditReceipts["2108961062892568787"].eventPlayers.find((player) => player.playerId === 8478439)!,
      auditReceipts["2108961243746771167"].eventPlayers.find((player) => player.playerId === 8476461)!];
    const claims = extractTweetPlayerEvents({ text, players, publishedAt: null });
    expect(claims).toMatchObject([
      { playerId: 8478439, availability: "available" },
      { playerId: 8476461, availability: "out" },
    ]);
    expect(claims[0]!.evidence.text).not.toContain("Couturier");
    for (const claim of claims) expect(text.slice(claim.evidence.start, claim.evidence.end)).toBe(claim.evidence.text);
  });
  it("keeps distinct parenthetical starter and backup roles with their own subjects", () => {
    const text = "Vladar (confirmed starter) and Woll (backup)";
    const claims = extractTweetPlayerEvents({ text, players: auditReceipts["2108961243746771167"].eventPlayers, publishedAt: null });
    expect(claims).toMatchObject([
      { playerId: 8478435, kind: "goalie", state: "confirmed", goalieRole: "starter" },
      { playerId: 8479361, kind: "goalie", state: "confirmed", goalieRole: "backup" },
    ]);
    expect(claims[0]!.evidence.text).not.toContain("Woll");
    for (const claim of claims) expect(text.slice(claim.evidence.start, claim.evidence.end)).toBe(claim.evidence.text);
  });
  it("preserves explicit starter versus backup roles", () => {
    expect(events("2108961243746771167").filter((event) => event.kind === "goalie")).toMatchObject([
      { playerName: "Dan Vladar", state: "confirmed", goalieRole: "starter" },
      { playerName: "Joseph Woll", state: "confirmed", goalieRole: "backup" },
    ]);
  });
  it.each(["2108946348364153181", "2108958735309865096"] as const)("keeps both CCC starting-goalie subjects in %s", (id) => {
    const claims = events(id);
    expect(claims.filter((event) => event.kind === "goalie")).toHaveLength(2);
    expect(new Set(claims.map((event) => event.teamId))).toEqual(new Set([4, 6]));
    expect(claims.every((event) => event.state === "confirmed" && event.goalieRole === "starter")).toBe(true);
  });
  it.each(["2108968319835603270", "2108974712621805603"] as const)("confirms affirmative goalie prose in %s", (id) => {
    expect(events(id).filter((event) => event.kind === "goalie")).toMatchObject([{ state: "confirmed", goalieRole: "starter" }]);
  });
  it("does not derive a camp group from power play groupings", () => {
    const f = auditReceipts["2101333176509686110"];
    const parsed = interpretTweetUnits(f.text, f.players);
    expect(parsed.units).toHaveLength(2);
    expect(parsed.units.every((unit) => unit.group == null && unit.situation === "pp" && unit.complete)).toBe(true);
  });
  it("parses all eleven forwards, seven defensemen and ordered goalies in the declared Tampa formation", () => {
    const f = auditReceipts["2106513524029821025"];
    const parsed = interpretTweetUnits(f.text, f.players);
    expect(parsed.formation).toEqual({ forwards: 11, defense: 7 });
    expect(parsed.units.filter((unit) => unit.situation === "es_forward").map((unit) => unit.players.length)).toEqual([3, 3, 3, 2]);
    expect(parsed.units.filter((unit) => unit.situation === "es_defense").map((unit) => unit.players.length)).toEqual([2, 2, 2, 1]);
    expect(parsed.units.filter((unit) => unit.situation === "goalie").flatMap((unit) => unit.players.map((player) => player.name))).toEqual(["Andrei Vasilevskiy", "Dennis Hildeby"]);
    expect(completeEvenStrengthUnits(parsed)).toHaveLength(8);
    expect(assignmentsFor({ team_id: 14, metadata: { interpretation: parsed } } as any).filter((assignment) => ["forward_line", "defense_pair"].includes(assignment.unit_type))).toHaveLength(18);
    expect(completeEvenStrengthUnits({ ...parsed, formation: undefined })).toEqual([]);
    expect(completeEvenStrengthUnits({ ...parsed, units: parsed.units.slice(1) })).toEqual([]);
    for (const unit of parsed.units) for (const span of unit.evidence) expect(f.text.slice(span.start, span.end)).toBe(span.text);
  });
  it("preserves a credited goalie announcement, the full matchup and the governing conditions", () => {
    const player = { playerId: 8484170, fullName: "Jacob Fowler", lastName: "Fowler", teamId: 8, position: "G" };
    const source = "#Habs Martin St-Louis confirms Jacob Fowler will get the start tonight vs. the #mnwild";
    const read = (text: string, teamIds = [8, 30], skater = player) =>
      extractTweetPlayerEvents({ text, players: [skater], gameTeamIds: teamIds, publishedAt: "2026-11-10T16:12:29Z",
        includeClaimAnchors: true }).filter(e => e.kind === "goalie" && e.state === "confirmed");
    expect(read(source)).toMatchObject([{ playerId: player.playerId, goalieRole: "starter", evidence: { start: 0, end: source.length, text: source },
      claimAnchor: { subjectSpan: { text: "Jacob Fowler" }, predicateSpan: { text: "will get the start tonight vs. the #mnwild" } } }]);
    for (const text of [source + " if healthy.", source + "?", source + ". Correction: he is backing up.",
      "Yesterday: " + source, "Practice notes:\n" + source, source.replace("confirms", "thinks"),
      source.replace("#mnwild", "#Habs"), source.replace("tonight", "tomorrow"), source.replace("tonight", "in practice")]) {
      expect(read(text), text).toEqual([]);
    }
    expect(read(source, [8, 6])).toEqual([]);
    expect(read(source, [8, 30], { ...player, teamId: 30 })).toEqual([]);
    expect(read(source, [8, 30], { ...player, position: "C" })).toEqual([]);
    for (const includeClaimAnchors of [false, true]) {
      const fromDatedRoster = (gameTeamIds: number[]) => extractTweetPlayerEvents({
        text: source, players: [player], includeClaimAnchors, publicationRoster: true, gameTeamIds,
        publishedAt: "2026-11-10T16:12:29Z",
      }).filter(e => e.kind === "goalie");
      expect(fromDatedRoster([8, 30])).toMatchObject([{ state: "confirmed", evidence: { text: source } }]);
      for (const sides of [[], [8], [8, 6]]) expect(fromDatedRoster(sides)).toEqual([]);
    }
  });
  it("credits the same goalie's explicit start after a first-off observation only on its verified dated matchup", () => {
    const hart = { playerId: 8479394, fullName: "Carter Hart", lastName: "Hart", teamId: 54, position: "G" };
    const skinner = { playerId: 8479973, fullName: "Stuart Skinner", lastName: "Skinner", teamId: 52, position: "G" };
    const source = "Carter Hart was the first goalie off for #VegasBorn and will start in goal vs #NHLJets who counter with Stuart Skinner.";
    const read = (text: string, gameTeamIds: number[] = [54, 52], verifiedFirstOffDate: string | null = "2026-11-21", publicationRoster = true, subject = hart) =>
      extractTweetPlayerEvents({ text, gameTeamIds, publicationRoster, verifiedFirstOffDate, players: [subject, skinner],
        publishedAt: "2026-11-21T17:29:24Z" }).filter(e => e.kind === "goalie");
    for (const text of [source, "RT @WiebesWorld: " + source]) {
      const confirmed = read(text).filter(e => e.state === "confirmed");
      expect(confirmed).toMatchObject([{ playerId: hart.playerId, teamId: 54, modality: "affirmative", goalieRole: "starter",
        effectiveDate: "2026-11-21", claimAnchor: { subjectSpan: { text: "Carter Hart" }, predicateSpan: { text: "will start in goal vs #NHLJets" } } }]);
      expect(confirmed[0]!.observation).toBeUndefined();
      for (const span of [confirmed[0]!.evidence, confirmed[0]!.claimAnchor!.subjectSpan, confirmed[0]!.claimAnchor!.predicateSpan])
        expect(text.slice(span.start, span.end)).toBe(span.text);
      expect(confirmed[0]!.evidence.text).toBe(source.split(" who counter")[0]);
    }
    for (const sides of [[], [54], [54, 54], [52, 8]]) expect(read(source, sides)).toEqual([]);
    expect(read(source, [54, 52], "2026-11-21", true, { ...hart, teamId: 52 })).toEqual([]);
    for (const events of [read(source, [54, 52], null), read(source, [54, 52], "2026-11-21", false),
      ...[source.split(" and will")[0]!, source.replace("and will", "and might"), source.replace("and will", "and Skinner will"),
        source.replace("and will", "and tomorrow will"), source.replace("#NHLJets", "#VegasBorn"), source + " Correction: he is backing up.",
        source.replace("who counter with Stuart Skinner.", "if healthy."), "Practice: " + source].map(text => read(text))]) {
      expect(events.filter(e => e.playerId === hart.playerId && e.state === "confirmed")).toEqual([]);
    }
    expect(read(source.split(" and will")[0]!)).toMatchObject([{ playerId: hart.playerId, state: "projected", observation: "first_off" }]);
  });
  it("reports a goalie start with a career-record aside only when the dated sides match", () => {
    const player = { playerId: 8481692, fullName: "Dustin Wolf", lastName: "Wolf", teamId: 20, position: "G" };
    const sentence = "Dustin Wolf, 11-2 in his career versus his hometown team #SJSharks, will get the start in goal for #Flames in San Jose tonight.";
    const source = sentence + " https://t.co/Rl7nDwuFOG";
    const read = (text: string, gameTeamIds = [20, 28], publicationRoster = true, verifiedGoalieRepost = false) => extractTweetPlayerEvents({
      text, players: [player], gameTeamIds, publicationRoster, verifiedGoalieRepost,
      publishedAt: "2026-11-17T19:14:20Z", includeClaimAnchors: true,
    }).filter(event => event.kind === "goalie" && event.state === "confirmed");
    expect(read(source)).toMatchObject([{ playerId: 8481692, goalieRole: "starter", evidence: { start: 0, end: sentence.length, text: sentence },
      claimAnchor: { subjectSpan: { text: "Dustin Wolf" }, predicateSpan: { text: "will get the start in goal for #Flames in San Jose tonight" } } }]);
    const wrapper = "RT @dwillsnhl: ";
    expect(read(wrapper + source, [20, 28], true, true)).toMatchObject([{ evidence: { start: wrapper.length, text: sentence },
      claimAnchor: { subjectSpan: { start: wrapper.length, text: "Dustin Wolf" } } }]);
    expect(read(wrapper + source)).toEqual([]);
    expect(read(source, [20, 1])).toEqual([]);
    expect(read(source, [20, 28], false)).toEqual([]);
    for (const text of [
      source.replace("tonight", "tomorrow"), source.replace("will get", "might get"), source.replace("will get", "is projected to get"),
      source.replace("get the start", "back him up"), source.replace("#Flames", "#FlyTogether"),
      "Warmup: " + source, "Dustin Wolf | Dan Vladar", sentence + " Correction: Wolf is backing up.",
      sentence.replace("tonight.", "tonight if healthy."), sentence.replace("tonight.", "tonight?"),
    ]) expect(read(text), text).toEqual([]);
  });
  it("binds a direct start announcement to its goalie and preserves the source span", () => {
    const player = { playerId: 8476914, fullName: "Joonas Korpisalo", lastName: "Korpisalo", position: "G", teamId: 3 };
    const clause = "Korpisalo will get the start in net.";
    const text = "Dorofeyev is on the ice right now and looks like he’s good for tonight. " + clause + " #NYR";
    const read = (source: string) => extractTweetPlayerEvents({ text: source, players: [player], publishedAt: null, claimAware: true })
      .filter(event => event.state === "confirmed");
    expect(read(text)).toMatchObject([{ playerId: player.playerId, goalieRole: "starter",
      evidence: { start: text.indexOf(clause), end: text.indexOf(clause) + clause.length, text: clause } }]);
    for (const source of [
      "Looks like " + clause, "If healthy, " + clause, "Yesterday’s projected lineup:\n" + clause,
      "Practice notes:\n" + clause, "Rumor: " + clause, "Korpisalo will get the start in net if healthy.",
      "Korpisalo will get the start in net?", "Korpisalo will get the start tomorrow.",
      clause + " Correction: he will back up.", "The suggestion was: “" + clause + "”",
    ]) expect(read(source), source).toEqual([]);
  });
  it.each(["Hart is expected in goal", "The coach would expect Hart to start", "Coach did not confirm Hart will start", "Hart starts if healthy", "Hart is not the starter", "Hart is first goalie off", "Hart has made two starts this season.", "Hart is in the starter net at practice.", "Hart did not start yesterday."])("preserves uncertainty or negation in %s", (text) => {
    const claims = extractTweetPlayerEvents({ text, players: [{ playerId: 100, fullName: "Carter Hart", lastName: "Hart", position: "G" }], publishedAt: null });
    expect(claims).toHaveLength(1);
    expect(claims[0]!.state).not.toBe("confirmed");
  });
  describe("reported weekday goalie start", () => {
    const publishedAt = "2026-11-14T01:45:14Z";
    const goalie = { playerId: 8482447, fullName: "Leevi Meriläinen", lastName: "Meriläinen", position: "G", teamId: 23 };
    const literal = "Meriläinen starts Friday vs. the Rangers.";
    const full = "Leevi Merilainen: Goalie Start: " + literal + " https://t.co/5xXIlu7B1N";
    const read = (text: string, options: Partial<Parameters<typeof extractTweetPlayerEvents>[0]> = {}) =>
      extractTweetPlayerEvents({ text, players: [goalie], publishedAt, claimAware: true, ...options }).filter(e => e.state === "confirmed");

    it.each([literal, full])("retains the named opponent and source date in %s", text => {
      const events = extractTweetPlayerEvents({ text, publishedAt, players: [goalie], gameTeamIds: [3, 23], claimAware: true });
      expect(events).toMatchObject([{ playerId: goalie.playerId, state: "confirmed", effectiveDate: "2026-11-13",
        goalieRole: "starter", evidence: { start: text.indexOf(literal), end: text.indexOf(literal) + literal.length, text: literal } }]);
    });
    it.each([
      "Meriläinen is expected to start Friday vs. the Rangers.", "If healthy, " + literal,
      "At practice, " + literal, "Meriläinen starts Friday vs. the Rangers if healthy.",
      literal + " Correction: the coach has not chosen a starter.", literal.replace("Friday", "Saturday"),
      literal.replace("Rangers", "Canucks"), literal.replace("the Rangers", "New York"),
      literal.replace("the Rangers", "Utah U18"), literal.replace("vs.", "in"),
      "Garand: Goalie Start: " + literal, "The trip starts Friday vs. the Rangers."
    ])("withholds a confirmed claim for %s", text => {
      expect(read(text)).toEqual([]);
    });
    it("checks the publication clock, team and bound matchup independently", () => {
      const late = "2026-11-14T06:15:00Z";
      expect(read(literal, { publishedAt: late })).toMatchObject([{ effectiveDate: "2026-11-13" }]);
      expect(read(literal, { publishedAt: late, players: [{ ...goalie, teamId: null }] })).toEqual([]);
      expect(read(literal, { publishedAt: null })).toEqual([]);
      expect(read(literal, { gameTeamIds: [23, 7] })).toEqual([]);
      expect(read(literal, { players: [{ ...goalie, position: "D" }] })).toEqual([]);
      expect(read(full, { claimAware: false })).toEqual([]);
    });
  });
  describe("goalie matchup 'A vs B in goal'", () => {
    // Retained report receipt (VGK, game 2026020278 BUF/VGK, 11-08): only Hill was confirmed; Ellis got no event.
    const text = "It’s Colten Ellis vs Adin Hill in goal. The Bills are en route to Minny for MNF, so it’s the #Sabres and #Vgk.";
    const ellis = { playerId: 1, fullName: "Colten Ellis", lastName: "Ellis", position: "G", teamId: 7 };
    const hill = { playerId: 2, fullName: "Adin Hill", lastName: "Hill", position: "G", teamId: 54 };
    const goalies = (players: PlayerIdentity[], gameTeamIds?: number[]) => extractTweetPlayerEvents({ text, players, publishedAt: null, gameTeamIds })
      .map((event) => [event.playerId, event.kind, event.state]);
    const hillOnly = [[2, "goalie", "confirmed"]];

    it("confirms both goalies when they are on opposite sides of the bound game", () => {
      expect(goalies([ellis, hill], [7, 54])).toEqual([[1, "goalie", "confirmed"], [2, "goalie", "confirmed"]]);
      const skaters = [ellis, hill].map((player) => ({ ...player, position: "C" }));
      expect(extractTweetPlayerEvents({ text: "Colten Ellis vs Adin Hill tonight", players: skaters, publishedAt: null, gameTeamIds: [7, 54] })).toEqual([]);
    });
    it("never makes two same-team goalies both confirmed starters", () => {
      expect(goalies([{ ...ellis, teamId: 54 }, hill], [7, 54])).toEqual(hillOnly);
      // A list joined to one side must not ride the matchup into a second same-team starter.
      const lyon = { playerId: 3, fullName: "Alex Lyon", lastName: "Lyon", position: "G", teamId: 7 };
      const schmid = { playerId: 4, fullName: "Akira Schmid", lastName: "Schmid", position: "G", teamId: 54 };
      const chained = (chainText: string) => extractTweetPlayerEvents({ text: chainText, players: [ellis, lyon, hill, schmid], publishedAt: null, gameTeamIds: [7, 54] })
        .filter((event) => event.state === "confirmed").map((event) => event.playerId);
      expect(chained("Colten Ellis and Alex Lyon vs Adin Hill in goal")).toEqual([2]);
      expect(chained("Colten Ellis, Alex Lyon vs Adin Hill in goal")).toEqual([2]);
      expect(chained("Colten Ellis vs Adin Hill and Akira Schmid in goal")).not.toContain(1);
      expect(chained("Colten Ellis vs Adin Hill vs Akira Schmid in goal")).not.toContain(1);
    });
    it("does not share the predicate when either side is unresolved", () => {
      expect(goalies([ellis, hill])).toEqual(hillOnly);
      expect(goalies([ellis, hill], [54])).toEqual(hillOnly);
      expect(goalies([{ ...ellis, teamId: null }, hill], [7, 54])).toEqual(hillOnly);
      expect(goalies([{ ...ellis, teamId: 12 }, hill], [7, 54])).toEqual(hillOnly);
    });
  });
  it("keeps genuine full-name Bäck claims while abstaining on ordinary lower-case nouns", () => {
    const players = [{ playerId: 8480840, fullName: "Oskar Bäck", lastName: "Bäck", position: "C" }];
    expect(extractTweetPlayerEvents({ text: "Oskar Bäck suffered an injury", players, publishedAt: null })).toMatchObject([{ playerId: 8480840, kind: "injury" }]);
    expect(extractTweetPlayerEvents({ text: "successful back surgery with no named subject", players, publishedAt: null })).toEqual([]);
  });
  it("keeps game absence scoped to the game and does not infer season absence", () => {
    const text = "Josh Morrissey will not return to tonight’s game due to an upper body injury.";
    expect(extractTweetPlayerEvents({ text, players: [{ playerId: 8477504, fullName: "Josh Morrissey", lastName: "Morrissey", position: "D" }], publishedAt: null }))
      .toMatchObject([{ availability: "out", availabilityScope: "game" }]);
  });
  it("does not turn a skater pair or an undeclared short forward row into defense", () => {
    expect(interpretTweetUnits("Warmup lines:\nNorris-McLeod", roster).units.every((unit) => !unit.complete)).toBe(true);
    expect(interpretTweetUnits("Lines:\nNorris-McLeod-Hart", [...roster, { playerId: 100, fullName: "Carter Hart", lastName: "Hart", position: "G" }]).units.every((unit) => !unit.complete)).toBe(true);
  });
});


describe("Oct11 verified original regressions", () => {
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "lib/sources/fixtures/october11TroublesomeTweets.json"), "utf8"));
  const original = (id: string) => fixture.records.find((record: any) => record.tweetId === id);
  const events = (id: string) => {
    const record = original(id);
    return extractTweetPlayerEvents({ text: record.text, players: record.players, publishedAt: record.publishedAt });
  };

  it("keeps Shesterkin's season-long absence explicit without applying an old starter claim", () => {
    expect(events("2108957630253113386")).toMatchObject([{ playerName: "Igor Shesterkin", kind: "injury", availability: "out", times: { applicability: "unresolved" } }]);
    expect(extractTweetPlayerEvents({ text: "Shesterkin might be out for the rest of the season.", players: original("2108957630253113386").players, publishedAt: null })).toMatchObject([{ availability: "uncertain" }]);
  });

  it("preserves Veleno's decimal absence range separately from Korpisalo's four weeks", () => {
    expect(events("2108958442983686184")).toMatchObject([
      { playerName: "Joonas Korpisalo", availability: "out", timeline: { minimum: 4, maximum: 4, unit: "weeks" } },
      { playerName: "Joe Veleno", availability: "out", timeline: { purpose: "absence", minimum: 3, maximum: 3.5, unit: "months", text: "3-3.5 months" }, timelines: [{ minimum: 3, maximum: 3.5 }] },
    ]);
  });

  it("retains Dubois's uncertain tomorrow appearance and Roy's DTD separately", () => {
    expect(events("2108961406007570942")).toMatchObject([
      { playerName: "Pierre-Luc Dubois", availability: "uncertain", timeline: { targetDate: "2026-10-11" }, times: { applicability: "unresolved" } },
      { playerName: "Matt Roy", state: "ongoing", availability: "uncertain" },
    ]);
  });

  it("binds Merilainen's explicit pronoun start to the sole preceding goalie", () => {
    const record = original("2108996072647573721");
    expect(events(record.tweetId)).toMatchObject([{ playerName: "Leevi Meriläinen", kind: "goalie", state: "confirmed", times: { observation: record.publishedAt, applicability: "unresolved" } }]);
    const ambiguous = `${record.text.split(". He")[0]}. Another goalie is ready. He’ll get the start.`;
    expect(extractTweetPlayerEvents({ text: ambiguous, players: record.players, publishedAt: record.publishedAt }).some(event => event.state === "confirmed")).toBe(false);
  });

  it("preserves a governing without qualifier and its previous evidence anchor", () => {
    const text = "Morning skate without Hart on the ice.";
    const events = extractTweetPlayerEvents({ text, players: [{ playerId: 100, fullName: "Carter Hart", lastName: "Hart", position: "G" }], publishedAt: null, claimAware: true });
    expect(events).toMatchObject([{ kind: "participation", modality: "negated", availability: "unknown", legacyEvidenceStart: text.indexOf("Hart") }]);
    expect(events[0]!.evidence.text).toContain("without Hart");
    expect(text.slice(events[0]!.evidence.start, events[0]!.evidence.end)).toBe(events[0]!.evidence.text);
    expect(events.some(event => event.kind === "goalie" && event.state === "confirmed")).toBe(false);
  });

  it("retains Lindgren's explicit injured reserve status without confirming a game appearance", () => {
    expect(events("2108233461026726263")).toMatchObject([{ playerName: "Ryan Lindgren", availability: "out", times: { applicability: "unresolved" } }]);
    expect(extractTweetPlayerEvents({ text: "Lindgren is no longer on injured reserve.", players: original("2108233461026726263").players, publishedAt: null }).some(event => event.availability === "out")).toBe(false);
  });

  it("keeps separate availability predicates after negated IR membership", () => {
    expect(injuryAvailability("Lindgren is no longer on injured reserve.")).toBe("unknown");
    expect(injuryAvailability("Lindgren is no longer on injured reserve and will play tonight.")).toBe("available");
    expect(injuryAvailability("Lindgren is not on IR and will play tonight.")).toBe("available");
    expect(injuryAvailability("Lindgren is no longer on injured reserve but will not play tonight.")).toBe("out");
    expect(injuryAvailability("Lindgren is no longer on injured reserve and might play tonight.")).toBe("uncertain");
    expect(injuryAvailability("Lindgren is not on IR and will play tonight?")).toBe("uncertain");
  });

  it("numbers Carolina's first implicit structured row before later rows", () => {
    const record = original("2109051291372777568");
    const result = interpretTweetUnits(record.text, record.players);
    expect(result.units.filter(unit => unit.situation === "es_forward").map(unit => unit.number)).toEqual([1, 2, 3, 4]);
    expect(completeEvenStrengthUnits(result)).toHaveLength(7);
    for (const unit of result.units) for (const span of unit.evidence) expect(record.text.slice(span.start, span.end)).toBe(span.text);
    expect(result.events?.some(event => event.kind === "goalie" && event.state === "confirmed") ?? false).toBe(false);
  });

  it("does not turn Seattle's verified image-only caption into automated lineup rows", () => {
    const record = original("2108693031641551200");
    expect(interpretTweetUnits(record.text, record.players).units).toEqual([]);
    expect(completeEvenStrengthUnits(interpretTweetUnits(record.text, record.players))).toEqual([]);
  });
});

describe("position settles shared names by slot", () => {
  const roster = (teamId: number, rows: Array<[number, string, string, string]>) => rows.map(([playerId, fullName, lastName, position]) => ({ playerId, fullName, lastName, position, teamId }));
  const devils = roster(1, [
    [1, "Jesper Bratt", "Bratt", "L"], [2, "Nico Hischier", "Hischier", "C"], [3, "Timo Meier", "Meier", "R"],
    [4, "Dawson Mercer", "Mercer", "C"], [5, "Jack Hughes", "Hughes", "C"], [6, "Ondrej Palat", "Palat", "L"],
    [7, "Paul Cotter", "Cotter", "C"], [8, "Cody Glass", "Glass", "C"], [9, "Connor Brown", "Brown", "R"],
    [10, "Evgenii Dadonov", "Dadonov", "R"], [11, "Erik Haula", "Haula", "C"], [12, "Stefan Noesen", "Noesen", "R"],
    [20, "Luke Hughes", "Hughes", "D"], [21, "Dougie Hamilton", "Hamilton", "D"], [22, "Jonas Siegenthaler", "Siegenthaler", "D"],
    [23, "Brett Pesce", "Pesce", "D"], [24, "Simon Nemec", "Nemec", "D"], [25, "Johnathan Kovacevic", "Kovacevic", "D"],
    [30, "Jacob Markstrom", "Markstrom", "G"],
  ]);
  const devilsText = "Devils lines:\nBratt-Hischier-Meier\nMercer-Hughes-Palat\nCotter-Glass-Brown\nDadonov-Haula-Noesen\nHughes-Hamilton\nSiegenthaler-Pesce\nNemec-Kovacevic\nMarkstrom";
  const ids = (units: ReturnType<typeof interpretTweetUnits>["units"], situation: string) =>
    units.filter((unit) => unit.situation === situation).map((unit) => unit.players.map((player) => player.playerId));

  it("reads Hughes as Jack in a forward line and Luke in the first pair, without a blank line between them", () => {
    const result = interpretTweetUnits(devilsText, devils);
    expect(ids(result.units, "es_forward")[1]).toEqual([4, 5, 6]);
    expect(ids(result.units, "es_defense")).toEqual([[20, 21], [22, 23], [24, 25]]);
    expect(result.unresolved.filter((issue) => issue.reason === "ambiguous")).toEqual([]);
  });

  it("tells the two Elias Petterssons apart by line versus pair", () => {
    const canucks = roster(23, [
      [1, "Jake DeBrusk", "DeBrusk", "L"], [2, "Elias Pettersson", "Pettersson", "C"], [3, "Brock Boeser", "Boeser", "R"],
      [4, "Quinn Hughes", "Hughes", "D"], [5, "Elias Pettersson", "Pettersson", "D"],
    ]);
    const result = interpretTweetUnits("Canucks lines:\nDeBrusk-Elias Pettersson-Boeser\n\nQuinn Hughes-Elias Pettersson", canucks);
    expect(ids(result.units, "es_forward")).toEqual([[1, 2, 3]]);
    expect(ids(result.units, "es_defense")).toEqual([[4, 5]]);
  });

  it("reads a C/G namesake in net as the goalie", () => {
    const kings = roster(26, [[1, "Jared Slukynsky", "Slukynsky", "C"], [2, "Carter Slukynsky", "Slukynsky", "G"]]);
    expect(interpretTweetUnits("Kings lines:\nG: Slukynsky", kings).units.filter((unit) => unit.situation === "goalie"))
      .toMatchObject([{ players: [{ playerId: 2 }] }]);
    expect(extractTweetPlayerEvents({ text: "Slukynsky starts in net tonight vs. Seattle.", players: kings, publishedAt: null }))
      .toMatchObject([{ playerId: 2, kind: "goalie" }]);
  });

  it("keeps a same-position namesake ambiguous unless an initial decides it", () => {
    const panthers = roster(13, [
      [1, "Sam Reinhart", "Reinhart", "C"], [2, "Aleksander Barkov", "Barkov", "C"],
      [3, "Matthew Tkachuk", "Tkachuk", "L"], [4, "Brady Tkachuk", "Tkachuk", "L"],
    ]);
    const bare = interpretTweetUnits("Panthers lines:\nReinhart-Barkov-Tkachuk", panthers);
    expect(ids(bare.units, "es_forward")).toEqual([]);
    expect(bare.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Tkachuk", reason: "ambiguous" })]));
    expect(ids(interpretTweetUnits("Panthers lines:\nReinhart-Barkov-M. Tkachuk", panthers).units, "es_forward")).toEqual([[1, 2, 3]]);
  });
});

describe("Lines IGA parser support", () => {
  const sabres = [
    { playerId: 71, fullName: "Jiri Kulich", lastName: "Kulich", position: "C", teamId: 7 },
    { playerId: 73, fullName: "Ryan McLeod", lastName: "McLeod", position: "C", teamId: 7 },
    { playerId: 74, fullName: "Josh Doan", lastName: "Doan", position: "R", teamId: 7 },
    { playerId: 75, fullName: "Peyton Krebs", lastName: "Krebs", position: "C", teamId: 7 },
    { playerId: 76, fullName: "Owen Power", lastName: "Power", position: "D", teamId: 7 },
    { playerId: 77, fullName: "Rasmus Dahlin", lastName: "Dahlin", position: "D", teamId: 7 },
    { playerId: 78, fullName: "Ukko-Pekka Luukkonen", lastName: "Luukkonen", position: "G", teamId: 7 },
  ];
  const spansMatch = (text: string, spans: Array<{ start: number; end: number; text: string }>) => {
    for (const span of spans) expect(text.slice(span.start, span.end)).toBe(span.text);
  };

  it("marks explicit in-game cues with spans, and never treats 'now' alone as in-game", () => {
    for (const text of ["Thompson and Tuch have been reunited", "Kulich is skating with Krebs and Doan in the 2nd", "Line change during the game: Kulich up to the top line",
      "First three shifts of the third period:\nKulich-Krebs-Doan"]) {
      const reading = detectTweetLineContext(text);
      expect(reading).toMatchObject({ context: "game", phase: "in_game" });
      expect(reading.evidence.some((cue) => cue.signal === "in_game")).toBe(true);
      spansMatch(text, reading.evidence);
    }
    const sabresSwap = "Sabres: Kuluch and Krebs are now on tge No. 2 power play unit for McLeod and Doan";
    expect(detectTweetLineContext(sabresSwap)).toMatchObject({ phase: "unknown", context: null });
    expect(detectTweetLineContext(`At practice. ${sabresSwap}`)).toMatchObject({ context: "practice", phase: "pregame" });
    expect(detectTweetLineContext("Kulich back on the second unit in practice, in the 2nd group")).toMatchObject({ context: "practice" });
    expect(detectTweetLineContext("Kulich moves to the second unit power play tonight vs. Boston")).toMatchObject({ context: "game", phase: "pregame" });
    expect(detectTweetLineContext("Sabres warmup lines\nKulich-Krebs-Doan")).toMatchObject({ context: "warmup" });
    expect(detectTweetLineContext("Projected lines for tonight\nKulich-Krebs-Doan")).toMatchObject({ context: "projected" });
    expect(detectTweetLineContext("Kulich in the second power play unit")).toMatchObject({ phase: "unknown" });
    expect(interpretTweetUnits(sabresSwap, sabres).lineContext).toMatchObject({ phase: "unknown" });
  });

  it("records a PP2 swap's in and out players and unit number, keeping the typo unresolved", () => {
    const text = "Sabres: Kuluch and Krebs are now on tge No. 2 power play unit for McLeod and Doan";
    const result = interpretTweetUnits(text, sabres);
    expect(result.units).toEqual([]);
    expect(result.changes).toMatchObject([{ kind: "pp_replace", scope: "partial", situation: "pp", number: 2, explicitNumber: true,
      playersIn: [{ playerId: 75 }], playersOut: [{ playerId: 73 }, { playerId: 74 }], unresolved: [{ text: "Kuluch", side: "in", reason: "missing_player" }] }]);
    const change = result.changes![0]!;
    spansMatch(text, [change.evidence, change.numberEvidence!, ...change.playersIn.map((player) => player.evidence), ...change.playersOut.map((player) => player.evidence), ...change.unresolved]);
    expect(result.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Kuluch", reason: "missing_player", situation: "pp", number: 2 })]));
    expect(result.changes![0]!.playersIn.map((player) => player.playerId)).not.toContain(71);
  });

  it("never invents a unit number, the rest of the unit or a displaced player's destination", () => {
    const unnumbered = interpretTweetUnits("Sabres: Power play units today. Kulich and Krebs replace McLeod and Doan", sabres);
    expect(unnumbered.changes).toMatchObject([{ kind: "pp_replace", situation: "pp", number: null, explicitNumber: false, numberEvidence: null,
      playersIn: [{ playerId: 71 }, { playerId: 75 }], playersOut: [{ playerId: 73 }, { playerId: 74 }] }]);
    expect(unnumbered.units).toEqual([]);
    expect(interpretTweetUnits("Sabres: kulich and krebs move to the second power unit for mcleod and doan", sabres).changes)
      .toMatchObject([{ number: 2, playersIn: [{ playerId: 71 }, { playerId: 75 }], playersOut: [{ playerId: 73 }, { playerId: 74 }] }]);
    expect(interpretTweetUnits("Kulich moves to the top unit for McLeod", sabres).changes).toMatchObject([{ number: 1, playersIn: [{ playerId: 71 }], playersOut: [{ playerId: 73 }] }]);
    const inFor = extractTweetUnitChanges("Krebs in for Doan tonight. Luukkonen starts.", sabres);
    expect(inFor).toMatchObject([{ kind: "in_for", situation: "lineup", number: null, playersIn: [{ playerId: 75 }], playersOut: [{ playerId: 74 }] }]);
    expect(extractTweetUnitChanges("Line Change: Krebs will draw back into the lineup", sabres)).toMatchObject([{ kind: "draws_in", playersIn: [{ playerId: 75 }], playersOut: [] }]);
  });

  it("reads DFO IN ▲ / OUT ▽ rows as one change-only record", () => {
    const text = "#Sabres lineup changes vs. BOS\nIN ▲ Peyton Krebs\nIN ▲ Owen Power\nOUT ▽ Josh Doan\nOUT ▽ Ryan McLeod";
    const [change] = extractTweetUnitChanges(text, sabres);
    expect(change).toMatchObject({ kind: "lineup_in_out", scope: "change_only", situation: "lineup", number: null,
      playersIn: [{ playerId: 75 }, { playerId: 76 }], playersOut: [{ playerId: 74 }, { playerId: 73 }] });
    expect(change!.evidence.text).toBe("IN ▲ Peyton Krebs\nIN ▲ Owen Power\nOUT ▽ Josh Doan\nOUT ▽ Ryan McLeod");
    spansMatch(text, [change!.evidence, ...change!.playersIn.map((player) => player.evidence)]);
  });

  it("reads DFO 🥅: Name ✅ and G: goalie rows and strips media links", () => {
    const text = "#Sabres Lineup vs. BOS\nKulich - Krebs - Doan\n\nPower - Dahlin\n🥅: Luukkonen ✅";
    const result = interpretTweetUnits(text, sabres);
    const goalie = result.units.find((unit) => unit.situation === "goalie");
    expect(goalie).toMatchObject({ players: [{ playerId: 78 }], complete: true, sourceMarker: { certainty: "confirmed", evidence: { text: "✅" } } });
    spansMatch(text, [...goalie!.evidence, goalie!.sourceMarker!.evidence]);
    expect(interpretTweetUnits("Lines\nKulich - Krebs - Doan\n🥅 Luukkonen 🅿️", sabres).units.find((unit) => unit.situation === "goalie"))
      .toMatchObject({ players: [{ playerId: 78 }], sourceMarker: { certainty: "projected" } });
    expect(interpretTweetUnits("Lines\nKulich - Krebs - Doan\nG: Luukkonen", sabres).units.find((unit) => unit.situation === "goalie")).toMatchObject({ players: [{ playerId: 78 }] });
    const linked = interpretTweetUnits("Lines\nKulich - Krebs - Doan\nLuukkonen pic.twitter.com/iVLdaOV5Ir", sabres);
    expect(linked.units.find((unit) => unit.situation === "goalie")).toMatchObject({ players: [{ playerId: 78 }] });
    expect(linked.relationships ?? []).toEqual([]);
  });
});

describe("lineup ingestion alert 2026-11-07", () => {
  const roster = (teamId: number, rows: Array<[number, string, string]>) =>
    rows.map(([playerId, fullName, position]) => ({ playerId, fullName, lastName: fullName.slice(fullName.indexOf(" ") + 1), position, teamId }));
  const hurricanes = roster(12, [
    [1, "William Carrier", "L"], [2, "Sebastian Aho", "C"], [3, "Andrei Svechnikov", "R"],
    [4, "Nikolaj Ehlers", "L"], [5, "Logan Stankoven", "C"], [6, "Jackson Blake", "R"],
    [7, "Taylor Hall", "L"], [8, "Mark Jankowski", "C"], [9, "Seth Jarvis", "R"],
    [10, "Eric Robinson", "L"], [11, "Jesperi Kotkaniemi", "C"], [12, "Jordan Martinook", "L"],
    [13, "Nicolas Deslauriers", "L"], [14, "Jordan Staal", "C"],
    [20, "Jaccob Slavin", "D"], [21, "Jalen Chatfield", "D"], [22, "K'Andre Miller", "D"], [23, "Sean Walker", "D"],
    [24, "Shayne Gostisbehere", "D"], [25, "Alexander Nikishin", "D"], [26, "Mike Reilly", "D"], [27, "Juuso Välimäki", "D"],
    [30, "Pyotr Kochetkov", "G"], [31, "Brandon Bussi", "G"],
  ]);
  // Walt Ruff's morning-skate post (x.com/WaltRuff/status/2119090058586157195), relayed by DFOFantasy. Its text
  // carried a "10-1 start" bullet and a two-forward extras row before the pairs.
  const carolinaMorningSkate = [
    "The #Canes debut their Hometown Remix jerseys tonight as they host the Blackhawks at Lenovo Center.", "",
    "We've got some noteworthy items at morning skate:", "",
    "• Alexander Nikishin is working next to Shayne Gostisbehere, potentially signaling his season debut.", "",
    "• Jordan Staal (calf tear) is on the ice with the team for the first time since Oct. 11. He's working as an extra, but it's great to see him out there.", "",
    "• Pyotr Kochetkov appears in line to start. He'll look to add to his impressive 10-1 start.", "",
    "Carrier - Aho - Svechnikov", "Ehlers - Stankoven - Blake", "Hall - Jankowski - Jarvis", "Robinson - Kotkaniemi - Martinook",
    "Deslauriers - Staal", "",
    "Slavin - Chatfield", "Miller - Walker", "Gostisbehere - Nikishin", "Reilly - Välimäki", "",
    "Kochetkov | Bussi",
  ].join("\n");
  const numbered = (result: ReturnType<typeof interpretTweetUnits>, situation: string) => result.units
    .filter((unit) => unit.situation === situation).map((unit) => [unit.number, unit.players.map((player) => player.playerId)]);

  it("keeps Carolina's three D pairs in order past a hyphenated prose record and the extras row", () => {
    const result = interpretTweetUnits(carolinaMorningSkate, hurricanes);
    expect(numbered(result, "es_forward")).toEqual([[1, [1, 2, 3]], [2, [4, 5, 6]], [3, [7, 8, 9]], [4, [10, 11, 12]]]);
    expect(numbered(result, "es_defense")).toEqual([[1, [20, 21]], [2, [22, 23]], [3, [24, 25]]]);
    expect(completeEvenStrengthUnits(result)).toHaveLength(7);
    // The extras forwards and the extra pair stay out of the lineup.
    expect(result.excludedUnits?.map((unit) => unit.players.map((player) => player.playerId))).toEqual([[13, 14], [26, 27]]);
  });

  it("never lets a separated extras row with an unknown name or a forward-defense mix take the first pair", () => {
    for (const extras of ["Deslauriers - Noname", "Staal - Reilly"]) {
      const text = ["Canes lines", "Carrier - Aho - Svechnikov", "Ehlers - Stankoven - Blake", "Hall - Jankowski - Jarvis",
        "Robinson - Kotkaniemi - Martinook", "", extras, "", "Slavin - Chatfield", "Miller - Walker", "Gostisbehere - Nikishin"].join("\n");
      expect(numbered(interpretTweetUnits(text, hurricanes), "es_defense"), extras).toEqual([[1, [20, 21]], [2, [22, 23]], [3, [24, 25]]]);
    }
  });

  it("reads a DFO IN/OUT wrapper as one change, without 'IN' as a player or the reason and link in a name", () => {
    const canadiens = roster(8, [[1, "Owen Beck", "C"], [2, "Josh Anderson", "R"]]);
    const text = "#GoHabsGo lineup changes vs. TOR on Saturday: \n\nIN - Owen Beck\nOUT - Josh Anderson (personal) https://x.com/mndamico/status/2119116982951784842";
    const result = interpretTweetUnits(text, canadiens);
    expect(result.units).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.changes).toMatchObject([{ kind: "lineup_in_out", playersIn: [{ playerId: 1 }], playersOut: [{ playerId: 2, evidence: { text: "Josh Anderson" } }], unresolved: [] }]);
  });
});

describe("camp namesakes (lineup alert 2026-11-07)", () => {
  // Dylan Hryckowian kept his 09-19 camp membership; only Justin is on the official Dallas roster.
  const dallas = [
    [8480027, "Jason Robertson", "L"], [8478449, "Roope Hintz", "C"], [8478864, "Mikko Rantanen", "R"],
    [8473994, "Jamie Benn", "L"], [8482740, "Wyatt Johnston", "C"], [8475794, "Tyler Seguin", "C"],
    [8484829, "Justin Hryckowian", "C"], [8486130, "Dylan Hryckowian", "C"], [8483520, "Aatu Hyry", "C"], [8479386, "Sam Steel", "C"],
  ].map(([playerId, fullName, position]) => ({ playerId: Number(playerId), fullName: String(fullName),
    lastName: String(fullName).split(" ")[1]!, position: String(position), teamId: 25,
    ...(playerId === 8486130 ? {} : { onOfficialRoster: true }) }));
  const text = "Already seeing new top-nine after that PK:\n\nRobertson-Hintz-Rantanen\nBenn-Johnston-Seguin\nHryckowian-Hyry-Steel";

  it("resolves the surname to the namesake on the latest official roster", () => {
    const result = interpretTweetUnits(text, dallas);
    expect(result.units.filter((u) => u.situation === "es_forward").map((u) => u.players.map((p) => p.playerId))).toEqual([
      [8480027, 8478449, 8478864], [8473994, 8482740, 8475794], [8484829, 8483520, 8479386],
    ]);
    expect(result.unresolved.some((item) => item.text === "Hryckowian")).toBe(false);
  });
  it("keeps the tie when the official roster cannot tell them apart", () => {
    const result = interpretTweetUnits(text, dallas.map(({ onOfficialRoster: _listed, ...player }) => player));
    expect(result.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Hryckowian", reason: "ambiguous", candidates: [8484829, 8486130] })]));
  });
});

describe("pipe-separated goalie lines", () => {
  // Skaters are all forwards or defensemen here; the F3 dual-role question (Moore) is decided elsewhere.
  const ducks: PlayerIdentity[] = ([
    [1, "Fixture Caulfield", "R"], [2, "Fixture Carlsson", "C"], [3, "Fixture Gauthier", "L"], [4, "Fixture Malott", "R"],
    [5, "Fixture Granlund", "C"], [6, "Fixture Sennecke", "R"], [7, "Fixture Moore", "C"], [8, "Fixture Washe", "C"],
    [9, "Fixture Killorn", "L"], [10, "Fixture Nesterenko", "R"], [11, "Fixture McQueen", "C"], [12, "Fixture Terry", "R"],
    [13, "Fixture LaCombe", "D"], [14, "Fixture Helleson", "D"], [15, "Fixture Hinds", "D"], [16, "Fixture Luneau", "D"],
    [17, "Fixture Mintyukov", "D"], [18, "Fixture Warren", "D"], [19, "Ville Husso", "G"], [20, "Lukas Dostál", "G"],
    [21, "Fixture Colangelo", "R"], [22, "Fixture Vatrano", "R"], [23, "Fixture Mitchell", "C"],
  ] as const).map(([playerId, fullName, position]) => ({ playerId, fullName, lastName: fullName.slice(fullName.indexOf(" ") + 1), position, teamId: 24 }));
  const rushes = (goalies: string) => `Anaheim Ducks warm-up line rushes 11/15 vs. #Flames:\nCaulfield-Carlsson-Gauthier\nMalott-Granlund-Sennecke\nMoore-Washe-Killorn\nNesterenko-McQueen-Terry\n\nLaCombe-Helleson\nHinds-Luneau\nMintyukov-Warren\n\n${goalies}\n\nScratches: Colangelo, Vatrano, Mitchell`;
  const cavanagh = rushes("Husso | Dostál");
  const goalies = (result: ReturnType<typeof interpretTweetUnits>) => result.units.filter((unit) => unit.situation === "goalie").map((unit) => [unit.number, unit.players.map((player) => player.name), unit.complete]);
  const spans = (text: string, result: ReturnType<typeof interpretTweetUnits>) => {
    for (const unit of result.units) for (const span of unit.evidence) expect(text.slice(span.start, span.end)).toBe(span.text);
    for (const issue of result.unresolved) expect(text.slice(issue.start, issue.end)).toBe(issue.text);
  };

  it("reads Zach Cavanagh's 'Husso | Dostál' warm-up line as G1 and G2 slots without a starter claim", () => {
    const result = interpretTweetUnits(cavanagh, ducks);
    expect(goalies(result)).toEqual([[1, ["Ville Husso"], true], [2, ["Lukas Dostál"], true]]);
    expect(result.units.filter((unit) => unit.situation === "goalie").every((unit) => unit.sourceMarker == null && !unit.explicitNumber)).toBe(true);
    expect(result.unresolved.filter((issue) => issue.situation === "goalie")).toEqual([]);
    spans(cavanagh, result);
    const events = extractTweetPlayerEvents({ text: cavanagh, players: ducks, publishedAt: null, claimAware: true });
    expect(events.some((event) => event.kind === "goalie" && (event.state === "confirmed" || event.goalieRole === "starter"))).toBe(false);
    const snapshot = buildNewsLineupSnapshot({ interpretation: { ...result, events }, teamId: 24, gameId: 2025020300, sourceTweetId: null });
    const validated = validatedNewsLineupRows(snapshot, 24);
    expect(validated?.rows.filter((row) => row.kind === "goalie").map((row) => [row.label, row.players])).toEqual([["G1", ["Ville Husso"]], ["G2", ["Lukas Dostál"]]]);
    expect(validated?.startingGoalie).toBeNull();
  });

  it("keeps the written order for 'Dostál | Husso' and under a G: heading", () => {
    expect(goalies(interpretTweetUnits(rushes("Dostál | Husso"), ducks))).toEqual([[1, ["Lukas Dostál"], true], [2, ["Ville Husso"], true]]);
    const headed = rushes("G: Husso | Dostál");
    expect(goalies(interpretTweetUnits(headed, ducks))).toEqual([[1, ["Ville Husso"], true], [2, ["Lukas Dostál"], true]]);
    spans(headed, interpretTweetUnits(headed, ducks));
  });

  it("leaves an unrostered goalie unresolved in its own slot and never guesses", () => {
    const text = rushes("Brossoit | Husso");
    const result = interpretTweetUnits(text, ducks);
    expect(goalies(result)).toEqual([[2, ["Ville Husso"], true]]);
    expect(result.unresolved.filter((issue) => issue.situation === "goalie")).toMatchObject([{ text: "Brossoit", number: 1, reason: "missing_player", candidates: [] }]);
    expect(result.units.flatMap((unit) => unit.players).some((player) => player.name === "Lukas Dostál")).toBe(false);
    spans(text, result);
  });

  it("never makes a skater on a pipe line a goalie", () => {
    const text = rushes("Husso | Gauthier");
    const result = interpretTweetUnits(text, ducks);
    expect(goalies(result)).toEqual([[1, ["Ville Husso"], true]]);
    expect(result.unresolved.filter((issue) => issue.situation === "goalie")).toMatchObject([{ text: "Gauthier", reason: "invalid_extraction", candidates: [3] }]);
    spans(text, result);
  });

  it("does not read pipes in headlines, prose or labelled rows as a goalie list", () => {
    const none = (text: string) => {
      const result = interpretTweetUnits(text, ducks);
      expect(result.units.filter((unit) => unit.situation === "goalie")).toEqual([]);
      expect(result.unresolved.filter((issue) => issue.situation === "goalie")).toEqual([]);
    };
    none("Husso | Dostál");
    none("Ducks goalies | Husso and Dostál\nCaulfield-Carlsson-Gauthier\nLaCombe-Helleson");
    none(rushes("Not On The Ice: Colangelo | Extra: Vatrano"));
    none(rushes("Husso | Dostál split the week in net, coach says"));
    none(rushes("Caulfield | Gauthier"));
  });
});

it("keeps a definite game absence separate from recovery and from another player's start", () => {
  const players = [{ playerId: 8482758, fullName: "Ville Koivunen", lastName: "Koivunen", teamId: 5, position: "R" },
    { playerId: 8481668, fullName: "Arturs Silovs", lastName: "Silovs", teamId: 5, position: "G" }];
  const sentence = "Ville Koivunen is out day-to-day with an LBI and is out tonight.";
  const read = (text: string, gameTeamIds = [5, 24]) => extractTweetPlayerEvents({ text, players, publishedAt: "2026-11-08T23:10:43Z", gameTeamIds });
  const [missed, goalie] = read(sentence + "\n\nArturs Silovs is in net. Both per the team.");
  expect(missed).toMatchObject({ playerId: 8482758, teamId: 5, availabilityScope: "game", effectiveDate: "2026-11-08",
    modality: "affirmative", availability: "out", claimAnchor: { predicateSpan: { text: "is out tonight" } },
    timelines: [{ text: "day-to-day", targetDate: null }, { purpose: "absence", targetDate: "2026-11-08" }] });
  expect(goalie).toMatchObject({ playerId: 8481668, state: "confirmed", goalieRole: "starter" });
  for (const text of ["Ville Koivunen is day-to-day ahead of tonight's game.", "Ville Koivunen is day-to-day and will not practice today.",
    "Ville Koivunen is day-to-day and Arturs Silovs is out tonight.", "Projected:\n" + sentence, "If cleared:\n" + sentence,
    sentence + "\nCorrection: he will play.", sentence + "\nHe may still play.", sentence.replace("tonight", "tomorrow"),
    sentence.replace("tonight", "tonight in Toronto"), sentence.replace("tonight", "tonight?")]) {
    expect(read(text).filter(e => e.playerId === 8482758 && e.availabilityScope === "game" && e.availability === "out")).toEqual([]);
  }
  expect(read(sentence, [8, 24]).some(e => e.availabilityScope === "game")).toBe(false);
});

it("keeps the game predicate literal when a medical report also describes recovery", () => {
  const players = [{ playerId: 8483431, fullName: "Logan Cooley", lastName: "Cooley", teamId: 68 }];
  const read = (text: string) => extractTweetPlayerEvents({ text, players, publishedAt: "2026-11-12T02:06:49Z", gameTeamIds: [54, 68] });
  for (const [report, predicate] of [
    ["Lots of injury updates:\n\nLogan Cooley will not play tonight (upper-body) and is listed as day to day.", "will not play tonight"],
    ["Logan Cooley will not play today. Considered day-to-day.", "will not play today"],
  ]) {
    const [event] = read(report!);
    expect(event).toMatchObject({ playerId: 8483431, availabilityScope: "game", availability: "out", effectiveDate: "2026-11-11",
      claimAnchor: { predicateSpan: { start: report!.indexOf(predicate!), text: predicate } } });
  }
  for (const text of ["Logan Cooley is listed as day to day.", "Logan Cooley could play tonight. Considered day-to-day."])
    expect(read(text).some(e => e.availabilityScope === "game" && e.availability === "out")).toBe(false);
});

it("attributes Guenther's adjacent IR duration without treating a prose pronoun as Kevin He", () => {
  const players = [{ playerId: 8482699, fullName: "Dylan Guenther", lastName: "Guenther", teamId: 68 },
    { playerId: 8484864, fullName: "Kevin He", lastName: "He", teamId: 52, aliases: ["He"] },
    { playerId: 8483431, fullName: "Logan Cooley", lastName: "Cooley", teamId: 68 }];
  const read = (text: string) => extractTweetPlayerEvents({ text, players, publishedAt: "2026-11-12T02:08:03Z" });
  const injury = "Dylan Guenther will not play tonight (upper-body) and has been placed on Injured Reserve (IR).";
  const duration = "He will miss approximately 2-4 weeks.";
  const [event] = read(injury + " " + duration);
  expect(event).toMatchObject({ playerId: 8482699, availability: "out", claimAnchor: { subjectSpan: { text: "Dylan Guenther" },
    predicateSpan: { text: "will miss approximately 2-4 weeks" } }, timelines: [
    { minimum: 2, maximum: 4, unit: "weeks", approximate: true, targetDate: null }, { text: "tonight", targetDate: "2026-11-11" }] });
  for (const text of [duration, "Logan Cooley and " + injury + " " + duration, injury + "\n" + duration,
    injury + " Logan Cooley spoke first. " + duration, injury + " " + duration + " Correction: Guenther could return tonight."]) {
    const events = read(text);
    expect(events.some(e => e.playerId === 8484864)).toBe(false);
    expect(events.some(e => e.timeline?.approximate && e.timeline.unit === "weeks")).toBe(false);
  }
  expect(read("Kevin He will miss approximately 2-4 weeks.")).toMatchObject([{ playerId: 8484864, timeline: { minimum: 2, maximum: 4 } }]);
  expect(interpretTweetUnits("Projected lines\nHe-Cooley-Guenther", players).units.some(u => u.players.some(e => e.playerId === 8484864))).toBe(true);
});

it("keeps a day-to-day update on its named skater and preserves an explicit goalie surname", () => {
  const players = [{ playerId: 8476853, fullName: "Morgan Rielly", lastName: "Rielly", teamId: 10 },
    { playerId: 8484455, fullName: "Nathaniel Day", lastName: "Day", teamId: 22, position: "G" }];
  const read = (text: string) => extractTweetPlayerEvents({ text, players, publishedAt: "2026-11-16T15:49:06Z" });
  for (const term of ["Day-to-day", "Day to Day"]) {
    const events = read("Morgan Rielly: " + term + ", lower body injury. He will participate in practice today.");
    expect(events.map(e => e.playerId)).toEqual([8476853]);
    expect(events[0]).toMatchObject({ availability: "uncertain" });
  }
  expect(read("Day starts in net tonight.")).toMatchObject([{ playerId: 8484455, goalieRole: "starter" }]);
});

describe("matching English and French game-day bulletins", () => {
  const original = "Owen Beck sera en uniforme ce soir face aux Leafs, tandis que Jacob Fowler sera le gardien partant. Josh Anderson ne jouera pas ce soir.\n\nOwen Beck draws back into the lineup tonight against the Leafs, while Jacob Fowler will get the start in net. Josh Anderson will not play tonight.";
  const roster = [
    { playerId: 8483424, fullName: "Owen Beck", lastName: "Beck", position: "C", teamId: 8 },
    { playerId: 8484170, fullName: "Jacob Fowler", lastName: "Fowler", position: "G", teamId: 8 },
    { playerId: 8476981, fullName: "Josh Anderson", lastName: "Anderson", position: "R", teamId: 8 },
  ];
  const games = new Map([[8, 2026020268], [10, 2026020268]]);
  const read = (text = original, players = roster, date = "2026-11-07", review: { start: number; end: number }[] = [], author = "CanadiensMTL") =>
    bilingualGameEvents(text, players, games, "2026-11-07T17:19:03Z", date, author, review)?.events ?? [];
  it("keeps both language spans and each player's own affirmative status", () => {
    const text = "RT @CanadiensMTL: " + original, events = read(text);
    expect(events.map(e => [e.playerId, e.kind, e.state])).toEqual([[8483424,"participation","will_play"], [8484170,"goalie","confirmed"], [8476981,"participation","ruled_out"]]);
    for (const e of events) for (const s of [e.claimAnchor!.subjectSpan, e.claimAnchor!.predicateSpan, e.evidence, e.translatedEvidence!]) {
      expect(text.slice(s.start, s.end)).toBe(s.text);
    }
    expect(events.every(e => e.effectiveDate === "2026-11-07" && !e.timelines.length)).toBe(true);
  });
  it("withholds a namesake, skater in a goalie sentence, disputed translation or review-only occurrence independently", () => {
    const other = { ...roster[1]!, playerId: 999 };
    for (const events of [read(original, [...roster, other]), read(original, roster.map(p => ({ ...p, position: "D" }))),
      read(original, roster, undefined, [{ start: original.indexOf("Jacob"), end: original.indexOf("Jacob") + 5 }]),
      read(original.replace("Jacob Fowler sera le gardien partant", "Jacob Fowler ne jouera pas ce soir"))]) {
      expect(events.map(e => e.playerId)).toEqual([8483424, 8476981]);
    }
  });
  it("withholds the new assignments for the wrong day, opponent, wrapper author or hedged source", () => {
    expect(read(original, roster, "2026-11-08")).toEqual([]);
    expect(read(original.replaceAll("Leafs", "Wild"))).toEqual([]);
    expect(read("RT @SomeoneElse: " + original)).toEqual([]);
    for (const text of [original + " Correction to follow.", "At practice: " + original,
      original.replace("will get the start", "might get the start"), original.replace(", while ", ". "),
      original.replace(", while ", ", tandis que ")]) expect(read(text).filter(e => e.goalieRole === "starter")).toEqual([]);
  });
  it("respects the printed injury location and the dated bilingual club byline", () => {
    const text = "L'attaquant Zachary Bolduc (haut du corps) ne participera au match de ce soir.\n\nForward Zachary Bolduc (upper body) will not play in tonight's game.";
    const player = [{ playerId: 8482737, fullName: "Zachary Bolduc", lastName: "Bolduc", teamId: 8, position: "R" }];
    const match = (body: string, author: string) => bilingualGameEvents(body, player, new Map([[8,2026020352],[12,2026020352]]), "2026-11-19T18:00:02Z","2026-11-19",author,[])?.events ?? [];
    expect(match(text,"CanadiensMTL")).toMatchObject([{ playerId: 8482737, availability: "out", timelines: [] }]);
    expect(match(text,"GameDayNewsNHL")).toEqual([]);
    expect(match(text.replace("upper body","lower body"),"CanadiensMTL")).toEqual([]);
    expect(readBilingualGameReport(text)?.pairs[0]?.english.body).toBe("upper");
  });
});

it("keeps a game-time decision on its named player and out of the goalie and absence slots", () => {
  const players = [{ playerId: 8477951, fullName: "Nick Schmaltz", lastName: "Schmaltz", teamId: 68, position: "C" },
    { playerId: 8477220, fullName: "Nate Schmidt", lastName: "Schmidt", teamId: 68, position: "D" }];
  const read = (text: string) => extractTweetPlayerEvents({ players, text, publishedAt: "2026-11-12T19:17:25Z", includeClaimAnchors: true });
  const text = "Schmaltz is a game time decision.\nSchmidt is considered week to week.";
  const decisions = read(text).filter(e => e.state === "game_time_decision");
  expect(decisions).toMatchObject([{ playerId: 8477951, teamId: 68, availability: "uncertain", modality: "tentative", timeline: null,
    claimAnchor: { subjectSpan: { text: "Schmaltz" }, predicateSpan: { text: "is a game time decision" } } }]);
  for (const line of ["Schmaltz was a game time decision.", "Schmaltz is not a game time decision.", "Is Schmaltz a game-time decision?",
    "There will be some game time decisions. Schmidt is skating.", "If Schmidt rests, Schmaltz is a game time decision.",
    "Schmaltz is a game time decision unless cleared.", "Schmaltz is a game time decision. He will not play.",
    "Schmaltz is a game time decision. Correction: ruled out."]) expect(read(line).filter(e => e.state === "game_time_decision"),line).toEqual([]);
});

it("keeps the reporter's hedge on a stored return and does not guess between repeated excerpts", () => {
  const text = "Looks like Zack MacEwen will play tonight.";
  const start = text.indexOf("Zack"), end = start + "Zack MacEwen".length;
  const event = { kind: "injury", state: "confirmed_return", playerName: "Zack MacEwen", playerId: 8479772,
    availability: "available", modality: "affirmative", evidence: { start, end: text.length, text: text.slice(start) },
    claimAnchor: { subjectSpan: { start, end, text: "Zack MacEwen" }, predicateSpan: { start: end + 1, end: end + 10, text: "will play" } } } as const;
  expect(qualifyStoredReturn(event as any, text)).toMatchObject({ kind: "participation", state: "projected",
    availability: "uncertain", modality: "tentative", evidence: { start: 0, text: "Looks like Zack MacEwen will play" } });
  expect(qualifyStoredReturn(event as any, text + " " + text.slice(start))).toBeNull();
  expect(qualifyStoredReturn(event as any, text.slice(start))).toBe(event);
  for (const changed of [text.replace("tonight.", "if cleared."), text + " He is out.", text.replace("Looks like", "Yesterday it looked like")]) {
    expect(reportedLineupExpectation(changed, changed.indexOf("Zack"), changed.indexOf(" will"))).toBeNull();
  }
});


it("credits the second confirmed starter sentence to the named goalie in the same dated team game", () => {
  const source = "Travis Green says Carter Yakemchuk draws in for Nikolas Matinpalo in tonight’s game.\n\nAlso confirms Linus Ullmark gets the starting nod in this one.\n\n#Sens";
  const player = { playerId: 8476999, teamId: 9, fullName: "Linus Ullmark", lastName: "Ullmark", position: "G" };
  const read = (text: string, team = 9, publishedAt: string | null = "2026-11-14T16:20:00Z") => extractTweetPlayerEvents({
    text, players: [player], publishedAt, creditedGameIds: new Map([[team, 2026020317]]), includeClaimAnchors: false,
  }).filter(e => e.kind === "goalie" && e.state === "confirmed");
  const [event] = read(source);
  expect(event).toMatchObject({ playerId: 8476999, teamId: 9, goalieRole: "starter",
    evidence: { text: "Also confirms Linus Ullmark gets the starting nod in this one." },
    claimAnchor: { subjectSpan: { text: "Linus Ullmark" }, predicateSpan: { text: "gets the starting nod in this one" } } });
  for (const s of [event!.evidence,event!.claimAnchor!.subjectSpan,event!.claimAnchor!.predicateSpan]) {
    expect(source.slice(s.start,s.end)).toBe(s.text);
  }
  for (const text of [source.replace("confirms", "suggests"), source.replace("confirms", "does not confirm"),
    source.replace("starting nod", "starting nod if healthy"), source.replace("Linus Ullmark", "Ullmark"),
    source.replace("tonight’s game", "yesterday’s game"), source.replace("#Sens", "#Bruins"),
    "At practice: " + source, source + "\nCorrection: Ullmark backs up.", source.replace("Linus Ullmark gets", "Linus Ullmark and another goalie get")]) {
    expect(read(text),text).toEqual([]);
  }
  expect(read(source,6)).toEqual([]);
  expect(read(source,9,null)).toEqual([]);
});


it("keeps a warmup net listing distinct from an explicitly reported start", () => {
  const roster = [{ playerId: 8478435, fullName: "Dan Vladar", lastName: "Vladar", position: "G", teamId: 4 },
    { playerId: 8479361, fullName: "Joseph Woll", lastName: "Woll", position: "G", teamId: 4 }];
  const read = (text: string) => extractTweetPlayerEvents({ text, players: roster, publishedAt: "2026-11-17T23:37:07Z" });
  for (const text of ["Flyers lines & pairs in warmups (Vladar in net):", "Flyers lines in warmups.\nFoerster-Zegras-Konecny\nSanheim-Drysdale\nVladar in net."]) {
    expect(read(text)).toMatchObject([{ playerId: 8478435, kind: "participation", state: "observed", observation: "warmup" }]);
    expect(read(text)[0]?.goalieRole).toBeUndefined();
  }
  const explicit = read("#Flyers warmup lines vs. BUF\n\nWoll starts in net, Vladar backs him up");
  expect(explicit.map(e => [e.playerId, e.goalieRole, e.state])).toEqual([[8479361,"starter","confirmed"],[8478435,"backup","confirmed"]]);
  const unrelated = read("They finished warmups. The coach then announced a change. Vladar in net.");
  expect(unrelated[0]).toMatchObject({ kind: "goalie", state: "confirmed" });
});

describe("PP spot takeover with the five listed (Silber WSH PP1, 2026-11-25)", () => {
  const spots = JSON.parse(readFileSync(resolve(__dirname, "../lines/fixtures/pbp-2026020392.json"), "utf8")).rosterSpots as Array<{ teamId: number; playerId: number; positionCode: string; firstName: { default: string }; lastName: { default: string } }>;
  // The 0392 publication roster: no Kyrou (the replaced player), two Protas.
  const roster = spots.filter((spot) => spot.teamId === 15).map((spot) => ({ playerId: spot.playerId, fullName: `${spot.firstName.default} ${spot.lastName.default}`, lastName: spot.lastName.default, position: spot.positionCode, teamId: 15 }));
  const stored = "Justin Sourdif takes Jordan Kyrou's spot on PP1\nSo Strome, Wilson, Sourdif, Chychrun, Ovechkin out there now";
  it("reads PP1 as the five listed, from the stored text and from the relay wrapper", () => {
    for (const text of [stored, "RT @sammisilber: Justin Sourdif takes Jordan Kyrou's spot on PP1\n\nSo Strome, Wilson, Sourdif, Chychrun, Ovechkin out there now"]) {
      const reading = interpretTweetUnits(text, roster);
      expect(reading.units).toHaveLength(1);
      expect(reading.units[0]).toMatchObject({ situation: "pp", number: 1, explicitNumber: true, complete: true, group: null });
      expect(reading.units[0]!.players.map((player) => player.name)).toEqual(["Dylan Strome", "Tom Wilson", "Justin Sourdif", "Jakob Chychrun", "Alex Ovechkin"]);
      for (const span of reading.units[0]!.evidence) expect(text.slice(span.start, span.end)).toBe(span.text);
      // The replaced player is not a unit member and leaves no unresolved PP name behind.
      expect(reading.unresolved).toEqual([]);
    }
  });
  it("reads the same five on the production publication roster, where the replaced player is still listed", () => {
    const revision = JSON.parse(readFileSync(resolve(__dirname, "../lines/fixtures/wsh-publication-roster-2026-11-26.json"), "utf8")).rosterRevision as string;
    const publication = revision.split("|").map((entry) => { const [id, fullName, lastName, teamId, position] = entry.split(":"); return { playerId: Number(id), fullName: fullName!, lastName: lastName!, teamId: Number(teamId), position: position! }; });
    const reading = interpretTweetUnits(stored, publication);
    expect(reading.units.map((unit) => [unit.situation, unit.number, unit.players.map((player) => player.playerId)])).toEqual([["pp", 1, [8478440, 8476880, 8482088, 8479345, 8471214]]]);
    expect(reading.unresolved).toEqual([]);
    expect(reading.changes ?? []).toEqual([]);
  });
  it("refuses a surname that is ambiguous on the publication roster", () => {
    const reading = interpretTweetUnits(stored.replace("Wilson", "Protas"), roster);
    expect(reading.units).toEqual([]);
    expect(reading.unresolved).toEqual([expect.objectContaining({ text: "Protas", situation: "pp", number: 1, reason: "ambiguous" })]);
  });
  it("refuses a name missing from the publication roster, a goalie, or a short list", () => {
    expect(interpretTweetUnits(stored.replace("Wilson", "Kyrou"), roster).units).toEqual([]);
    expect(interpretTweetUnits(stored.replace("Wilson", "Thompson"), roster).units).toEqual([]);
    expect(interpretTweetUnits(stored.replace("Wilson, ", ""), roster).units).toEqual([]);
  });
  it("refuses a disputed or hypothetical post", () => {
    expect(interpretTweetUnits(stored.replace("PP1", "PP1 instead"), roster).units).toEqual([]);
    expect(interpretTweetUnits(`${stored}?`, roster).units).toEqual([]);
    expect(interpretTweetUnits(stored.replace("PP1", "PP1 last game"), roster).units).toEqual([]);
  });
});

it("binds only an affirmative named backup and the goalie he backs", () => {
  const text = "RT @pham1717: Ellis is the backup to Lyon tonight";
  expect(reportedNamedGoalieBackupPair(text)).toMatchObject({ backup: "Ellis", starter: "Lyon", evidence: { start: 14,
    end: text.length, text: "Ellis is the backup to Lyon tonight" }, standalone: true });
  for (const unsafe of ["Ellis is not the backup to Lyon tonight", "Ellis is the backup to Lyon tonight?", "If cleared. Ellis is the backup to Lyon tonight.",
    "Ellis is the backup to Lyon tonight. The lineup is projected.", "Ellis is the backup to Lyon last game.", "Ellis / Lyon tonight",
    "Ellis is the backup to Lyon tonight. Luukkonen starts.", "Ellis was recalled. Ellis is the backup to Lyon tonight."])
    expect(reportedNamedGoalieBackupPair(unsafe)).toBeNull();
});

it("reserves the first defense row after F4 when one player is unresolved", () => {
  const rows = [
    ["DeBrincat", "Copp", "Raymond"], ["Kasper", "Finnie", "Arvidsson"], ["MBN", "Dach", "Compher"],
    ["Kolesar", "Rasmussen", "Appleton"], ["Chiarot", "Seider"], ["Albert Johansson", "Faulk"], ["Englund", "Anton Johansson"],
  ];
  const roster = rows.flatMap((line, index) => line.filter(name => name !== "Chiarot").map((fullName, slot) =>
    ({ playerId: (index+1)*10+slot, teamId: 17, fullName, lastName: fullName.split(" ").at(-1)!, position: index<4 ? "C" : "D" })));
  const text = ["#RedWings lines in warmups before facing Canucks:", ...rows.map(line => line.join("-")),
    "Tarasov starting. Merilainen for VAN."].join("\n");
  const parsed = interpretTweetUnits(text, roster);
  expect(parsed.units.filter(u => u.situation === "es_defense").map(u => u.number)).toEqual([2, 3]);
  expect(parsed.unresolved).toContainEqual(expect.objectContaining({ text: "Chiarot", situation: "es_defense", number: 1 }));
  const prose = "Kirby Dach joins #RedWings for practice. He’ll make his Wings debut tomorrow at home against the Canucks at 7:30 on @WatchDSN";
  expect(interpretTweetUnits(prose, roster).units).toEqual([]);
});

it("retains an independent medical claim when a player is assigned to an affiliate", () => {
  const players = [{ playerId: 8476456, teamId: 20, fullName: "Jonathan Huberdeau", lastName: "Huberdeau", position: "L" }];
  const read = (text: string) => extractTweetPlayerEvents({ text, players, publishedAt: "2026-11-23T19:17:50Z" });
  for (const text of [
    "Jonathan Huberdeau has been assigned to the Wranglers on an Injury Conditioning Loan.",
    "Jonathan Huberdeau has been activated from injured reserve and loaned to Bakersfield.",
    "The league extended Jonathan Huberdeau’s AHL injury conditioning loan.",
  ]) expect(read(text)).toEqual([]);
  const mixed = "Jonathan Huberdeau suffered a hip injury during his injury conditioning loan.";
  const [event] = read(mixed);
  expect(event).toMatchObject({ playerId: 8476456, kind: "injury", state: "new_injury", evidence: { text: mixed } });
  expect(read("Jonathan Huberdeau remains out with a hip injury.")[0]).toMatchObject({ kind: "injury", availability: "out" });
  expect(read("Jonathan Huberdeau was placed on injured reserve.")[0]).toMatchObject({ kind: "injury", availability: "out" });
});

import { segmentPlayerRow as segmentRowForHoldTest } from "./tweetInterpretation";

describe("row holds are passed explicitly to segmentation", () => {
  const p = (playerId: number, fullName: string, position: string) => ({ playerId, fullName, lastName: fullName.split(" ").at(-1)!, position, teamId: 6 });
  const roster = [{ ...p(8477496, "Elias Lindholm", "C"), reviewOnlyNames: ["lindholm"] }, { ...p(8476854, "Hampus Lindholm", "D"), reviewOnlyNames: ["lindholm"] },
    p(8479999, "Casey Mittelstadt", "C"), p(8482177, "Marat Khusnutdinov", "C"), p(8479325, "Charlie McAvoy", "D")];
  const forward = "Mittelstadt - Lindholm - Khusnutdinov", pair = "Lindholm - McAvoy";
  const spans = [{ start: 200, end: 208 }];
  const ids = (hits: ReturnType<typeof segmentRowForHoldTest>) => hits?.map(hit => hit.player.playerId) ?? null;

  it("reads an undisputed cell without the hold and keeps the disputed cell held", () => {
    // Without a hold argument the spelling is held in every row, as before.
    expect(ids(segmentRowForHoldTest(forward, roster, "es_forward"))).toBeNull();
    // The forward row starts at offset 100. Only the pair's cell at 200 is in review.
    expect(ids(segmentRowForHoldTest(forward, roster, "es_forward", { base: 100, spans }))).toEqual([8479999, 8477496, 8482177]);
    expect(ids(segmentRowForHoldTest(pair, roster, "es_defense", { base: 200, spans }))).toBeNull();
  });

  it("keeps no state between calls, after an exception or inside a nested call", () => {
    const failing = [...roster, { ...p(1, "Bad Entry", "C"), get lastName(): string { throw new Error("roster read failed"); } }];
    expect(() => segmentRowForHoldTest(pair, failing as never, "es_defense", { base: 200, spans })).toThrow("roster read failed");
    expect(ids(segmentRowForHoldTest(forward, roster, "es_forward"))).toBeNull();
    expect(ids(segmentRowForHoldTest(forward, roster, "es_forward", { base: 100, spans }))).toEqual([8479999, 8477496, 8482177]);
    let inner: number[] | null | undefined;
    const nesting = roster.map(player => player.playerId !== 8479999 ? player : { ...player, get lastName(): string {
      inner ??= ids(segmentRowForHoldTest(pair, roster, "es_defense", { base: 0, spans: [] }));
      return "Mittelstadt";
    } });
    expect(ids(segmentRowForHoldTest(forward, nesting as never, "es_forward", { base: 100, spans }))).toEqual([8479999, 8477496, 8482177]);
    expect(inner).toEqual([8476854, 8479325]);
    // The outer hold did not leak into the nested call, and the nested one did not leak back.
    expect(ids(segmentRowForHoldTest(pair, roster, "es_defense", { base: 200, spans }))).toBeNull();
  });
});
