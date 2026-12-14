import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyWorkspace } from "lib/rosterAutopsy/manual";
import { workspaceStorageKey } from "lib/rosterScheduleOptimizer/workspace";
import { calculateSchedule, combinedRounds, compareRound, playoffRoster } from "lib/frontOffice/playoffs";
import { nativeRsoScenario, parseRsoHandoff, rsoHandoffKey, rsoHandoffRoute } from "lib/frontOffice/rsoHandoff";
import { evaluatePlan } from "lib/rosterScheduleOptimizer/planning";
import { emptyOfficeData } from "lib/frontOffice/workspace";
import type { OfficeContext, OfficePlayer } from "lib/frontOffice/types";
import PlayoffPlanning from "./PlayoffPlanning";
import RsoReceivedPlan from "./RsoReceivedPlan";

const auth = vi.hoisted(() => ({ user: { id: "one" }, isLoading: false }));
const push = vi.hoisted(() => vi.fn(async () => true));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => auth }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: () => { throw new Error("Unexpected account read"); } } } }));
vi.mock("next/router", () => ({ useRouter: () => ({ push }) }));

const p = (id: string, team: string, eligibility = "C"): OfficePlayer => ({ id, team, eligibility, name: "Player " + id, status: "active" });
const first = { id: "one", name: "Quarterfinal", start: "2027-03-01", end: "2027-03-04" };
const second = { id: "two", name: "Final", start: "2027-03-08", end: "2027-03-10" };
const move = { source: "wire", addId: "add", dropId: "drop", effectiveDate: first.start };
function league(): OfficeContext {
  const data = emptyOfficeData();
  const roster = [p("keep", "AAA", "LW/C"), p("drop", "CCC"), { ...p("hurt", "XXX"), status: "IR" as const }];
  return { ...data, principalId: "one", own: { id: "own", name: "Our team", players: roster, reviewed: true, asOf: first.start },
    slots: { ...emptyWorkspace().slots, C: "1" }, slotsReviewed: true, league: { ...data.league, lineupMode: "daily", capacity: 3, timeZone: "America/New_York" },
    periods: [first, second], wire: [p("add", "BBB"), p("secret", "ZZZ")],
    schedule: { from: first.start, through: second.end, asOf: "2027-02-19", teams: ["AAA", "BBB", "CCC", "ZZZ"],
      games: [...["01", "02", "03"].map(d => ({ team: "AAA", date: "2027-03-" + d })),
        ...["01", "02", "03", "04", "06"].map(d => ({ team: "BBB", date: "2027-03-" + d })),
        { team: "CCC", date: "2027-03-08" }] } };
}
afterEach(() => { cleanup(); window.sessionStorage.clear(); window.localStorage.clear(); auth.user = { id: "one" }; push.mockClear(); vi.unstubAllGlobals(); });

