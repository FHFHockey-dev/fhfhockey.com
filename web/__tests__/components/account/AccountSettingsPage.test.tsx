import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const accountState = vi.hoisted(() => ({
  routerQuery: {},
  replace: vi.fn(),
  authUser: {
    id: "user-1",
    email: "tim@example.com",
    displayName: "Tim Tester",
    avatarUrl: null,
    isEmailVerified: true,
  } as any,
  profileMaybeSingle: vi.fn(),
  profileUpsert: vi.fn(),
  refreshProfileAvatar: vi.fn(),
  settingsMaybeSingle: vi.fn(),
  settingsUpsert: vi.fn(),
  connectedAccountMaybeSingle: vi.fn(),
  connectedAccountsCountEq: vi.fn(),
  externalLeaguesOrder: vi.fn(),
  externalLeaguesCountEq: vi.fn(),
  externalTeamsOrder: vi.fn(),
  providerPreferencesMaybeSingle: vi.fn(),
  providerPreferencesUpsert: vi.fn(),
  providerSyncRunMaybeSingle: vi.fn(),
  savedTeamsRows: [] as Array<any>,
  savedTeamsCountEq: vi.fn(),
  savedTeamsInsert: vi.fn(),
  savedTeamsUpdate: vi.fn(),
  importedUpdateResponse: undefined as Array<{id: string; user_id: string}> | null | undefined,
  importedUpdateSelect: vi.fn(),
  savedTeamsReads: vi.fn(),
  savedTeamsDelete: vi.fn(),
  authGetSession: vi.fn(),
  draftProEligible: true,
}));

vi.mock("next/router", () => ({
  useRouter: () => ({
    query: accountState.routerQuery,
    replace: accountState.replace,
  }),
}));

vi.mock("contexts/AuthProviderContext", () => ({
  useAuth: () => ({
    user: accountState.authUser,
    refreshProfileAvatar: accountState.refreshProfileAvatar,
  }),
}));

vi.mock("hooks/useProviderSyncAccess", () => ({
  useProviderSyncAccess: () => ({ status: "ready", access: { eligible: accountState.draftProEligible }, refresh: vi.fn() }),
}));

vi.mock("lib/supabase/client", () => ({
  default: {
    auth: {
      getSession: accountState.authGetSession,
    },
    from: (table: string) => {
      if (table === "user_profiles") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: accountState.profileMaybeSingle,
            }),
          }),
          upsert: accountState.profileUpsert,
        };
      }

      if (table === "user_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: accountState.settingsMaybeSingle,
            }),
          }),
          upsert: accountState.settingsUpsert,
        };
      }

      if (table === "connected_accounts") {
        return {
          select: (_columns?: string, options?: { count?: string }) =>
            options?.count
              ? { eq: accountState.connectedAccountsCountEq }
              : {
                  eq: (_field: string, _value: string) => ({
                    eq: (_nextField: string, _nextValue: string) => ({
                      maybeSingle: accountState.connectedAccountMaybeSingle,
                    }),
                  }),
                },
        };
      }

      if (table === "external_leagues") {
        return {
          select: (_columns?: string, options?: { count?: string }) =>
            options?.count
              ? { eq: accountState.externalLeaguesCountEq }
              : {
                  eq: (_field: string, _value: string) => ({
                    eq: (_nextField: string, _nextValue: string) => ({
                      order: accountState.externalLeaguesOrder,
                    }),
                  }),
                },
        };
      }

      if (table === "external_teams") {
        return {
          select: () => ({
            eq: (_field: string, _value: string) => ({
              eq: (_nextField: string, _nextValue: string) => ({
                order: accountState.externalTeamsOrder,
              }),
            }),
          }),
        };
      }

      if (table === "user_provider_preferences") {
        return {
          select: () => ({
            eq: (_field: string, _value: string) => ({
              eq: (_nextField: string, _nextValue: string) => ({
                maybeSingle: accountState.providerPreferencesMaybeSingle,
              }),
            }),
          }),
          upsert: accountState.providerPreferencesUpsert,
        };
      }

      if (table === "provider_sync_runs") {
        return {
          select: () => ({
            eq: (_field: string, _value: string) => ({
              eq: (_nextField: string, _nextValue: string) => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: accountState.providerSyncRunMaybeSingle,
                  }),
                }),
              }),
            }),
          }),
        };
      }

      if (table === "user_saved_teams") {
        return {
          select: (_columns?: string, options?: { count?: string }) =>
            options?.count
              ? { eq: accountState.savedTeamsCountEq }
              : {
                  eq: () => ({
                    order: () => {
                      accountState.savedTeamsReads();
                      return Promise.resolve({
                        data: [...accountState.savedTeamsRows].sort((a, b) =>
                          a.created_at < b.created_at ? 1 : -1,
                        ),
                        error: null,
                      }); },
                  }),
                },
          insert: (payload: any) => {
            accountState.savedTeamsInsert(payload);
            const row = {
              id:
                payload.id || `team-${accountState.savedTeamsRows.length + 1}`,
              created_at: payload.created_at || "2026-03-27T12:00:00.000Z",
              updated_at: payload.updated_at || "2026-03-27T12:00:00.000Z",
              ...payload,
            };
            accountState.savedTeamsRows = [row, ...accountState.savedTeamsRows];
            return Promise.resolve({ error: null });
          },
          update: (payload: any) => {
            const filters: Record<string, string> = {};
            const run = () => {
              accountState.savedTeamsUpdate(payload, "id", filters.id);
              if (payload.provider === "yahoo" && accountState.importedUpdateResponse !== undefined) {
                return { data: accountState.importedUpdateResponse, error: null };
              }
              const changed = accountState.savedTeamsRows.filter((row) =>
                Object.entries(filters).every(([field, value]) => row[field] === value),
              );
              for (const row of changed) {
                Object.assign(row, payload, { updated_at: "2026-03-27T13:00:00.000Z" });
              }
              return { data: changed, error: null };
            };
            const query = {
              eq(field: string, value: string) {
                filters[field] = value;
                return query;
              },
              select(columns: string) {
                if (payload.provider === "yahoo") accountState.importedUpdateSelect(columns, {...filters});
                return run();
              },
              then: (resolve: (value: ReturnType<typeof run>) => void) => resolve(run()),
            };
            return query;
          },
          delete: () => ({
            eq: (field: string, value: string) => {
              accountState.savedTeamsDelete(field, value);
              accountState.savedTeamsRows = accountState.savedTeamsRows.filter(
                (row) => row[field] !== value,
              );
              return Promise.resolve({ error: null });
            },
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  },
}));

import AccountSettingsPage from "components/account/AccountSettingsPage";

