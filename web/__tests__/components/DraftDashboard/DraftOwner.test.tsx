// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** MADE-UP PEOPLE. The real page and dashboard, with two people taking turns on one browser. */
const noop = vi.fn();
const external = vi.hoisted(() => ({
  user: null as { id: string } | null,
  loading: false,
  csv: [] as string[],
  importRows: null as null | ((result: any) => void),
  espnActive: false,
  mockMoves: null as null | ((from: string | null, to: string | null) => Promise<boolean>),
  loadSettings: vi.fn(async () => ({ data: null as any, error: null })),
}));
const player = {
  playerId: 2,
  fullName: "Recovery Player",
  displayPosition: "C",
  eligiblePositions: ["C"],
  fantasyPoints: { projected: 10 },
  yahooAvgPick: 8,
  combinedStats: {},
};
const keeperPlayer = {
  playerId: 9,
  fullName: "Root Keeper",
  displayPosition: "C",
  eligiblePositions: ["C"],
  fantasyPoints: { projected: 11 },
  yahooAvgPick: 12,
  combinedStats: {},
};

vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: external.user, isLoading: external.loading }) }));
vi.mock("lib/supabase", () => ({ default: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => external.loadSettings() }) }) }) } }));
vi.mock("hooks/useCurrentSeason", () => ({ useCurrentSeasonQuery: () => ({ data: null, isLoading: false }) }));
vi.mock("hooks/useDraftRanking", () => ({ useDraftRanking: () => ({ entries: { data: { entries: [] } }, bootstrap: { data: null } }) }));
vi.mock("hooks/useYahooDraftSync", () => ({ useYahooDraftSync: () => ({ enabled: false, selectedLeagueId: null, sessionId: null, requestState: "loading", terminalSessionMissing: false, resumeSession: noop, clearSession: noop, start: noop, stop: noop, connect: noop, draftState: null, error: null, isPolling: false, leagues: [], ranking: null, refreshAccount: noop, refreshDraft: noop, setSelectedLeagueId: noop }) }));
vi.mock("hooks/useEspnDraftSync", () => ({ useEspnDraftSync: () => ({ enabled: false, draftState: external.espnActive ? { session: { status: "active" }, picks: [], teams: [] } : null, error: null, isLoading: false, isPolling: false, leagues: [], selectedLeagueId: null, setSelectedLeagueId: noop, start: noop, stop: noop, clear: noop, refresh: noop, reload: noop }) }));
vi.mock("hooks/useProcessedProjectionsData", () => ({ useProcessedProjectionsData: ({ activePlayerType, customAdditionalSources, customAdditionalSource }: any) => (external.csv = activePlayerType === "goalie" ? external.csv : (customAdditionalSources ?? (customAdditionalSource ? [customAdditionalSource] : [])).map((source: any) => source.label ?? source.displayName ?? source.id), { processedPlayers: activePlayerType === "goalie" ? [] : [player, keeperPlayer], isLoading: false, error: null, customSourceResolutions: {}, customFallbackUsage: { total: 0 }, sourceWarnings: [], yahooMappingDiagnostics: null, inclusionDiagnostics: null }) }));
vi.mock("hooks/useVORPCalculations", () => ({ useVORPCalculations: () => ({ playerMetrics: new Map(), replacementByPos: {}, expectedTakenByPos: {}, expectedN: 0 }) }));
vi.mock("hooks/useRosterScheduleOptimizer", () => ({ useRosterScheduleOptimizer: () => ({ status: "idle" }) }));
vi.mock("components/PlayerAutocomplete", () => ({ default: () => null }));
vi.mock("components/DraftDashboard/MyRoster", () => ({ default: ({ onDraftPlayer, canDraft }: any) => <button disabled={!canDraft} onClick={() => onDraftPlayer("2")}>Draft recovery player</button> }));
vi.mock("components/DraftDashboard/DraftBoard", () => ({ default: ({ draftedPlayers }: any) => <output aria-label="Picks on screen">{draftedPlayers.map((pick: any) => pick.playerId).join(",") || "none"}</output> }));
vi.mock("components/DraftDashboard/LeagueStandings", () => ({ default: () => null }));
vi.mock("components/DraftDashboard/DraftSummaryModal", () => ({ default: () => null }));
vi.mock("components/DraftDashboard/ImportCsvModal", () => ({
  default: ({ open, onImported }: any) => (external.importRows = onImported, open) ? (
    <div role="dialog" aria-label="CSV reimport">
      <button type="button" onClick={() => onImported({
        headers: [{ original: "Name", standardized: "full_name", selected: true }],
        rows: [{ full_name: "Recovery Player", player_id: 2, goals: 12 }],
        sourceId: "boundary_generated_id",
        label: "Recovered source",
        resolution: { totalRows: 1, idMatched: 1, nameMatched: 0, fuzzyMatched: 0, manualOverrides: 0, unresolved: 0, invalidIds: 0, coverage: 100, lastUpdated: 1, unresolvedNames: [] },
      })}>Complete CSV reimport</button>
    </div>
  ) : null,
}));
vi.mock("components/DraftDashboard/ComparePlayersModal", () => ({ default: () => null }));
vi.mock("components/DraftDashboard/YahooLiveDraftPanel", () => ({ default: () => null, YahooDraftOrderReminder: () => null }));
vi.mock("components/DraftDashboard/EspnLiveDraftPanel", () => ({ default: () => null }));
vi.mock("components/DraftDashboard/FantraxLeagueSettingsPanel", () => ({ default: () => null }));
vi.mock("components/integrations/EspnLeagueSettingsPanel", () => ({ default: () => null }));