describe("Front Office playoff planning", () => {
  it("finds four target games but one net active game, plus the other round's loss", () => {
    const ctx = league();
    const a = compareRound(ctx, first, move), b = compareRound(ctx, second, move);
    expect(a.before).toMatchObject({ scheduled: 3, active: 3, unused: 1 });
    expect(a.after).toMatchObject({ scheduled: 7, active: 4, unused: 0, scheduledByPlayer: { add: 4 } });
    expect(a.after.daily[0].assignments.map(p => p.playerId)).toEqual(["add"]);
    expect(b.before.active).toBe(1);
    expect(b.after.active).toBe(0);
    expect(combinedRounds([b, a])).toMatchObject({ before: { scheduled: 4, active: 4, unused: 3 }, after: { scheduled: 7, active: 4, unused: 3 } });
    expect(combinedRounds([a, a])).toBeNull();
    const late = compareRound(ctx, first, { ...move, effectiveDate: "2027-03-04" });
    expect(late.after.starts).toMatchObject({ keep: 3, add: 1 });
  });
  it("withholds partial coverage and weekly locks; distinguishes zero scheduled games and reserve status", () => {
    const ctx = league();
    const run = () => calculateSchedule(ctx, ctx.own.players, first);
    expect(run().starts).toMatchObject({ hurt: 0, drop: 0 });
    ctx.league.lineupMode = "weekly";
    expect(run()).toMatchObject({ scheduled: 3, active: null, unused: null });
    ctx.schedule!.teams = ["AAA", "BBB"];
    expect(run()).toMatchObject({ scheduled: null, active: null, unused: null });
    ctx.schedule!.teams.push("CCC");
    ctx.league.lineupMode = "daily";
    ctx.schedule!.games = [];
    expect(run()).toMatchObject({ scheduled: 0, active: 0, unused: 4 });
    ctx.schedule!.through = "2027-03-03";
    expect(run().scheduled).toBeNull();
    expect(playoffRoster(ctx, { ...move, dropId: null })).toMatch(/drop is required/);
    ctx.league.capacity = null;
    expect(playoffRoster(ctx, { ...move, dropId: null })).toMatch(/Confirm a vacancy/);
  });
  it("respects locked seats including non-playing occupants, and uses each dual-eligible player once", () => {
    const ctx = league();
    ctx.slots.LW = "1";
    const a = calculateSchedule(ctx, ctx.own.players, first);
    expect(a.active).toBe(3);
    ctx.slots.LW = "0";
    const b = calculateSchedule(ctx, ctx.own.players, first, [{ date: first.start, playerId: "drop", slotId: "C#1" }]);
    expect(b.active).toBe(2);
    expect(b.daily[0].benchedPlayerIds).toEqual(["keep"]);
    expect(calculateSchedule(ctx, ctx.own.players, first, [{ date: first.start, playerId: "hurt", slotId: "C#1" }]).active).toBeNull();
  });
  it("carries a dated pure drop through its native RSO step and counts empty slot-days separately from benched games", () => {
    const ctx = league();
    ctx.slots.D = "1";
    const view = render(<PlayoffPlanning context={ctx} navigate={() => {}} />);
    fireEvent.change(screen.getByLabelText("Move to compare"), { target: { value: "drop" } });
    fireEvent.change(screen.getByLabelText("Outgoing player"), { target: { value: "keep" } });
    fireEvent.change(screen.getByLabelText("First day off roster"), { target: { value: "2027-03-03" } });
    expect(screen.getByText("5 → 6")).toBeTruthy();
    expect(screen.getAllByText(/Unused slots · D#1/).length).toBeGreaterThan(0);
    expect(screen.getByText(/No roster games on 2027-03-04/)).toBeTruthy();
    fireEvent.click(screen.getByText("Open daily plan in RSO"));
    const packet = parseRsoHandoff(window.sessionStorage.getItem(rsoHandoffKey("one"))!, "one")!;
    expect(packet.move).toMatchObject({ source: "drop", addId: null, dropId: "keep" });
    const converted = nativeRsoScenario(packet, first.id);
    if (typeof converted === "string") throw new Error(converted);
    const { workspace, data } = converted;
    expect(workspace.intent.steps).toEqual([expect.objectContaining({ type: "drop", playerId: "keep" })]);
    const snapshot = { ...workspace, ...data, id: "drop", lockedAssignments: [], realized: {}, opponent: null };
    expect(evaluatePlan(snapshot, workspace.intent, "agp", []).activeGames).toBe(3);
    expect(evaluatePlan(snapshot, workspace.intent, "agp")).toMatchObject({ activeGames: 2, scheduledGames: 2, legal: true });
    view.unmount();
    render(<RsoReceivedPlan />);
    expect(screen.getByText(/Drop Player keep without adding a replacement/)).toBeTruthy();
  });
  it.each(["IR", "IR+", "NA"] as const)("keeps an incoming %s player out until activation is explicitly confirmed", status => {
    const ctx = league();
    ctx.wire[0].status = status;
    const preview = compareRound(ctx, first, move);
    expect(preview.after).toMatchObject({ active: 3, starts: { add: 0 } });
    const ui = render(<PlayoffPlanning context={ctx} focus={{ playerId: "add", dropId: "drop" }} navigate={() => {}} />);
    expect(screen.getByText(/4 scheduled team-games after acquisition and 0 assigned/)).toBeTruthy();
    fireEvent.click(screen.getByText("Open daily plan in RSO"));
    const read = () => parseRsoHandoff(window.sessionStorage.getItem(rsoHandoffKey("one"))!, "one")!;
    expect(nativeRsoScenario(read(), first.id)).toMatch(/direct-to-reserve/);
    fireEvent.click(screen.getByRole("checkbox", { name: /Model activation/ }));
    expect(screen.getByText(/4 scheduled team-games after acquisition and 4 assigned/)).toBeTruthy();
    fireEvent.click(screen.getByText("Open daily plan in RSO"));
    const native = nativeRsoScenario(read(), first.id);
    if (typeof native === "string") throw new Error(native);
    expect(native.workspace.intent.steps[0]).toMatchObject({ type: "add", playerId: "add" });
    ui.unmount();
  });
  it("receives the selected trade into an editable RSO day without overwriting the regular workspace or leaking across accounts", async () => {
    const ctx = league();
    ctx.peers = [{ id: "rivals", name: "Rivals", players: [p("target", "BBB"), p("other-peer", "AAA")], reviewed: true, asOf: first.start }];
    window.localStorage.setItem(workspaceStorageKey("one"), "existing RSO workspace");
    const view = render(<PlayoffPlanning context={ctx} focus={{ playerId: "target", peerId: "rivals", giveId: "drop", periodId: "two" }} navigate={() => {}} />);
    fireEvent.click(screen.getByText("Open daily plan in RSO"));
    expect(push).toHaveBeenCalledWith(rsoHandoffRoute);
    const raw = window.sessionStorage.getItem(rsoHandoffKey("one"))!;
    expect(raw).not.toContain("other-peer");
    expect(parseRsoHandoff(raw, "one")?.context.wire).toEqual(ctx.wire);
    expect(parseRsoHandoff(raw, "two")).toBeNull();
    const tampered = JSON.parse(raw);
    tampered.move.dropId = "missing";
    expect(parseRsoHandoff(JSON.stringify(tampered), "one")).toBeNull();
    const converted = nativeRsoScenario(parseRsoHandoff(raw, "one")!, first.id);
    if (typeof converted === "string") throw new Error(converted);
    const { workspace, data } = converted;
    const snapshot = { ...workspace, id: "handoff-test", ...data, lockedAssignments: [], realized: {}, opponent: null };
    expect(evaluatePlan(snapshot, workspace.intent, "agp", [])).toMatchObject({ activeGames: 3, scheduledGames: 3 });
    expect(evaluatePlan(snapshot, workspace.intent, "agp")).toMatchObject({ activeGames: 4, scheduledGames: 7, legal: true, budgetVerified: false });
    view.unmount();
    const receiver = render(<RsoReceivedPlan />);
    await screen.findByText(/Conditional one-for-one trade/);
    expect((screen.getByLabelText("Round") as HTMLSelectElement).value).toBe("two");
    fireEvent.change(screen.getByLabelText("Round"), { target: { value: "one" } });
    fireEvent.change(screen.getByLabelText("Lineup date"), { target: { value: "2027-03-04" } });
    fireEvent.change(screen.getByLabelText("Lineup for Player target"), { target: { value: "bench" } });
    expect(screen.getByText(/7 scheduled · 3 active opportunities/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Roster plan"), { target: { value: "baseline" } });
    expect(screen.queryByLabelText("Lineup for Player target")).toBeNull();
    expect(screen.getByLabelText("Lineup for Player drop")).toBeTruthy();
    expect(window.localStorage.getItem(workspaceStorageKey("one"))).toBe("existing RSO workspace");
    const outbound = vi.fn(() => { throw new Error("Unexpected hosted read"); });
    vi.stubGlobal("fetch", outbound);
    fireEvent.click(screen.getByRole("button", { name: "Open in full RSO" }));
    await screen.findByRole("heading", { name: "Optimized Week" }, { timeout: 5000 });
    expect((await screen.findByLabelText("Planned adds")).textContent).toContain("Planned adds: 0");
    fireEvent.click(screen.getByRole("button", { name: "Back to round comparison" }));
    fireEvent.change(screen.getByLabelText("Roster plan"), { target: { value: "proposed" } });
    expect((screen.getByLabelText("Lineup for Player target") as HTMLSelectElement).value).toBe("bench");
    fireEvent.click(screen.getByRole("button", { name: "Open in full RSO" }));
    expect((await screen.findByLabelText("Planned adds")).textContent).toContain("Planned adds: 1");
    await waitFor(() => expect(screen.getByRole("button", { name: "Most starts" }).getAttribute("aria-pressed")).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Streaming itinerary" }));
    expect(screen.getByRole("group", { name: "Choose a date" })).toBeTruthy();
    expect(outbound).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(workspaceStorageKey(null))).toBeNull();
    expect(window.localStorage.getItem(workspaceStorageKey("one"))).toBe("existing RSO workspace");
    auth.user = { id: "two" };
    receiver.rerender(<RsoReceivedPlan />);
    await screen.findByText(/No valid Front Office comparison/);
    expect(screen.queryByText(/Conditional one-for-one trade/)).toBeNull();
  });
});
