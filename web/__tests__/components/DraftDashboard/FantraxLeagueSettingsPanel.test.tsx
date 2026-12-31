import { savedLocalTime } from "../../helpers/fantraxSettingsLocalTime";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const useFantraxConnections = vi.hoisted(() => vi.fn());

vi.mock("hooks/useFantraxConnections", () => ({ useFantraxConnections }));

import FantraxLeagueSettingsPanel from "../../../components/DraftDashboard/FantraxLeagueSettingsPanel";
import type { FantraxConnectionLeague } from "lib/integrations/fantrax/contracts";

const settings = {
  version: 1 as const,
  mappingVersion: "fantrax-nhl-v1" as const,
  externalLeagueKey: "league-key-1",
  leagueName: "Keeper League",
  seasonKey: "2026",
  leagueType: "points" as const,
  teamCount: 14,
  teams: [],
  skaterScoringCategories: { GOALS: 3 },
  goalieScoringCategories: { WINS_GOALIE: 4 },
  categoryWeights: {},
  rosterConfig: { C: 2, G: 2 },
  draftOrderType: "snake" as const,
  sourceHash: "hash-1",
  fetchedAt: "2026-08-14T12:00:00.000Z",
  diagnostics: {
    status: "supported" as const,
    warnings: [] as string[],
    unsupported: [],
  },
};

const league = {
  id: "league-row-1",
  connectedAccountId: "account-1",
  externalLeagueKey: "league-key-1",
  name: "Keeper League",
  seasonKey: "2026",
  importedAt: "2026-08-14T12:00:00.000Z",
  settings,
  teams: [
    {
      id: "team-row-1",
      externalTeamKey: "team-key-1",
      name: "Puck Luck",
      division: null,
      isOwned: true,
    },
  ],
  isDefault: true,
  settingsChanged: false,
};

function hookData(nextLeague: FantraxConnectionLeague = league) {
  return {
    data: {
      apiEnabled: true,
      accounts: [
        {
          id: "account-1",
          label: "Primary Fantrax",
          status: "connected",
          lastSyncedAt: "2026-08-14T12:00:00.000Z",
          integrationModes: ["api"],
          leagues: [nextLeague],
        },
      ],
      defaultExternalLeagueId: "league-row-1",
      defaultExternalTeamId: "team-row-1",
    },
    isLoading: false,
    error: null,
    reload: vi.fn(),
  };
}

