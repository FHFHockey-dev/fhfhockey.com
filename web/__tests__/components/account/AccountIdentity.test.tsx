import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real provider and account page over a small in-memory client. Like
// supabase-js, every request uses the session stored at the moment it is sent,
// and the tables accept only rows that belong to that session's person.
const db = vi.hoisted(() => {
  type Row = Record<string, any>;
  type Request = { table: string; op: string; payload?: Row; filters: Row; actor: string | null };
  const state = {
    session: null as any,
    listeners: new Set<(event: string, session: any) => void>(),
    rows: {} as Record<string, Row[]>,
    requests: [] as Request[],
    hold: null as null | ((request: Request) => Promise<void> | void),
    afterTeamRead: null as null | (() => Promise<void | null> | void),
    teamReceipt: null as null | ((rows: Row[], request: Request) => Row[] | null),
    fail: null as null | ((request: Request) => boolean),
    query: {} as Record<string, string>,
  };
  const run = async (request: Request, single: boolean, returning: boolean) => {
    state.requests.push(request);
    const fails = state.fail?.(request) ?? false;
    await state.hold?.(request);
    if (fails) return { data: null, count: null, error: { message: "read failed upstream" } };
    const rows = (state.rows[request.table] ??= []);
    const mine = (row: Row) => row.user_id === request.actor;
    const match = (row: Row) => mine(row) && Object.entries(request.filters).every(([key, value]) => row[key] === value);
    if (request.op === "select") {
      const found = rows.filter(match).map((row) => ({ ...row }));
      if (!returning) return { data: null, count: found.length, error: null };
      if (request.table === "user_saved_teams" && (await state.afterTeamRead?.()) === null) {
        return { data: null, error: null };
      }
      return { data: single ? (found[0] ?? null) : found, count: found.length, error: null };
    }
    if (request.payload && "user_id" in request.payload && !mine(request.payload)) {
      return { data: null, error: { message: "row-level security" } };
    }
    if (request.op === "upsert") {
      const existing = rows.find((row) => row.user_id === request.payload!.user_id);
      if (existing) Object.assign(existing, request.payload);
      else rows.push({ ...request.payload });
    } else if (request.op === "insert") rows.push({ id: `row-${rows.length + 1}`, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...request.payload });
    else if (request.op === "update") {
      const changed = rows.filter(match).map((row) => ({ ...Object.assign(row, request.payload) }));
      if (request.table === "user_saved_teams" && returning) {
        return { data: state.teamReceipt ? state.teamReceipt(changed, request) : changed, error: null };
      }
    }
    else state.rows[request.table] = rows.filter((row) => !match(row));
    return { data: null, error: null };
  };
  const from = (table: string) => {
    let op = "select"; let payload: Row | undefined; let single = false; let returning = false; const filters: Row = {};
    const builder: any = {
      select: (_columns: string, options?: { head?: boolean }) => {
        returning = !options?.head;
        return builder;
      },
      order: () => builder, limit: () => builder,
      eq: (key: string, value: unknown) => { filters[key] = value; return builder; },
      maybeSingle: () => { single = true; return builder; },
      then: (ok: any, bad: any) => run({ table, op, payload, filters, actor: state.session?.user.id ?? null }, single, returning).then(ok, bad),
    };
    for (const name of ["upsert", "insert", "update", "delete"]) builder[name] = (next?: Row) => { op = name; payload = next; return builder; };
    return builder;
  };
  return { state, from, getSession: vi.fn() };
});