vi.mock("hooks/useFantraxDraftSync", () => ({ useFantraxDraftSync: () => ({ eligible: false, enabled: false, draftState: null }) }));
vi.mock("hooks/useDraftProAccess", () => ({ useDraftProAccess: () => ({ access: null }) }));
vi.mock("hooks/useDraftProDust", () => ({ useDraftProDust: () => ({ data: null, error: null, isLoading: false }) }));
vi.mock("hooks/useDraftSchedule", () => ({ useDraftSchedule: () => ({ playerMetrics: new Map(), weeks: [], selectedWeeks: [], weeksError: null, periodLabel: "Season" }) }));
vi.mock("components/DraftDashboard/ProjectionsTable", () => ({ default: () => null }));
vi.mock("components/DraftDashboard/SuggestedPicks", () => ({ default: () => null }));
vi.mock("components/DraftDashboard/GodView", () => ({ default: () => null }));
vi.mock("components/DraftDashboard/DustMatrix", () => ({ default: () => null }));


const perPerson = vi.hoisted(() => ({ on: true }));
vi.mock("lib/draftDashboard/draftOwnerSwitch", () => ({ get DRAFTS_PER_PERSON() { return perPerson.on; } }));
vi.mock("lib/mockDraft/storage", async (original) => {
  const real = await original<typeof import("lib/mockDraft/storage")>();
  return { ...real, takeOverSignedOutMock: (person: string) => external.mockMoves ? external.mockMoves(null, person) : real.takeOverSignedOutMock(person), putBackMock: (person: string) => external.mockMoves ? external.mockMoves(person, null) : real.putBackMock(person) };
});
vi.mock("next-seo", () => ({ NextSeo: () => null }));
import DraftDashboardPage from "../../../pages/draft-dashboard";

const ANN = { id: "00000000-0000-4000-8000-00000000000a" }, BOB = { id: "00000000-0000-4000-8000-00000000000b" };
const settings = { teamCount: 2, draftOrder: ["Team 1", "Team 2"], draftOrderMode: "snake" as const, reversedRounds: [], rosterConfig: { C: 1, LW: 0, RW: 0, D: 0, G: 0, bench: 2, utility: 0 }, scoringCategories: { GOALS: 3 }, leagueType: "points" as const };
const rows = (label: string) => ({ id: `custom_csv_${label.replace(/\W/g, "").toLowerCase()}`, label, playerType: "skater" as const, rows: [{ Player_Name: "Recovery Player", player_id: 2, Goals: 12, Position: "C" }] });
const pick = (playerId: string) => ({ playerId, teamId: "Team 1", pickNumber: 1, round: 1, pickInRound: 1 });
const draftOf = (playerId: string, label?: string) => ({ v: 2, ts: 1, configured: true, draftSettings: settings, currentPick: 2, myTeamId: "Team 1", draftedPlayers: [pick(playerId)], keepers: [], pickTrades: [], positionOverrides: {}, draftHistory: [], sourceControls: {}, goalieSourceControls: {}, ...(label ? { customCsvList: [rows(label)] } : {}) });
const bookmark = (playerId: string, label: string) => ({ v: 3, settings, currentPick: 2, myTeamId: "Team 1", draftedPlayers: [pick(playerId)], keepers: [], pickTrades: [], customCsvList: [rows(label)], customSourceMetadata: [{ id: rows(label).id, label }], sourceControls: { [rows(label).id]: { isSelected: true, weight: 0.7 } }, goalieSourceControls: { dtz_goalies: { isSelected: true, weight: 1 } }, goalieScoringCategories: { WINS_GOALIE: 4 } });