describe("AccountSettingsPage profile section", () => {
  beforeEach(() => {
    accountState.routerQuery = {};
    accountState.draftProEligible = true;
    accountState.authUser = {
      id: "user-1",
      email: "tim@example.com",
      displayName: "Tim Tester",
      avatarUrl: null,
      isEmailVerified: true,
    };
    accountState.replace.mockReset();
    accountState.profileMaybeSingle.mockReset();
    accountState.profileUpsert.mockReset();
    accountState.refreshProfileAvatar.mockReset().mockResolvedValue(undefined);
    accountState.settingsMaybeSingle.mockReset();
    accountState.settingsUpsert.mockReset();
    accountState.connectedAccountMaybeSingle.mockReset();
    accountState.connectedAccountsCountEq.mockReset();
    accountState.externalLeaguesOrder.mockReset();
    accountState.externalLeaguesCountEq.mockReset();
    accountState.externalTeamsOrder.mockReset();
    accountState.providerPreferencesMaybeSingle.mockReset();
    accountState.providerPreferencesUpsert.mockReset();
    accountState.providerSyncRunMaybeSingle.mockReset();
    accountState.savedTeamsRows = [];
    accountState.savedTeamsCountEq.mockReset();
    accountState.savedTeamsInsert.mockReset();
    accountState.savedTeamsUpdate.mockReset();
    accountState.importedUpdateResponse = undefined;
    accountState.importedUpdateSelect.mockReset();
    accountState.savedTeamsReads.mockReset();
    accountState.savedTeamsDelete.mockReset();
    accountState.authGetSession.mockReset();
    accountState.settingsMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });
    accountState.connectedAccountMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });
    accountState.connectedAccountsCountEq.mockResolvedValue({
      count: 1,
      error: null,
    });
    accountState.externalLeaguesOrder.mockResolvedValue({
      data: [],
      error: null,
    });
    accountState.externalLeaguesCountEq.mockResolvedValue({
      count: 2,
      error: null,
    });
    accountState.externalTeamsOrder.mockResolvedValue({
      data: [],
      error: null,
    });
    accountState.providerPreferencesMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });
    accountState.providerPreferencesUpsert.mockResolvedValue({
      error: null,
    });
    accountState.providerSyncRunMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });
    accountState.savedTeamsCountEq.mockResolvedValue({
      count: 3,
      error: null,
    });
    accountState.authGetSession.mockResolvedValue({
      data: {
        session: {
          access_token: "session-token",
          user: { id: "user-1" },
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          configured: false,
          account: null,
          entitlement: null,
          latestRun: null,
        }),
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function pastSeasonFixture() {
    accountState.profileMaybeSingle.mockResolvedValue({data:{display_name:"Fixture Manager",avatar_url:null,timezone:"America/New_York"},error:null});
    accountState.connectedAccountMaybeSingle.mockResolvedValue({data:{id:"account",user_id:"user-1",provider:"yahoo",status:"connected",account_label:"Fixture Yahoo",last_synced_at:"2026-12-26"},error:null});
    const league=(id:string,name:string,season:string|null)=>({id,provider:"yahoo",connected_account_id:"account",external_league_key:id,league_name:name,season_key:season,league_metadata:{},scoring_settings:{},roster_settings:{}});
    accountState.externalLeaguesOrder.mockResolvedValue({data:[league("old","Old Yahoo League","2020"),league("default","Default Yahoo League","2020"),league("unknown","Unknown Yahoo League",null)],error:null});
    const team=(id:string,leagueId:string,name:string)=>({id,provider:"yahoo",external_league_id:leagueId,external_team_key:id,team_name:name,team_metadata:{is_owned:true},roster_snapshot:{players:[]}});
    accountState.externalTeamsOrder.mockResolvedValue({data:[team("oldt","old","Old Yahoo Team"),team("defaultt","default","Default Yahoo Team"),team("unknownt","unknown","Unknown Yahoo Team")],error:null});
    accountState.providerPreferencesMaybeSingle.mockResolvedValue({data:{default_external_league_id:"default",default_external_team_id:"defaultt",active_context:{}},error:null});
    const saved=(id:string,name:string,year:string|null,isDefault=false,provider:string|null="yahoo")=>({id,user_id:"user-1",name,source_type:provider?"external-provider":"manual",provider,external_league_key:null,external_team_key:null,roster_json:{},settings_snapshot:year?{league_metadata:{season:year}}:{},is_default:isDefault,created_at:"2020-01-01",updated_at:"2020-01-01"});
    accountState.savedTeamsRows=[saved("s-old","Old Saved Team","2020"),saved("s-default","Default Saved Team","2020",true),saved("s-unknown","Unknown Saved Team",null),saved("s-manual","Manual Team",null,false,null)];
  }

  it("T44 collapses earlier saved teams but never the default or unknown season", async()=>{
    pastSeasonFixture();accountState.routerQuery={section:"saved-teams"};
    render(<AccountSettingsPage/>);
    const old=await screen.findByText("Old Saved Team",{exact:true});
    const details=old.closest("details")!;
    expect(details).not.toBeNull();expect(details.open).toBe(false);
    expect(screen.getByText("Default Saved Team",{exact:true}).closest("details")).toBeNull();
    expect(screen.getByText("Unknown Saved Team",{exact:true}).closest("details")).toBeNull();
    expect(screen.getByText("Manual Team",{exact:true}).closest("details")).toBeNull();
    const summary=details.querySelector("summary")!;expect(summary.textContent).toMatch(/Past seasons/);fireEvent.click(summary);expect(details.open).toBe(true);
    expect(within(details).getByRole("button",{name:"Edit"})).toBeTruthy();
    expect(accountState.savedTeamsDelete).not.toHaveBeenCalled();
  });

  it("T44 keeps default and unknown Yahoo identities visible and collapses earlier rows",async()=>{
    pastSeasonFixture();accountState.routerQuery={section:"connected-accounts"};
    render(<AccountSettingsPage/>);
    const oldTeam=await screen.findByText("Old Yahoo Team",{exact:true});
    const teamDetails=oldTeam.closest("details")!;expect(teamDetails).not.toBeNull();expect(teamDetails.open).toBe(false);
    const oldLeague=screen.getAllByText("Old Yahoo League",{exact:true}).find(x=>x.closest("details"));
    expect(oldLeague).toBeTruthy();
    expect(screen.getAllByText("Default Yahoo Team",{exact:true}).some(x=>!x.closest("details"))).toBe(true);
    expect(screen.getAllByText("Unknown Yahoo Team",{exact:true}).some(x=>!x.closest("details"))).toBe(true);
    fireEvent.click(teamDetails.querySelector("summary")!);
    expect(within(teamDetails).getByRole("button",{name:"Save Imported Team"})).toBeTruthy();
    expect(accountState.savedTeamsInsert).not.toHaveBeenCalled();
  });

  it("T44R2 protects the Yahoo active team parent even if stored active league differs",async()=>{
    pastSeasonFixture();accountState.routerQuery={section:"connected-accounts"};
    accountState.settingsMaybeSingle.mockResolvedValue({data:{league_type:"points",scoring_categories:{},goalie_scoring_categories:{},category_weights:{},roster_config:{},ui_preferences:{},active_context:{source_type:"external-provider",provider:"yahoo",external_league_id:"default",external_team_id:"oldt"}},error:null});
    render(<AccountSettingsPage/>);
    const leagueHeading=await screen.findByRole("heading",{name:/^Leagues$/});
    const card=leagueHeading.parentElement!.parentElement!;
    const old=within(card).getByText("Old Yahoo League",{exact:true});
    expect(old.closest("details")).toBeNull();
    const oldTeam=screen.getByText("Old Yahoo Team",{exact:true});expect(oldTeam.closest("details")).toBeNull();
  });
  it("retains saved Yahoo data and disconnect access while blocking free sync", async () => {
    accountState.routerQuery = { section: "connected-accounts" };
    accountState.draftProEligible = false;
    accountState.profileMaybeSingle.mockResolvedValue({ data: null, error: null });
    render(<AccountSettingsPage />);
    await waitFor(() => expect(accountState.externalLeaguesOrder).toHaveBeenCalled());
    expect(accountState.externalTeamsOrder).toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Connect Yahoo Fantasy" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByLabelText("Active Yahoo League")).toBeNull();
  });

  it("loads persisted profile fields into the editor", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Commissioner Tim",
        avatar_url: "https://example.com/tim.png",
        timezone: "America/Chicago",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    expect(await screen.findByDisplayValue("Commissioner Tim")).toBeTruthy();
    expect(
      screen.getByDisplayValue("https://example.com/tim.png"),
    ).toBeTruthy();
    expect(screen.getByDisplayValue("America/Chicago")).toBeTruthy();
    expect(
      screen.getByAltText("Commissioner Tim profile avatar"),
    ).toBeTruthy();
  });

  it("renders truthful account status, counts, and a read-only verified email", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/New_York",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    const emailInput = (await screen.findByLabelText(
      "Email Address",
    )) as HTMLInputElement;
    expect(emailInput.value).toBe("tim@example.com");
    expect(emailInput.readOnly).toBe(true);
    expect(screen.getByText("Verified")).toBeTruthy();
    expect(screen.getByText("Signed In")).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: /Connected Leagues 2/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Saved Teams 3/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Connected Accounts 1/ }),
    ).toBeTruthy();
  });

  it("omits the verification badge when the account email is unverified", async () => {
    accountState.authUser = {
      ...accountState.authUser,
      isEmailVerified: false,
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/New_York",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    await screen.findByLabelText("Email Address");
    expect(screen.queryByText("Verified")).toBeNull();
  });

  it("navigates through the account tabs and summary rows", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/New_York",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    fireEvent.click(
      await screen.findByRole("button", { name: /Connected Leagues 2/ }),
    );
    expect(accountState.replace).toHaveBeenCalledWith(
      {
        pathname: "/account",
        query: { section: "connected-accounts" },
      },
      undefined,
      { shallow: true },
    );

    fireEvent.click(screen.getByRole("tab", { name: "Saved Teams" }));
    expect(accountState.replace).toHaveBeenLastCalledWith(
      {
        pathname: "/account",
        query: { section: "saved-teams" },
      },
      undefined,
      { shallow: true },
    );
  });

  it("uses the current account identity when the profile row is missing", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });

    render(<AccountSettingsPage />);

    expect(await screen.findByDisplayValue("Tim Tester")).toBeTruthy();
  });

  it("saves updated profile settings", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/New_York",
      },
      error: null,
    });
    accountState.profileUpsert.mockResolvedValue({ error: null });

    render(<AccountSettingsPage />);

    await screen.findByDisplayValue("Tim Tester");
    fireEvent.change(screen.getByLabelText("Display Name"), {
      target: { value: "Tim The Commissioner" },
    });
    fireEvent.change(screen.getByLabelText("Timezone"), {
      target: { value: "America/Chicago" },
    });
    fireEvent.change(screen.getByLabelText("Avatar URL"), {
      target: { value: "https://fixture.test/updated.png" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));

    await waitFor(() => {
      expect(accountState.profileUpsert).toHaveBeenCalledWith(
        {
          user_id: "user-1",
          display_name: "Tim The Commissioner",
          avatar_url: "https://fixture.test/updated.png",
          timezone: "America/Chicago",
        },
        {
          onConflict: "user_id",
        },
      );
    });

    expect(await screen.findByText("Profile settings saved.")).toBeTruthy();
    expect(accountState.refreshProfileAvatar).toHaveBeenCalledWith("user-1");
  });

  it("does not refresh the shared avatar when profile saving fails", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({ data: null, error: null });
    accountState.profileUpsert.mockResolvedValue({ error: { message: "Profile save failed" } });
    render(<AccountSettingsPage />);
    await screen.findByDisplayValue("Tim Tester");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    expect(await screen.findByText("Profile save failed")).toBeTruthy();
    expect(accountState.refreshProfileAvatar).not.toHaveBeenCalled();
  });

  it("keeps save feedback when the shared avatar refresh reloads the same profile", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({ data: null, error: null });
    accountState.profileUpsert.mockResolvedValue({ error: null });
    const { rerender } = render(<AccountSettingsPage />);
    await screen.findByDisplayValue("Tim Tester");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await screen.findByText("Profile settings saved.");
    accountState.authUser = { ...accountState.authUser, avatarUrl: "https://fixture.test/saved.png" };
    rerender(<AccountSettingsPage />);
    await screen.findByDisplayValue("https://fixture.test/saved.png");
    expect(screen.getByText("Profile settings saved.")).toBeTruthy();
  });

  it("scopes a late successful save refresh to the original account", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({ data: null, error: null });
    let resolve!: (result: { error: null }) => void;
    accountState.profileUpsert.mockReturnValue(new Promise(res => { resolve = res; }));
    const { rerender } = render(<AccountSettingsPage />);
    await screen.findByDisplayValue("Tim Tester");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await waitFor(() => expect(accountState.profileUpsert).toHaveBeenCalledTimes(1));
    accountState.authUser = { ...accountState.authUser, id: "user-2", displayName: "Morgan Example" };
    rerender(<AccountSettingsPage />);
    resolve({ error: null });
    await waitFor(() => expect(accountState.refreshProfileAvatar).toHaveBeenCalledWith("user-1"));
    expect(accountState.refreshProfileAvatar).not.toHaveBeenCalledWith("user-2");
  });

  it("disables the profile save action while a save is in progress", async () => {
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/New_York",
      },
      error: null,
    });
    let resolveUpsert: ((value: { error: null }) => void) | undefined;
    accountState.profileUpsert.mockReturnValue(
      new Promise((resolve) => {
        resolveUpsert = resolve;
      }),
    );

    render(<AccountSettingsPage />);

    await screen.findByDisplayValue("Tim Tester");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));

    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "Saving..." }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });

    resolveUpsert?.({ error: null });
    expect(await screen.findByText("Profile settings saved.")).toBeTruthy();
  });

  it("loads persisted league settings into the league editor", async () => {
    accountState.routerQuery = {
      section: "league-settings",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.settingsMaybeSingle.mockResolvedValue({
      data: {
        league_type: "categories",
        scoring_categories: {
          GOALS: 5,
          ASSISTS: 4,
        },
        category_weights: {
          GOALS: 2,
          HITS: 3,
        },
        roster_config: {
          C: 3,
          bench: 5,
          utility: 2,
        },
        ui_preferences: {
          account_settings_section: "league-settings",
        },
        active_context: {
          source_type: "yahoo",
          provider: "yahoo",
          external_team_id: "team-9",
          external_league_id: "league-2",
        },
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    await waitFor(() => {
      expect(
        (screen.getByLabelText("League Type") as HTMLSelectElement).value,
      ).toBe("categories");
    });
    expect(
      (screen.getByLabelText("Points · Goals") as HTMLInputElement).value,
    ).toBe("5");
    expect(screen.getByText("Source: yahoo")).toBeTruthy();
    expect(screen.getByText("Team: team-9")).toBeTruthy();
  });

  it("shows site defaults when the league settings row is missing", async () => {
    accountState.routerQuery = {
      section: "league-settings",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.settingsMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });

    render(<AccountSettingsPage />);

    expect(
      await screen.findByText(
        "Site defaults are shown until you save your own league settings.",
      ),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText("League Type") as HTMLSelectElement).value,
    ).toBe("points");
  });

  it("saves updated league defaults", async () => {
    accountState.routerQuery = {
      section: "league-settings",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.settingsMaybeSingle.mockResolvedValue({
      data: null,
      error: null,
    });
    accountState.settingsUpsert.mockResolvedValue({ error: null });

    render(<AccountSettingsPage />);

    await waitFor(() => {
      expect(
        (screen.getByLabelText("League Type") as HTMLSelectElement).value,
      ).toBe("points");
    });
    fireEvent.change(screen.getByLabelText("League Type"), {
      target: { value: "categories" },
    });
    fireEvent.change(screen.getByLabelText("Points · Goals"), {
      target: { value: "4.5" },
    });
    fireEvent.change(screen.getByLabelText("Roster · Centers"), {
      target: { value: "3" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save League Defaults" }),
    );

    await waitFor(() => {
      expect(accountState.settingsUpsert).toHaveBeenCalledWith(
        {
          user_id: "user-1",
          league_type: "categories",
          scoring_categories: {
            GOALS: 4.5,
            ASSISTS: 2,
            PP_POINTS: 1,
            SHOTS_ON_GOAL: 0.2,
            HITS: 0.2,
            BLOCKED_SHOTS: 0.25,
          },
          goalie_scoring_categories: {
            GOALS_AGAINST_GOALIE: -1,
            SAVES_GOALIE: 0.2,
            SHUTOUTS_GOALIE: 3,
            WINS_GOALIE: 4,
          },
          category_weights: {
            GOALS: 1,
            ASSISTS: 1,
            PP_POINTS: 1,
            SHOTS_ON_GOAL: 1,
            HITS: 1,
            BLOCKED_SHOTS: 1,
            WINS_GOALIE: 1,
            SAVES_GOALIE: 1,
            SAVE_PERCENTAGE: 1,
          },
          roster_config: {
            C: 3,
            LW: 2,
            RW: 2,
            D: 4,
            G: 2,
            bench: 4,
            utility: 1,
          },
          team_count: 12,
          draft_order_type: "snake",
          ui_preferences: {
            account_settings_section: "league-settings",
            league_settings_panel_open: true,
          },
          active_context: {
            source_type: "manual",
            provider: null,
            connected_account_id: null,
            external_league_id: null,
            external_team_id: null,
            external_league_key: null,
            external_team_key: null,
            applied_settings_hash: null,
            applied_at: null,
          },
        },
        {
          onConflict: "user_id",
        },
      );
    });

    expect(await screen.findByText("League defaults saved.")).toBeTruthy();
  });

  it("surfaces synced Yahoo league scoring and roster data in league settings", async () => {
    accountState.routerQuery = {
      section: "league-settings",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.settingsMaybeSingle.mockResolvedValue({
      data: {
        league_type: "points",
        scoring_categories: {},
        category_weights: {},
        roster_config: {},
        ui_preferences: {},
        active_context: {
          source_type: "external-provider",
          provider: "yahoo",
          external_team_id: "team-1",
          external_league_id: "league-1",
        },
      },
      error: null,
    });
    accountState.connectedAccountMaybeSingle.mockResolvedValue({
      data: {
        id: "yahoo-account-1",
        user_id: "user-1",
        provider: "yahoo",
        provider_user_id: "guid-123",
        account_label: "Tim's Yahoo",
        status: "connected",
        scopes: [],
        metadata: {},
        last_synced_at: "2026-03-27T12:00:00.000Z",
        created_at: "2026-03-27T12:00:00.000Z",
        updated_at: "2026-03-27T12:00:00.000Z",
      },
      error: null,
    });
    accountState.externalLeaguesOrder.mockResolvedValue({
      data: [
        {
          id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_league_key: "465.l.23204",
          league_name: "Keeper League",
          season_key: "2025",
          league_metadata: {
            season: "2025",
            game_key: "465",
            scoring_type: "headpoint",
            league_type: "private",
            num_teams: 12,
            current_week: 22,
            roster_type: "date",
            weekly_deadline: "intraday",
          },
          scoring_settings: {
            stat_modifiers: {
              stats: [{ stat: { stat_id: 1, value: "6" } }],
            },
            stat_categories: [{ stat_id: 1, name: "Goals", abbr: "G" }],
          },
          roster_settings: {
            roster_positions: [
              { position: "C", count: 2, is_starting_position: 1 },
              { position: "BN", count: 4, is_starting_position: 0 },
            ],
          },
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
      ],
      error: null,
    });
    accountState.externalTeamsOrder.mockResolvedValue({
      data: [
        {
          id: "team-1",
          external_league_id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_team_key: "465.l.23204.t.2",
          team_name: "Tim's Test Team",
          team_metadata: {},
          roster_snapshot: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
      ],
      error: null,
    });
    accountState.providerPreferencesMaybeSingle.mockResolvedValue({
      data: {
        id: "pref-1",
        user_id: "user-1",
        provider: "yahoo",
        connected_account_id: "yahoo-account-1",
        default_external_league_id: "league-1",
        default_external_team_id: "team-1",
        refresh_on_login: false,
        active_context: {},
        created_at: "2026-03-27T12:00:00.000Z",
        updated_at: "2026-03-27T12:00:00.000Z",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    expect(await screen.findByText("Selected Yahoo League")).toBeTruthy();
    expect(screen.getAllByText("Keeper League").length).toBeGreaterThan(0);
    expect(screen.getByText("Team context: Tim's Test Team")).toBeTruthy();
    expect(screen.getByText("headpoint")).toBeTruthy();
    expect(screen.getByText("Goals (G)")).toBeTruthy();
    expect(screen.getByText("6 pts")).toBeTruthy();
    expect(screen.getByText("2 starting slots")).toBeTruthy();
    expect(screen.getByText("4 bench slots")).toBeTruthy();
  });

  it("persists active Yahoo league and team changes from league settings", async () => {
    accountState.routerQuery = {
      section: "league-settings",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.settingsMaybeSingle.mockResolvedValue({
      data: {
        league_type: "points",
        scoring_categories: {},
        category_weights: {},
        roster_config: {},
        ui_preferences: {},
        active_context: {
          source_type: "external-provider",
          provider: "yahoo",
          external_team_id: "team-1",
          external_league_id: "league-1",
        },
      },
      error: null,
    });
    accountState.connectedAccountMaybeSingle.mockResolvedValue({
      data: {
        id: "yahoo-account-1",
        user_id: "user-1",
        provider: "yahoo",
        provider_user_id: "guid-123",
        account_label: "Tim's Yahoo",
        status: "connected",
        scopes: [],
        metadata: {},
        last_synced_at: "2026-03-27T12:00:00.000Z",
        created_at: "2026-03-27T12:00:00.000Z",
        updated_at: "2026-03-27T12:00:00.000Z",
      },
      error: null,
    });
    accountState.externalLeaguesOrder.mockResolvedValue({
      data: [
        {
          id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_league_key: "465.l.1",
          league_name: "Keeper League",
          season_key: "2025",
          league_metadata: {},
          scoring_settings: {},
          roster_settings: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
        {
          id: "league-2",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_league_key: "465.l.2",
          league_name: "Dynasty League",
          season_key: "2025",
          league_metadata: {},
          scoring_settings: {},
          roster_settings: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
      ],
      error: null,
    });
    accountState.externalTeamsOrder.mockResolvedValue({
      data: [
        {
          id: "team-1",
          external_league_id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_team_key: "465.l.1.t.1",
          team_name: "Keeper Team",
          team_metadata: {},
          roster_snapshot: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
        {
          id: "team-2",
          external_league_id: "league-2",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_team_key: "465.l.2.t.7",
          team_name: "Dynasty Team",
          team_metadata: {},
          roster_snapshot: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
      ],
      error: null,
    });
    accountState.providerPreferencesMaybeSingle.mockResolvedValue({
      data: {
        id: "pref-1",
        user_id: "user-1",
        provider: "yahoo",
        connected_account_id: "yahoo-account-1",
        default_external_league_id: "league-1",
        default_external_team_id: "team-1",
        refresh_on_login: false,
        active_context: {},
        created_at: "2026-03-27T12:00:00.000Z",
        updated_at: "2026-03-27T12:00:00.000Z",
      },
      error: null,
    });
    accountState.providerPreferencesUpsert.mockResolvedValue({
      error: null,
    });
    accountState.settingsUpsert.mockResolvedValue({ error: null });

    render(<AccountSettingsPage />);

    const leagueSelect = (await screen.findByLabelText(
      "Active Yahoo League",
    )) as HTMLSelectElement;
    fireEvent.change(leagueSelect, {
      target: { value: "league-2" },
    });

    await waitFor(() => {
      expect(accountState.providerPreferencesUpsert).toHaveBeenCalledWith(
        {
          user_id: "user-1",
          provider: "yahoo",
          connected_account_id: "yahoo-account-1",
          default_external_league_id: "league-1",
          default_external_team_id: "team-1",
          refresh_on_login: false,
          active_context: {
            source_type: "external-provider",
            provider: "yahoo",
            external_league_id: "league-2",
            external_team_id: "team-2",
            external_league_key: "465.l.2",
            external_team_key: "465.l.2.t.7",
          },
        },
        {
          onConflict: "user_id,provider",
        },
      );
      expect(accountState.settingsUpsert).toHaveBeenCalledWith(
        {
          user_id: "user-1",
          active_context: {
            source_type: "external-provider",
            provider: "yahoo",
            external_league_id: "league-2",
            external_team_id: "team-2",
            external_league_key: "465.l.2",
            external_team_key: "465.l.2.t.7",
          },
        },
        {
          onConflict: "user_id",
        },
      );
    });

    expect(
      await screen.findByText(
        "Active Yahoo context updated to Dynasty League / Dynasty Team.",
      ),
    ).toBeTruthy();
  });

  it("lists saved teams and creates a new manual saved team", async () => {
    accountState.routerQuery = {
      section: "saved-teams",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.savedTeamsRows = [
      {
        id: "team-1",
        user_id: "user-1",
        name: "Dynasty Squad",
        source_type: "manual",
        provider: null,
        external_team_key: null,
        external_league_key: null,
        roster_json: { manualNotes: "Keeper-heavy roster." },
        settings_snapshot: { league_type: "points" },
        is_default: true,
        created_at: "2026-03-20T12:00:00.000Z",
        updated_at: "2026-03-22T12:00:00.000Z",
      },
    ];

    render(<AccountSettingsPage />);

    expect(await screen.findByText("Dynasty Squad")).toBeTruthy();
    expect(screen.getByText("Keeper-heavy roster.")).toBeTruthy();
    expect(screen.getByText("Default")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Team Name"), {
      target: { value: "Playoff Push" },
    });
    fireEvent.change(screen.getByLabelText("Manual Notes"), {
      target: { value: "Streaming-focused bench." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Team" }));

    await waitFor(() => {
      expect(accountState.savedTeamsInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user-1",
          name: "Playoff Push",
          source_type: "manual",
          is_default: false,
          roster_json: {
            manualNotes: "Streaming-focused bench.",
          },
          settings_snapshot: expect.objectContaining({
            league_type: "points",
          }),
        }),
      );
    });

    expect(await screen.findByText("Saved team created.")).toBeTruthy();
    expect(screen.getByText("Playoff Push")).toBeTruthy();
  });

  it("shows Yahoo context switchers on the saved teams tab", async () => {
    accountState.routerQuery = {
      section: "saved-teams",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.connectedAccountMaybeSingle.mockResolvedValue({
      data: {
        id: "yahoo-account-1",
        user_id: "user-1",
        provider: "yahoo",
        provider_user_id: "guid-123",
        account_label: "Tim's Yahoo",
        status: "connected",
        scopes: [],
        metadata: {},
        last_synced_at: "2026-03-27T12:00:00.000Z",
        created_at: "2026-03-27T12:00:00.000Z",
        updated_at: "2026-03-27T12:00:00.000Z",
      },
      error: null,
    });
    accountState.externalLeaguesOrder.mockResolvedValue({
      data: [
        {
          id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_league_key: "465.l.1",
          league_name: "Keeper League",
          season_key: "2025",
          league_metadata: {},
          scoring_settings: {},
          roster_settings: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
      ],
      error: null,
    });
    accountState.externalTeamsOrder.mockResolvedValue({
      data: [
        {
          id: "team-1",
          external_league_id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_team_key: "465.l.1.t.1",
          team_name: "Keeper Team",
          team_metadata: {},
          roster_snapshot: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
      ],
      error: null,
    });
    accountState.providerPreferencesMaybeSingle.mockResolvedValue({
      data: {
        id: "pref-1",
        user_id: "user-1",
        provider: "yahoo",
        connected_account_id: "yahoo-account-1",
        default_external_league_id: "league-1",
        default_external_team_id: "team-1",
        refresh_on_login: false,
        active_context: {},
        created_at: "2026-03-27T12:00:00.000Z",
        updated_at: "2026-03-27T12:00:00.000Z",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    expect(await screen.findByLabelText("Active Yahoo League")).toBeTruthy();
    expect(screen.getByLabelText("Active Yahoo Team")).toBeTruthy();
    expect(screen.getByText("League: Keeper League")).toBeTruthy();
    expect(screen.getByText("Team: Keeper Team")).toBeTruthy();
  });

  it("edits a saved team and promotes another team to default", async () => {
    accountState.routerQuery = {
      section: "saved-teams",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.savedTeamsRows = [
      {
        id: "team-1",
        user_id: "user-1",
        name: "Dynasty Squad",
        source_type: "manual",
        provider: null,
        external_team_key: null,
        external_league_key: null,
        roster_json: { manualNotes: "Keeper-heavy roster." },
        settings_snapshot: { league_type: "points" },
        is_default: true,
        created_at: "2026-03-20T12:00:00.000Z",
        updated_at: "2026-03-22T12:00:00.000Z",
      },
      {
        id: "team-2",
        user_id: "user-1",
        name: "Redraft Flyers",
        source_type: "manual",
        provider: null,
        external_team_key: null,
        external_league_key: null,
        roster_json: { manualNotes: "High-upside late-round build." },
        settings_snapshot: { league_type: "categories" },
        is_default: false,
        created_at: "2026-03-24T12:00:00.000Z",
        updated_at: "2026-03-24T12:00:00.000Z",
      },
    ];

    render(<AccountSettingsPage />);

    expect(await screen.findByText("Redraft Flyers")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    expect(screen.getByDisplayValue("Redraft Flyers")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Team Name"), {
      target: { value: "Redraft Rockets" },
    });
    fireEvent.click(screen.getByLabelText("Set as default team"));
    fireEvent.click(screen.getByRole("button", { name: "Update Saved Team" }));

    await waitFor(() => {
      expect(accountState.savedTeamsUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          is_default: false,
        }),
        "id",
        "team-1",
      );
      expect(accountState.savedTeamsUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Redraft Rockets",
          is_default: true,
        }),
        "id",
        "team-2",
      );
    });

    expect(accountState.savedTeamsUpdate.mock.calls).toEqual([
      [{ id: "team-2" }, "id", "team-2"],
      [{ is_default: false }, "id", "team-1"],
      [expect.objectContaining({ name: "Redraft Rockets", is_default: true }), "id", "team-2"],
    ]);
    expect(await screen.findByText("Saved team updated.")).toBeTruthy();
    expect(screen.getByText("Redraft Rockets")).toBeTruthy();
  });

  it("deletes a saved team from the manual list", async () => {
    accountState.routerQuery = {
      section: "saved-teams",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.savedTeamsRows = [
      {
        id: "team-1",
        user_id: "user-1",
        name: "Dynasty Squad",
        source_type: "manual",
        provider: null,
        external_team_key: null,
        external_league_key: null,
        roster_json: { manualNotes: "Keeper-heavy roster." },
        settings_snapshot: { league_type: "points" },
        is_default: true,
        created_at: "2026-03-20T12:00:00.000Z",
        updated_at: "2026-03-22T12:00:00.000Z",
      },
    ];

    render(<AccountSettingsPage />);

    expect(await screen.findByText("Dynasty Squad")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(accountState.savedTeamsDelete).toHaveBeenCalledWith(
        "id",
        "team-1",
      );
    });

    expect(
      await screen.findByText('"Dynasty Squad" was removed.'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "No saved teams yet. Create one to get started.",
      ),
    ).toBeTruthy();
  });

  it("shows user-facing provider tabs in connected accounts", async () => {
    accountState.routerQuery = {
      section: "connected-accounts",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    expect(
      await screen.findByRole("tab", { name: "Yahoo Fantasy" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect Yahoo Fantasy" }),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Fantrax import" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "ESPN import" })).toBeTruthy();
    expect(screen.queryByText("No live token flow yet")).toBeNull();
    expect(screen.queryByText("Linked League and Team Context")).toBeNull();
  });

  it("shows discovered Yahoo leagues and teams when the user is connected", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        message: "Loaded and cached the roster for League Rival.",
        externalTeamId: "team-2",
        fetchedAt: "2026-03-27T13:00:00.000Z",
        rosterSnapshot: {
          players: [
            {
              player_key: "nhl.p.1",
              name: { full: "Connor Example" },
              display_position: "C",
            },
          ],
          visibility: "league",
          fetched_at: "2026-03-27T13:00:00.000Z",
        },
        cached: false,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    accountState.routerQuery = {
      section: "connected-accounts",
      yahoo_status: "connected",
      yahoo_message: "Yahoo synced 2 teams across 2 leagues.",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });
    accountState.connectedAccountMaybeSingle.mockResolvedValue({
      data: {
        id: "yahoo-account-1",
        user_id: "user-1",
        provider: "yahoo",
        provider_user_id: "guid-123",
        account_label: "Tim's Yahoo",
        status: "connected",
        scopes: [],
        metadata: {},
        last_synced_at: "2026-03-27T12:00:00.000Z",
        created_at: "2026-03-27T12:00:00.000Z",
        updated_at: "2026-03-27T12:00:00.000Z",
      },
      error: null,
    });
    accountState.externalLeaguesOrder.mockResolvedValue({
      data: [
        {
          id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_league_key: "nhl.l.1",
          league_name: "Keeper League",
          season_key: "2026",
          league_metadata: {},
          scoring_settings: {},
          roster_settings: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
      ],
      error: null,
    });
    accountState.externalTeamsOrder.mockResolvedValue({
      data: [
        {
          id: "team-1",
          external_league_id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_team_key: "nhl.l.1.t.1",
          team_name: "Tim's Test Team",
          team_metadata: {},
          roster_snapshot: {},
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
        {
          id: "team-2",
          external_league_id: "league-1",
          connected_account_id: "yahoo-account-1",
          user_id: "user-1",
          provider: "yahoo",
          external_team_key: "nhl.l.1.t.2",
          team_name: "League Rival",
          team_metadata: {
            is_owned: false,
            standings: { rank: 1 },
          },
          roster_snapshot: {
            players: [],
            visibility: "not_fetched",
          },
          imported_at: "2026-03-27T12:00:00.000Z",
          created_at: "2026-03-27T12:00:00.000Z",
          updated_at: "2026-03-27T12:00:00.000Z",
        },
      ],
      error: null,
    });
    accountState.providerPreferencesMaybeSingle.mockResolvedValue({
      data: {
        id: "pref-1",
        user_id: "user-1",
        provider: "yahoo",
        connected_account_id: "yahoo-account-1",
        default_external_league_id: "league-1",
        default_external_team_id: "team-1",
        refresh_on_login: false,
        active_context: {},
        created_at: "2026-03-27T12:00:00.000Z",
        updated_at: "2026-03-27T12:00:00.000Z",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    expect(
      await screen.findByText("Yahoo synced 2 teams across 2 leagues."),
    ).toBeTruthy();
    expect(screen.getByText("Keeper League (default league)")).toBeTruthy();
    expect(screen.getAllByText("Tim's Test Team").length).toBeGreaterThan(0);
    expect(screen.getByText("League Rival")).toBeTruthy();
    expect(screen.getByText("League opponent · Standings rank 1")).toBeTruthy();
    expect(
      screen.getAllByText("Default team: Tim's Test Team").length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole("button", { name: "Disconnect Yahoo" }),
    ).toBeTruthy();
    expect(screen.getByText("Default Team")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "View League Rival roster" }),
    );

    expect(await screen.findByText("Connor Example")).toBeTruthy();
    expect(screen.getByText("1 rostered player")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/account/yahoo/team-roster",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ externalTeamId: "team-2" }),
      }),
    );
    expect(
      screen.getByRole("button", { name: "Hide League Rival roster" }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Save Imported Team" }));

    await waitFor(() => {
      expect(accountState.savedTeamsInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user-1",
          name: "Tim's Test Team",
          source_type: "external-provider",
          provider: "yahoo",
          external_league_key: "nhl.l.1",
          external_team_key: "nhl.l.1.t.1",
          is_default: true,
        }),
      );
    });
    expect(
      await screen.findByText('"Tim\'s Test Team" was saved from Yahoo.'),
    ).toBeTruthy();
  });

  const importedSaveError = "This team wasn't saved. Reload the page and try again.";
  const importedOldSuccess = '"New Fixture Team" was updated from the latest Yahoo roster snapshot.';
  function importedFixtureOuterPanel() {
    const panel = document.getElementById("account-section-panel");
    if (!panel || panel.getAttribute("role") !== "tabpanel") throw new Error("Missing outer account section panel");
    return panel;
  }
  async function switchImportedFixtureSection(mounted: ReturnType<typeof render>, section: "saved-teams" | "connected-accounts", label: "Saved Teams" | "Connected Accounts") {
    fireEvent.click(screen.getByRole("tab", {name: label}));
    expect(accountState.replace).toHaveBeenLastCalledWith(
      {pathname: "/account", query: {section}}, undefined, {shallow: true},
    );
    // This fixture's fake router does not deliver Next's shallow transition by itself.
    // Deliver the exact recorded query while retaining the same mounted page state.
    accountState.routerQuery = {section};
    mounted.rerender(<AccountSettingsPage />);
    await waitFor(() => {
      expect(importedFixtureOuterPanel().getAttribute("aria-labelledby")).toBe("account-tab-" + section);
      expect(screen.getByRole("tab", {name: label}).getAttribute("aria-selected")).toBe("true");
    });
    return within(importedFixtureOuterPanel());
  }
  async function confirmImportedUpdateAttempt(button: HTMLElement) {
    await waitFor(() => expect(accountState.savedTeamsUpdate).toHaveBeenCalledTimes(1));
    expect(accountState.savedTeamsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({user_id:"user-1",name:"New Fixture Team",provider:"yahoo",external_team_key:"fixture.team"}),
      "id", "fixture-saved",
    );
    expect(accountState.savedTeamsInsert).not.toHaveBeenCalled();
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(accountState.savedTeamsRows[0].name).toBe("Old Fixture Team");
  }
  function assertUnconfirmedFeedback(panel: ReturnType<typeof within>) {
    // Before the repair the wrong outcome is observable: oldSuccess=true, error=false.
    expect({oldSuccess: Boolean(panel.queryByText(importedOldSuccess, {exact:true})),
      error: Boolean(panel.queryByText(importedSaveError, {exact:true}))}).toEqual({oldSuccess:false,error:true});
  }
  function prepareImportedUpdate() {
    accountState.routerQuery = { section: "saved-teams" };
    accountState.profileMaybeSingle.mockResolvedValue({data: {display_name: "Fixture Manager", avatar_url: null, timezone: "America/New_York"}, error: null});
    accountState.connectedAccountMaybeSingle.mockResolvedValue({data: {id:"fixture-account", user_id:"user-1", provider:"yahoo", provider_user_id:"fixture-guid", account_label:"Fixture Yahoo", status:"connected", scopes:[], metadata:{}, last_synced_at:"2026-03-27T12:00:00.000Z"}, error:null});
    accountState.externalLeaguesOrder.mockResolvedValue({data:[{id:"fixture-league", connected_account_id:"fixture-account", user_id:"user-1", provider:"yahoo", external_league_key:"fixture.league", league_name:"Fixture League", season_key:"2026", league_metadata:{}, scoring_settings:{}, roster_settings:{}}],error:null});
    accountState.externalTeamsOrder.mockResolvedValue({data:[{id:"fixture-external-team", external_league_id:"fixture-league", connected_account_id:"fixture-account", user_id:"user-1", provider:"yahoo", external_team_key:"fixture.team", team_name:"New Fixture Team",team_metadata:{is_owned:true},roster_snapshot:{players:[]},imported_at:"2026-03-27T12:00:00.000Z"}],error:null});
    accountState.providerPreferencesMaybeSingle.mockResolvedValue({data:{id:"fixture-pref",user_id:"user-1",provider:"yahoo",connected_account_id:"fixture-account",default_external_league_id:"fixture-league",default_external_team_id:"fixture-external-team",refresh_on_login:false,active_context:{}},error:null});
    accountState.savedTeamsRows=[{id:"fixture-saved",user_id:"user-1",name:"Old Fixture Team",source_type:"external-provider",provider:"yahoo",external_team_key:"fixture.team",external_league_key:"fixture.league",roster_json:{players:[]},settings_snapshot:{},is_default:true,created_at:"2026-03-27T12:00:00.000Z",updated_at:"2026-03-27T12:00:00.000Z"}];
  }
  it.each([
    ["none", []],
    ["null", null],
    ["multiple", [{id:"fixture-saved",user_id:"user-1"}, {id:"fixture-other",user_id:"user-1"}]],
    ["wrong id", [{id:"fixture-other",user_id:"user-1"}]],
    ["wrong user", [{id:"fixture-saved",user_id:"user-2"}]],
  ] as const)("T20 imported update rejects %s returned row and reloads both feedback surfaces", async (_label,response) => {
    prepareImportedUpdate();
    accountState.importedUpdateResponse = response === null ? null : [...response];
    const mounted = render(<AccountSettingsPage />);
    expect(await within(importedFixtureOuterPanel()).findByText("Old Fixture Team", {exact:true})).toBeTruthy();
    const connected = await switchImportedFixtureSection(mounted, "connected-accounts", "Connected Accounts");
    expect((await connected.findAllByText("New Fixture Team", {exact:true})).length).toBeGreaterThan(0);
    const button = await connected.findByRole("button", {name:"Update Saved Team"});
    const readsBefore = accountState.savedTeamsReads.mock.calls.length;
    fireEvent.click(button);
    await confirmImportedUpdateAttempt(button);
    assertUnconfirmedFeedback(connected);
    expect(accountState.savedTeamsUpdate).toHaveBeenCalledTimes(1);
    expect(accountState.importedUpdateSelect).toHaveBeenCalledWith("id, user_id", {id:"fixture-saved",user_id:"user-1"});
    expect(accountState.savedTeamsReads.mock.calls.length).toBeGreaterThanOrEqual(readsBefore+2);
    expect(accountState.savedTeamsInsert).not.toHaveBeenCalled();
    expect(accountState.savedTeamsRows[0].name).toBe("Old Fixture Team");
    const saved = await switchImportedFixtureSection(mounted, "saved-teams", "Saved Teams");
    expect(await saved.findByText(importedSaveError, {exact:true})).toBeTruthy();
  });

  it("T20 imported update accepts exactly one matching returned row and permits retry", async () => {
    prepareImportedUpdate();
    accountState.importedUpdateResponse = [];
    const mounted = render(<AccountSettingsPage />);
    expect(await within(importedFixtureOuterPanel()).findByText("Old Fixture Team", {exact:true})).toBeTruthy();
    const connected = await switchImportedFixtureSection(mounted, "connected-accounts", "Connected Accounts");
    expect((await connected.findAllByText("New Fixture Team", {exact:true})).length).toBeGreaterThan(0);
    const button = await connected.findByRole("button",{name:"Update Saved Team"});
    fireEvent.click(button);
    await confirmImportedUpdateAttempt(button);
    assertUnconfirmedFeedback(connected);
    accountState.importedUpdateResponse = undefined;
    fireEvent.click(button);
    expect(await screen.findByText('"New Fixture Team" was updated from the latest Yahoo roster snapshot.')).toBeTruthy();
    expect(accountState.savedTeamsRows[0]).toMatchObject({id:"fixture-saved",user_id:"user-1",name:"New Fixture Team",is_default:true});
    expect(accountState.savedTeamsUpdate).toHaveBeenCalledTimes(2);
    expect(accountState.savedTeamsInsert).not.toHaveBeenCalled();
  });

  it("shows Patreon membership controls without developer notes", async () => {
    accountState.routerQuery = {
      section: "patreon",
    };
    accountState.profileMaybeSingle.mockResolvedValue({
      data: {
        display_name: "Tim Tester",
        avatar_url: null,
        timezone: "America/Chicago",
      },
      error: null,
    });

    render(<AccountSettingsPage />);

    expect(await screen.findByText("Patreon Membership")).toBeTruthy();
    expect(
      screen.getByText("Patreon connections are unavailable right now."),
    ).toBeTruthy();
    expect(screen.queryByText("Connection Intent")).toBeNull();
    expect(screen.queryByText("Entitlement Model")).toBeNull();
    expect(screen.queryByText("Anti-Sharing Controls")).toBeNull();
  });
  function labelFixture() {
    accountState.profileMaybeSingle.mockResolvedValue({data:{display_name:"Fixture Manager",avatar_url:null,timezone:"America/New_York"},error:null});
    accountState.connectedAccountMaybeSingle.mockResolvedValue({data:{id:"fixture-account",user_id:"user-1",provider:"yahoo",status:"connected",account_label:"Fixture Yahoo",last_synced_at:"2026-12-26T12:00:00Z",updated_at:"2026-12-30T12:00:00Z"},error:null});
    const team=(id:string,name:string,source_type:string,provider:string|null,external_team_key:string|null=null)=>({id,user_id:"user-1",name,source_type,provider,external_team_key,external_league_key:external_team_key?"fixture-league":null,roster_json:{},settings_snapshot:{},is_default:id==="manual",created_at:"2026-11-23T12:00:00Z",updated_at:"2026-12-26T12:00:00Z"});
    accountState.savedTeamsRows=[team("manual","Manual fixture","manual",null),team("yahoo","Yahoo fixture","external-provider","yahoo","yahoo-team"),team("fantrax","Fantrax fixture","external-provider","fantrax"),team("espn","ESPN fixture","external-provider","espn"),team("external","Unknown provider fixture","external-provider",null),team("unknown","Unknown fixture","unknown",null),team("conflict","Conflict fixture","manual","yahoo","yahoo-team")];
  }
  it("T46 labels only genuinely manual saved teams and known provider provenance",async()=>{
    labelFixture();accountState.routerQuery={section:"saved-teams"};render(<AccountSettingsPage/>);
    for(const [name,source] of [["Manual fixture","Manual"],["Yahoo fixture","Yahoo"],["Fantrax fixture","Fantrax"],["ESPN fixture","ESPN"],["Unknown provider fixture","External provider"],["Unknown fixture","Unknown"],["Conflict fixture","Unknown"]]){
      const label=await screen.findByText(name,{exact:true});
      expect(within(label.parentElement!.parentElement!.parentElement!).getByText("Source: "+source,{exact:true})).toBeTruthy();
    }
  });
  it("T46 separates last recorded success from a dated failed attempt and hides elapsed cooldown",async()=>{
    vi.useFakeTimers({now:new Date("2027-01-01T16:00:00Z"),toFake:["Date"]});
    try {labelFixture();accountState.routerQuery={section:"connected-accounts"};accountState.providerSyncRunMaybeSingle.mockResolvedValue({data:{status:"failed",trigger_source:"manual",created_at:"2026-11-23T12:00:00Z",finished_at:"2026-11-23T12:05:00Z",cooldown_until:"2026-11-23T12:10:00Z"},error:null});render(<AccountSettingsPage/>);
      expect((await screen.findByText(/Last successful sync/)).textContent).toContain("Dec 26, 2026");
      expect(screen.getByText(/Last recorded attempt: Manual refresh failed/).textContent).toContain("Nov 23, 2026");
      expect(screen.queryByText(/next eligible/i)).toBeNull();expect(screen.getByText("Account status: connected")).toBeTruthy();
      expect((screen.getByRole("button",{name:"Refresh Yahoo Data"}) as HTMLButtonElement).disabled).toBe(false);
    } finally {vi.useRealTimers();}
  });
  it("T46 never treats generic update time as successful sync; future cooldown still disables refresh",async()=>{
    vi.useFakeTimers({now:new Date("2027-01-01T16:00:00Z"),toFake:["Date"]});
    try {labelFixture();accountState.routerQuery={section:"connected-accounts"};accountState.connectedAccountMaybeSingle.mockResolvedValue({data:{id:"fixture-account",user_id:"user-1",provider:"yahoo",status:"connected",last_synced_at:null,updated_at:"2026-12-30T12:00:00Z"},error:null});
      accountState.providerSyncRunMaybeSingle.mockResolvedValue({data:{status:"failed",trigger_source:"live_draft_poll",created_at:"2027-01-01T15:59:00Z",finished_at:"2027-01-01T15:59:30Z",cooldown_until:"2027-01-01T16:04:30Z"},error:null});
      render(<AccountSettingsPage/>);expect((await screen.findByText(/Last successful sync/)).textContent).toContain("Not recorded");
      expect(screen.getByText(/Last recorded attempt: Draft poll failed/)).toBeTruthy();
      expect(screen.getByText(/next eligible/i)).toBeTruthy();
      expect((screen.getByRole("button",{name:"Refresh Yahoo Data"}) as HTMLButtonElement).disabled).toBe(true);
    } finally {vi.useRealTimers();}
  });

});
