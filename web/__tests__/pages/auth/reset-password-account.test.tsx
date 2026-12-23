import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One browser with one stored session, as every tab shares it. Made-up people. */
const browser = vi.hoisted(() => {
  const person = (id: string) => ({ access_token: `token-${id}`, user: { id, email: `${id}@example.test` } });
  type Session = ReturnType<typeof person> | null;
  const state = { stored: null as Session, listeners: new Set<(event: string, session: Session) => void>(), links: new Map<string, string>() };
  return { person, state };
});

vi.mock("next/link", () => ({ default: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));
vi.mock("next/router", () => ({ useRouter: () => ({ isReady: true, query: {}, replace: vi.fn() }) }));
vi.mock("lib/supabase/client", () => {
  const { person, state } = browser;
  /** A link works once, then its person is signed in for the whole browser. */
  const open = async (link: string) => {
    const id = state.links.get(link);
    state.links.delete(link);
    if (!id) return { data: { session: null, user: null }, error: new Error("invalid link") };
    state.stored = person(id);
    state.listeners.forEach((listener) => listener("SIGNED_IN", state.stored));
    return { data: { session: state.stored, user: state.stored.user }, error: null };
  };
  return { default: { auth: {
    getSession: async () => ({ data: { session: state.stored }, error: null }),
    exchangeCodeForSession: open,
    verifyOtp: ({ token_hash }: any) => open(token_hash),
    setSession: ({ access_token }: any) => open(access_token),
    onAuthStateChange: (listener: any) => {
      state.listeners.add(listener);
      // The real client tells each new listener the stored session.
      queueMicrotask(() => listener("INITIAL_SESSION", state.stored));
      return { data: { subscription: { unsubscribe: () => state.listeners.delete(listener) } } };
    },
  } } };
});

import ResetPasswordPage from "pages/auth/reset-password";

const { person, state } = browser;
const heard = (event: string) => act(async () => { state.listeners.forEach((listener) => listener(event, state.stored)); });
const visit = (address: string) => { window.history.replaceState({}, "", `/auth/reset-password${address}`); render(<ResetPasswordPage />); };
const formFor = async (id: string) => waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Account").value).toBe(`${id}@example.test`));
const noForm = () => expect([screen.queryByLabelText("New Password"), screen.queryByLabelText("Account"), screen.queryByRole("button")]).toEqual([null, null, null]);
const type = (value = "supersecret1") => ["New Password", "Confirm Password"].forEach((label) => fireEvent.change(screen.getByLabelText(label), { target: { value } }));
const send = () => fireEvent.click(screen.getByRole("button", { name: "Update Password" }));
const changed = () => vi.mocked(fetch).mock.calls.map(([, init]) => (init!.headers as Record<string, string>).Authorization);

describe("Reset password account", () => {
  beforeEach(() => {
    state.stored = null; state.listeners.clear(); state.links = new Map([["ann-link", "ann"], ["bob-link", "bob"], ["ann-link-2", "ann"]]);
    window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, text: async () => "{}" })));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it.each([["code", "?code=ann-link"], ["token hash", "?token_hash=ann-link&type=recovery"], ["tokens", "#access_token=ann-link&refresh_token=r&type=recovery"]])(
    "names and updates the account the link is for (%s)", async (_kind, address) => {
      state.stored = person("bob"); // Someone else was signed in when the link was opened.
      visit(address);
      await formFor("ann"); type(); send();
      expect(await screen.findByText("Password updated for ann@example.test.")).toBeTruthy();
      expect(changed()).toEqual(["Bearer token-ann"]);
    });
  it("confirms the account again when the form is sent", async () => {
    visit("?code=ann-link"); await formFor("ann"); type();
    state.stored = person("bob");
    send();
    expect((await screen.findByRole("alert")).textContent).toMatch(/^This form is closed/);
    noForm(); expect(fetch).not.toHaveBeenCalled(); expect(document.body.textContent).not.toMatch(/example\.test/);
  });
  it.each([["someone else signs in", "SIGNED_IN", "bob"], ["the account signs out", "SIGNED_OUT", null]])("closes the form and forgets what was typed as soon as it hears that %s", async (_label, event, next) => {
    visit("?code=ann-link"); await formFor("ann"); type();
    state.stored = next ? person(next) : null; await heard(event);
    expect(screen.getByRole("alert").textContent).toMatch(/^This form is closed/);
    noForm(); expect(document.body.innerHTML).not.toMatch(/supersecret1|example\.test/); expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps the form through a second link or a token refresh for the same person", async () => {
    visit("?code=ann-link"); await formFor("ann"); type();
    state.stored = { ...person("ann"), access_token: "token-ann-2" }; await heard("SIGNED_IN"); await heard("TOKEN_REFRESHED");
    send();
    await screen.findByText("Password updated for ann@example.test."); expect(changed()).toEqual(["Bearer token-ann-2"]);
  });
  it.each([
    ["used", "?code=spent"], ["used token hash", "?token_hash=spent&type=recovery"], ["wrong kind", "?token_hash=ann-link&type=signup"], ["half a pair of tokens", "#access_token=ann-link&type=recovery"],
    ["expired, in the address", "?error=access_denied&error_code=otp_expired&error_description=expired"], ["expired, after the hash", "#error=access_denied&error_code=otp_expired&error_description=expired"],
  ])("shows no form when the link is %s", async (_label, address) => {
    state.stored = person("bob");
    visit(address);
    expect(await screen.findByRole("heading", { name: "Let's try that again" })).toBeTruthy();
    // The client announces the signed-in person again whenever the tab is looked at.
    await heard("SIGNED_IN"); await heard("PASSWORD_RECOVERY");
    noForm(); expect(fetch).not.toHaveBeenCalled(); expect(document.body.textContent).not.toMatch(/example\.test/);
  });
  it("without a link, names the signed-in account before anything can be sent", async () => {
    state.stored = person("bob"); visit(""); await formFor("bob"); type(); send();
    await screen.findByText("Password updated for bob@example.test."); expect(changed()).toEqual(["Bearer token-bob"]);
  });
  it("shows no form for a session that can't say whose it is", async () => {
    state.stored = { access_token: "token-x", user: { id: "x" } } as any; visit("");
    expect(await screen.findByRole("heading", { name: "Let's try that again" })).toBeTruthy(); noForm();
  });
  it("tells the truth when someone else signs in while the change is on its way", async () => {
    let answer!: (value: any) => void; vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { answer = resolve; })));
    visit("?code=ann-link"); await formFor("ann"); type(); send(); await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    state.stored = person("bob"); await heard("SIGNED_IN");
    expect(screen.queryByText(/This form is closed/)).toBeNull();
    await act(async () => answer({ ok: true, text: async () => "{}" }));
    expect(await screen.findByText("Password updated for ann@example.test.")).toBeTruthy(); expect(changed()).toEqual(["Bearer token-ann"]);
  });
  it("after a failed change, checks again before the next try", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ msg: "Choose a stronger password." }) })));
    visit("?code=ann-link"); await formFor("ann"); type(); send(); await screen.findByText("Choose a stronger password.");
    state.stored = person("bob"); send();
    expect(await screen.findByText(/^This form is closed/)).toBeTruthy(); expect(changed()).toEqual(["Bearer token-ann"]);
  });
  it("never logs an address, a token or a password", async () => {
    const said: unknown[] = []; for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args) => { said.push(args); });
    visit("?code=ann-link"); await formFor("ann"); type(); state.stored = person("bob"); send(); await screen.findByText(/^This form is closed/);
    expect(JSON.stringify(said)).not.toMatch(/example\.test|token-|ann-link|supersecret1/);
  });
});