let view: ReturnType<typeof render> | null = null;
const show = () => { view = view ? (view.rerender(<DraftDashboardPage />), view) : render(<DraftDashboardPage />); };
/** The sign-in changes while the page stays open, here or in another tab: the page hears the same thing. */
const signIn = async (person: { id: string } | null) => { await act(async () => { external.user = person ? { ...person } : null; show(); }); };
const picks = () => screen.queryByRole("status", { name: "Picks on screen" })?.textContent ?? "no dashboard";
const settled = () => waitFor(() => expect(picks()).not.toBe("no dashboard"));
const dialog = () => screen.getByRole("dialog", { name: "Draft Settings" });
async function importDraft(playerId: string, label: string) {
  await settled();
  if (!screen.queryByRole("dialog", { name: "Draft Settings" })) fireEvent.click(screen.getByRole("tab", { name: "Setup" }));
  fireEvent.click(within(dialog()).getByRole("button", { name: "Import bookmark" }));
  fireEvent.change(screen.getByLabelText("Import draft bookmark"), { target: { value: JSON.stringify(bookmark(playerId, label)) } });
  fireEvent.click(screen.getByRole("button", { name: "Import Bookmark" }));
  await waitFor(() => expect(picks()).toBe(playerId));
}
const question = () => screen.queryByRole("heading", { name: "Is this your draft?" });
const everything = () => JSON.stringify([...Array(sessionStorage.length).keys()].map(i => sessionStorage.getItem(sessionStorage.key(i)!)).concat([...Array(localStorage.length).keys()].map(i => localStorage.getItem(localStorage.key(i)!))).sort());

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  cleanup(); view = null; vi.restoreAllMocks(); sessionStorage.clear(); localStorage.clear(); vi.useRealTimers();
  perPerson.on = true; external.mockMoves = null; external.user = null; external.loading = false; external.csv = []; external.espnActive = false; external.loadSettings.mockReset(); external.loadSettings.mockResolvedValue({ data: null, error: null });
});

describe("a draft belongs to the person who made it", () => {
  it("hides it at sign-out, rows included, and gives it back when the same person returns", async () => {
    await signIn(ANN); await importDraft("1", "Ann private rows");
    expect(external.csv).toHaveLength(1);
    await signIn(null); await settled();
    expect([picks(), external.csv, question()]).toEqual(["none", [], null]);
    expect(document.body.textContent).not.toContain("Ann private rows");
    vi.mocked(window.confirm).mockClear();
    await signIn(ANN);
    await waitFor(() => expect(picks()).toBe("1"));
    expect(external.csv).toHaveLength(1);
    // It was open a moment ago: no "resume?" whose Cancel would delete it.
    expect(window.confirm).not.toHaveBeenCalled();
  });
  it("lets two people take turns, each with their own draft", async () => {
    await signIn(ANN); await importDraft("1", "Ann private rows");
    await signIn(BOB); await settled();
    expect([picks(), external.csv, question()]).toEqual(["none", [], null]);
    await importDraft("9", "Bob private rows");
    await signIn(ANN); await waitFor(() => expect(picks()).toBe("1"));
    await signIn(BOB); await waitFor(() => expect(picks()).toBe("9"));
    expect(document.body.textContent).not.toContain("Ann private rows");
  });
  it("gives rows that finish importing after sign-out to the person who chose the file", async () => {
    await signIn(ANN); await importDraft("1", "Ann private rows");
    const late = external.importRows!;
    await signIn(null); await settled();
    await act(async () => { late({ headers: [{ original: "Name", standardized: "full_name", selected: true }], rows: [{ full_name: "Recovery Player", player_id: 2, goals: 12 }], sourceId: "late_file", label: "Late private rows", resolution: { totalRows: 1, idMatched: 1, nameMatched: 0, fuzzyMatched: 0, manualOverrides: 0, unresolved: 0, invalidIds: 0, coverage: 100, lastUpdated: 1, unresolvedNames: [] } }); });
    const holding = [...Array(sessionStorage.length).keys()].map(i => sessionStorage.key(i)!).filter(name => sessionStorage.getItem(name)!.includes("Late private rows"));
    expect(holding.length).toBeGreaterThan(0);
    expect(holding.every(name => name.endsWith(ANN.id))).toBe(true);
    expect([picks(), external.csv]).toEqual(["none", []]);
  });
  it("keeps everything on screen through a session refresh for the same person", async () => {
    await signIn(ANN); await importDraft("1", "Ann private rows");
    const before = screen.getByRole("status", { name: "Picks on screen" });
    await signIn(ANN);
    expect(screen.getByRole("status", { name: "Picks on screen" })).toBe(before);
  });
  it("shows nobody's draft until it knows who is signed in", async () => {
    sessionStorage.setItem("draft.snapshot.v2", JSON.stringify(draftOf("1", "Left here")));
    external.loading = true; await signIn(null);
    expect(picks()).toBe("no dashboard");
    external.loading = false; await signIn(BOB);
    await screen.findByRole("heading", { name: "Is this your draft?" });
    expect(document.body.textContent).not.toContain("Left here");
  });
});

