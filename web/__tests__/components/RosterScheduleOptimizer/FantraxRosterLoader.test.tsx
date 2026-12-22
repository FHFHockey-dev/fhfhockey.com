import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FANTRAX_ROSTER_LOAD_UI, FantraxRosterLoader, type FantraxLinkedTeam, type FantraxRequest } from "components/RosterScheduleOptimizer/FantraxRosterLoader";
import type { FantraxRosterRead } from "lib/integrations/fantrax/rosterRead";
import { fantraxSyncStorageKey, readFantraxSync } from "lib/rosterScheduleOptimizer/fantraxRosterLoad";
import type { PlanningPlayer, PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace } from "lib/rosterScheduleOptimizer/workspace";

// SYNTHETIC leagues, teams and players; no real league, manager or player value.
const base: PlanningPlayer = { id: "", nhlId: null, name: "", teamAbbreviation: null, eligiblePositions: [], playerClass: "skater",
  availability: "rostered", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] };
const p = (nhlId: number, name: string): PlanningPlayer => ({ ...base, id: String(nhlId), nhlId, name, teamAbbreviation: "AAA", eligiblePositions: ["C"] });
const catalog = [p(9001, "Avery Alpha"), p(9002, "Blake Bravo"), p(9003, "Casey Charlie")];
type Row = FantraxRosterRead["players"][number];
const row = (id: string, nhlPlayerId: number | null, identity: Row["identity"], status: Row["status"], extra: Partial<Row> = {}): Row =>
  ({ fantraxPlayerId: id, nhlPlayerId, identity, slot: "Skt", status, eligiblePositions: ["RW", "D"], eligibilityVerified: false, ...extra });
const roster = (access: FantraxRosterRead["access"], leagueKey: string, teamKey: string, players: Row[], extra: { endDate?: string; teamId?: string } = {}) => ({
  ...(access === "verified_owner"
    ? { access, league: { externalLeagueId: "l-1", externalLeagueKey: leagueKey, name: `League ${leagueKey}` }, team: { externalTeamId: extra.teamId ?? "t-1", externalTeamKey: teamKey, name: `Team ${teamKey}` } }
    : { access, accessNote: "Chosen by you, not verified: Fantrax was not asked whether this team is yours.", league: { externalLeagueId: null, externalLeagueKey: leagueKey, name: `League ${leagueKey}` }, team: { externalTeamId: null, externalTeamKey: teamKey, name: `Team ${teamKey}` } }),
  period: { number: 7, startDate: "2026-12-15T00:00:00.0-0500", endDate: extra.endDate ?? "2026-12-15T23:59:59.0-0500", selectedForDate: "2026-12-15" },
  players, gaps: { missingIds: [], ambiguousIds: [], noEligibilityIds: [] },
  provenance: { source: "fantrax_getTeamRosters", apiVersion: "v1.8 (Beta)", fetchedAt: "2026-12-15T17:00:00.000Z", shape: "probe-seen-one-league", fantraxRequests: 3 },
  capabilities: { roster: true, availability: false, rules: false, matchup: false, acquisitions: false, limitations: [] },
}) as FantraxRosterRead;
const teamsA = { access: "chosen_by_user", league: { externalLeagueKey: "leagueA01", name: "League leagueA01" }, teams: [{ teamKey: "ta", name: "Team ta" }, { teamKey: "tb", name: "Team tb" }] };
const ok = (body: unknown) => ({ status: 200, body });
const named = (league = "Mine", extra: Partial<PlanningWorkspace> = {}) => { const workspace = defaultWorkspace(); return { ...workspace, ...extra, context: { ...workspace.context, provider: "manual" as const, leagueId: league } }; };

