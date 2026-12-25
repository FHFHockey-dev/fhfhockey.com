import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real sign-in library on made-up answers: it acts on an answer by itself, so only a cancelled request is really over.
vi.mock("lib/supabase/client", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return { default: createClient("http://auth.invalid", "made-up-key", { auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, flowType: "pkce" } }) };
});

vi.mock("lib/supabase", async () => ({ default: (await import("lib/supabase/client")).default }));
vi.mock("lib/user-settings/ensureUserRecords", () => ({ ensureUserRecords: async () => {} }));
vi.mock("next/head", () => ({ default: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children, onClick, ...props }: any) => <a href={href} onClick={(event) => { event.preventDefault(); onClick?.(event); }} {...props}>{children}</a> }));

import GroupedPlayerAliasReview from "components/Admin/GroupedPlayerAliasReview";
import AuthForm from "components/auth/AuthForm";
import AuthModal from "components/auth/AuthModal";
import AuthProvider from "contexts/AuthProviderContext";
import supabase from "lib/supabase/client";

type Answer = { status: number; body: unknown };
type Sent = { url: string; body: any; answer: (value: Answer) => void; cancelled: () => boolean };

const user = (name: string) => ({ id: name, email: `${name}@example.com`, aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
const signedIn = (name: string): Answer => ({ status: 200, body: { access_token: `${name}-token`, refresh_token: `${name}-refresh`, token_type: "bearer", expires_in: 3600, user: user(name) } });
const wrongPassword: Answer = { status: 400, body: { code: "invalid_credentials", message: "Invalid login credentials" } };

let sent: Sent[] = [];
const events: string[] = [];
let stopListening = () => {};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const answer = async (index: number, value: Answer) => { sent[index]!.answer(value); await wait(1); };
const stored = () => Object.values({ ...window.localStorage }).map(String).join(" ");
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const alerts = () => screen.queryAllByRole("alert").map((element) => element.textContent);
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const TIMED_OUT = "Sign-in timed out while reusing stale local auth state. Reset the local auth session and try again.";

async function signIn(name = "anna") {
  fill("Email", `${name}@example.com`);
  fill("Password", "made-up");
  fireEvent.click(button("Sign In"));
  await wait(1);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  window.localStorage.clear();
  sent = [];
  events.length = 0;
  // Like the browser's own fetch: a cancelled request fails at once and its answer never arrives.
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
    if (String(url).includes("/logout")) return resolve(new Response(null, { status: 204 }));
    if (String(url).includes("/rest/v1/")) return resolve(new Response("[]", { status: 200, headers: { "content-type": "application/json" } }));
    init.signal?.addEventListener("abort", () => reject(new DOMException("The request was cancelled.", "AbortError")));
    sent.push({ url: String(url), body: init.body ? JSON.parse(String(init.body)) : null, cancelled: () => Boolean(init.signal?.aborted),
      answer: ({ status, body }) => resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) });
  }));
  stopListening = supabase.auth.onAuthStateChange((event, session) => { if (event === "SIGNED_IN") events.push(session!.user.id); }).data.subscription.unsubscribe;
});

afterEach(async () => {
  cleanup();
  stopListening();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  vi.unstubAllGlobals();
});