describe("Draft Dashboard Fantrax settings picker", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("defaults to the account league/team and applies only a session selection", async () => {
    useFantraxConnections.mockReturnValue(hookData());
    const onApply = vi.fn();
    render(
      <FantraxLeagueSettingsPanel
        enabled
        canSync
        disabled={false}
        onApply={onApply}
      />,
    );

    await waitFor(() => {
      expect((screen.getByLabelText("Linked account") as HTMLSelectElement).value)
        .toBe("account-1");
    });
    expect((screen.getByLabelText("League") as HTMLSelectElement).value).toBe(
      "league-row-1",
    );
    expect((screen.getByLabelText("Owned team") as HTMLSelectElement).value).toBe(
      "team-row-1",
    );
    expect(screen.getByText(/points · 2 scoring mappings · 14 teams/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Apply to this draft" }));
    expect(onApply).toHaveBeenCalledWith(league, "team-row-1", {
      connectedAccountId: "account-1",
      externalLeagueId: "league-row-1",
      externalTeamId: "team-row-1",
      settingsHash: "hash-1",
    });
  });

  it("shows the selected league's saved age and lets stale settings be applied", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-31T12:00:00Z"), toFake: ["Date"] });
    const old = { ...league, importedAt: "2026-12-30T07:00:00-05:00" };
    const fixture = hookData(old);
    fixture.data.accounts[0]!.lastSyncedAt = "2026-12-31T11:59:00Z";
    useFantraxConnections.mockReturnValue(fixture);
    const onApply = vi.fn();
    const { rerender } = render(<FantraxLeagueSettingsPanel enabled canSync disabled={false} onApply={onApply} />);
    expect(await screen.findByText(`Settings saved ${savedLocalTime("2026-12-30T12:00:00Z")} · 1 day old · Out of date`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply to this draft" }));
    expect(onApply).toHaveBeenCalledWith(old, "team-row-1", expect.any(Object));
    useFantraxConnections.mockReturnValue(hookData({ ...league, importedAt: null }));
    rerender(<FantraxLeagueSettingsPanel enabled canSync disabled={false} onApply={onApply} />);
    expect(await screen.findByText("Settings saved: time unknown")).toBeTruthy();
  });

  it("does not apply linked settings without provider sync permission", async () => {
    useFantraxConnections.mockReturnValue(hookData());
    const onApply = vi.fn();
    render(<FantraxLeagueSettingsPanel enabled canSync={false} disabled={false} onApply={onApply} />);
    await screen.findByText(/points · 2 scoring mappings/);
    const apply = screen.getByRole("button", { name: "Apply to this draft" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(apply);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("shows Fantrax player-data warnings and unmatched names inside Integrations", async () => {
    useFantraxConnections.mockReturnValue(hookData());
    render(<FantraxLeagueSettingsPanel enabled disabled={false} onApply={vi.fn()} playerData={{
      error: null, isLoading: false, eligibilityLoaded: false,
      unmatchedPlayers: [
        { playerId: 8475763, fullName: "Kevin Hayes" },
        { playerId: 8475906, fullName: "John Klingberg" },
        { playerId: 8478971, fullName: "Connor Ingram" },
      ],
    }} />);
    expect(await screen.findByText("Fantrax player data for this draft")).toBeTruthy();
    expect(screen.getByText(/Fantrax league eligibility is unavailable/)).toBeTruthy();
    expect(screen.getByText(/3 players still lack a safe Fantrax match/)).toBeTruthy();
    expect((screen.getByText("Unmatched players").closest("details") as HTMLDetailsElement).open).toBe(true);
    expect(screen.getByText("Kevin Hayes")).toBeTruthy();
    expect(screen.getByText("John Klingberg")).toBeTruthy();
    expect(screen.getByText("Connor Ingram")).toBeTruthy();
  });

  it("requires partial-warning confirmation and disables application in Yahoo mode", async () => {
    const partialLeague = {
      ...league,
      settings: {
        ...settings,
        diagnostics: {
          status: "partial" as const,
          warnings: ["Draft format omitted."],
          unsupported: [
            {
              kind: "roster" as const,
              code: "IR",
              label: "Injured reserve",
              reason: "No exact mapping.",
            },
          ],
        },
      },
    };
    useFantraxConnections.mockReturnValue(hookData(partialLeague));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onApply = vi.fn();
    const { rerender } = render(
      <FantraxLeagueSettingsPanel
        enabled
        canSync
        disabled={false}
        onApply={onApply}
      />,
    );
    await screen.findByText("Injured reserve (IR): No exact mapping.");
    fireEvent.click(screen.getByRole("button", { name: "Apply to this draft" }));
    expect(onApply).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Draft format omitted"));

    rerender(
      <FantraxLeagueSettingsPanel enabled disabled onApply={onApply} />,
    );
    expect(screen.getByText(/cannot be applied while live sync or manual draft work is active/)).toBeTruthy();
    expect(
      (screen.getByRole("button", {
        name: "Apply to this draft",
      }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("keeps settings apply available when live sync is rolled off", async () => {
    useFantraxConnections.mockReturnValue(hookData());
    const onApply = vi.fn();
    render(<FantraxLeagueSettingsPanel enabled canSync disabled={false} onApply={onApply} liveSync={{
      enabled: false, eligible: false, state: null, error: null, isLoading: false,
      isPolling: false, blocked: false, onStart: vi.fn(), onStop: vi.fn(), onPoll: vi.fn(),
    }} />);
    await screen.findByText(/points · 2 scoring mappings/);
    fireEvent.click(screen.getByRole("button", { name: "Apply to this draft" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Start live sync" })).toBeNull();
  });

  it("explains a Yahoo conflict without hiding the linked Fantrax league", async () => {
    useFantraxConnections.mockReturnValue(hookData());
    const onStart = vi.fn();
    render(<FantraxLeagueSettingsPanel enabled disabled lockReason="yahoo" onApply={vi.fn()} liveSync={{
      enabled: true, eligible: true, state: null, error: null, isLoading: false,
      isPolling: false, blocked: true, onStart, onStop: vi.fn(), onPoll: vi.fn(),
    }} />);
    expect(await screen.findByText(/Fantrax is connected. This dashboard is using Yahoo live sync/)).toBeTruthy();
    expect(screen.getByText(/export a bookmark in Draft Settings/i)).toBeTruthy();
    expect((screen.getByLabelText("League") as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Apply to this draft" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Start live sync" }) as HTMLButtonElement).disabled).toBe(true);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("offers stop and manual continuation from the last snapshot", async () => {
    useFantraxConnections.mockReturnValue(hookData());
    const onStop = vi.fn();
    render(<FantraxLeagueSettingsPanel enabled disabled onApply={vi.fn()} liveSync={{
      enabled: true, eligible: true,
      state: {
        session: { id: "session", status: "active", providerStatus: "inProgress", externalLeagueId: "league-row-1", externalTeamId: "team-row-1", lastPolledAt: null, nextPollAt: "", lastErrorCode: null },
        draftOrder: ["team-key-1"], slots: [], picks: [], warning: null, pollIntervalMs: 30000,
      },
      error: null, isLoading: false, isPolling: false, blocked: true,
      onStart: vi.fn(), onStop, onPoll: vi.fn(),
    }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Stop & continue manually" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});
