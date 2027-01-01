import { savedLocalTime } from "../../__tests__/helpers/fantraxSettingsLocalTime";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import FantraxImportPanel from "./FantraxImportPanel";

const syncAccess = vi.hoisted(() => ({ status: "ready", access: { eligible: true }, refresh: vi.fn() }));
vi.mock("hooks/useProviderSyncAccess", () => ({ useProviderSyncAccess: () => syncAccess }));
const authGetSession = vi.hoisted(() => vi.fn());

vi.mock("lib/supabase/client", () => ({
  default: {
    auth: { getSession: authGetSession },
  },
}));

const normalizedSettings = {
  version: 1 as const,
  mappingVersion: "fantrax-nhl-v1" as const,
  externalLeagueKey: "league-key-1",
  leagueName: "Keeper League",
  seasonKey: "2026",
  leagueType: "points" as const,
  teamCount: 12,
  teams: [
    {
      externalTeamKey: "team-key-1",
      name: "Puck Luck",
      division: null,
      isOwned: true,
    },
  ],
  skaterScoringCategories: { GOALS: 3 },
  goalieScoringCategories: { WINS_GOALIE: 4 },
  categoryWeights: {},
  rosterConfig: { C: 2, G: 2, bench: 4 },
  draftOrderType: "snake" as const,
  sourceHash: "settings-hash-1",
  fetchedAt: "2026-08-14T12:00:00.000Z",
  diagnostics: {
    status: "supported" as const,
    warnings: [] as string[],
    unsupported: [],
  },
};

const connectionState = {
  apiEnabled: true,
  accounts: [
    {
      id: "account-1",
      label: "Primary Fantrax",
      status: "connected",
      lastSyncedAt: "2026-08-14T12:00:00.000Z",
      integrationModes: ["api"],
      leagues: [
        {
          id: "league-row-1",
          connectedAccountId: "account-1",
          externalLeagueKey: "league-key-1",
          name: "Keeper League",
          seasonKey: "2026",
          importedAt: "2026-08-14T12:00:00.000Z",
          settings: normalizedSettings,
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
        },
      ],
    },
  ],
  defaultExternalLeagueId: "league-row-1",
  defaultExternalTeamId: "team-row-1",
};

const manualState = {
  account: { id: "account-1", status: "connected" },
  accounts: [
    { id: "account-1", account_label: "Primary Fantrax", status: "connected" },
  ],
  leagues: [
    {
      id: "league-row-1",
      external_league_key: "league-key-1",
      league_name: "Keeper League",
      season_key: "2026",
    },
  ],
  teams: [
    {
      id: "team-row-1",
      external_league_id: "league-row-1",
      external_team_key: "team-key-1",
      team_name: "Puck Luck",
    },
  ],
  preferences: {
    default_external_team_id: "team-row-1",
    active_context: { external_team_id: "team-row-1" },
  },
  latestRun: { status: "completed", cooldown_until: null },
};

function response(body: unknown, ok = true) {
  return Promise.resolve({ ok, json: async () => body });
}

