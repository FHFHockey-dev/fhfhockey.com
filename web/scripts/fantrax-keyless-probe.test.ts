// @vitest-environment node
import { describe, expect, it } from "vitest";
import { applyKeys, collectEnums, errorFields, leagueReadVerdict, lowestPeriods, scrubText, summarizeShape } from "./fantrax-keyless-probe";

// SYNTHETIC payloads. Every id and name below is made up; the test proves none survives into the saved receipt.
const SECRETS = ["synleague01", "teamalpha", "teambeta", "Alpha Skaters", "Beta Blades", "Synthetic League", "playerone", "p2x9", "Doe, Jane", "8888888"];
const leagues = [{ id: "synleague01", name: "Synthetic League", sport: "NHL", teams: [{ id: "teamalpha", name: "Alpha Skaters" }] }];
const info = { leagueName: "Synthetic League", teamInfo: { teamalpha: { id: "teamalpha", name: "Alpha Skaters" }, teambeta: { id: "teambeta", name: "Beta Blades" } },
  rosterPeriods: [{ number: 6, startDate: "2026-11-09", endDate: "2026-11-15" }], scoringSystem: { type: "POINTS_BASED" } };
const rosters = { period: 6, rosters: {
  teamalpha: { teamName: "Alpha Skaters", rosterItems: [{ id: "playerone", position: "SKT", status: "ACTIVE", eligiblePos: "RW,D", salary: 8888888 }] },
  teambeta: { teamName: "Beta Blades", rosterItems: [{ id: "p2x9", position: "C", status: "Doe, Jane" }] } } };

describe("Fantrax keyless probe redaction", () => {
  it("keeps field names, types, date formats and short enum codes but no ids, names or amounts", () => {
    const receipt = JSON.stringify([summarizeShape(leagues), summarizeShape(info), summarizeShape(rosters),
      Object.fromEntries(Object.entries(collectEnums(rosters)).map(([key, values]) => [key, [...values]]))]);
    for (const secret of SECRETS) expect(receipt).not.toContain(secret);
    for (const kept of ["rosterItems", "eligiblePos", "rosterPeriods", 'date-string \\"2026-11-09\\"', "ACTIVE", "SKT", "RW,D", "<withheld>", "<id> ×2"]) expect(receipt).toContain(kept);
  });

  it("reads hidden input without echo semantics: paste, backspace, Enter and Ctrl-C", () => {
    let state = applyKeys("", "secret-pas");
    expect(state).toEqual({ value: "secret-pas", done: false, aborted: false });
    state = applyKeys(state.value, "x\u007f\u007fs\r");
    expect(state).toEqual({ value: "secret-pas", done: true, aborted: false });
    expect(applyKeys("abc", "\u0003")).toEqual({ value: "", done: true, aborted: true });
  });

  it("picks the two lowest-numbered roster periods without date arithmetic", () => {
    expect(lowestPeriods({ rosterPeriods: [{ number: 7 }, { number: 2 }, { number: "1" }, { number: "x" }] })).toEqual([1, 2]);
    expect(lowestPeriods({})).toEqual([]);
  });

  it("classifies a private-league read: data, refused, empty or unclear", () => {
    const at = (status: number | "timeout" | "network", htmlLogin = false) => ({ status, htmlLogin });
    expect(leagueReadVerdict(at(200), info)).toBe("data");
    expect(leagueReadVerdict(at(200), rosters)).toBe("data");
    for (const status of [401, 403, 404]) expect(leagueReadVerdict(at(status), null)).toBe("refused");
    expect(leagueReadVerdict(at(200, true), null)).toBe("refused");
    expect(leagueReadVerdict(at(200), { error: "League is private" })).toBe("refused");
    expect(leagueReadVerdict(at(200), { errorCode: 7 })).toBe("refused");
    expect(leagueReadVerdict(at(200), { ...info, teamInfo: {} })).toBe("empty");
    expect(leagueReadVerdict(at(200), { period: 6, rosters: { teamalpha: { rosterItems: [] } } })).toBe("empty");
    expect(leagueReadVerdict(at(200), {})).toBe("empty");
    expect(leagueReadVerdict(at(200), null)).toBe("empty");
    for (const status of [429, 500, "timeout", "network"] as const) expect(leagueReadVerdict(at(status), info)).toBe("unclear");
    expect(leagueReadVerdict(at(200), { somethingElse: 1 })).toBe("unclear");
    // A 200 whose body is not JSON (an HTML page that is not a login, plain text) is inconclusive, not "private".
    expect(leagueReadVerdict(at(200), null, "not-json")).toBe("unclear");
    expect(leagueReadVerdict(at(200), null, "empty")).toBe("empty");
  });

  it("keeps only short, scrubbed error fields from a refusal, never the typed ID or other body text", () => {
    const body = { error: "League synleague01 is private; contact owner@example.com", code: 4031234567, leagueName: "Synthetic League", teams: ["Alpha Skaters"] };
    const fields = errorFields(body, JSON.stringify(body), ["synleague01"]);
    expect(fields).toEqual({ error: "League <typed> is private; contact <email>", code: "<n>" });
    const html = "<html><head><title>Log in to synleague01</title></head><body>Alpha Skaters</body></html>";
    expect(errorFields(null, html, ["synleague01"])).toEqual({ htmlTitle: "Log in to <typed>" });
    expect(errorFields(null, "", [])).toBeUndefined();
    expect(scrubText("x".repeat(300), []).length).toBe(160);
    for (const secret of SECRETS) expect(JSON.stringify([fields, errorFields(null, html, ["synleague01"])])).not.toContain(secret);
  });
});
