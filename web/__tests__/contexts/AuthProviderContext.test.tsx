import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signOut: vi.fn(),
  maybeSingle: vi.fn(),
  profileMaybeSingle: vi.fn(),
  profileEq: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock("lib/supabase/client", () => ({
  default: {
    auth: {
      getSession: authState.getSession,
      onAuthStateChange: authState.onAuthStateChange,
      signOut: authState.signOut,
    },
    from: (table: string) => ({
      select: () => ({
        eq: (column: string, value: string) => {
          if (table === "user_profiles") authState.profileEq(column, value);
          return { maybeSingle: table === "user_profiles" ? authState.profileMaybeSingle : authState.maybeSingle };
        },
      }),
    }),
  },
}));

vi.mock("lib/user-settings/ensureUserRecords", () => ({
  ensureUserRecords: vi.fn().mockResolvedValue(undefined),
}));

import AuthProvider, { useAuth } from "contexts/AuthProviderContext";
import UserMenu from "components/auth/UserMenu";
import AdminPageGate from "components/Admin/AdminPageGate";

function AuthProbe() {
  const { user, isLoading, signOut, refreshProfileAvatar } = useAuth();

  return (
    <div>
      <div>{isLoading ? "loading" : user?.email || "signed-out"}</div>
      <div data-testid="avatar-url">{user?.avatarUrl || "none"}</div>
      <div data-testid="display-name">{user?.displayName ?? "none"}</div>
      <div data-testid="stored-role">{user?.role ?? "none"}</div>
      <UserMenu />
      <button type="button" onClick={() => user && void refreshProfileAvatar(user.id)}>Refresh avatar</button>
      <button type="button" onClick={() => void signOut()}>
        Sign Out
      </button>
    </div>
  );
}