describe("FantraxImportPanel", () => {
  beforeEach(() => {
    syncAccess.status = "ready"; syncAccess.access.eligible = true;
    authGetSession.mockResolvedValue({
      data: { session: { access_token: "access-token", user: { id: "owner" } } },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("T44 folds definitely earlier Fantrax leagues with their teams, preserving unknown/default",async()=>{
    const base=connectionState.accounts[0].leagues[0];
    const league=(id:string,name:string,seasonKey:string|null,isDefault=false)=>({...base,id,name,seasonKey,settings:{...base.settings,seasonKey},isDefault,teams:[{...base.teams[0],id:id+"-team",name:name+" Team"}]});
    const data={...connectionState,accounts:[{...connectionState.accounts[0],leagues:[league("old","Old Fantrax","2020"),league("default","Default Fantrax","2020",true),league("unknown","Unknown Fantrax",null),{...league("conflict","Conflict Fantrax","2020"),settings:{...base.settings,seasonKey:"2026"}}]}],defaultExternalLeagueId:"default",defaultExternalTeamId:"default-team"};
    const fetchMock=vi.fn((input:RequestInfo|URL,_init?:RequestInit)=>String(input).endsWith("/connections")?response(data):response(manualState));
    vi.stubGlobal("fetch",fetchMock);render(<FantraxImportPanel accountId="owner"/>);
    const old=await screen.findByText("Old Fantrax",{exact:true});const details=old.closest("details")!;
    expect(details).not.toBeNull();expect(details.open).toBe(false);
    expect(screen.getByText("Default Fantrax",{exact:true}).closest("details")).toBeNull();
    expect(screen.getByText("Unknown Fantrax",{exact:true}).closest("details")).toBeNull();
    expect(screen.getByText("Conflict Fantrax",{exact:true}).closest("details")).toBeNull();
    fireEvent.click(details.querySelector("summary")!);expect(details.open).toBe(true);
    expect(screen.getByText("Old Fantrax Team",{exact:true})).toBeTruthy();
    expect(fetchMock.mock.calls.every(([,init])=>!init||init.method!=="POST")).toBe(true);
  });

  it.each(["Fantrax","ESPN"])("T44R2 protects explicit older manual %s active league and separately resolved team parent",async(provider)=>{
    const mk=(id:string,name:string)=>({id,external_league_key:id,league_name:name,season_key:"2020"});
    const manual={...manualState,leagues:[mk("stored","Stored active league"),mk("resolved","Resolved team parent"),mk("other","Other old league")],teams:[{id:"active-team",external_league_id:"resolved",external_team_key:"team",team_name:"Active team"}],preferences:{default_external_team_id:null,active_context:{provider:provider.toLowerCase(),external_league_id:"stored",external_team_id:"active-team"}}};
    const fetchMock=vi.fn((input:RequestInfo|URL)=>String(input).endsWith("/connections")?response({...connectionState,accounts:[]}):response(manual));
    vi.stubGlobal("fetch",fetchMock);
    render(<FantraxImportPanel accountId="owner" {...(provider==="ESPN"?{config:{providerName:"ESPN",endpoint:"/api/v1/account/espn/import",panelId:"fixture",accountLabelExample:"Fixture",description:"Fixture"}}:{})}/>);
    if(provider==="Fantrax")fireEvent.click(await screen.findByText("Advanced: CSV/JSON import"));
    const stored=await screen.findByText("Stored active league",{exact:true});
    const parent=screen.getByText("Resolved team parent",{exact:true});
    const other=screen.getByText("Other old league",{exact:true});
    const nearestPast=(node:HTMLElement)=>node.closest("details")?.querySelector("summary")?.textContent?.startsWith("Past seasons")??false;
    expect(nearestPast(stored)).toBe(false);expect(nearestPast(parent)).toBe(false);expect(nearestPast(other)).toBe(true);
  });
  it("T44R3 does not fold ambiguous hand-entered ESPN current year",async()=>{
    vi.useFakeTimers({now:new Date("2027-01-01T12:00:00Z"),toFake:["Date"]});
    const mk=(id:string,name:string,season_key:string|null)=>({id,external_league_key:id,league_name:name,season_key});
    const manual={...manualState,leagues:[mk("default","Manual ESPN default","2026"),mk("current","Manual ESPN current","2026"),mk("past","Manual ESPN past","2025"),mk("unknown","Manual ESPN unknown",null)],teams:[],preferences:{default_external_league_id:"default",default_external_team_id:null,active_context:{}}};
    vi.stubGlobal("fetch",vi.fn(()=>response(manual)));
    render(<FantraxImportPanel accountId="owner" config={{providerName:"ESPN",endpoint:"/api/v1/account/espn/import",panelId:"fixture",accountLabelExample:"Fixture",description:"Fixture"}}/>);
    const current=await screen.findByText("Manual ESPN current",{exact:true});
    expect(current.closest("details")).toBeNull();
    expect(screen.getByText("Manual ESPN default",{exact:true}).closest("details")).toBeNull();
    expect(screen.getByText("Manual ESPN unknown",{exact:true}).closest("details")).toBeNull();
    expect(screen.getByText("Manual ESPN past",{exact:true}).closest("details")?.querySelector("summary")?.textContent).toMatch(/Past seasons/);
  });
  it("shows linked identities, owned teams, settings, freshness, and defaults", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/connections")) return response(connectionState);
      if (path.endsWith("/import")) return response(manualState);
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<FantraxImportPanel accountId="owner" />);

    expect((await screen.findAllByText("Primary Fantrax")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Keeper League").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Puck Luck").length).toBeGreaterThan(0);
    expect(screen.getByText("Account default")).toBeTruthy();
    expect(screen.getByText(/GOALS: 3/)).toBeTruthy();
    expect(screen.getByText(/WINS_GOALIE: 4/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Manage leagues" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/account/fantrax/connections",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer access-token" }),
      }),
    );
  });

  it("shows saved age per league independently of a fresh account sync, without blocking edits", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-31T12:00:00.000Z"), toFake: ["Date"] });
    const account = connectionState.accounts[0]!;
    const base = account.leagues[0]!;
    const state = { ...connectionState, accounts: [{
      ...account, lastSyncedAt: "2026-12-31T11:59:00Z",
      leagues: [
        { ...base, importedAt: "2026-12-30T12:00:00Z" },
        { ...base, id: "fresh-league", name: "Fresh fixture", importedAt: "2026-12-31T11:30:00Z" },
        { ...base, id: "unknown-league", name: "Unknown fixture", importedAt: null },
      ],
    }] };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) =>
      String(input).endsWith("/connections") ? response(state) : response(manualState)));
    render(<FantraxImportPanel accountId="owner" />);
    expect(await screen.findByText(`Settings saved ${savedLocalTime("2026-12-30T12:00:00Z")} · 1 day old · Out of date`)).toBeTruthy();
    expect(screen.getByText(`Settings saved ${savedLocalTime("2026-12-31T11:30:00Z")} · less than an hour old`)).toBeTruthy();
    expect(screen.getByText("Settings saved: time unknown")).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Apply as account default" }) as HTMLButtonElement[];
    expect(buttons).toHaveLength(3);
    expect(buttons.every(button => !button.disabled)).toBe(true);
  });

  it("discovers with all leagues unchecked, previews, records consent, and links explicitly", async () => {
    const discoveredLeague = {
      externalLeagueKey: "league-key-1",
      name: "Keeper League",
      sport: "NHL",
      ownedTeams: normalizedSettings.teams,
    };
    const emptyConnections = { ...connectionState, accounts: [] };
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/connections")) return response(emptyConnections);
      if (path.endsWith("/import")) {
        return response({ ...manualState, account: null, accounts: [], leagues: [], teams: [] });
      }
      if (path.endsWith("/discover")) {
        const body = JSON.parse(String(init?.body));
        return response({
          leagues: [discoveredLeague],
          previews: body.selectedLeagueKeys ? [normalizedSettings] : [],
        });
      }
      if (path.endsWith("/link")) return response({ success: true, accountId: "account-1" });
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<FantraxImportPanel accountId="owner" />);
    await screen.findByText("Add Fantrax account");
    expect(screen.getByText("Connect Fantrax in three steps")).toBeTruthy();
    expect(screen.getByText("Settings → Profile → Information")).toBeTruthy();
    expect(screen.getByRole("link", { name: /open your Fantrax profile/ }).getAttribute("href"))
      .toBe("https://www.fantrax.com/user/profile");
    expect(screen.getByText(/We find the league ID for you/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Fantrax Secret ID/), {
      target: { value: "secret-id" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Discover NHL leagues" }));

    const leagueCheckbox = await screen.findByRole("checkbox", {
      name: /Keeper League/,
    });
    expect((leagueCheckbox as HTMLInputElement).checked).toBe(false);
    fireEvent.click(leagueCheckbox);
    fireEvent.click(screen.getByRole("button", { name: "Preview mappings" }));

    const consent = await screen.findByRole("checkbox", {
      name: /I consent to FHFH storing this Secret ID/,
    });
    fireEvent.click(consent);
    fireEvent.click(screen.getByRole("button", { name: "Confirm and link" }));

    expect(
      await screen.findByText("Fantrax account linked. Defaults were not changed."),
    ).toBeTruthy();
    const linkCall = fetchMock.mock.calls.find(([path]) =>
      String(path).endsWith("/link"),
    );
    expect(JSON.parse(String(linkCall?.[1]?.body))).toMatchObject({
      secretId: "secret-id",
      selectedLeagueKeys: ["league-key-1"],
      consentVersion: "fantrax-settings-v1",
    });
  });

  it("requires confirmation for every omitted partial mapping before Apply", async () => {
    const partialSettings = {
      ...normalizedSettings,
      diagnostics: {
        status: "partial" as const,
        warnings: ["Draft format needs review."],
        unsupported: [
          {
            kind: "roster" as const,
            code: "IR",
            label: "Injured reserve",
            reason: "No exact FHFH equivalent.",
          },
        ],
      },
    };
    const partialState = {
      ...connectionState,
      accounts: connectionState.accounts.map((account) => ({
        ...account,
        leagues: account.leagues.map((league) => ({
          ...league,
          settings: partialSettings,
        })),
      })),
    };
    const appliedSettings = {
      league_type: "points",
      scoring_categories: { GOALS: 3 },
      goalie_scoring_categories: { WINS_GOALIE: 4 },
      category_weights: {},
      roster_config: { C: 2, G: 2, bench: 4 },
      team_count: 12,
      draft_order_type: "snake",
      ui_preferences: {},
      active_context: {},
    };
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const onSettingsApplied = vi.fn();
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/connections")) return response(partialState);
      if (path.endsWith("/import")) return response(manualState);
      if (path.endsWith("/apply-settings")) {
        return response({ success: true, settings: appliedSettings });
      }
      throw new Error(`Unexpected request: ${path} ${init?.method ?? "GET"}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<FantraxImportPanel accountId="owner" onSettingsApplied={onSettingsApplied} />);
    const apply = await screen.findByRole("button", {
      name: "Apply as account default",
    });
    fireEvent.click(apply);

    await waitFor(() => expect(onSettingsApplied).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Injured reserve"));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Draft format"));
    const applyCall = fetchMock.mock.calls.find(([path]) =>
      String(path).endsWith("/apply-settings"),
    );
    expect(JSON.parse(String(applyCall?.[1]?.body))).toMatchObject({
      externalLeagueId: "league-row-1",
      externalTeamId: "team-row-1",
      settingsHash: "settings-hash-1",
      acknowledgeWarnings: true,
    });
  });

  it("keeps free CSV/JSON import under Advanced and requires an account target", async () => {
    syncAccess.access.eligible = false;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/connections")) return response(connectionState);
      if (path.endsWith("/import") && init?.method === "POST") {
        return response({ message: "Imported 1 Fantrax team across 1 league." });
      }
      if (path.endsWith("/import")) return response(manualState);
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<FantraxImportPanel accountId="owner" />);
    fireEvent.click(await screen.findByText("Advanced: CSV/JSON import"));
    fireEvent.change(screen.getByLabelText("Import into account"), {
      target: { value: "account-1" },
    });
    fireEvent.change(screen.getByLabelText("Fantrax import JSON"), {
      target: { value: '{"leagues":[]}' },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import Fantrax Data" }));

    expect(
      await screen.findByText("Imported 1 Fantrax team across 1 league."),
    ).toBeTruthy();
    const importCall = fetchMock.mock.calls.find(
      ([path, init]) =>
        String(path).endsWith("/import") && init?.method === "POST",
    );
    expect(JSON.parse(String(importCall?.[1]?.body))).toMatchObject({
      targetConnectedAccountId: "account-1",
    });
  });
  it.each(["ready", "loading", "error"])("blocks provider actions for %s denied access while retaining disconnect", async (status) => {
    syncAccess.status = status; syncAccess.access.eligible = false;
    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).endsWith("/connections") ? response(connectionState) : response(manualState));
    vi.stubGlobal("fetch", fetchMock);
    render(<FantraxImportPanel accountId="owner" />);
    await screen.findByRole("button", { name: "Disconnect" });
    for (const name of ["Discover NHL leagues", "Manage leagues", "Reconnect", "Refresh", "Refresh league", "Apply as account default"]) {
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true); fireEvent.click(button);
    }
    expect((screen.getByRole("button", { name: "Disconnect" }) as HTMLButtonElement).disabled).toBe(false);
    expect(fetchMock.mock.calls.every(([path]) => /\/(connections|import)$/.test(String(path)))).toBe(true);
    if (status === "error") expect(screen.getByText(/could not be verified/)).toBeTruthy();
    if (status === "ready") expect(screen.getByText(/season pass ending July 1, 2027/)).toBeTruthy();
  });

  it("does not send a typed Secret ID once another account is signed in", async () => {
    syncAccess.status = "ready"; syncAccess.access.eligible = true;
    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => String(input).endsWith("/connections") ? response(connectionState) : response(manualState));
    vi.stubGlobal("fetch", fetchMock);
    render(<FantraxImportPanel accountId="owner" />);
    fireEvent.change(await screen.findByLabelText(/Fantrax Secret ID/), { target: { value: "owner-secret" } });
    authGetSession.mockResolvedValue({ data: { session: { access_token: "other-token", user: { id: "someone-else" } } } });
    fireEvent.click(screen.getByRole("button", { name: "Discover NHL leagues" }));
    expect(await screen.findByText(/nothing was changed/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it.each(["Use Puck Luck as active context", "Make Puck Luck the default team"])("does not send %s once another account is signed in", async (name) => {
    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => String(input).endsWith("/connections") ? response(connectionState) : response({ ...manualState, preferences: null }));
    vi.stubGlobal("fetch", fetchMock);
    render(<FantraxImportPanel accountId="owner" />);
    fireEvent.click(await screen.findByText("Advanced: CSV/JSON import"));
    const button = await screen.findByRole("button", { name });
    authGetSession.mockResolvedValue({ data: { session: { access_token: "other-token", user: { id: "someone-else" } } } });
    fireEvent.click(button);
    expect(await screen.findByText(/nothing was changed/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("does not read import details for a different account", async () => {
    authGetSession.mockResolvedValue({ data: { session: { access_token: "other-token", user: { id: "someone-else" } } } });
    const fetchMock = vi.fn((_input: RequestInfo | URL) => response({ ...connectionState, accounts: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<FantraxImportPanel accountId="owner" />);
    expect((await screen.findAllByText(/nothing was changed/)).length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
