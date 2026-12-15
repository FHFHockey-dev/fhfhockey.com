// @vitest-environment node
import { describe, expect, it } from "vitest";
import { applyKeys, collectEnums, lowestPeriods, summarizeShape } from "./fantrax-keyless-probe";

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
});