function Harness({ initial, request, linked = [], today = "2026-12-15" }: { initial: PlanningWorkspace; request: FantraxRequest; linked?: FantraxLinkedTeam[]; today?: string }) {
  const [workspace, setWorkspace] = useState(initial);
  const [note, setNote] = useState("");
  return <>
    <FantraxRosterLoader workspace={workspace} edit={(change) => setWorkspace(change)} catalog={catalog} linkedTeams={linked} principalId="user-1" readOnly={false} today={today} request={request} onLoaded={setNote} />
    <output data-testid="roster">{JSON.stringify(workspace.roster)}</output><output data-testid="note">{note}</output>
  </>;
}
const group = () => screen.getByRole("group", { name: "Load from Fantrax" });
const pickLeague = async (team = "ta") => {
  fireEvent.click(screen.getByRole("button", { name: "League ID" }));
  fireEvent.change(screen.getByLabelText("Fantrax league ID or league page address"), { target: { value: "leagueA01" } });
  fireEvent.click(screen.getByRole("button", { name: "Find teams" }));
  fireEvent.change(await screen.findByLabelText(/Team in League leagueA01/), { target: { value: team } });
};

describe("Load from Fantrax panel", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => cleanup());

  it("is off unless the build switches it on", () => {
    expect(FANTRAX_ROSTER_LOAD_UI).toBe(false);
  });

  it("loads a team chosen from a league ID, labelled chosen and never verified, and lists players it could not add", async () => {
    const request = vi.fn<FantraxRequest>(async (body) => body.read === "league-teams" ? ok({ success: true, league: teamsA })
      : ok({ success: true, roster: roster("chosen_by_user", "leagueA01", "ta", [
        row("fx-1", 9001, "verified", "active"), row("fx-2", 9002, "matched", "bench"),
        row("fx-3", null, "missing", "bench", { fantraxName: "Nora Nobody", fantraxTeam: "ZZZ" })]) }));
    render(<Harness initial={named()} request={request} />);
    await pickLeague();
    fireEvent.click(screen.getByRole("button", { name: "Load roster" }));
    await waitFor(() => expect(screen.getByTestId("roster").textContent).toBe(JSON.stringify([{ playerId: "9001", position: "active" }, { playerId: "9002", position: "bench" }])));
    expect(request).toHaveBeenLastCalledWith({ provider: "fantrax", read: "chosen-roster", leagueId: "leagueA01", teamKey: "ta", date: "2026-12-15" }, expect.any(AbortSignal));
    const status = within(group()).getByRole("status", { name: "Fantrax sync" });
    expect(status.textContent).toContain("Chosen by you, not verified: Team ta · League leagueA01");
    expect(status.textContent).toContain("Roster period 7 (2026-12-15)");
    expect(status.textContent).toContain("Nora Nobody · ZZZ: needs a match");
    // Even though one player's NHL id is "verified", the chosen panel says verified only as "not verified".
    expect(group().textContent!.replace(/not verified/g, "")).not.toMatch(/verified/i);
    expect(screen.getByTestId("note").textContent).toBe("Loaded Team ta from Fantrax: 2 players, 1 not added (listed under Load from Fantrax).");
    expect(readFantraxSync(window.localStorage, fantraxSyncStorageKey("user-1", named().context))).toMatchObject({ source: { access: "chosen_by_user", leagueKey: "leagueA01", teamKey: "ta" } });
    expect(screen.getByRole("button", { name: "Sync again" })).toBeTruthy();
  });

  it("loads a linked team through the verified read and labels it verified", async () => {
    const request = vi.fn<FantraxRequest>(async () => ok({ success: true, roster: roster("verified_owner", "LA", "ta", [row("fx-1", 9001, "verified", "active")], { teamId: "t-1" }) }));
    render(<Harness initial={named()} request={request} linked={[{ id: "t-1", teamName: "Team ta", leagueName: "League LA" }]} />);
    expect(within(group()).getByText(/Verified team: each load asks Fantrax/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load roster" }));
    await waitFor(() => expect(within(group()).getByRole("status", { name: "Fantrax sync" }).textContent).toContain("Verified team: Team ta · League LA"));
    expect(request).toHaveBeenCalledWith({ provider: "fantrax", read: "roster", teamId: "t-1", date: "2026-12-15" }, expect.any(AbortSignal));
  });

  // The asked date turns at 3:00 a.m. New York time (A04), so between midnight and then it is the day before Fantrax's own.
  it.each([
    ["for another day", (read: FantraxRosterRead) => ({ ...read, period: { ...read.period, selectedForDate: "2026-12-16" } }), "Fantrax answered for a different day; nothing was loaded."],
    ["without a day", (read: FantraxRosterRead) => ({ ...read, period: { ...read.period, selectedForDate: undefined } }), "Fantrax answered for a different day; nothing was loaded."],
    ["with an empty roster", (read: FantraxRosterRead) => ({ ...read, players: [] }), "Fantrax returned an empty roster for this team; nothing was loaded."],
  ] as Array<[string, (read: FantraxRosterRead) => unknown, string]>)("loads nothing when Fantrax answers %s", async (_label, change, text) => {
    const request = vi.fn<FantraxRequest>(async (body) => ok(body.read === "league-teams" ? { success: true, league: teamsA }
      : { success: true, roster: change(roster("chosen_by_user", "leagueA01", "ta", [row("fx-1", 9001, "verified", "active")])) }));
    render(<Harness initial={named()} request={request} />);
    await pickLeague();
    fireEvent.click(screen.getByRole("button", { name: "Load roster" }));
    expect((await screen.findByRole("alert")).textContent).toContain(text);
    expect(screen.getByTestId("roster").textContent).toBe("[]");
    expect(request.mock.calls.filter(([body]) => body.read === "chosen-roster").map(([body]) => body.date)).toEqual(["2026-12-15"]);
  });

  it("keeps and labels the last good snapshot when a sync fails, and says when to retry a limit", async () => {
    let fail: false | "limit" | "upstream" = false;
    const request = vi.fn<FantraxRequest>(async (body) => body.read === "league-teams" ? ok({ success: true, league: teamsA })
      : fail === "limit" ? { status: 429, body: { success: false, error: "Too many Fantrax league lookups; try again in 10 min.", code: "FANTRAX_QUICK_READ_LIMITED", retryAfterSeconds: 600 } }
        : fail === "upstream" ? { status: 429, body: { success: false, error: "Fantrax is rate limiting requests.", code: "FANTRAX_RATE_LIMITED", retryAfterSeconds: 120 } }
        : ok({ success: true, roster: roster("chosen_by_user", "leagueA01", "ta", [row("fx-1", 9001, "verified", "active")]) }));
    render(<Harness initial={named()} request={request} />);
    await pickLeague();
    fireEvent.click(screen.getByRole("button", { name: "Load roster" }));
    await screen.findByRole("button", { name: "Sync again" });
    const loaded = screen.getByTestId("roster").textContent;
    fail = "upstream";
    fireEvent.click(screen.getByRole("button", { name: "Sync again" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Fantrax is rate limiting requests. Try again in 2 min. This roster is unchanged.");
    fail = "limit";
    fireEvent.click(screen.getByRole("button", { name: "Sync again" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Too many"));
    expect(screen.getByRole("alert").textContent).toBe("Too many Fantrax league lookups; try again in 10 min. This roster is unchanged.");
    expect(screen.getByTestId("roster").textContent).toBe(loaded);
    expect(within(group()).getByRole("status", { name: "Fantrax sync" }).textContent).toMatch(/Last good snapshot from .*; the latest sync failed at .*\. Sync again for the current roster\./);
  });

  it("labels a snapshot whose roster period has ended as the last good one", () => {
    const workspace = named("Old", { roster: [{ playerId: "9001", position: "active" }] });
    window.localStorage.setItem(fantraxSyncStorageKey("user-1", workspace.context), JSON.stringify({ version: 1,
      source: { access: "chosen_by_user", leagueKey: "leagueA01", teamKey: "ta", teamId: null }, leagueName: "League leagueA01", teamName: "Team ta",
      period: { number: 7, startDate: "2026-12-15", endDate: "2026-12-15" }, syncedAt: "2026-12-15T17:00:00.000Z", sample: true, playerIds: ["9001"], gaps: [], unresolvedAdded: [] }));
    render(<Harness initial={workspace} request={vi.fn()} today="2026-12-17" />);
    const status = within(group()).getByRole("status", { name: "Fantrax sync" });
    expect(status.textContent).toContain("sample data (local fixture)");
    expect(status.textContent).toMatch(/Last good snapshot from .*; Fantrax's roster period 7 has ended\./);
  });

  it("ignores an old record once the roster was rebuilt by hand, so Sync again cannot overwrite it", () => {
    const workspace = named("Old", { roster: [{ playerId: "9003", position: "active" }] });
    window.localStorage.setItem(fantraxSyncStorageKey("user-1", workspace.context), JSON.stringify({ version: 1,
      source: { access: "verified_owner", leagueKey: "LA", teamKey: "ta", teamId: "t-1" }, leagueName: "League LA", teamName: "Team ta",
      period: { number: 7, startDate: "2026-12-15", endDate: "2026-12-15" }, syncedAt: "2026-12-15T17:00:00.000Z", sample: false, playerIds: ["9001"], gaps: [], unresolvedAdded: [] }));
    render(<Harness initial={workspace} request={vi.fn()} linked={[{ id: "t-1", teamName: "Team ta", leagueName: "League LA" }]} />);
    expect(within(group()).queryByRole("status", { name: "Fantrax sync" })).toBeNull();
    expect((screen.getByRole("button", { name: "Load roster" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(group()).getByText(/already holds 1 player\. Remove them from My roster/)).toBeTruthy();
  });

  it("drops a late reply for a team the manager has moved away from (A → B → A)", async () => {
    let releaseA: (value: { status: number; body: unknown }) => void = () => {};
    const request = vi.fn<FantraxRequest>((body) => body.read === "league-teams" ? Promise.resolve(ok({ success: true, league: teamsA }))
      : body.teamKey === "ta" ? new Promise((resolve) => { releaseA = resolve; })
        : Promise.resolve(ok({ success: true, roster: roster("chosen_by_user", "leagueA01", "tb", [row("fx-2", 9002, "matched", "active")]) })));
    render(<Harness initial={named()} request={request} />);
    await pickLeague("ta");
    fireEvent.click(screen.getByRole("button", { name: "Load roster" }));
    fireEvent.change(screen.getByLabelText(/Team in League leagueA01/), { target: { value: "tb" } });
    fireEvent.click(screen.getByRole("button", { name: "Load roster" }));
    await waitFor(() => expect(screen.getByTestId("roster").textContent).toBe(JSON.stringify([{ playerId: "9002", position: "active" }])));
    await act(async () => { releaseA(ok({ success: true, roster: roster("chosen_by_user", "leagueA01", "ta", [row("fx-1", 9001, "verified", "active")]) })); });
    expect(screen.getByTestId("roster").textContent).toBe(JSON.stringify([{ playerId: "9002", position: "active" }]));
    // Back to A: this roster was loaded from B, so A is refused rather than mixed in.
    fireEvent.change(screen.getByLabelText(/Team in League leagueA01/), { target: { value: "ta" } });
    expect((screen.getByRole("button", { name: "Load roster" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(group()).getByText(/This roster was loaded from Team tb in League leagueA01/)).toBeTruthy();
  });

  it("never loads over a roster it did not fill (fix A), and needs a named Manual roster", () => {
    const request = vi.fn<FantraxRequest>();
    const { unmount } = render(<Harness initial={named("Mine", { roster: [{ playerId: "9003", position: "active" }] })} request={request} linked={[{ id: "t-1", teamName: "Team ta", leagueName: "League LA" }]} />);
    expect((screen.getByRole("button", { name: "Load roster" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(group()).getByText(/already holds 1 player\. Remove them from My roster/)).toBeTruthy();
    unmount();
    render(<Harness initial={named("manual")} request={request} linked={[{ id: "t-1", teamName: "Team ta", leagueName: "League LA" }]} />);
    expect(within(group()).getByText(/Name this roster's league in setup first/)).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });
});
