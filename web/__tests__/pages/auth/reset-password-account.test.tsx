import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One browser with one stored session, as every tab shares it. Made-up people. */
const browser = vi.hoisted(() => {
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=/g, "");
  let count = 0;
  const person = (id: string, sessionId = `session-${++count}`) => ({
    access_token: `${encode({ alg: "HS256" })}.${encode({ sub: id, session_id: sessionId })}.made-up-${count}`,
    expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id, email: `${id}@example.test` },
  });
  type Session = ReturnType<typeof person> | null;
  const state = { stored: null as Session, listeners: new Set<(event: string, session: Session) => void>(), links: new Map<string, string>(), setSession: vi.fn(), replace: vi.fn(), refused: false };
  return { person, state };
});

vi.mock("next/link", () => ({ default: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));
vi.mock("next/router", () => { const router = { isReady: true, query: {}, replace: browser.state.replace }; return { useRouter: () => router }; });
vi.mock("lib/supabase/client", () => {
  const { person, state } = browser;
  const open = async (link: string, event: string, extra = {}) => {
    const id = state.links.get(link);
    state.links.delete(link);
    if (!id) return { data: { session: null, user: null }, error: new Error("invalid link") };
    state.stored = person(id);
    state.listeners.forEach((listener) => listener(event, state.stored));
    return { data: { session: state.stored, user: state.stored.user, ...extra }, error: null };
  };
  return { default: { auth: {
    getSession: async () => { if (state.refused) throw new Error("storage"); return { data: { session: state.stored }, error: null }; },
    exchangeCodeForSession: (code: string) => open(code, "SIGNED_IN", { redirectType: code.startsWith("sign-in") ? null : "PASSWORD_RECOVERY" }),
    verifyOtp: ({ token_hash, type }: any) => open(token_hash, type === "recovery" ? "PASSWORD_RECOVERY" : "SIGNED_IN"),
    setSession: state.setSession,
    onAuthStateChange: (listener: any) => {
      state.listeners.add(listener);
      // The real client tells each new listener the stored session.
      queueMicrotask(() => listener("INITIAL_SESSION", state.stored));
      return { data: { subscription: { unsubscribe: () => state.listeners.delete(listener) } } };
    },
  } } };
});

import supabase from "lib/supabase/client";
import { takeHandedOverRecovery } from "lib/supabase/password-recovery";
import AuthCallbackPage from "pages/auth/callback";
import ResetPasswordPage from "pages/auth/reset-password";

const { person, state } = browser;
const LINK = "?code=ann-link";
const heard = (event: string, session = state.stored) => act(async () => { state.listeners.forEach((listener) => listener(event, session)); });
const visit = (address: string) => { window.history.replaceState({}, "", `/auth/reset-password${address}`); return render(<ResetPasswordPage />); };
const formFor = async (id: string) => waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Account").value).toBe(`${id}@example.test`));
const closed = async (reason: RegExp) => {
  expect((await screen.findByText(reason)).getAttribute("role")).toBe("alert");
  expect([screen.queryByLabelText("New Password"), screen.queryByLabelText("Account"), screen.queryByRole("button")]).toEqual([null, null, null]);
  expect(document.body.innerHTML).not.toMatch(/example\.test|supersecret1/);
};
const NO_LINK = /^Open the link in your reset email/, LEFT = /^This form is closed because the account/, DEAD = /reset link/;
const type = (value = "supersecret1") => ["New Password", "Confirm Password"].forEach((label) => fireEvent.change(screen.getByLabelText(label), { target: { value } }));
const send = () => fireEvent.click(screen.getByRole("button", { name: "Update Password" }));
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
const updated = (id: string) => screen.findByText(`Password updated for ${id}@example.test.`);
const accounts = () => vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(atob((init!.headers as Record<string, string>).Authorization.split(".")[1])).sub);
const answer = () => { let give!: (value: unknown) => void; vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { give = resolve; }))); return (value: unknown) => act(async () => give(value)); };
const good = { ok: true, text: async () => "{}" };

