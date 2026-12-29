import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "contexts/AuthProviderContext";
import supabase from "lib/supabase/client";
import { requireAccountSession } from "lib/user-settings/requireAccountSession";

type AccessTiming = { eligible: boolean; expiresAt: string | null; nextVerificationAt?: string | null };
export type AccountAccessState<T> = {
  status: "idle" | "loading" | "ready" | "error";
  access: T | null;
  error: string | null;
};

const EMPTY_STATE: AccountAccessState<never> = { status: "idle", access: null, error: null };
const CHECKING_STATE: AccountAccessState<never> = { status: "loading", access: null, error: null };
const MAX_REFRESH_DELAY_MS = 24 * 60 * 60 * 1000;
const VERIFICATION_RETRY_MS = 60_000;
const MAX_VERIFICATION_RETRIES = 3;

/** Server access is authoritative. This adapter fails closed between refreshes.
 * Access is read for the account the page is showing, or not at all. A page that already knows its account passes it. */
export function useAccountAccess<T extends AccessTiming>(endpoint: string, pageAccountId?: string) {
  const { user, isLoading: authLoading } = useAuth();
  const accountId = pageAccountId ?? user?.id ?? null;
  const [state, setState] = useState<AccountAccessState<T>>(EMPTY_STATE);
  // One account's access is gone before the next one's page is drawn.
  const [stateAccountId, setStateAccountId] = useState(accountId);
  if (stateAccountId !== accountId) {
    setStateAccountId(accountId);
    // Straight to checking, so a signed-in person is never asked to sign in meanwhile.
    setState(accountId === null ? EMPTY_STATE : CHECKING_STATE);
  }
  const controllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const epochRef = useRef(0);
  const mountedRef = useRef(false);

  const clearPending = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const request = useCallback(async function check(retries: number): Promise<T | null> {
    clearPending();
    const epoch = ++epochRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    const isCurrent = () => mountedRef.current && epoch === epochRef.current && !controller.signal.aborted;
    if (accountId === null) {
      setState(EMPTY_STATE);
      return null;
    }
    setState(CHECKING_STATE);
    let accessToken: string;
    try {
      accessToken = (await requireAccountSession(accountId)).access_token;
    } catch (error) {
      // Nobody is signed in any more: that asks for a sign-in, not for another try.
      const signedOut = await supabase.auth.getSession().then(({ data }) => !data.session?.access_token, () => false);
      if (isCurrent()) setState(signedOut ? EMPTY_STATE : { status: "error", access: null, error: error instanceof Error ? error.message : "Premium access is unavailable." });
      return null;
    }
    if (!isCurrent()) return null;
    try {
      const response = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (!isCurrent()) return null;
      if (response.status === 401) { setState(EMPTY_STATE); return null; }
      if (!response.ok || typeof body?.data?.access?.eligible !== "boolean") {
        throw new Error(body?.error?.message ?? "Premium access is unavailable.");
      }
      if (!isCurrent()) return null;
      const access = body.data.access as T;
      const now = Date.now();
      if (access.eligible && access.expiresAt !== null && (!Number.isFinite(Date.parse(access.expiresAt)) || Date.parse(access.expiresAt) <= now)) throw new Error("Premium access has expired. Please check your access again.");
      // The server may still accept the exact boundary. Give it time to pass,
      // but stop and fail closed if the browser clock stays far ahead.
      const overdue = endpoint.split("?")[0] === "/api/v1/account/provider-sync" &&
        access.eligible && !!access.nextVerificationAt && Date.parse(access.nextVerificationAt) <= now;
      if (overdue && retries >= MAX_VERIFICATION_RETRIES) throw new Error("Premium access is unavailable.");
      setState({ status: "ready", access, error: null });
      const deadlines = [access.expiresAt, access.nextVerificationAt]
        .flatMap((value) => value ? [new Date(value).getTime()] : [])
        .filter((value) => Number.isFinite(value) && value > now);
      if (overdue) deadlines.push(now + VERIFICATION_RETRY_MS);
      if (deadlines.length) {
        const delay = Math.max(1, Math.min(MAX_REFRESH_DELAY_MS, Math.min(...deadlines) - now));
        timerRef.current = window.setTimeout(() => void check(overdue ? retries + 1 : 0), delay);
      }
      return access;
    } catch (error) {
      if (!isCurrent()) return null;
      setState({ status: "error", access: null, error: error instanceof Error ? error.message : "Premium access is unavailable." });
      return null;
    }
  }, [accountId, clearPending, endpoint]);

  const refresh = useCallback(() => request(0), [request]);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    const listener = () => void refresh();
    window.addEventListener("focus", listener);
    const subscription = supabase.auth.onAuthStateChange?.((event, session) => {
      // The opening event only repeats the stored sign-in, which was just read above.
      if (event === "INITIAL_SESSION") return;
      if (session?.user?.id === accountId) { void refresh(); return; }
      // Someone else, or nobody: this account's access ends here, also for an answer on its way.
      clearPending();
      epochRef.current += 1;
      setState(EMPTY_STATE);
    }).data.subscription;
    return () => {
      mountedRef.current = false;
      epochRef.current += 1;
      window.removeEventListener("focus", listener);
      subscription?.unsubscribe();
      clearPending();
    };
  }, [accountId, clearPending, refresh]);

  // Until it is known who is signed in, nobody is told to sign in.
  return { ...(accountId === null && authLoading ? CHECKING_STATE : state), refresh };
}