describe("finding out who is signed in", () => {
  const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const hang = async () => { vi.useFakeTimers({ shouldAdvanceTime: true }); sessionStorage.setItem("draft.snapshot.v2", JSON.stringify(draftOf("1", "Left here"))); external.loading = true; await signIn(null); };
  it("never opens a draft by itself, however long sign-in takes", async () => {
    await hang();
    await wait(7900); expect([picks(), screen.queryByRole("button", { name: "Continue signed out" })]).toEqual(["no dashboard", null]);
    expect(document.body.textContent).toBe("Loading draft dashboard…");
    await wait(200); expect(screen.getByRole("button", { name: "Continue signed out" })).toBeTruthy();
    await wait(300_000); expect(picks()).toBe("no dashboard");
    expect(document.body.textContent).toMatch(/Sign-in hasn't answered yet, so no draft is open/);
    expect(document.body.textContent).not.toMatch(/Left here|pick/);
    // The answer comes after all: straight to the person's own draft or the question, with no press.
    sessionStorage.setItem(`draft.snapshot.v2:user:${ANN.id}`, JSON.stringify(draftOf("9")));
    external.loading = false; await signIn(ANN); await waitFor(() => expect(picks()).toBe("9"));
  });
  it("offers the picks made meanwhile, with none lost", async () => {
    await hang(); sessionStorage.clear(); await wait(8100);
    fireEvent.click(screen.getByRole("button", { name: "Continue signed out" }));
    await importDraft("1", "Meanwhile rows");
    external.loading = false; await signIn(ANN);
    expect((await screen.findByRole("heading", { name: "Is this your draft?" })).parentElement!.textContent).toMatch(/has 1 pick\./);
    fireEvent.click(screen.getByRole("button", { name: "Yes, it's mine" }));
    await waitFor(() => expect(picks()).toBe("1")); expect(external.csv).toHaveLength(1);
  });
  it("tells someone who has their own draft where the picks made meanwhile are", async () => {
    await hang(); sessionStorage.clear(); sessionStorage.setItem(`draft.snapshot.v2:user:${ANN.id}`, JSON.stringify(draftOf("9"))); await wait(8100);
    fireEvent.click(screen.getByRole("button", { name: "Continue signed out" })); await importDraft("1", "Meanwhile rows");
    external.loading = false; await signIn(ANN); await waitFor(() => expect(picks()).toBe("9"));
    expect(screen.getByText(/also on this computer\. Sign out to open it\./)).toBeTruthy();
    await signIn(null); await waitFor(() => expect(picks()).toBe("1"));
  });
});

describe("a draft from when nobody was signed in", () => {
  const leave = (playerId = "1") => { sessionStorage.setItem("draft.snapshot.v2", JSON.stringify(draftOf(playerId, "Signed-out rows"))); localStorage.setItem("draftDashboard.session.v1", JSON.stringify({ ...draftOf(playerId), version: 1 })); };
  it("stays usable for whoever is signed out", async () => {
    leave(); await signIn(null);
    await waitFor(() => expect(picks()).toBe("1"));
  });
  it("is asked about at sign-in, and opens only after yes", async () => {
    await signIn(null); await importDraft("1", "Signed-out rows");
    await signIn(ANN);
    await screen.findByRole("heading", { name: "Is this your draft?" });
    expect(picks()).toBe("no dashboard");
    fireEvent.click(screen.getByRole("button", { name: "Yes, it's mine" }));
    await waitFor(() => expect(picks()).toBe("1"));
    expect(external.csv).toHaveLength(1);
    // Moved, not copied: the next guest doesn't find it.
    await signIn(null); await settled();
    expect([picks(), external.csv]).toEqual(["none", []]);
    await signIn(BOB); await settled();
    expect([picks(), question()]).toEqual(["none", null]);
  });
  it("is left alone after no, and is still there once they sign out", async () => {
    leave(); await signIn(BOB);
    await screen.findByRole("heading", { name: "Is this your draft?" });
    fireEvent.click(screen.getByRole("button", { name: "No, open my own" }));
    await settled();
    expect(picks()).toBe("none");
    await signIn(null); await waitFor(() => expect(picks()).toBe("1"));
    await signIn(BOB); await settled();
    expect([picks(), question()]).toEqual(["none", null]);
  });
  it("never replaces a draft the person already has", async () => {
    await signIn(ANN); await importDraft("9", "Ann private rows");
    await signIn(null); await importDraft("1", "Signed-out rows");
    await signIn(ANN); await waitFor(() => expect(picks()).toBe("9"));
    expect(question()).toBeNull();
    expect(screen.getByText(/made while nobody was signed in is also on this computer/)).toBeTruthy();
    await signIn(null); await waitFor(() => expect(picks()).toBe("1"));
  });
  it("doesn't ask about a page that was only opened", async () => {
    await signIn(null); await settled();
    await signIn(ANN); await settled();
    expect(question()).toBeNull();
  });
});

describe("the question itself", () => {
  const ask = async (record: unknown, key = "draft.snapshot.v2") => { sessionStorage.setItem(key, typeof record === "string" ? record : JSON.stringify(record)); await signIn(ANN); await screen.findByRole("heading", { name: "Is this your draft?" }); return document.body.textContent!; };
  it("says when it was last saved and how many picks it has, and nothing a stranger shouldn't read", async () => {
    const text = await ask({ ...draftOf("1", "Secret file"), ts: Date.parse("2026-12-22T18:05:00Z"), draftedPlayers: [pick("1"), { ...pick("9"), pickNumber: 2, teamId: "Team 2", pickInRound: 2 }], customTeamNames: { "Team 1": "Secret team" }, notes: [{ id: "1", text: "Secret note" }] });
    expect(text).toMatch(/last saved .*Dec(ember)? 22.* and has 2 picks/);
    expect(text).not.toMatch(/Secret|Recovery Player|Team 1/);
  });
  it.each([[{ ...draftOf("1"), draftedPlayers: [], ts: undefined }, /has no picks yet/], ["{cut off", /details can't be read/]])("copes with a draft that says less", async (record, wanted) => { expect(await ask(record)).toMatch(wanted); });
  it("tells someone with their own draft how to reach the other one", async () => {
    sessionStorage.setItem(`draft.snapshot.v2:user:${ANN.id}`, JSON.stringify(draftOf("9"))); sessionStorage.setItem("draft.snapshot.v2", JSON.stringify(draftOf("1")));
    await signIn(ANN); await settled();
    expect(screen.getByText("A draft made while nobody was signed in is also on this computer. Sign out to open it.")).toBeTruthy();
  });
});

describe("the first visit after the release", () => {
  /** Exactly what today's page leaves behind for somebody who was signed in. */
  const before = { tab: { "draft.customCsvList.v3": JSON.stringify([rows("My rows")]), "draftDashboard.yahooLiveDraft.v3": JSON.stringify({ v: 3, mode: "manual", sessionId: null, externalLeagueId: null }) } as Record<string, string>,
    device: { "draftDashboard.session.v1": JSON.stringify({ ...draftOf("1"), version: 1 }), "projections.favorites": '["1"]', "draftDashboard.needAlpha.v1": "0.8", "draft.sourceControls.v4": JSON.stringify({ version: 4, skater: {}, goalie: {} }) } as Record<string, string> };
  const leaveBefore = (tab: Record<string, string> = {}) => { for (const [key, value] of Object.entries({ ...before.tab, ...tab })) sessionStorage.setItem(key, value); for (const [key, value] of Object.entries(before.device)) localStorage.setItem(key, value); };
  const draft = { ...draftOf("1", "My rows"), tabCsvSidecar: undefined, needAlpha: 0.8, favorites: ["1"], notes: [{ id: "1", text: "My note" }], draftHistory: [{ players: [], pickNumber: 1 }] };
  it("asks once, and yes brings back everything they had", async () => {
    leaveBefore({ "draft.snapshot.v2": JSON.stringify(draft) });
    await signIn(ANN); fireEvent.click(await screen.findByRole("button", { name: "Yes, it's mine" }));
    await waitFor(() => expect(picks()).toBe("1"));
    expect(window.confirm).not.toHaveBeenCalled(); // No second question whose Cancel deletes the draft.
    const mine = JSON.parse(sessionStorage.getItem(`draft.snapshot.v2:user:${ANN.id}`)!);
    expect(mine).toMatchObject({ needAlpha: 0.8, favorites: ["1"], notes: [{ id: "1", text: "My note" }], draftHistory: [{ players: [], pickNumber: 1 }] });
    expect(external.csv).toHaveLength(1);
    cleanup(); view = null; await signIn(ANN); await waitFor(() => expect(picks()).toBe("1"));
    expect(question()).toBeNull();
  });
  it.each([["Yahoo", "draftDashboard.yahooLiveDraft.v3", JSON.stringify({ v: 3, mode: "yahoo", sessionId: "live-1", externalLeagueId: "7" })], ["ESPN", "fhfh:espn:draft-dashboard:live-session:v1", JSON.stringify({ version: 1, sessionId: "live-1" })], ["Fantrax", "fhfh:fantrax:draft-dashboard:live-session:v1", "live-1"]])("keeps following a live %s draft, at once and with no draft of their own saved", async (_, key, value) => {
    sessionStorage.setItem(key, value);
    await signIn(ANN);
    expect((await screen.findByRole("heading", { name: "Is this your draft?" })).parentElement!.textContent).toMatch(/live draft was being followed/);
    fireEvent.click(screen.getByRole("button", { name: "Yes, it's mine" }));
    // The dashboard is up in the same moment: nothing is waited for.
    expect(picks()).not.toBe("no dashboard");
    expect([sessionStorage.getItem(`${key}:user:${ANN.id}`), sessionStorage.getItem(key)]).toEqual([value, null]);
  });
});

describe("two tabs that both ask", () => {
  it("keeps the newer draft when yes was already said, and drafted on, in the other tab", async () => {
    sessionStorage.setItem("draft.snapshot.v2", JSON.stringify(draftOf("1")));
    await signIn(ANN); await screen.findByRole("heading", { name: "Is this your draft?" });
    // The other tab took over its own copy, drafted on and closed: what is left of it is the copy every tab shares.
    const newer = JSON.stringify({ ...draftOf("9"), version: 1 });
    localStorage.setItem(`draftDashboard.session.v1:user:${ANN.id}`, newer);
    fireEvent.click(screen.getByRole("button", { name: "Yes, it's mine" }));
    await waitFor(() => expect(picks()).toBe("9"));
    expect(JSON.parse(localStorage.getItem(`draftDashboard.session.v1:user:${ANN.id}`)!).draftedPlayers[0].playerId).toBe("9");
    expect(sessionStorage.getItem("draft.snapshot.v2")).toContain('"1"');
    expect(screen.getByText(/also on this computer\. Sign out to open it\./)).toBeTruthy();
  });
});

describe("putting a draft back after a wrong yes", () => {
  const live = JSON.stringify({ version: 1, sessionId: "live-1" }), LIVE = "fhfh:espn:draft-dashboard:live-session:v1", of = (key: string) => `${key}:user:${ANN.id}`;
  const guest = { ...draftOf("1", "Guest rows"), favorites: ["5"], notes: [{ id: "1", text: "Guest note" }] };
  /** A stranger's draft on this computer, and what Ann already had of her own. */
  const seed = () => {
    sessionStorage.setItem("draft.snapshot.v2", JSON.stringify(guest)); localStorage.setItem("draftDashboard.session.v1", JSON.stringify({ ...guest, version: 1 }));
    localStorage.setItem("projections.favorites", '["5"]'); localStorage.setItem("draftDashboard.needAlpha.v1", "0.8");
    localStorage.setItem(of("projections.favorites"), '["77"]'); localStorage.setItem(of("draftDashboard.needAlpha.v1"), "0.3");
  };
  const offer = () => screen.queryByText(/This draft moved to your account/);
  const yes = async () => { await signIn(ANN); fireEvent.click(await screen.findByRole("button", { name: "Yes, it's mine" })); await settled(); };
  const back = async () => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Put it back" })); }); await settled(); };
  const signedOutNames = () => [sessionStorage, localStorage].flatMap(store => Object.keys(store).filter(key => !key.includes(":user:") && !["draft.movedOnYes.v1", "draftDashboard.mobileTab.v1"].includes(key)).map(key => `${key}=${store.getItem(key)}`)).sort();
  const saved = (key: string, store = sessionStorage) => JSON.parse(store.getItem(key)!);

  it("gives back all of it, and gives the person exactly their own favorites and choices again", async () => {
    seed(); await yes(); expect(offer()).toBeTruthy(); await waitFor(() => expect(picks()).toBe("1"));
    await waitFor(() => expect(saved(of("draft.snapshot.v2")).favorites.sort()).toEqual(["5", "77"]));
    await back();
    expect(picks()).toBe("none"); expect(question()).toBeNull(); expect(offer()).toBeNull();
    expect(screen.getByText("The draft was put back. Sign out to open it.")).toBeTruthy();
    for (const [key, store] of [["draft.snapshot.v2", sessionStorage], ["draftDashboard.session.v1", localStorage]] as const) expect(saved(key, store)).toMatchObject({ draftedPlayers: [{ playerId: "1" }], favorites: ["5"] });
    expect(saved("draft.snapshot.v2").notes).toEqual(guest.notes);
    expect([localStorage.getItem("projections.favorites"), localStorage.getItem(of("projections.favorites")), localStorage.getItem("draftDashboard.needAlpha.v1"), localStorage.getItem(of("draftDashboard.needAlpha.v1"))]).toEqual(['["5"]', '["77"]', "0.8", "0.3"]);
    expect(sessionStorage.getItem("draft.snapshot.v2")).toContain("Guest rows"); expect(JSON.stringify([sessionStorage.getItem(of("draft.snapshot.v2")), sessionStorage.getItem(of("draft.customCsvList.v3"))])).not.toContain("Guest");
    // Not asked again in this tab, and the real owner finds the draft.
    cleanup(); view = null; await signIn(ANN); await settled(); expect([question(), offer()]).toEqual([null, null]);
    await signIn(null); await waitFor(() => expect(picks()).toBe("1"));
  });
  it("leaves none of the person's favorites behind when the draft had none", async () => {
    seed(); localStorage.removeItem("projections.favorites"); sessionStorage.setItem("draft.snapshot.v2", JSON.stringify({ ...guest, favorites: [] })); localStorage.removeItem("draftDashboard.session.v1");
    await yes(); await back();
    expect(signedOutNames().join()).not.toContain('"77"'); expect(saved("draft.snapshot.v2").favorites).toEqual([]);
    expect([localStorage.getItem("projections.favorites"), localStorage.getItem(of("projections.favorites"))]).toEqual([null, '["77"]']);
  });
  it("takes picks made since along, and says so beforehand", async () => {
    seed(); await yes(); await waitFor(() => expect(picks()).toBe("1"));
    expect(offer()!.textContent).toMatch(/Anything added since goes back with it, except new favorites, which aren't kept\./);
    fireEvent.click(screen.getByRole("button", { name: "Draft recovery player" })); await waitFor(() => expect(picks()).toBe("1,2"));
    await back();
    expect(saved("draft.snapshot.v2").draftedPlayers.map((p: any) => p.playerId)).toEqual(["1", "2"]);
  });
  it("offers it through a reload, until it is closed", async () => {
    seed(); await yes(); cleanup(); view = null; await signIn(ANN); await settled(); expect(offer()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" })); expect(offer()).toBeNull(); expect(picks()).toBe("1");
    cleanup(); view = null; await signIn(ANN); await settled(); expect(offer()).toBeNull();
  });
  it.each([["sign-out", null], ["another person", BOB]] as const)("ends the offer at %s", async (_, next) => {
    seed(); await yes(); expect(offer()).toBeTruthy(); await signIn(next); await signIn(ANN); await settled();
    expect(offer()).toBeNull(); expect(picks()).toBe("1");
  });
  it("never replaces a new signed-out draft", async () => {
    seed(); await yes(); const newer = JSON.stringify({ ...draftOf("9"), version: 1 }); localStorage.setItem("draftDashboard.session.v1", newer);
    await back();
    expect(screen.getByRole("alert").textContent).toMatch(/can't be put back/); expect(picks()).toBe("1"); expect(localStorage.getItem("draftDashboard.session.v1")).toBe(newer);
  });
  it("changes nothing when the browser refuses a write", async () => {
    seed(); localStorage.setItem(of("projections.prorate82"), "true"); await yes(); await waitFor(() => expect(picks()).toBe("1"));
    const real = Storage.prototype.setItem, plain = signedOutNames(), draft = saved(of("draft.snapshot.v2"));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) { if (key === "projections.favorites") throw new DOMException("full", "QuotaExceededError"); real.call(this, key, value); });
    await back();
    expect(screen.getByRole("alert").textContent).toMatch(/enough room/); expect(picks()).toBe("1"); expect(offer()).toBeTruthy();
    expect(signedOutNames()).toEqual(plain); expect({ ...saved(of("draft.snapshot.v2")), ts: 0 }).toEqual({ ...draft, ts: 0 });
    expect(localStorage.getItem(of("projections.favorites"))).toBe('["5","77"]');
    expect(localStorage.getItem(of("projections.prorate82"))).toBeNull(); // Hers from before the yes: it returns with the draft's going, or not at all.
  });
  it("gives back the live draft too, and stops following it for this person", async () => {
    seed(); sessionStorage.setItem(LIVE, live); await yes(); await back();
    expect([sessionStorage.getItem(LIVE), sessionStorage.getItem(of(LIVE))]).toEqual([live, null]);
  });
  it.each([[true, "The draft was put back. Sign out to open it."], [false, "The draft was put back. Sign out to open it. The mock draft couldn't move, so it's still in your account."]])("gives back the mock draft it moved, or says it stays: %s", async (moves, line) => {
    const calls: unknown[] = []; external.mockMoves = async (from, to) => { calls.push([from, to]); return from === null || moves; };
    seed(); await yes(); await back();
    expect(calls).toEqual([[null, ANN.id], [ANN.id, null]]); expect(screen.getByText(line)).toBeTruthy();
  });
  it("stops waiting for a mock draft that doesn't answer", async () => {
    external.mockMoves = from => from === null ? Promise.resolve(true) : new Promise(() => undefined);
    seed(); await yes(); fireEvent.click(screen.getByRole("button", { name: "Put it back" }));
    await waitFor(() => expect(picks()).toBe("none"), { timeout: 2500 });
    expect(screen.getByText("The draft was put back. Sign out to open it. The mock draft didn't answer in time, so it may still be in your account.")).toBeTruthy();
  });
  it("ignores rows that finish importing after the draft was put back", async () => {
    seed(); await yes(); await waitFor(() => expect(picks()).toBe("1"));
    const file = { headers: [{ original: "Name", standardized: "full_name", selected: true }], rows: [{ full_name: "Recovery Player", player_id: 2, goals: 12 }], sourceId: "late_file", label: "Late private rows", resolution: { totalRows: 1, idMatched: 1, nameMatched: 0, fuzzyMatched: 0, manualOverrides: 0, unresolved: 0, invalidIds: 0, coverage: 100, lastUpdated: 1, unresolvedNames: [] } };
    const late = external.importRows!; await back(); const before = everything();
    await act(async () => { late(file); });
    expect(everything()).toBe(before); expect(before).not.toContain("Late private rows"); expect(picks()).toBe("none");
    // The dashboard that is open now still takes a file.
    await act(async () => { external.importRows!(file); }); expect(everything()).toContain("Late private rows");
  });
  it("leaves the person's own mock draft alone when yes didn't move one", async () => {
    const calls: unknown[] = []; external.mockMoves = async (from, to) => { calls.push([from, to]); return false; };
    seed(); await yes(); await back(); expect(calls).toEqual([[null, ANN.id]]);
  });
});

describe("undoing the release", () => {
  it("gives a signed-in person's draft back to the old names, unless something is there already", async () => {
    await signIn(ANN); await importDraft("1", "Ann private rows"); await signIn(null); await settled(); cleanup(); view = null;
    perPerson.on = false;
    await signIn(ANN); await waitFor(() => expect(picks()).toBe("1"));
    expect(external.csv).toHaveLength(1);
    expect(JSON.parse(sessionStorage.getItem("draft.snapshot.v2")!).draftedPlayers).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem("draftDashboard.session.v1")!).draftedPlayers).toHaveLength(1);
    cleanup(); view = null;
    sessionStorage.setItem(`draft.snapshot.v2:user:${BOB.id}`, JSON.stringify(draftOf("9")));
    await signIn(BOB); await waitFor(() => expect(picks()).toBe("1"));
    expect(sessionStorage.getItem(`draft.snapshot.v2:user:${BOB.id}`)).toContain('"9"');
  });
});

describe("storage that is nearly full or refused", () => {
  const refuse = (when: (key: string) => boolean) => { const real = Storage.prototype.setItem; return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) { if (when(key)) throw new DOMException("full", "QuotaExceededError"); return real.call(this, key, value); }); };
  it("leaves the draft where it was when it can't be moved, and says so", async () => {
    await signIn(null); await importDraft("1", "Signed-out rows");
    await signIn(ANN); await screen.findByRole("heading", { name: "Is this your draft?" });
    const before = everything(), full = refuse(key => key.includes(ANN.id));
    fireEvent.click(screen.getByRole("button", { name: "Yes, it's mine" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/isn't enough room.*nothing was lost/i);
    expect(everything()).toBe(before);
    full.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "Yes, it's mine" }));
    await waitFor(() => expect(picks()).toBe("1"));
  });
  it("needs no writing to hide a draft, and keeps one that couldn't be saved until the person returns", async () => {
    await signIn(ANN); await importDraft("9", "Ann private rows");
    const full = refuse(() => true);
    fireEvent.click(within(dialog()).queryByRole("button", { name: "Done" }) ?? document.body);
    fireEvent.click(await screen.findByRole("button", { name: "Draft recovery player" }));
    await waitFor(() => expect(picks()).toContain("2"));
    const onScreen = picks();
    await signIn(null); await settled(); expect(picks()).toBe("none");
    await signIn(ANN); await waitFor(() => expect(picks()).toBe(onScreen));
    full.mockRestore();
  });
});

describe("after a reload", () => {
  it("still finds each person's draft, and the resume question is only about their own", async () => {
    await signIn(ANN); await importDraft("1", "Ann private rows"); cleanup(); view = null; vi.mocked(window.confirm).mockClear();
    await signIn(BOB); await settled(); expect([picks(), question()]).toEqual(["none", null]); expect(window.confirm).not.toHaveBeenCalled();
    cleanup(); view = null;
    await signIn(ANN); await waitFor(() => expect(picks()).toBe("1")); expect(window.confirm).toHaveBeenCalledTimes(1);
  });
  it("keeps the favorites a person had when they take over a signed-out draft", async () => {
    localStorage.setItem(`projections.favorites:user:${ANN.id}`, '["77"]'); localStorage.setItem("projections.favorites", '["5"]');
    sessionStorage.setItem("draft.snapshot.v2", JSON.stringify({ ...draftOf("1"), favorites: ["5"] }));
    await signIn(ANN); fireEvent.click(await screen.findByRole("button", { name: "Yes, it's mine" })); await waitFor(() => expect(picks()).toBe("1"));
    expect(JSON.parse(localStorage.getItem(`projections.favorites:user:${ANN.id}`)!).sort()).toEqual(["5", "77"]);
  });
  it.each(["{cut off", '{"v":9}'])("doesn't throw away a signed-out record it can't read: %s", async raw => {
    sessionStorage.setItem("draft.snapshot.v2", raw);
    await signIn(ANN);
    if (raw.startsWith("{cut")) { fireEvent.click(await screen.findByRole("button", { name: "No, open my own" })); }
    await settled(); expect(sessionStorage.getItem("draft.snapshot.v2")).toBe(raw);
  });
});

describe("live drafts", () => {
  it("remembers whose live draft was being followed", async () => {
    const live = JSON.stringify({ mode: "yahoo", sessionId: "session-of-ann", externalLeagueId: "1" });
    await signIn(ANN); await settled();
    const key = [...Array(sessionStorage.length).keys()].map(i => sessionStorage.key(i)!).find(name => name.startsWith("draftDashboard.yahooLiveDraft"))!;
    expect(key).toContain(ANN.id);
    sessionStorage.setItem(key, live);
    await signIn(BOB); await settled();
    expect(sessionStorage.getItem(key)).toBe(live);
    expect([...Array(sessionStorage.length).keys()].map(i => sessionStorage.key(i)!).filter(name => name.includes(BOB.id)).map(name => sessionStorage.getItem(name)).join()).not.toContain("session-of-ann");
  });
});