describe("Reset password account", () => {
  beforeEach(() => {
    state.stored = null; state.refused = false; state.listeners.clear(); state.setSession.mockReset(); state.replace.mockReset();
    state.links = new Map([["ann-link", "ann"], ["bob-link", "bob"], ["ann-link-2", "ann"], ["sign-in-ann", "ann"]]);
    window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => good));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  describe("opens for a verified reset link", () => {
    it.each([["code", LINK], ["token hash", "?token_hash=ann-link&type=recovery"]])("first try, whoever was signed in before (%s)", async (_kind, address) => {
      state.stored = person("bob"); visit(address); await formFor("ann"); type(); send();
      expect(await updated("ann")).toBeTruthy(); expect(accounts()).toEqual(["ann"]);
      expect(screen.queryByLabelText("New Password")).toBeNull();
    });
    it("in strict mode", async () => {
      window.history.replaceState({}, "", `/auth/reset-password${LINK}`); render(<StrictMode><ResetPasswordPage /></StrictMode>);
      await formFor("ann"); type(); send(); await updated("ann"); expect(accounts()).toEqual(["ann"]);
    });
    it.each([["code", "?code=ann-link&type=recovery"], ["code without a type", LINK], ["token hash", "?token_hash=ann-link&type=recovery"]])("handed over by the callback page, once (%s)", async (_kind, address) => {
      window.history.replaceState({}, "", `/auth/callback${address}`); render(<StrictMode><AuthCallbackPage /></StrictMode>);
      await waitFor(() => expect(state.replace).toHaveBeenCalledWith("/auth/reset-password?next=%2F")); cleanup();
      visit("?next=%2F"); await formFor("ann"); type(); send(); await updated("ann"); expect(accounts()).toEqual(["ann"]); cleanup();
      visit("?next=%2F"); await closed(NO_LINK);
    });
  });

  describe("stays closed without one", () => {
    it.each([["", NO_LINK], ["?type=recovery", NO_LINK], ["?next=%2Faccount", NO_LINK], ["#type=recovery", NO_LINK],
      ["?code=spent", DEAD], ["?token_hash=spent&type=recovery", DEAD], ["?token_hash=ann-link&type=signup", DEAD], ["?token_hash=ann-link", DEAD],
      ["#access_token=ann-link&refresh_token=r&type=recovery", DEAD], ["#access_token=ann-link&type=recovery", DEAD],
      ["?error=access_denied&error_code=otp_expired&error_description=expired", DEAD], ["#error=access_denied&error_code=otp_expired&error_description=expired", DEAD],
      ["?code=sign-in-ann", DEAD], ["?code=sign-in-ann&type=recovery", DEAD],
    ])("existing session, address %j", async (address, reason) => {
      state.stored = person("bob"); visit(address); await closed(reason);
      await heard("SIGNED_IN"); await heard("PASSWORD_RECOVERY"); await settle();
      await closed(reason); expect(fetch).not.toHaveBeenCalled(); expect(state.setSession).not.toHaveBeenCalled();
    });
    it("nobody signed in", async () => { visit(""); await closed(NO_LINK); });
    it.each(["?code=sign-in-ann&type=recovery", "#access_token=a&refresh_token=r&type=recovery"])("the callback page hands nothing over for %j", async (address) => {
      window.history.replaceState({}, "", `/auth/callback${address}`); render(<AuthCallbackPage />);
      expect(await screen.findByRole("heading", { name: "Let's try that again" })).toBeTruthy(); expect(state.setSession).not.toHaveBeenCalled(); cleanup();
      visit(""); await closed(NO_LINK);
    });
    it("a reload, or coming back to the page, needs a new link", async () => {
      visit(LINK); await formFor("ann"); type(); cleanup();
      visit(""); await closed(NO_LINK); expect(screen.getByText(NO_LINK).textContent).toMatch(/request a new reset email/i); cleanup();
      visit("?code=ann-link-2"); await formFor("ann"); type();
      const back = new Event("pageshow"); Object.defineProperty(back, "persisted", { value: true }); await act(async () => { window.dispatchEvent(back); });
      await closed(NO_LINK); expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe("closes when the account changes before Update", () => {
    it.each([["another account", () => person("bob")], ["the same account, signed in again", () => person("ann")], ["nobody", () => null]])("to %s, heard", async (_label, next) => {
      visit(LINK); await formFor("ann"); type(); state.stored = next(); await heard("SIGNED_IN"); await closed(LEFT); expect(fetch).not.toHaveBeenCalled();
    });
    it.each([["another account", () => person("bob")], ["the same account, signed in again", () => person("ann")], ["nobody", () => null]])("to %s, not heard", async (_label, next) => {
      visit(LINK); await formFor("ann"); type(); state.stored = next(); send(); await closed(LEFT); expect(fetch).not.toHaveBeenCalled();
    });
    it("while the link is still being checked", async () => {
      visit(LINK); state.stored = person("bob"); await settle();
      if (screen.queryByRole("button", { name: "Update Password" })) { type(); send(); }
      await settle(); expect(accounts()).not.toContain("bob");
    });
    it("cannot be reopened by the first account returning", async () => {
      visit(LINK); await formFor("ann"); const ann = state.stored; state.stored = person("bob"); await heard("SIGNED_IN"); await closed(LEFT);
      state.stored = ann; await heard("PASSWORD_RECOVERY"); await settle(); await closed(LEFT);
    });
    it("when the stored session can't be read", async () => { visit(LINK); await formFor("ann"); type(); state.refused = true; send(); await closed(LEFT); expect(fetch).not.toHaveBeenCalled(); });
    it("but not for a refresh, or an old notice that is no longer true", async () => {
      visit(LINK); await formFor("ann"); type(); const { session_id } = JSON.parse(atob(state.stored!.access_token.split(".")[1]));
      state.stored = person("ann", session_id); await heard("TOKEN_REFRESHED"); await heard("SIGNED_IN", person("bob")); await settle();
      send(); await updated("ann"); expect(accounts()).toEqual(["ann"]);
    });
    it("after ten minutes", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true }); visit(LINK); await formFor("ann"); type();
      await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000); });
      await closed(/^This reset has timed out/); expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe("while the last session check waits", () => {
    const pause = () => {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => { release = resolve; });
      return { promise, release };
    };

    it.each(["expired", "restored", "unmounted"])("does not send from a form that is %s", async (reason) => {
      const start = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(start);
      visit(LINK); await formFor("ann"); type();
      const wait = pause();
      const read = supabase.auth.getSession;
      vi.spyOn(supabase.auth, "getSession").mockImplementationOnce(async () => { await wait.promise; return read(); });
      send();
      if (reason === "expired") clock.mockReturnValue(start + 600_000);
      if (reason === "unmounted") cleanup();
      if (reason === "restored") act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
      await act(async () => wait.release()); await settle();
      expect(fetch).not.toHaveBeenCalled();
      if (reason !== "unmounted") await closed(reason === "expired" ? /^This reset has timed out/ : NO_LINK);
    });

    it("does not change the route or hand over a recovery from a callback that was left", async () => {
      const wait = pause();
      const exchange = supabase.auth.exchangeCodeForSession;
      vi.spyOn(supabase.auth, "exchangeCodeForSession").mockImplementationOnce(async (code) => { await wait.promise; return exchange(code); });
      window.history.replaceState({}, "", `/auth/callback${LINK}`);
      render(<AuthCallbackPage />); cleanup();
      await act(async () => wait.release()); await settle();
      const recovery = takeHandedOverRecovery();
      expect(state.replace).not.toHaveBeenCalled();
      expect(recovery).toBeNull();
    });
  });

  it.each([true, false])("keeps a restored form closed after a late answer (success %s)", async (ok) => {
    const give = answer();
    visit(LINK); await formFor("ann"); type(); send();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
    await closed(NO_LINK);
    await give({ ...good, ok }); await settle();
    await closed(NO_LINK);
    expect(accounts()).toEqual(["ann"]);
  });

  describe("while the change is on its way", () => {
    it("keeps to its own account and says whose password changed", async () => {
      const give = answer(); visit(LINK); await formFor("ann"); type(); send(); await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      state.stored = person("bob"); await heard("SIGNED_IN"); await settle(); expect(screen.queryByText(LEFT)).toBeNull();
      await give(good); expect(await updated("ann")).toBeTruthy(); expect(accounts()).toEqual(["ann"]);
    });
    it("closes after a failed answer if the account has changed", async () => {
      const give = answer(); visit(LINK); await formFor("ann"); type(); send(); await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      state.stored = person("bob"); await heard("SIGNED_IN"); await give({ ok: false, status: 400, text: async () => JSON.stringify({ msg: "Choose a stronger password." }) });
      await closed(LEFT); expect(accounts()).toEqual(["ann"]);
    });
    it("sends once for a doubled click, and lets a refused password be corrected", async () => {
      const give = answer(); visit(LINK); await formFor("ann"); type(); const button = screen.getByRole("button", { name: "Update Password" }); fireEvent.click(button); fireEvent.click(button); fireEvent.submit(screen.getByLabelText<HTMLInputElement>("New Password").form!);
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1)); await settle(); expect(fetch).toHaveBeenCalledTimes(1);
      await give({ ok: false, status: 422, text: async () => JSON.stringify({ msg: "Choose a stronger password." }) }); await screen.findByText("Choose a stronger password.");
      vi.stubGlobal("fetch", vi.fn(async () => good)); type("supersecret2"); send(); await updated("ann"); expect(accounts()).toEqual(["ann"]);
    });
    it("stops waiting for a slow answer and can try again for the same account", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("", "AbortError"))))));
      visit(LINK); await formFor("ann"); type(); send(); await act(async () => { await vi.advanceTimersByTimeAsync(15_100); });
      expect(await screen.findByText(/took too long/)).toBeTruthy(); vi.stubGlobal("fetch", vi.fn(async () => good)); send(); await updated("ann"); expect(accounts()).toEqual(["ann"]);
    });
  });

  it("logs no address, credential or password", async () => {
    const said: unknown[] = []; for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args) => { said.push(args); });
    visit(LINK); await formFor("ann"); type(); state.stored = person("bob"); send(); await closed(LEFT);
    expect(JSON.stringify(said)).not.toMatch(/example\.test|made-up|ann-link|supersecret1/);
  });
});