vi.mock("lib/supabase/client", () => ({
  default: {
    from: db.from,
    auth: {
      getSession: db.getSession,
      signOut: vi.fn(async () => ({ error: null })),
      onAuthStateChange: (listener: any) => {
        db.state.listeners.add(listener);
        return { data: { subscription: { unsubscribe: () => db.state.listeners.delete(listener) } } };
      },
    },
  },
}));
vi.mock("lib/user-settings/ensureUserRecords", () => ({ ensureUserRecords: vi.fn().mockResolvedValue(undefined) }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/router", () => ({ useRouter: () => ({ query: db.state.query, replace: router.replace }) }));
vi.mock("components/Layout/Container", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("components/ClientOnly", () => ({ default: ({ children }: any) => <>{children}</> }));

import AuthProvider from "contexts/AuthProviderContext";
import AccountPage from "pages/account";

const person = (id: "alice" | "bob", token = `${id}-token`) => ({
  access_token: token,
  user: { id, email: `${id}@example.test`, email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { providers: ["email"] }, user_metadata: { full_name: `${id} sign-in` } },
});
const emit = (event: string, session: any) => act(async () => { [...db.state.listeners].forEach((listener) => listener(event, session)); });
/** Changes the stored session only, as another tab does before its message arrives. */
const store = (session: any) => { db.state.session = session; };
const signInAs = async (id: "alice" | "bob") => { const session = person(id); store(session); await emit("SIGNED_IN", session); };
const signOut = async () => { store(null); await emit("SIGNED_OUT", null); };
const open = async (section = "profile") => {
  db.state.query = { section };
  store(person("alice"));
  return render(<AuthProvider><AccountPage /></AuthProvider>);
};
const deferred = () => { let release!: () => void; const promise = new Promise<void>((resolve) => { release = resolve; }); return { promise, release }; };
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const row = (table: string, id: string) => db.state.rows[table].find((entry) => entry.user_id === id);
const writes = () => db.state.requests.filter((request) => request.op !== "select");
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method && init.method !== "GET");
const failReads = (table: string, id: string) => { db.state.fail = (request) => request.op === "select" && request.table === table && request.filters.user_id === id; };
const formValues = () => [...document.querySelectorAll<HTMLInputElement>("input, textarea")].map((input) => input.value).join("|");

beforeEach(() => {
  Object.assign(db.state, { session: null, requests: [], hold: null, afterTeamRead: null, teamReceipt: null, fail: null, query: {} });
  db.state.listeners.clear();
  db.getSession.mockReset().mockImplementation(async () => ({ data: { session: db.state.session }, error: null }));
  db.state.rows = {
    users: [],
    user_profiles: [
      { user_id: "alice", display_name: "Alice Saved", avatar_url: "https://img.test/alice.png", timezone: "America/Chicago" },
      { user_id: "bob", display_name: "Bob Saved", avatar_url: null, timezone: "America/Denver" },
    ],
    user_settings: [
      { user_id: "alice", league_type: "categories", team_count: 8, draft_order_type: "straight" },
      { user_id: "bob", league_type: "points", team_count: 14, draft_order_type: "snake", scoring_categories: { GOALS: 9 } },
    ],
    user_saved_teams: [
      { id: "alice-team", user_id: "alice", name: "Alice Team", is_default: true, roster_json: { manualNotes: "Alice notes" }, settings_snapshot: {}, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" },
      { id: "alice-second", user_id: "alice", name: "Alice Second", is_default: false, roster_json: {}, settings_snapshot: {}, created_at: "2026-11-02T00:00:00Z", updated_at: "2026-11-02T00:00:00Z" },
      { id: "bob-team", user_id: "bob", name: "Bob Team", is_default: true, roster_json: {}, settings_snapshot: {}, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" },
    ],
    connected_accounts: [{ id: "alice-yahoo", user_id: "alice", provider: "yahoo", status: "connected", updated_at: "2026-11-01T00:00:00Z" }],
    external_leagues: [{ id: "alice-league", user_id: "alice", provider: "yahoo", league_name: "Alice League", external_league_key: "a.l.1" }],
    external_teams: [{ id: "alice-yahoo-team", user_id: "alice", provider: "yahoo", team_name: "Alice Yahoo Team", external_league_id: "alice-league", external_team_key: "a.t.1", team_metadata: {}, roster_snapshot: {} }],
    user_provider_preferences: [],
    provider_sync_runs: [],
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: true, status: 200,
    json: async () => String(url).includes("provider-sync")
      ? { data: { access: { eligible: true, expiresAt: null, reason: "rollout_free" } } }
      : { data: {}, accounts: [], leagues: [], teams: [], message: "done" },
  })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("profile, when the signed-in person changes", () => {
  it("shows a plain error instead of a form when the second person's profile can't be read, and Try again loads theirs", async () => {
    await open(); await screen.findByDisplayValue("Alice Saved");
    failReads("user_profiles", "bob");
    await signInAs("bob"); await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/couldn.t load your profile/i);
    expect(screen.queryByRole("button", { name: "Save Profile" })).toBeNull();
    expect(screen.queryByLabelText("Display Name")).toBeNull();
    expect(document.body.innerHTML).not.toMatch(/Alice/);
    db.state.fail = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByDisplayValue("Bob Saved");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(writes()).toEqual([]);
  });

  it("offers no blank form after signing out and in as someone else when the read fails", async () => {
    await open(); await screen.findByDisplayValue("Alice Saved");
    failReads("user_profiles", "bob");
    await signOut();
    expect(document.body.innerHTML).not.toMatch(/Alice/);
    await signInAs("bob"); await settle();
    expect(screen.queryByRole("button", { name: "Save Profile" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(row("user_profiles", "bob")!.display_name).toBe("Bob Saved");
  });

  it("drops a slow answer that belongs to the previous person", async () => {
    const slow = deferred();
    db.state.hold = (request) => request.table === "user_profiles" && request.filters.user_id === "alice" ? slow.promise : undefined;
    await open(); await settle();
    await signInAs("bob"); await screen.findByDisplayValue("Bob Saved");
    await act(async () => slow.release()); await settle();
    expect(field("Display Name").value).toBe("Bob Saved");
    expect(document.body.innerHTML).not.toMatch(/Alice/);
  });

  it("returns to the first person's own saved details on a quick change there and back", async () => {
    await open(); await screen.findByDisplayValue("Alice Saved");
    type("Display Name", "Alice Draft");
    const slow = deferred();
    db.state.hold = (request) => request.table === "user_profiles" && request.filters.user_id === "bob" ? slow.promise : undefined;
    await signInAs("bob"); await signInAs("alice");
    await screen.findByDisplayValue("Alice Saved");
    await act(async () => slow.release()); await settle();
    expect(field("Display Name").value).toBe("Alice Saved");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await screen.findByText("Profile settings saved.");
    expect(row("user_profiles", "alice")!.display_name).toBe("Alice Saved");
    expect(row("user_profiles", "bob")!.display_name).toBe("Bob Saved");
  });

  it("keeps a save that is under way with the person who started it", async () => {
    await open(); await screen.findByDisplayValue("Alice Saved");
    type("Display Name", "Alice Renamed");
    const slow = deferred();
    db.state.hold = (request) => request.op === "upsert" ? slow.promise : undefined;
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    await signInAs("bob"); await screen.findByDisplayValue("Bob Saved");
    await act(async () => slow.release()); await settle();
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({ actor: "alice", payload: { user_id: "alice", display_name: "Alice Renamed" } });
    expect(screen.queryByText("Profile settings saved.")).toBeNull();
    expect((screen.getByRole("button", { name: "Save Profile" }) as HTMLButtonElement).disabled).toBe(false);
    expect(row("user_profiles", "bob")!.display_name).toBe("Bob Saved");
  });

  it("does not write when the person changes between pressing Save and the write", async () => {
    await open(); await screen.findByDisplayValue("Alice Saved");
    const slow = deferred();
    db.getSession.mockImplementationOnce(async () => { await slow.promise; return { data: { session: db.state.session }, error: null }; });
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await signInAs("bob");
    await act(async () => slow.release()); await settle();
    expect(writes()).toEqual([]);
  });

  it.each(["same page", "return after switching accounts"])("discards a delayed profile save (%s)", async (visit) => {
    await open(); await screen.findByDisplayValue("Alice Saved"); await settle();
    const slow = deferred();
    db.getSession.mockImplementationOnce(async () => { await slow.promise; return { data: { session: db.state.session }, error: null }; });
    const save = (name: string) => {
      type("Display Name", name);
      fireEvent.submit(field("Display Name").closest("form")!);
    };
    save("Earlier");
    if (visit !== "same page") {
      await signInAs("bob"); await screen.findByDisplayValue("Bob Saved");
      await signInAs("alice"); await screen.findByDisplayValue("Alice Saved");
    }
    save("Newer"); await screen.findByText("Profile settings saved.");
    await act(async () => slow.release()); await settle();
    expect(writes().map((request) => request.payload?.display_name)).toEqual(["Newer"]);
    expect(row("user_profiles", "alice")!.display_name).toBe("Newer");
  });

  it.each([["someone else", () => person("bob")], ["nobody", () => null]])("refuses to save when another tab has left %s signed in", async (_who, next) => {
    await open(); await screen.findByDisplayValue("Alice Saved");
    store(next());
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/nothing was changed/i);
    expect(writes()).toEqual([]);
    expect((screen.getByRole("button", { name: "Save Profile" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(["TOKEN_REFRESHED", "SIGNED_IN"])("keeps what the same person is typing on %s, even when their saved avatar changed elsewhere", async (event) => {
    await open(); await screen.findByDisplayValue("Alice Saved"); await settle();
    type("Display Name", "Alice Typing");
    row("user_profiles", "alice")!.avatar_url = "https://img.test/alice-new.png";
    const refreshed = person("alice", "alice-token-2");
    store(refreshed); await emit(event, refreshed); await settle();
    expect(field("Display Name").value).toBe("Alice Typing");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await screen.findByText("Profile settings saved.");
    expect(row("user_profiles", "alice")!.display_name).toBe("Alice Typing");
  });

  it("shows details saved elsewhere again once the person's own typing has been saved", async () => {
    await open(); await screen.findByDisplayValue("Alice Saved"); await settle();
    type("Display Name", "Alice Renamed");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await screen.findByText("Profile settings saved."); await settle();
    row("user_profiles", "alice")!.avatar_url = "https://img.test/alice-new.png";
    await emit("TOKEN_REFRESHED", person("alice", "alice-token-2"));
    await screen.findByDisplayValue("https://img.test/alice-new.png");
    expect(field("Display Name").value).toBe("Alice Renamed");
  });
});

describe("an empty answer that was read without this person's sign-in", () => {
  const sections = [
    ["profile", "user_profiles", "Save Profile"],
    ["league-settings", "user_settings", "Save League Defaults"],
    ["saved-teams", "user_saved_teams", "Save Team"],
  ] as const;
  const saved = () => JSON.stringify(db.state.rows);
  const offersNoForm = (name: string) => {
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name })).toBeNull();
  };

  describe.each([["someone else", () => person("bob")], ["nobody", () => null]])("while %s is signed in", (_who, session) => {
    it.each(sections)("%s: counts as a failed read, and Try again brings the saved details back", async (section, table, name) => {
      failReads(table, "alice"); await open(section); await settle();
      const before = saved(); db.state.fail = null; store(session());
      fireEvent.click(screen.getByRole("button", { name: "Try again" })); await settle();
      offersNoForm(name);
      store(person("alice", "alice-token-2"));
      fireEvent.click(screen.getByRole("button", { name: "Try again" })); await settle();
      expect(screen.getByRole("button", { name })).toBeTruthy();
      if (section === "profile") expect(field("Display Name").value).toBe("Alice Saved");
      if (section === "league-settings") expect(field("League teams").value).toBe("8");
      if (section === "saved-teams") expect(screen.getByText("Alice Team")).toBeTruthy();
      expect(saved()).toBe(before);
    });
  });

  it.each(sections)("%s: counts as a failed read when the person changes just as it is sent", async (section, table, name) => {
    failReads(table, "alice"); await open(section); await settle(); db.state.fail = null;
    db.getSession.mockImplementation(async () => { const session = db.state.session; store(person("bob")); return { data: { session }, error: null }; });
    fireEvent.click(screen.getByRole("button", { name: "Try again" })); await settle();
    offersNoForm(name);
  });

  it.each(sections)("%s: counts as a failed read on the first open", async (section, _table, name) => {
    const { rerender } = render(<AuthProvider><p>waiting</p></AuthProvider>);
    await emit("SIGNED_IN", person("alice"));
    db.state.query = { section }; store(person("bob"));
    rerender(<AuthProvider><AccountPage /></AuthProvider>); await settle();
    offersNoForm(name);
  });

  it("saved-teams: counts as a failed read when only the team list was read for someone else", async () => {
    const { rerender } = await open(); await screen.findByDisplayValue("Alice Saved"); await settle();
    db.state.query = { section: "saved-teams" }; store(person("bob"));
    rerender(<AuthProvider><AccountPage /></AuthProvider>); await settle();
    offersNoForm("Save Team");
  });

  it("still gives a new account its forms", async () => {
    for (const table of ["user_profiles", "user_settings", "user_saved_teams"]) db.state.rows[table] = db.state.rows[table].filter((entry) => entry.user_id !== "alice");
    await open(); await screen.findByDisplayValue("alice sign-in");
    type("Timezone", "America/New_York");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await screen.findByText("Profile settings saved.");
    expect(row("user_profiles", "alice")).toMatchObject({ display_name: "alice sign-in", timezone: "America/New_York" });
    cleanup(); await open("league-settings");
    await screen.findByText(/Site defaults are shown until you save/);
    expect(screen.getByRole("button", { name: "Save League Defaults" })).toBeTruthy();
    cleanup(); await open("saved-teams");
    await screen.findByText(/No saved teams yet/); await settle();
    expect((screen.getByRole("button", { name: "Save Team" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not save an imported team from a team list read for someone else", async () => {
    await open("connected-accounts");
    const button = await screen.findByRole("button", { name: "Save Imported Team" }); await settle();
    db.state.rows.user_saved_teams.push({ id: "alice-imported", user_id: "alice", name: "Imported", provider: "yahoo", external_team_key: "a.t.1", is_default: false, roster_json: {}, settings_snapshot: {}, created_at: "2026-11-03T00:00:00Z", updated_at: "2026-11-03T00:00:00Z" });
    store(person("bob"));
    db.state.hold = (request) => { if (request.table === "user_saved_teams" && request.op === "select") store(person("alice")); };
    fireEvent.click(button); await settle();
    expect(writes()).toEqual([]);
  });

  it("does not replace the default Yahoo team from preferences read for someone else", async () => {
    db.state.rows.user_provider_preferences = [{ user_id: "alice", provider: "yahoo", default_external_team_id: "alice-yahoo-team", default_external_league_id: "alice-league", refresh_on_login: true }];
    const { rerender } = await open(); await screen.findByDisplayValue("Alice Saved"); await settle();
    db.state.hold = (request) => { if (request.table === "external_teams") store(person("bob")); };
    db.state.query = { section: "league-settings" }; rerender(<AuthProvider><AccountPage /></AuthProvider>);
    fireEvent.click(await screen.findByRole("tab", { name: "Yahoo context" })); await settle();
    db.state.hold = null; store(person("alice", "alice-token-2"));
    const select = screen.queryByLabelText("Active Yahoo League");
    if (select) { fireEvent.change(select, { target: { value: "alice-league" } }); await settle(); }
    expect(row("user_provider_preferences", "alice")).toMatchObject({ default_external_team_id: "alice-yahoo-team", refresh_on_login: true });
  });
});

describe("league settings", () => {
  it("offers no editable site defaults when the second person's settings can't be read", async () => {
    await open("league-settings"); await screen.findByLabelText("League Type");
    failReads("user_settings", "bob");
    await signInAs("bob"); await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/couldn.t load your league settings/i);
    expect(screen.queryByRole("button", { name: "Save League Defaults" })).toBeNull();
    db.state.fail = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByLabelText("League Type");
    expect(field("League teams").value).toBe("14");
  });

  it("refuses to save when another tab has changed the person", async () => {
    await open("league-settings"); await screen.findByLabelText("League Type");
    store(person("bob"));
    fireEvent.click(screen.getByRole("button", { name: "Save League Defaults" }));
    await screen.findByText(/nothing was changed/i);
    expect(writes()).toEqual([]);
  });

  it("refuses to change the active Yahoo league when another tab has changed the person", async () => {
    await open("league-settings");
    fireEvent.click(await screen.findByRole("tab", { name: "Yahoo context" }));
    const select = await screen.findByLabelText("Active Yahoo League");
    await settle(); store(person("bob"));
    fireEvent.change(select, { target: { value: "alice-league" } });
    await screen.findByText(/nothing was changed/i);
    expect(writes()).toEqual([]);
  });
});

describe("saved teams", () => {
  const go = async (view: Awaited<ReturnType<typeof open>>, section: string) => {
    db.state.query = { section };
    view.rerender(<AuthProvider><AccountPage /></AuthProvider>);
    await settle();
  };

  it("discards a late return list without waiting for it to show the post-delete list", async () => {
    const view = await open("saved-teams"); await screen.findByText("Alice Second");
    const session = deferred();
    db.getSession.mockImplementationOnce(async () => {
      await session.promise;
      return { data: { session: db.state.session }, error: null };
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[1]);
    await go(view, "profile"); await screen.findByDisplayValue("Alice Saved");
    const visit = deferred();
    db.state.afterTeamRead = vi.fn().mockImplementationOnce(() => visit.promise);
    await go(view, "saved-teams");
    await waitFor(() => expect(db.state.afterTeamRead).toHaveBeenCalledOnce());
    await act(async () => session.release());
    await screen.findByText('"Alice Second" was removed.');
    const ready = !!screen.queryByText("Alice Team") && !(screen.getByRole("button", { name: "Save Team" }) as HTMLButtonElement).disabled;
    await act(async () => visit.release()); await settle();
    expect(screen.queryByText("Alice Second")).toBeNull();
    expect(ready).toBe(true);
    expect(screen.queryByRole("button", { name: "Make Default" })).toBeNull();
    expect(writes().map((r) => [r.actor, r.op, r.filters.id])).toEqual([["alice", "delete", "alice-second"]]);
  });

  it.each(["rows", "error"])("keeps the newer visit when an older post-delete read returns %s", async (answer) => {
    const view = await open("saved-teams"); await screen.findByText("Alice Second");
    const refresh = deferred();
    db.state.afterTeamRead = vi.fn().mockImplementationOnce(async () => {
      await refresh.promise;
      if (answer === "error") throw new Error("late read failed");
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[1]);
    await waitFor(() => expect(db.state.afterTeamRead).toHaveBeenCalledOnce());
    await go(view, "profile"); await screen.findByDisplayValue("Alice Saved");
    row("user_saved_teams", "alice")!.name = "Newer name";
    await go(view, "saved-teams"); await screen.findByText("Newer name");
    await act(async () => refresh.release()); await settle();
    expect(screen.getByText("Newer name")).toBeTruthy();
    expect(screen.queryByText("Alice Team")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(false);
    expect(writes().map((r) => [r.actor, r.op, r.filters.id])).toEqual([["alice", "delete", "alice-second"]]);
  });

  const neutral = "We couldn't load this account's latest details. Refresh the page to continue.";

  describe("action overtaken by a return visit", () => {
    const orders = ["older first", "newer first", "late error"];
    const holdLists = (order: string, failure?: string) => {
      const older = deferred();
      const newer = deferred();
      db.state.afterTeamRead = vi.fn()
        .mockImplementationOnce(async () => {
          await older.promise;
          if (order === "late error") throw new Error("superseded failure");
        })
        .mockImplementationOnce(async () => {
          await newer.promise;
          if (failure === "error") throw new Error("list unavailable");
          if (failure === "missing") return null;
        });
      const release = async (gate: ReturnType<typeof deferred>) => {
        await act(async () => gate.release());
        await settle();
      };
      return {
        captured: (n: number) => waitFor(() => expect(db.state.afterTeamRead).toHaveBeenCalledTimes(n)),
        async resolve() {
          if (order === "older first") {
            await release(older);
            expect(field("Team Name").disabled).toBe(true);
          }
          await release(newer);
          if (order !== "older first") await release(older);
        },
      };
    };

    describe.each(["deleted", "unrelated"])("editing the %s team", (editing) => {
      it.each(orders)("finishes the delete and preserves only the unrelated edit (%s)", async (order) => {
        const teams = db.state.rows.user_saved_teams;
        teams.push({ ...teams[1], id: "alice-third", name: "Alice Third" });
        const view = await open("saved-teams"); await screen.findByText("Alice Third");
        const ownEdit = editing === "deleted";
        fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[ownEdit ? 1 : 2]); await settle();
        type("Team Name", "Unsaved name");
        type("Manual Notes", "Unsaved notes");
        const lists = holdLists(order);
        fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[1]);
        await lists.captured(1);
        await go(view, "profile"); await screen.findByDisplayValue("Alice Saved");
        row("user_saved_teams", "alice")!.name = "Newer team";
        await go(view, "saved-teams"); await lists.captured(2);
        await lists.resolve();
        expect(screen.getByText("Newer team")).toBeTruthy();
        expect(screen.queryByText("Alice Second")).toBeNull();
        expect(field("Team Name").value).toBe(ownEdit ? "" : "Unsaved name");
        expect(field("Manual Notes").value).toBe(ownEdit ? "" : "Unsaved notes");
        expect(!!screen.queryByRole("button", { name: "Update Saved Team" })).toBe(!ownEdit);
        expect(screen.getByText('"Alice Second" was removed.')).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(field("Team Name").disabled).toBe(false);
        expect(writes().map((r) => [r.actor, r.op, r.filters.id])).toEqual([["alice", "delete", "alice-second"]]);
      });
    });

    describe.each(["insert", "update"])("one imported snapshot %s", (operation) => {
      it.each(orders)("uses the successful current list (%s)", async (order) => {
        const teams = db.state.rows.user_saved_teams;
        const imported = { ...teams[1], name: "Earlier snapshot", provider: "yahoo", external_team_key: "a.t.1" };
        const update = operation === "update";
        if (update) teams.push({ ...imported, id: "original" });
        const view = await open("saved-teams"); await screen.findByText("Alice Team");
        await go(view, "connected-accounts");
        const button = await screen.findByRole("button", { name: update ? "Update Saved Team" : "Save Imported Team" });
        // Make the first snapshot imply exactly the wrong operation.
        if (update) teams.pop();
        else teams.push({ ...imported, id: "obsolete" });
        const lists = holdLists(order);
        fireEvent.click(button); await lists.captured(1);
        if (update) teams.push({ ...imported, id: "current" });
        else teams.pop();
        await go(view, "saved-teams"); await lists.captured(2);
        expect(writes()).toEqual([]);
        await lists.resolve();
        expect(writes().map((r) => [r.actor, r.table, r.op, r.filters.id])).toEqual([
          ["alice", "user_saved_teams", operation, update ? "current" : undefined],
        ]);
        const saved = teams.filter((team) => team.external_team_key === "a.t.1");
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ user_id: "alice", name: "Alice Yahoo Team", is_default: false });
        expect(teams.filter((team) => team.is_default).map((team) => team.id)).toEqual(["alice-team", "bob-team"]);
        expect(screen.getByText(update ? /was updated from the latest Yahoo roster snapshot/ : /was saved from Yahoo/)).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(posts()).toEqual([]);
      });
    });

    it("finishes a confirmed deletion when the first good list comes from Try again", async () => {
      const view = await open("saved-teams"); await screen.findByText("Alice Second");
      fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]); await settle();
      const lists = holdLists("newer first", "error");
      fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[1]);
      await lists.captured(1);
      await go(view, "profile"); await go(view, "saved-teams"); await lists.captured(2);
      await lists.resolve();
      expect(screen.queryByRole("button", { name: "Update Saved Team" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText("Alice Team"); await settle();
      expect(field("Team Name").value).toBe("");
      expect(screen.getByText('"Alice Second" was removed.')).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(writes().map((r) => [r.actor, r.op, r.filters.id])).toEqual([["alice", "delete", "alice-second"]]);
    });

    it("retries an import only on request and accepts a confirmed empty list", async () => {
      const view = await open("connected-accounts");
      const button = await screen.findByRole("button", { name: "Save Imported Team" });
      const lists = holdLists("newer first", "missing");
      fireEvent.click(button); await lists.captured(1);
      db.state.rows.user_saved_teams = db.state.rows.user_saved_teams.filter((team) => team.user_id !== "alice");
      await go(view, "saved-teams"); await lists.captured(2);
      await lists.resolve();
      expect(screen.getByRole("alert").textContent).toBe(neutral);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText(/No saved teams yet/);
      await go(view, "connected-accounts");
      expect(writes()).toEqual([]);
      fireEvent.click(await screen.findByRole("button", { name: "Save Imported Team" }));
      await screen.findByText(/was saved from Yahoo/);
      expect(writes().map((r) => [r.actor, r.op, r.payload?.is_default])).toEqual([["alice", "insert", true]]);
      expect(posts()).toEqual([]);
    });

    it.each(["error", "missing", "account changed"])("reports an unusable winning list and never imports (%s)", async (failure) => {
      const view = await open("connected-accounts");
      const button = await screen.findByRole("button", { name: "Save Imported Team" });
      const lists = holdLists("newer first", failure);
      fireEvent.click(button); await lists.captured(1);
      await go(view, "saved-teams"); await lists.captured(2);
      if (failure === "account changed") store(person("bob"));
      await lists.resolve();
      expect(writes()).toEqual([]);
      expect(screen.getByRole("alert").textContent).toBe(neutral);
      expect(screen.queryByText(/was saved from Yahoo/)).toBeNull();
      expect(posts()).toEqual([]);
    });
  });

  it.each(["Edit", "Edit and promote", "Make Default"])("protects the previous default if the target disappeared during %s", async (action) => {
    await open("saved-teams"); await screen.findByText("Alice Second");
    if (action !== "Make Default") {
      fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]); await settle();
      type("Team Name", "Replacement");
      if (action === "Edit and promote") fireEvent.click(field("Set as default team"));
    }
    db.state.rows.user_saved_teams = db.state.rows.user_saved_teams.filter((team) => team.id !== "alice-second");
    fireEvent.click(screen.getByRole("button", { name: action === "Make Default" ? action : "Update Saved Team" }));
    await settle();
    expect(db.state.rows.user_saved_teams.filter((team) => team.is_default).map((team) => team.id)).toEqual(["alice-team", "bob-team"]);
    expect(screen.queryByText(/Saved team updated|is now the default team/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(neutral);
    expect(writes().map((r) => [r.actor, r.filters])).toEqual([["alice", { id: "alice-second", user_id: "alice" }]]);
  });

  it.each(["absent", "duplicate", "other row", "other owner", "wrong default"])("rejects a bad target receipt (%s) before clearing the default", async (fault) => {
    await open("saved-teams"); await screen.findByText("Alice Second");
    db.state.teamReceipt = ([team]) => {
      if (fault === "absent") return null;
      if (fault === "duplicate") return [team, team];
      if (fault === "other row") return [{ ...team, id: "alice-team" }];
      if (fault === "other owner") return [{ ...team, user_id: "bob" }];
      return [{ ...team, is_default: true }];
    };
    fireEvent.click(screen.getByRole("button", { name: "Make Default" })); await settle();
    expect(writes().map((r) => r.filters.id)).toEqual(["alice-second"]);
    expect(db.state.rows.user_saved_teams.filter((team) => team.is_default).map((team) => team.id)).toEqual(["alice-team", "bob-team"]);
    expect(screen.getByRole("alert").textContent).toBe(neutral);
    expect(screen.queryByText(/is now the default team/)).toBeNull();
  });

  it("does not claim an edit when the returned row still has the old name", async () => {
    await open("saved-teams"); await screen.findByText("Alice Second");
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]); await settle();
    type("Team Name", "Replacement");
    db.state.teamReceipt = ([team]) => [{ ...team, name: "Alice Second" }];
    fireEvent.click(screen.getByRole("button", { name: "Update Saved Team" })); await settle();
    expect(screen.queryByText("Saved team updated.")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(neutral);
  });

  it("does not confirm a promotion with no final row returned", async () => {
    await open("saved-teams"); await screen.findByText("Alice Second");
    db.state.teamReceipt = (rows, request) => request.payload?.is_default === true ? [] : rows;
    fireEvent.click(screen.getByRole("button", { name: "Make Default" })); await settle();
    expect(screen.queryByText(/is now the default team/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(neutral);
  });

  it("waits for this visit's list before submitting a team", async () => {
    const view = await open("saved-teams"); await screen.findByText("Alice Team");
    await go(view, "profile");
    const slow = deferred();
    db.state.hold = (request) => request.table === "user_saved_teams" && request.op === "select" ? slow.promise : undefined;
    await go(view, "saved-teams");
    type("Team Name", "New team");
    const button = screen.getByRole("button", { name: "Save Team" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.submit(button.form!); await settle();
    expect(writes()).toEqual([]);
    await act(async () => slow.release()); await settle();
    expect(button.disabled).toBe(false);
  });

  it("keeps the latest connected team list when an older read finishes last", async () => {
    const view = await open(); await settle();
    const slow = deferred();
    const original = db.state.rows.external_teams;
    db.state.hold = (request) => {
      if (request.table !== "external_teams") return;
      db.state.hold = null;
      return slow.promise;
    };
    await go(view, "connected-accounts"); await go(view, "profile");
    db.state.rows.external_teams = original.map((team) => ({ ...team, team_name: "New team" }));
    await go(view, "connected-accounts");
    expect(document.body.textContent).toContain("New team");
    db.state.rows.external_teams = original;
    await act(async () => slow.release()); await settle();
    expect(document.body.textContent).toContain("New team");
    expect(document.body.textContent).not.toContain("Alice Yahoo Team");
  });

  it("clears the previous person's typed team, notes and edit in progress", async () => {
    await open("saved-teams");
    await screen.findByText("Alice Team");
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" }).at(-1)!);
    type("Manual Notes", "Alice private notes"); await settle();
    await signInAs("bob"); await screen.findByText("Bob Team"); await settle();
    expect(formValues()).not.toMatch(/Alice/);
    expect(document.body.innerHTML).not.toMatch(/Alice/);
    expect(screen.getByText("Create Saved Team")).toBeTruthy();
  });

  it.each(["user_saved_teams", "user_settings"])("offers no team form when the second person's %s can't be read", async (table) => {
    await open("saved-teams"); await screen.findByText("Alice Team");
    failReads(table, "bob");
    await signInAs("bob"); await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/couldn.t load/i);
    expect(screen.queryByRole("button", { name: "Save Team" })).toBeNull();
    db.state.fail = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Bob Team");
    expect(screen.getByRole("button", { name: "Save Team" })).toBeTruthy();
  });

  it.each(["Save Team", "Make Default", "Delete"])("refuses %s when another tab has changed the person", async (name) => {
    await open("saved-teams"); await screen.findByText("Alice Team"); await settle();
    type("Team Name", "Alice Third"); fireEvent.click(screen.getByLabelText("Set as default team"));
    store(person("bob"));
    fireEvent.click(screen.getAllByRole("button", { name })[0]);
    await screen.findByText(/nothing was changed/i);
    expect(writes()).toEqual([]);
  });

  it.each(["user_saved_teams", "user_settings"])("can't save a team until %s has loaded", async (table) => {
    const slow = deferred();
    db.state.hold = (request) => request.op === "select" && request.table === table ? slow.promise : undefined;
    await open("saved-teams"); await settle();
    const button = () => screen.getByRole("button", { name: "Save Team" }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    await act(async () => slow.release()); await settle();
    expect(button().disabled).toBe(false);
  });

  it.each([
    { action: "Make Default", expectedDefault: "Alice Second", message: '"Alice Second" is now the default team.', remaining: ["Alice Team", "Alice Second"] },
    { action: "Save Team", expectedDefault: "Alice Fourth", message: "Saved team created.", remaining: ["Alice Team", "Alice Second", "Alice Fourth"] },
    { action: "Delete", expectedDefault: "Alice Team", message: '"Alice Second" was removed.', remaining: ["Alice Team"] },
  ])("finishes $action before accepting a separate deletion", async ({ action, expectedDefault, message, remaining }) => {
    const aliceTeams = () => db.state.rows.user_saved_teams.filter((team) => team.user_id === "alice");
    db.state.rows.user_saved_teams.push({ ...aliceTeams()[1], id: "alice-third", name: "Alice Third" });
    await open("saved-teams"); await screen.findByText("Alice Third"); await settle();
    const buttons = (name: string) => screen.getAllByRole("button", { name }) as HTMLButtonElement[];
    const gate = deferred();
    const pause = vi.fn(async () => {
      await gate.promise;
      return { data: { session: db.state.session }, error: null };
    });
    if (action === "Delete") {
      db.getSession.mockImplementationOnce(pause);
      fireEvent.click(buttons("Delete")[1]);
    } else {
      db.state.hold = (request) => {
        if (request.op === "update" && request.payload?.is_default === false) db.getSession.mockImplementationOnce(pause);
      };
      if (action === "Save Team") {
        type("Team Name", "Alice Fourth");
        fireEvent.click(screen.getByLabelText("Set as default team"));
      }
      fireEvent.click(buttons(action)[0]);
    }
    await waitFor(() => expect(pause).toHaveBeenCalledOnce());
    const locked = ["Delete", "Make Default", "Edit"].flatMap(buttons).every((button) => button.disabled);
    fireEvent.click(buttons("Delete")[2]);
    await act(async () => gate.release()); await settle();

    const defaults = () => aliceTeams().filter((team) => team.is_default).map((team) => team.name);
    expect(defaults()).toEqual([expectedDefault]);
    expect(aliceTeams().map((team) => team.name)).toContain("Alice Third");
    expect(locked).toBe(true);
    expect(screen.getByText(message)).toBeTruthy();
    const third = buttons("Delete")[action === "Delete" ? 1 : 2];
    expect(third.disabled).toBe(false);
    fireEvent.click(third);
    await screen.findByText('"Alice Third" was removed.');
    expect(aliceTeams().map((team) => team.name)).toEqual(remaining);
    expect(defaults()).toEqual([expectedDefault]);
    expect(row("user_saved_teams", "bob")).toMatchObject({ id: "bob-team", is_default: true });
    const operations = writes().map((r) => [r.actor, r.op, r.filters.id, r.payload?.is_default]);
    const initial = action === "Delete" ? [["alice", "delete", "alice-second", undefined]] : [
      ...(action === "Make Default" ? [["alice", "update", "alice-second", undefined]] : []),
      ["alice", "update", "alice-team", false],
      action === "Make Default" ? ["alice", "update", "alice-second", true] : ["alice", "insert", undefined, true],
    ];
    expect(operations).toEqual([...initial, ["alice", "delete", "alice-third", undefined]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("blocks a second team action even before the busy buttons render", async () => {
    await open("saved-teams"); await screen.findByText("Alice Second"); await settle();
    const [first, second] = screen.getAllByRole("button", { name: "Delete" }) as HTMLButtonElement[];
    const edit = screen.getAllByRole("button", { name: "Edit" })[0];
    let clickedBeforeRender = false;
    db.getSession.mockImplementationOnce(async () => {
      clickedBeforeRender = !first.disabled;
      fireEvent.click(edit);
      fireEvent.click(first);
      return { data: { session: db.state.session }, error: null };
    });
    fireEvent.click(second); await settle();
    expect(clickedBeforeRender).toBe(true);
    expect(field("Team Name").value).toBe("");
    expect(writes().map((request) => [request.actor, request.filters.id])).toEqual([["alice", "alice-second"]]);
    expect(screen.getByText('"Alice Second" was removed.')).toBeTruthy();
  });

  it("allows a profile save while a team deletion awaits its session check", async () => {
    const view = await open("saved-teams"); await screen.findByText("Alice Second"); await settle();
    const gate = deferred();
    db.getSession.mockImplementationOnce(async () => { await gate.promise; return { data: { session: db.state.session }, error: null }; });
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[1]);
    await go(view, "profile"); await screen.findByDisplayValue("Alice Saved");
    type("Display Name", "Alice New");
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));
    await screen.findByText("Profile settings saved.");
    await act(async () => gate.release()); await settle();
    expect(writes().map((request) => [request.actor, request.table, request.op])).toEqual([
      ["alice", "user_profiles", "upsert"], ["alice", "user_saved_teams", "delete"],
    ]);
    expect(row("user_profiles", "alice")!.display_name).toBe("Alice New");
    expect(db.state.rows.user_saved_teams.some((team) => team.id === "alice-second")).toBe(false);
  });

  it("does not add a team when the person changes after the old default was cleared", async () => {
    await open("saved-teams"); await screen.findByText("Alice Team"); await settle();
    type("Team Name", "Alice Third"); fireEvent.click(screen.getByLabelText("Set as default team"));
    db.state.hold = (request) => { if (request.op === "update") store(person("bob")); };
    fireEvent.click(screen.getByRole("button", { name: "Save Team" }));
    await screen.findByText(/Refresh the page to continue/i);
    expect(document.body.textContent).not.toMatch(/nothing was changed/i);
    expect(writes().map((request) => request.op)).toEqual(["update"]);
    expect(writes()[0].actor).toBe("alice");
    expect((screen.getByRole("button", { name: "Save Team" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(["alice-second", "alice-team"])("stops part-way when the person changes after writing %s", async (id) => {
    await open("saved-teams"); await screen.findByText("Alice Team"); await settle();
    db.state.hold = (request) => {
      if (request.op === "update" && request.filters.id === id) store(person("bob"));
    };
    fireEvent.click(screen.getByRole("button", { name: "Make Default" }));
    await settle();
    const expected = [["alice", "alice-second"]];
    if (id === "alice-team") expected.push(["alice", "alice-team"]);
    expect(writes().map((r) => [r.actor, r.filters.id])).toEqual(expected);
    expect(document.body.textContent).not.toMatch(/nothing was changed/i);
    expect(screen.getByRole("alert").textContent).toBe(neutral);
    expect(row("user_saved_teams", "bob")!.is_default).toBe(true);
  });
});

describe("Draft Pro", () => {
  const draftPro = { data: { access: { eligible: false, grantingSources: [], capabilities: [], expiresAt: null, verifiedAt: null, reason: "none", providerReadiness: {} }, passInfo: { priceCents: 599, expiresAt: "2027-07-01T04:00:00Z", renewal: "none" }, checkoutAvailability: { available: false, reason: "closed" }, configurationReadiness: {}, purchases: [], refundRequests: [], savedDrafts: [], privateImports: [] } };
  beforeEach(() => { vi.mocked(fetch).mockImplementation(async () => ({ ok: true, status: 200, json: async () => draftPro }) as unknown as Response); });

  it("never redeems a code typed on one person's page for the next", async () => {
    await open("draft-pro");
    fireEvent.change(await screen.findByLabelText("Draft Pro access code"), { target: { value: "ALICE-CODE" } });
    store(person("bob"));
    fireEvent.submit(field("Draft Pro access code").closest("form")!); await settle();
    expect(posts()).toEqual([]);
    await emit("SIGNED_IN", person("bob")); await settle();
    expect(field("Draft Pro access code").value).toBe("");
  });

  it("offers no code box when it opens for one person while another is signed in", async () => {
    const { rerender } = render(<AuthProvider><p>waiting</p></AuthProvider>);
    await emit("SIGNED_IN", person("alice"));
    db.state.query = { section: "draft-pro" }; store(person("bob"));
    rerender(<AuthProvider><AccountPage /></AuthProvider>); await settle();
    const box = screen.queryByLabelText("Draft Pro access code");
    if (box) { fireEvent.change(box, { target: { value: "ALICE-CODE" } }); fireEvent.submit(box.closest("form")!); await settle(); }
    expect(posts()).toEqual([]);
    expect(box).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/different account/);
  });
});

describe("connected accounts", () => {
  it.each(["Refresh Yahoo Data", "Disconnect Yahoo"])("sends nothing for %s when another tab has changed the person", async (name) => {
    await open("connected-accounts");
    const button = await screen.findByRole("button", { name }); await settle();
    store(person("bob"));
    fireEvent.click(button);
    await screen.findByText(/nothing was changed/i);
    expect(posts()).toEqual([]);
  });

  it.each(["Set Default Team", "Save Imported Team"])("writes nothing for %s when another tab has changed the person", async (name) => {
    await open("connected-accounts");
    const button = await screen.findByRole("button", { name }); await settle();
    store(person("bob"));
    fireEvent.click(button);
    await screen.findByText(/nothing was changed|couldn.t load this account/i);
    expect(writes()).toEqual([]);
  });

  it("does not ask for a Yahoo link when another tab has changed the person", async () => {
    db.state.rows.connected_accounts = [];
    await open("connected-accounts");
    const button = await screen.findByRole("button", { name: "Connect Yahoo Fantasy" }); await settle();
    store(person("bob"));
    fireEvent.click(button);
    await screen.findByText(/nothing was changed/i);
    expect(posts()).toEqual([]);
  });

  it("does not ask for a roster when another tab has changed the person", async () => {
    db.state.rows.external_teams.push({ ...db.state.rows.external_teams[0], id: "rival-team", team_name: "Rival Team", external_team_key: "a.t.2", team_metadata: { is_owned: false } });
    await open("connected-accounts");
    const button = await screen.findByRole("button", { name: "View Rival Team roster" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false)); await settle();
    store(person("bob"));
    fireEvent.click(button);
    await screen.findByText(/nothing was changed/i);
    expect(posts()).toEqual([]);
  });

  it.each(["connected-accounts", "league-settings"])("stops the default or active Yahoo team part-way when the person changes (%s)", async (section) => {
    await open(section);
    db.state.hold = (request) => { if (request.op === "upsert") store(person("bob")); };
    if (section === "connected-accounts") {
      const button = await screen.findByRole("button", { name: "Set Default Team" }); await settle();
      fireEvent.click(button);
    } else {
      fireEvent.click(await screen.findByRole("tab", { name: "Yahoo context" }));
      const select = await screen.findByLabelText("Active Yahoo League"); await settle();
      fireEvent.change(select, { target: { value: "alice-league" } });
    }
    await screen.findByText(/Refresh the page to continue/i);
    expect(document.body.textContent).not.toMatch(/nothing was changed/i);
    expect(writes().map((request) => request.table)).toEqual(["user_provider_preferences"]);
  });

  it.each([true, false])("does not write when the person changes while an imported team is being saved (it is the default: %s)", async (isDefault) => {
    if (isDefault) db.state.rows.user_saved_teams.push({ id: "alice-imported", user_id: "alice", name: "Imported", provider: "yahoo", external_team_key: "a.t.1", is_default: true, roster_json: {}, settings_snapshot: {}, created_at: "2026-11-03T00:00:00Z", updated_at: "2026-11-03T00:00:00Z" });
    await open("connected-accounts");
    const button = await screen.findByRole("button", { name: "Save Imported Team" }); await settle();
    let checks = 0; // Before and after the list is read again, then before the first write.
    db.getSession.mockImplementation(async () => { if (++checks === 3) store(person("bob")); return { data: { session: db.state.session }, error: null }; });
    fireEvent.click(button);
    await screen.findByText(/nothing was changed/i);
    expect(writes()).toEqual([]);
  });

  it("does not send the browser to Yahoo when the person changed while the link was being made", async () => {
    db.state.rows.connected_accounts = [];
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    await open("connected-accounts");
    const button = await screen.findByRole("button", { name: "Connect Yahoo Fantasy" }); await settle();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      store(person("bob"));
      return { ok: true, status: 200, json: async () => ({ authorizationUrl: "https://yahoo.test/alice" }) } as Response;
    });
    fireEvent.click(button);
    await screen.findByText(/nothing was changed/i);
    expect(assign).not.toHaveBeenCalled();
  });

  it("clears the previous person's pasted import", async () => {
    await open("connected-accounts");
    fireEvent.click(await screen.findByRole("tab", { name: "ESPN import" }));
    fireEvent.change(await screen.findByLabelText("ESPN import JSON"), { target: { value: "Alice leagues" } });
    await signInAs("bob"); await screen.findByLabelText("ESPN import JSON"); await settle();
    expect(formValues()).not.toMatch(/Alice/);
  });

  it("does not import one person's pasted file for another", async () => {
    await open("connected-accounts");
    fireEvent.click(await screen.findByRole("tab", { name: "ESPN import" }));
    const input = await screen.findByLabelText("ESPN import JSON"); await settle();
    fireEvent.change(input, { target: { value: "{\"leagues\":[]}" } });
    store(person("bob"));
    fireEvent.click(screen.getByRole("button", { name: "Import ESPN Data" }));
    await screen.findByText(/nothing was changed/i);
    expect(posts()).toEqual([]);
  });
});
