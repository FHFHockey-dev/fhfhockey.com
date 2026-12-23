import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "contexts/AuthProviderContext";
import { fantraxAccountRequest } from "hooks/useFantraxConnections";
import type { FantraxDraftState } from "lib/integrations/fantrax/contracts";
import { requireAccountSession } from "lib/user-settings/requireAccountSession";

import { draftKey, type DraftOwner } from "lib/draftDashboard/draftOwner";

const SESSION_KEY = "fhfh:fantrax:draft-dashboard:live-session:v1";

function restoredSessionId(owner: DraftOwner) {
  if (typeof window === "undefined") return null;
  return window.sessionStorage.getItem(draftKey(owner, SESSION_KEY));
}

export function useFantraxDraftSync(authenticated: boolean, authLoading = false, canSync = false, owner: DraftOwner = null) {
  /** The account the page is showing. Every request is made for it, and an answer counts only while it is still shown. */
  const { user } = useAuth();
  const accountId = authenticated ? user?.id ?? null : null;
  const shownAccountRef = useRef(accountId);
  const [enabled, setEnabled] = useState(false);
  const [eligible, setEligible] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(() => restoredSessionId(owner));
  const [draftState, setDraftState] = useState<FantraxDraftState | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState(0);
  const failures = useRef(0);
  const inFlight = useRef(false);

  // One account's live draft is gone before the next one's page is drawn.
  const [stateAccountId, setStateAccountId] = useState(accountId);
  if (stateAccountId !== accountId) {
    setStateAccountId(accountId);
    if (stateAccountId) {
      setEnabled(false);
      setEligible(false);
      setSessionId(null);
      setDraftState(null);
      setIsLoading(false);
      setIsPolling(false);
      setError(null);
      setRetryAt(0);
    }
  }
  // Before the other effects, so the next account never waits for the last one's request.
  useEffect(() => {
    if (shownAccountRef.current === accountId) return;
    shownAccountRef.current = accountId;
    failures.current = 0;
    inFlight.current = false;
  }, [accountId]);

  const refreshAccess = useCallback(async () => {
    if (!accountId) return;
    try {
      const result = await fantraxAccountRequest<{ enabled: boolean; eligible: boolean }>(
        "/api/v1/account/fantrax/draft-sessions", {}, accountId,
      );
      if (shownAccountRef.current !== accountId) return;
      setEnabled(result.enabled);
      setEligible(result.eligible);
    } catch {
      if (shownAccountRef.current !== accountId) return;
      setEnabled(false);
      setEligible(false);
    }
  }, [accountId]);

  useEffect(() => { void refreshAccess(); }, [refreshAccess]);

  useEffect(() => {
    if (authLoading || authenticated) return;
    setEnabled(false);
    setEligible(false);
    setDraftState(null);
    setSessionId(null);
    if (typeof window !== "undefined") window.sessionStorage.removeItem(draftKey(owner, SESSION_KEY));
  }, [owner, authenticated, authLoading]);

  useEffect(() => {
    if (!accountId || !sessionId) return;
    let mounted = true;
    void fantraxAccountRequest<FantraxDraftState>(
      `/api/v1/account/fantrax/draft-sessions/${encodeURIComponent(sessionId)}`, {}, accountId,
    ).then((state) => {
      if (mounted) {
        setDraftState(state);
        setError(null);
      }
    }).catch((requestError) => {
      if (!mounted) return;
      setDraftState(null);
      setError(requestError instanceof Error ? requestError.message : "Fantrax live sync could not be resumed. Try again shortly.");
    });
    return () => { mounted = false; };
  }, [accountId, sessionId]);

  const start = useCallback(async (externalLeagueId: string, externalTeamId: string) => {
    if (!canSync || !accountId) return null;
    setIsLoading(true);
    setError(null);
    try {
      const state = await fantraxAccountRequest<FantraxDraftState>(
        "/api/v1/account/fantrax/draft-sessions",
        { method: "POST", body: JSON.stringify({ externalLeagueId, externalTeamId }) },
        accountId,
      );
      if (shownAccountRef.current !== accountId) return null;
      setDraftState(state);
      setSessionId(state.session.id);
      window.sessionStorage.setItem(draftKey(owner, SESSION_KEY), state.session.id);
      failures.current = 0;
      return state;
    } catch (requestError) {
      if (shownAccountRef.current !== accountId) return null;
      setError(requestError instanceof Error ? requestError.message : "Fantrax live sync could not start.");
      return null;
    } finally {
      if (shownAccountRef.current === accountId) setIsLoading(false);
    }
  }, [owner, accountId, canSync]);

  /** Not being signed in as the page's account says nothing about the draft, so it neither stops nor forgets it. */
  const isSignedIn = useCallback(async (id: string) => {
    try {
      await requireAccountSession(id);
      return true;
    } catch (cause) {
      if (shownAccountRef.current === id) setError(cause instanceof Error ? cause.message : "Sign in to use Fantrax.");
      return false;
    }
  }, []);

  const poll = useCallback(async () => {
    if (!canSync || !accountId || !sessionId || inFlight.current || Date.now() < retryAt) return;
    inFlight.current = true;
    setIsPolling(true);
    try {
      if (!(await isSignedIn(accountId))) return;
      const state = await fantraxAccountRequest<FantraxDraftState>(
        `/api/v1/account/fantrax/draft-sessions/${encodeURIComponent(sessionId)}/poll`,
        { method: "POST" },
        accountId,
      );
      if (shownAccountRef.current !== accountId) return;
      setDraftState(state);
      setError(null);
      failures.current = 0;
    } catch (requestError) {
      if (shownAccountRef.current !== accountId) return;
      failures.current += 1;
      setRetryAt(Date.now() + Math.min(300_000, 30_000 * 2 ** Math.min(4, failures.current)));
      setError(requestError instanceof Error ? requestError.message : "Fantrax draft update failed. Continue manually.");
      // A failed provider request cannot hold the local draft controls hostage.
      setDraftState((previous) => previous ? {
        ...previous, session: { ...previous.session, status: "error" },
      } : previous);
    } finally {
      if (shownAccountRef.current === accountId) {
        inFlight.current = false;
        setIsPolling(false);
      }
    }
  }, [accountId, canSync, isSignedIn, retryAt, sessionId]);

  useEffect(() => {
    if (!canSync || !eligible || draftState?.session.status !== "active" || !sessionId) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [canSync, draftState?.session.status, eligible, poll, sessionId]);

  const stop = useCallback(async () => {
    if (sessionId) {
      if (!accountId || !(await isSignedIn(accountId))) return;
      try {
        const state = await fantraxAccountRequest<FantraxDraftState>(
          `/api/v1/account/fantrax/draft-sessions/${encodeURIComponent(sessionId)}/stop`,
          { method: "POST" },
          accountId,
        );
        if (shownAccountRef.current !== accountId) return;
        setDraftState(state);
      } catch {
        if (shownAccountRef.current !== accountId) return;
        setDraftState((previous) => previous ? {
          ...previous, session: { ...previous.session, status: "stopped" },
        } : previous);
      }
    }
    setSessionId(null);
    setError(null);
    window.sessionStorage.removeItem(draftKey(owner, SESSION_KEY));
  }, [owner, accountId, isSignedIn, sessionId]);

  return { enabled, eligible, draftState, isLoading, isPolling, error, start, poll, stop, refreshAccess };
}