describe("AuthForm with slow, late and missing answers", () => {
  it("signs in with an answer after 11 seconds, without a message", async () => {
    const onSuccess = vi.fn();
    render(<AuthForm mode="sign-in" onSuccess={onSuccess} />);
    await signIn();
    await wait(11_000);
    expect(button("Working...").disabled).toBe(true);
    await answer(0, signedIn("anna"));
    expect([events, onSuccess.mock.calls.length, alerts()]).toEqual([["anna"], 1, []]);
    await wait(10_000);
    expect([sent[0]!.cancelled(), alerts()]).toEqual([false, []]);
  });

  it("shows a wrong password once and lets the user try again", async () => {
    render(<AuthForm mode="sign-in" />);
    await signIn();
    await answer(0, wrongPassword);
    expect(alerts()).toEqual(["That email/password combination did not match an active account."]);
    await wait(20_000);
    expect(alerts()).toEqual(["That email/password combination did not match an active account."]);
    expect(button("Sign In").disabled).toBe(false);
  });

  it("gives up after 12 seconds without an answer, and the form works again", async () => {
    const onSuccess = vi.fn();
    render(<AuthForm mode="sign-in" onSuccess={onSuccess} />);
    await signIn();
    await wait(11_900);
    expect(alerts()).toEqual([]);
    await wait(200);
    expect(alerts()).toEqual([TIMED_OUT]);
    expect([button("Sign In").disabled, (screen.getByLabelText("Password") as HTMLInputElement).value]).toEqual([false, "made-up"]);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it.each([["a right password", signedIn("anna")], ["a wrong password", wrongPassword]])(
    "does nothing with the late answer to %s: nobody is signed in, one message stays", async (_name, late) => {
      const onSuccess = vi.fn();
      render(<AuthForm mode="sign-in" onSuccess={onSuccess} />);
      await signIn();
      await wait(12_100);
      expect(sent[0]!.cancelled()).toBe(true);
      await answer(0, late);
      await wait(5_000);
      expect([events, onSuccess.mock.calls.length, alerts(), stored().includes("anna-token")]).toEqual([[], 0, [TIMED_OUT], false]);
    });

  it("keeps to the later sign-in when an earlier answer arrives", async () => {
    const onSuccess = vi.fn();
    render(<AuthForm mode="sign-in" onSuccess={onSuccess} />);
    await signIn("anna");
    await wait(12_100);
    await signIn("bert");
    await answer(1, signedIn("bert"));
    await answer(0, signedIn("anna"));
    await wait(1_000);
    expect([events, onSuccess.mock.calls.length, stored().includes("bert-token"), stored().includes("anna-token")]).toEqual([["bert"], 1, true, false]);
  });

  it("cancels only the password request, not what the page asks for at the same time", async () => {
    render(<AuthForm mode="sign-in" />);
    await signIn();
    void supabase.auth.resetPasswordForEmail("other@example.com");
    await wait(12_100);
    expect(sent.map((request) => [new URL(request.url).pathname, request.cancelled()])).toEqual([["/auth/v1/token", true], ["/auth/v1/recover", false]]);
  });

  it("sign-up: says that the mail may still come, and a late success replaces the message", async () => {
    render(<AuthForm mode="sign-up" />);
    fill("Email", "anna@example.com");
    fill("Password", "made-up");
    fill("Confirm Password", "made-up");
    fireEvent.click(button("Create Account"));
    await wait(12_100);
    expect(alerts()).toEqual(["No answer yet. Your account may already have been created: check your inbox before you try again."]);
    expect([button("Create Account").disabled, sent[0]!.cancelled()]).toEqual([false, false]);
    // The mailed link needs this key, which the library deletes when a sign-up fails.
    expect(Object.keys({ ...window.localStorage }).some((key) => key.endsWith("code-verifier"))).toBe(true);
    await answer(0, { status: 200, body: user("anna") });
    expect(alerts()).toEqual([]);
    expect(screen.getByText("Check your email to verify your account before using protected settings.")).toBeTruthy();
  });

  it("password reset: says that the mail may still come, and a late success replaces the message", async () => {
    render(<AuthForm mode="forgot-password" />);
    fill("Email", "anna@example.com");
    fireEvent.click(button("Send Recovery Email"));
    await wait(12_100);
    expect(alerts()).toEqual(["No answer yet. The recovery email may still arrive: check your inbox before you ask again."]);
    expect([button("Send Recovery Email").disabled, sent[0]!.cancelled()]).toEqual([false, false]);
    await answer(0, { status: 200, body: {} });
    expect(alerts()).toEqual([]);
    expect(screen.getByText(/^Password reset email sent\./)).toBeTruthy();
  });

  describe.each([["sign-up", "Create Account"], ["forgot-password", "Send Recovery Email"]] as const)("%s with a late failure", (mode, submit) => {
    const send = async () => {
      const view = render(<AuthForm mode={mode} />);
      fill("Email", "anna@example.com");
      if (mode === "sign-up") { fill("Password", "made-up"); fill("Confirm Password", "made-up"); }
      fireEvent.click(button(submit));
      await wait(12_100);
      return view;
    };

    it("keeps the message when the server had a fault: the mail may have gone out", async () => {
      await send();
      const before = alerts();
      await answer(0, { status: 500, body: { message: "Something broke" } });
      expect([before.length, alerts()]).toEqual([1, before]);
    });

    it("replaces the message when the server refused: no mail will come", async () => {
      await send();
      await answer(0, { status: 429, body: { code: "over_email_send_rate_limit", message: "Too many requests" } });
      expect([alerts(), button(submit).disabled]).toEqual([["Too many requests"], false]);
    });

    it("says nothing about a refusal once a newer request has begun", async () => {
      await send();
      fireEvent.click(button(submit));
      await wait(1);
      await answer(0, { status: 429, body: { message: "Too many requests" } });
      expect([sent.length, alerts(), button("Working...").disabled]).toEqual([2, [], true]);
    });
  });

  it("a late answer says nothing once the user has gone on to something else", async () => {
    const { rerender } = render(<AuthForm mode="forgot-password" />);
    fill("Email", "anna@example.com");
    fireEvent.click(button("Send Recovery Email"));
    await wait(12_100);
    rerender(<AuthForm mode="sign-in" />);
    await answer(0, { status: 200, body: {} });
    expect([alerts(), screen.queryByText(/^Password reset email sent\./)]).toEqual([[], null]);
  });

  it.each(["Google", "GitHub"])("%s: when the page is still here after 12 seconds, the message appears and the form works again", async (provider) => {
    vi.spyOn(supabase.auth, "signInWithOAuth").mockResolvedValue({ data: { provider: "google", url: "http://auth.invalid" }, error: null });
    render(<AuthForm mode="sign-in" />);
    fireEvent.click(button(`Continue with ${provider}`));
    await wait(11_900);
    expect([alerts(), button(`Continue with ${provider}`).disabled]).toEqual([[], true]);
    await wait(200);
    expect(alerts()).toEqual([`${provider} sign-in did not start cleanly. Reset the local auth session and try again.`]);
    expect(button(`Continue with ${provider}`).disabled).toBe(false);
  });

  it("Google: the message also comes when the user switched the form's mode meanwhile", async () => {
    vi.spyOn(supabase.auth, "signInWithOAuth").mockResolvedValue({ data: { provider: "google", url: "http://auth.invalid" }, error: null });
    const { rerender } = render(<AuthForm mode="sign-in" />);
    fireEvent.click(button("Continue with Google"));
    await wait(1_000);
    rerender(<AuthForm mode="sign-up" />);
    await wait(11_100);
    expect([alerts().length, button("Sign Up with Google").disabled]).toEqual([1, false]);
  });

  it("Google: also when the library itself never answers or fails", async () => {
    const start = vi.spyOn(supabase.auth, "signInWithOAuth").mockReturnValueOnce(new Promise(() => {})).mockRejectedValueOnce(new Error("Storage is blocked"));
    render(<AuthForm mode="sign-in" />);
    fireEvent.click(button("Continue with Google"));
    await wait(12_100);
    expect(alerts()).toEqual(["Google sign-in did not start cleanly. Reset the local auth session and try again."]);
    fireEvent.click(button("Continue with Google"));
    await wait(1);
    expect([alerts(), start.mock.calls.length]).toEqual([["Storage is blocked"], 2]);
    await wait(20_000);
    expect([alerts(), button("Continue with Google").disabled]).toEqual([["Storage is blocked"], false]);
  });

  it("closes the form when the answer came in time and only the library was slow to store it", async () => {
    const onSuccess = vi.fn();
    let ready!: () => void;
    const { data } = supabase.auth.onAuthStateChange(async (event) => { if (event === "SIGNED_IN") await new Promise<void>((resolve) => { ready = resolve; }); });
    render(<AuthForm mode="sign-in" onSuccess={onSuccess} />);
    await signIn();
    await answer(0, signedIn("anna"));
    await wait(12_100);
    expect([onSuccess.mock.calls.length, alerts()]).toEqual([0, [TIMED_OUT]]);
    ready();
    await wait(1);
    expect([events, onSuccess.mock.calls.length]).toEqual([["anna"], 1]);
    data.subscription.unsubscribe();
  });

  describe("the last thing the user did counts", () => {
    // The dialog as the site header shows it: closing takes it away.
    const openDialog = () => {
      const view = render(<AuthModal open onClose={() => view.unmount()} />);
    };
    const closeDialog = () => {
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
    };

    it("closed and nothing else done: the sign-in goes through", async () => {
      openDialog();
      await signIn();
      await wait(2_000);
      closeDialog();
      expect(sent[0]!.cancelled()).toBe(false);
      await answer(0, signedIn("anna"));
      expect([events, stored().includes("anna-token")]).toEqual([["anna"], true]);
    });

    it("closed and signed in with another account: the later one counts, whichever answer comes first", async () => {
      for (const order of [[1, 0], [0, 1]]) {
        sent = [];
        events.length = 0;
        openDialog();
        await signIn("anna");
        await wait(2_000);
        closeDialog();
        openDialog();
        await signIn("bert");
        for (const index of order) await answer(index, signedIn(index ? "bert" : "anna"));
        await wait(1_000);
        expect([events, screen.queryByRole("dialog"), stored().includes("bert-token"), stored().includes("anna-token")]).toEqual([["bert"], null, true, false]);
        await supabase.auth.signOut({ scope: "local" });
      }
    });

    it.each([
      ["a password sign-in", async () => { await signIn("anna"); }],
      ["Google", async () => { fireEvent.click(button("Continue with Google")); await wait(1); }],
    ])("%s, closed while the old local session is still being cleared: only the later sign-in goes out", async (_name, startFirst) => {
      vi.spyOn(supabase.auth, "signOut").mockReturnValue(new Promise(() => {}));
      const google = vi.spyOn(supabase.auth, "signInWithOAuth").mockResolvedValue({ data: { provider: "google", url: "http://auth.invalid" }, error: null });
      openDialog();
      await startFirst();
      closeDialog();
      openDialog();
      await signIn("bert");
      await wait(6_000);
      expect([sent.map((request) => request.body.email), google.mock.calls.length]).toEqual([["bert@example.com"], 0]);
    });

    it("a sign-in that succeeds closes the dialog and stays", async () => {
      const onClose = vi.fn();
      render(<AuthModal open onClose={onClose} />);
      await signIn();
      await answer(0, signedIn("anna"));
      expect([onClose.mock.calls.length, events, sent[0]!.cancelled(), stored().includes("anna-token")]).toEqual([1, ["anna"], false, true]);
    });

    it("signs in on the alias review page, which takes the dialog away while the old session is cleared", async () => {
      // An account without admin rights is signed in there first.
      const before = render(<AuthForm mode="sign-in" />);
      await signIn("member");
      await answer(0, signedIn("member"));
      before.unmount();
      render(<AuthProvider><GroupedPlayerAliasReview renderLegacy={() => null} renderAdvanced={() => null} /></AuthProvider>);
      await wait(50);
      fireEvent.click(button("Sign in to continue"));
      await signIn("admin");
      await wait(50);
      const request = sent.findLastIndex((entry) => entry.url.includes("grant_type=password"));
      expect([request > 0, sent[request]!.cancelled()]).toEqual([true, false]);
      await answer(request, signedIn("admin"));
      await wait(50);
      expect([events, screen.queryByRole("dialog"), stored().includes("admin-token")]).toEqual([["member", "admin"], null, true]);
    });

    it.each([
      ["another password sign-in", async () => { await signIn("bert"); }],
      ["Google", async () => { fireEvent.click(button("Continue with Google")); await wait(1); }],
    ])("a second form on the page, %s: the first form's request is cancelled without a message", async (_name, start) => {
      vi.spyOn(supabase.auth, "signInWithOAuth").mockResolvedValue({ data: { provider: "google", url: "http://auth.invalid" }, error: null });
      const onSuccess = vi.fn();
      const page = render(<AuthForm mode="sign-in" onSuccess={onSuccess} />);
      await signIn("anna");
      // Out of the document, so that the queries below find only the second form; the first one stays alive.
      page.container.remove();
      const dialog = render(<AuthForm mode="sign-in" />);
      await start();
      expect(sent[0]!.cancelled()).toBe(true);
      await answer(0, signedIn("anna"));
      expect([events, onSuccess.mock.calls.length]).toEqual([[], 0]);
      expect([page.container.querySelector("[role=alert]"), page.container.textContent!.includes("Working...")]).toEqual([null, false]);
      dialog.unmount();
    });

    it("switching the form's mode is not closing it: the sign-in goes through", async () => {
      const onSuccess = vi.fn();
      const { rerender } = render(<AuthForm mode="sign-in" onSuccess={onSuccess} />);
      await signIn();
      rerender(<AuthForm mode="sign-up" onSuccess={onSuccess} />);
      await answer(0, signedIn("anna"));
      expect([events, onSuccess.mock.calls.length]).toEqual([["anna"], 1]);
    });
  });
});