describe("AuthProviderContext", () => {
  beforeEach(() => {
    authState.getSession.mockReset();
    authState.onAuthStateChange.mockReset();
    authState.signOut.mockReset();
    authState.maybeSingle.mockReset();
    authState.profileMaybeSingle.mockReset();
    authState.profileEq.mockReset();
    authState.unsubscribe.mockReset();

    authState.getSession.mockResolvedValue({
      data: {
        session: {
          user: {
            id: "user-1",
            email: "tim@example.com",
            email_confirmed_at: "2026-07-14T00:00:00.000Z",
            user_metadata: { full_name: "Tim Tester", avatar_url: "https://fixture.test/metadata.png" },
            app_metadata: { providers: ["google"] },
          },
        },
      },
    });
    authState.onAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: authState.unsubscribe } },
    });
    authState.maybeSingle.mockResolvedValue({ data: null, error: null });
    authState.profileMaybeSingle.mockResolvedValue({ data: null, error: null });
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("preserves social_editor as its own role while admin pages remain prohibited", async () => {
    authState.maybeSingle.mockResolvedValue({ data: { role: "social_editor" }, error: null });
    render(<AuthProvider><AuthProbe /><AdminPageGate><p>Administrator tools</p></AdminPageGate></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("stored-role").textContent).toBe("social_editor"));
    expect(screen.queryByText("Administrator tools")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("not an administrator");
  });

  it("ignores editable metadata roles and unrecognized stored roles", async () => {
    const session = (await authState.getSession()).data.session;
    session.user.user_metadata.role = "admin";
    session.user.app_metadata.role = "social_editor";
    authState.maybeSingle.mockResolvedValue({ data: { role: "developer" }, error: null });
    render(<AuthProvider><AuthProbe /></AuthProvider>);
    await screen.findByText("tim@example.com");
    expect(screen.getByTestId("stored-role").textContent).toBe("none");
  });

  it.each(["returned", "rejected"])("withdraws a previously known role on a %s lookup failure", async mode => {
    authState.maybeSingle.mockResolvedValue({ data: { role: "social_editor" }, error: null });
    render(<AuthProvider><AuthProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("stored-role").textContent).toBe("social_editor"));
    if (mode === "returned") authState.maybeSingle.mockResolvedValueOnce({ data: { role: "social_editor" }, error: new Error("unavailable") });
    else authState.maybeSingle.mockRejectedValueOnce(new Error("unavailable"));
    const session = (await authState.getSession()).data.session;
    await act(async () => authState.onAuthStateChange.mock.calls[0][0]("TOKEN_REFRESHED", session));
    await waitFor(() => expect(screen.getByTestId("stored-role").textContent).toBe("none"));
  });

  it("ignores an older same-user role grant that resolves after a newer denial", async () => {
    authState.maybeSingle.mockResolvedValue({ data: { role: "social_editor" }, error: null });
    render(<AuthProvider><AuthProbe /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("stored-role").textContent).toBe("social_editor"));
    let resolve!: (value: any) => void;
    authState.maybeSingle.mockReturnValueOnce(new Promise(res => { resolve = res; }));
    const session = (await authState.getSession()).data.session;
    const sync = authState.onAuthStateChange.mock.calls[0][0];
    await act(async () => sync("TOKEN_REFRESHED", session));
    authState.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    await act(async () => sync("TOKEN_REFRESHED", session));
    await waitFor(() => expect(screen.getByTestId("stored-role").textContent).toBe("none"));
    await act(async () => resolve({ data: { role: "social_editor" }, error: null }));
    expect(screen.getByTestId("stored-role").textContent).toBe("none");
  });

  function renderProvider() {
    return render(<AuthProvider><AuthProbe /></AuthProvider>);
  }

  function deferredProfile() {
    let resolve!: (value: { data: { display_name?: string | null; avatar_url: string | null } | null; error: null }) => void;
    const promise = new Promise<{ data: { display_name?: string | null; avatar_url: string | null } | null; error: null }>(res => { resolve = res; });
    return { promise, resolve };
  }

  it("prefers a trimmed saved avatar and preserves the broken-image initials fallback", async () => {
    authState.profileMaybeSingle.mockResolvedValue({ data: { avatar_url: "  https://fixture.test/profile.png  " }, error: null });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/profile.png"));
    expect(authState.profileEq).toHaveBeenCalledWith("user_id", "user-1");
    expect(screen.getByRole("img").getAttribute("src")).toBe("https://fixture.test/profile.png");
    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("TT")).toBeTruthy();
  });

  it.each([null, { avatar_url: null }, { avatar_url: "   " }])("uses metadata when the profile avatar is absent: %j", async (data) => {
    authState.profileMaybeSingle.mockResolvedValue({ data, error: null });
    renderProvider();
    await screen.findByText("tim@example.com");
    await waitFor(() => expect(authState.profileMaybeSingle).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/metadata.png");
  });

  it.each(["response", "rejection"])("retains the displayed avatar after a profile read %s error", async (failure) => {
    authState.profileMaybeSingle.mockResolvedValueOnce({ data: { avatar_url: "https://fixture.test/saved.png" }, error: null });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/saved.png"));
    if (failure === "response") authState.profileMaybeSingle.mockResolvedValueOnce({ data: null, error: { message: "Unavailable" } });
    else authState.profileMaybeSingle.mockRejectedValueOnce(new Error("Unavailable"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" })));
    expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/saved.png");
  });

  it("uses picture metadata when there is no saved avatar or avatar_url", async () => {
    const session = (await authState.getSession()).data.session;
    session.user.user_metadata = { full_name: "Tim Tester", picture: "https://fixture.test/picture.png" };
    authState.getSession.mockResolvedValue({ data: { session } });
    renderProvider();
    await screen.findByText("tim@example.com");
    expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/picture.png");
  });

  it("keeps the saved avatar during a same-user session event whose profile read fails", async () => {
    authState.profileMaybeSingle.mockResolvedValueOnce({ data: { avatar_url: "https://fixture.test/saved.png" }, error: null });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/saved.png"));
    authState.profileMaybeSingle.mockResolvedValueOnce({ data: null, error: { message: "Unavailable" } });
    const session = (await authState.getSession()).data.session;
    await act(async () => authState.onAuthStateChange.mock.calls[0][0]("TOKEN_REFRESHED", session));
    expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/saved.png");
  });

  it("ignores an older refresh that finishes after the latest refresh", async () => {
    renderProvider();
    await screen.findByText("tim@example.com");
    const older = deferredProfile();
    authState.profileMaybeSingle.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ data: { avatar_url: "https://fixture.test/latest.png" }, error: null });
    fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" }));
    await waitFor(() => expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/latest.png"));
    await act(async () => older.resolve({ data: { avatar_url: "https://fixture.test/older.png" }, error: null }));
    expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/latest.png");
  });

  it("ignores a previous account's profile response after switching accounts", async () => {
    const old = deferredProfile();
    authState.profileMaybeSingle.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: { avatar_url: "https://fixture.test/morgan.png" }, error: null });
    renderProvider();
    await screen.findByText("tim@example.com");
    const sync = authState.onAuthStateChange.mock.calls[0][0];
    await act(async () => sync("SIGNED_IN", { user: { id: "user-2", email: "morgan@example.test", user_metadata: { full_name: "Morgan Example" }, app_metadata: {} } }));
    await waitFor(() => expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/morgan.png"));
    await act(async () => old.resolve({ data: { avatar_url: "https://fixture.test/tim.png" }, error: null }));
    expect(screen.getByRole("img", { name: "Morgan Example" }).getAttribute("src")).toBe("https://fixture.test/morgan.png");
    expect(screen.queryByText("tim@example.com")).toBeNull();
  });

  it("ignores a pending avatar response after local sign-out", async () => {
    const old = deferredProfile();
    authState.profileMaybeSingle.mockReturnValueOnce(old.promise);
    authState.signOut.mockResolvedValue({ error: null });
    renderProvider();
    await screen.findByText("tim@example.com");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign Out" })));
    await act(async () => old.resolve({ data: { avatar_url: "https://fixture.test/tim.png" }, error: null }));
    expect(screen.getByTestId("avatar-url").textContent).toBe("none");
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("signed-out")).toBeTruthy();
  });

  describe("saved display name", () => {
    const name = () => screen.getByTestId("display-name").textContent;
    const saved = (display_name: string | null) => ({ data: { display_name, avatar_url: null }, error: null });
    const morgan = { user: { id: "user-2", email: "morgan@example.test", user_metadata: { full_name: "Morgan Example" }, app_metadata: {} } };

    it("shows a trimmed saved name in the menu, as a reload would", async () => {
      authState.profileMaybeSingle.mockResolvedValue(saved("  Timmy  "));
      renderProvider();
      await waitFor(() => expect(name()).toBe("Timmy"));
      fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
      expect(screen.getByRole("button", { name: "Open account menu" }).title).toBe("Timmy");
    });

    it("updates after a save, and returns to the sign-in name when the saved one is emptied", async () => {
      authState.profileMaybeSingle.mockResolvedValueOnce(saved("Timmy"));
      renderProvider();
      await waitFor(() => expect(name()).toBe("Timmy"));
      authState.profileMaybeSingle.mockResolvedValueOnce(saved("New Name"));
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" })));
      expect(name()).toBe("New Name");
      authState.profileMaybeSingle.mockResolvedValueOnce(saved(null));
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" })));
      expect(name()).toBe("Tim Tester");
    });

    it.each([null, "", "   "])("uses the sign-in name when the saved name is %j", async (value) => {
      authState.profileMaybeSingle.mockResolvedValue(saved(value));
      renderProvider();
      await screen.findByText("tim@example.com");
      await waitFor(() => expect(authState.profileMaybeSingle).toHaveBeenCalledTimes(1));
      expect(name()).toBe("Tim Tester");
    });

    it("keeps the saved name through a token refresh whose profile read fails", async () => {
      authState.profileMaybeSingle.mockResolvedValueOnce(saved("Timmy"));
      renderProvider();
      await waitFor(() => expect(name()).toBe("Timmy"));
      authState.profileMaybeSingle.mockResolvedValueOnce({ data: null, error: { message: "Unavailable" } });
      const session = (await authState.getSession()).data.session;
      await act(async () => authState.onAuthStateChange.mock.calls[0][0]("TOKEN_REFRESHED", session));
      expect(name()).toBe("Timmy");
    });

    it("never shows one person's saved name for another", async () => {
      const seen: (string | null)[] = [];
      authState.profileMaybeSingle.mockResolvedValueOnce(saved("Timmy"));
      renderProvider();
      await waitFor(() => expect(name()).toBe("Timmy"));
      const late = deferredProfile();
      const morgans = deferredProfile();
      authState.profileMaybeSingle.mockReturnValueOnce(late.promise).mockReturnValueOnce(morgans.promise);
      fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" }));
      await act(async () => authState.onAuthStateChange.mock.calls[0][0]("SIGNED_IN", morgan));
      seen.push(name()); // the switch itself, before Morgan's profile arrives
      await act(async () => late.resolve(saved("Timmy")));
      seen.push(name()); // the previous person's answer arrives late
      await act(async () => morgans.resolve(saved("Mo")));
      seen.push(name());
      expect(seen).toEqual(["Morgan Example", "Morgan Example", "Mo"]);
    });

    it("shows no name after sign-out, even when the answer arrives late", async () => {
      const late = deferredProfile();
      authState.profileMaybeSingle.mockReturnValueOnce(late.promise);
      authState.signOut.mockResolvedValue({ error: null });
      renderProvider();
      await screen.findByText("tim@example.com");
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign Out" })));
      await act(async () => late.resolve(saved("Timmy")));
      expect(name()).toBe("none");
      expect(screen.queryByText("Timmy")).toBeNull();
    });
  });

  it("does not let a refresh scoped to a previous user read the new user's profile", async () => {
    const session = (await authState.getSession()).data.session;
    let refresh!: (userId: string) => Promise<void>;
    function CaptureRefresh() { refresh = useAuth().refreshProfileAvatar; return null; }
    render(<AuthProvider><AuthProbe /><CaptureRefresh /></AuthProvider>);
    await screen.findByText("tim@example.com");
    const sync = authState.onAuthStateChange.mock.calls[0][0];
    await act(async () => sync("SIGNED_IN", { user: { ...session.user, id: "user-2", email: "morgan@example.test" } }));
    const calls = authState.profileMaybeSingle.mock.calls.length;
    await act(async () => refresh("user-1"));
    expect(authState.profileMaybeSingle).toHaveBeenCalledTimes(calls);
  });

  it("fails closed to signed out and clears only targeted auth state when local sign-out rejects", async () => {
    authState.signOut.mockRejectedValue(
      new Error("Invalid or expired session"),
    );
    window.localStorage.setItem("sb-fhfh-auth-token", "stale");
    window.sessionStorage.setItem("sb-fhfh-code-verifier", "stale");
    window.localStorage.setItem("unrelated-app-session", "preserve-me");

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText("tim@example.com")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Sign Out" }));

    await waitFor(() => {
      expect(screen.getByText("signed-out")).toBeTruthy();
    });
    expect(authState.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(window.localStorage.getItem("sb-fhfh-auth-token")).toBeNull();
    expect(window.sessionStorage.getItem("sb-fhfh-code-verifier")).toBeNull();
    expect(window.localStorage.getItem("unrelated-app-session")).toBe(
      "preserve-me",
    );
  });
  it.each(["resolves", "rejects", "times out"])("clears only the exact in-season cancellation key when sign-out %s with no billing panel mounted", async (outcome) => {
    if (outcome === "resolves") authState.signOut.mockResolvedValue({ error: null });
    if (outcome === "rejects") authState.signOut.mockRejectedValue(new Error("Invalid or expired session"));
    if (outcome === "times out") authState.signOut.mockReturnValue(new Promise(() => undefined));
    const pending = JSON.stringify({ ownerId: "user-1", requests: { sub_fixture: { requestId: "11111111-2222-4333-8444-555555555555", savedAt: Date.now() } } });
    window.sessionStorage.setItem("fhfh:in-season-cancellation:v1", pending);
    window.sessionStorage.setItem("FHFH:In-Season-Cancellation:V1", pending);
    window.sessionStorage.setItem("fhfh:in-season-cancellation:v2", "preserve-me");
    window.sessionStorage.setItem("fhfh:in-season-cancellation:v1:draft", "preserve-me");
    window.sessionStorage.setItem("x-fhfh:in-season-cancellation:v1", "preserve-me");
    window.localStorage.setItem("manual-plan-fixture", "preserve-me");
    renderProvider();
    await screen.findByText("tim@example.com");
    if (outcome === "times out") vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Sign Out" }));
      if (outcome === "times out") {
        await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
        expect(window.sessionStorage.getItem("fhfh:in-season-cancellation:v1")).toBe(pending);
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      }
    } finally { vi.useRealTimers(); }
    await waitFor(() => expect(window.sessionStorage.getItem("fhfh:in-season-cancellation:v1")).toBeNull());
    expect(window.sessionStorage.getItem("FHFH:In-Season-Cancellation:V1")).toBeNull();
    expect(screen.getByText("signed-out")).toBeTruthy();
    expect(authState.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(window.sessionStorage.getItem("fhfh:in-season-cancellation:v2")).toBe("preserve-me");
    expect(window.sessionStorage.getItem("fhfh:in-season-cancellation:v1:draft")).toBe("preserve-me");
    expect(window.sessionStorage.getItem("x-fhfh:in-season-cancellation:v1")).toBe("preserve-me");
    expect(window.localStorage.getItem("manual-plan-fixture")).toBe("preserve-me");
  });

  it("reviewer: ignores initial session resolving after account switch", async () => {
    const oldSession = (await authState.getSession()).data.session;
    let resolve!: (value: any) => void;
    authState.getSession.mockReturnValue(new Promise(res => { resolve = res; }));
    authState.profileMaybeSingle.mockResolvedValue({ data: { avatar_url: "https://fixture.test/saved.png" }, error: null });
    renderProvider();
    await act(async () => authState.onAuthStateChange.mock.calls[0][0]("SIGNED_IN", { user: { ...oldSession.user, id: "user-2", email: "morgan@example.test" } }));
    expect(screen.getByText("morgan@example.test")).toBeTruthy();
    await act(async () => resolve({ data: { session: oldSession } }));
    expect(screen.queryByText("tim@example.com")).toBeNull();
    expect(screen.getByText("morgan@example.test")).toBeTruthy();
  });

  it("reviewer: ignores initial session resolving after sign-out event", async () => {
    const oldSession = (await authState.getSession()).data.session;
    let resolve!: (value: any) => void;
    authState.getSession.mockReturnValue(new Promise(res => { resolve = res; }));
    renderProvider();
    await act(async () => authState.onAuthStateChange.mock.calls[0][0]("SIGNED_OUT", null));
    expect(screen.getByText("signed-out")).toBeTruthy();
    await act(async () => resolve({ data: { session: oldSession } }));
    expect(screen.getByText("signed-out")).toBeTruthy();
    expect(screen.getByTestId("avatar-url").textContent).toBe("none");
  });

  it("reviewer: ignores initial session rejection after account switch", async () => {
    const oldSession = (await authState.getSession()).data.session;
    let reject!: (error: Error) => void;
    authState.getSession.mockReturnValue(new Promise((_res, rej) => { reject = rej; }));
    renderProvider();
    await act(async () => authState.onAuthStateChange.mock.calls[0][0]("SIGNED_IN", { user: { ...oldSession.user, id: "user-2", email: "morgan@example.test" } }));
    expect(screen.getByText("morgan@example.test")).toBeTruthy();
    await act(async () => reject(new Error("stale session lookup failure")));
    expect(screen.getByText("morgan@example.test")).toBeTruthy();
  });

  it("ignores initial session resolution after explicit local sign-out without an auth event", async () => {
    const oldSession = (await authState.getSession()).data.session;
    let resolve!: (value: any) => void;
    authState.getSession.mockReturnValue(new Promise(res => { resolve = res; }));
    authState.signOut.mockResolvedValue({ error: null });
    renderProvider();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign Out" })));
    await act(async () => resolve({ data: { session: oldSession } }));
    expect(screen.getByText("signed-out")).toBeTruthy();
    expect(screen.getByTestId("avatar-url").textContent).toBe("none");
  });

  it.each([null, { avatar_url: null }, { avatar_url: " " }])("reviewer: removes a previously saved avatar after a null/deleted read: %j", async (data) => {
    authState.profileMaybeSingle.mockResolvedValueOnce({ data: { avatar_url: "https://fixture.test/saved.png" }, error: null });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/saved.png"));
    authState.profileMaybeSingle.mockResolvedValueOnce({ data, error: null });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" })));
    expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/metadata.png");
  });

  it("reviewer: an old same-user session response cannot replace a new session avatar", async () => {
    renderProvider();
    await screen.findByText("tim@example.com");
    const old = deferredProfile();
    authState.profileMaybeSingle.mockReturnValueOnce(old.promise);
    fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" }));
    const session = (await authState.getSession()).data.session;
    await act(async () => authState.onAuthStateChange.mock.calls[0][0]("SIGNED_OUT", null));
    authState.profileMaybeSingle.mockResolvedValueOnce({ data: { avatar_url: "https://fixture.test/new-session.png" }, error: null });
    await act(async () => authState.onAuthStateChange.mock.calls[0][0]("SIGNED_IN", session));
    await act(async () => old.resolve({ data: { avatar_url: "https://fixture.test/old-session.png" }, error: null }));
    expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/new-session.png");
  });

  it("reviewer: latest failed refresh retains saved avatar and rejects older success", async () => {
    authState.profileMaybeSingle.mockResolvedValueOnce({ data: { avatar_url: "https://fixture.test/saved.png" }, error: null });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/saved.png"));
    const old = deferredProfile();
    authState.profileMaybeSingle.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: null, error: { message: "Unavailable" } });
    fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh avatar" })));
    await act(async () => old.resolve({ data: { avatar_url: "https://fixture.test/older.png" }, error: null }));
    expect(screen.getByTestId("avatar-url").textContent).toBe("https://fixture.test/saved.png");
  });

});
