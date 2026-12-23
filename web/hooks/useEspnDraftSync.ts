import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "contexts/AuthProviderContext";
import { espnAccountRequest } from "hooks/useEspnConnections";
import type {
  EspnConnectionLeague,
  EspnDraftState,
} from "lib/integrations/espn/contracts";
import { ESPN_DRAFT_POLL_INTERVAL_MS } from "lib/integrations/espn/config";

import { draftKey, type DraftOwner } from "lib/draftDashboard/draftOwner";

const SESSION_KEY = "fhfh:espn:draft-dashboard:live-session:v1";

type ListResponse = {
  enabled: boolean;
  leagues: EspnConnectionLeague[];
  sessions: Array<{
    id: string;
    externalLeagueId: string;
    status: string;
    providerStatus: string;
  }>;
};

function restoredSessionId(owner: DraftOwner) {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(draftKey(owner, SESSION_KEY));
    if (!raw) return null;
    const value = JSON.parse(raw) as { version?: unknown; sessionId?: unknown };
    return value.version === 1 && typeof value.sessionId === "string"
      ? value.sessionId
      : null;
  } catch {
    return null;
  }
}

function persistSession(owner: DraftOwner, sessionId: string | null) {
  if (typeof window === "undefined") return;
  if (!sessionId) {
    window.sessionStorage.removeItem(draftKey(owner, SESSION_KEY));
    return;
  }
  window.sessionStorage.setItem(
    draftKey(owner, SESSION_KEY),
    JSON.stringify({ version: 1, sessionId }),
  );
}

export function useEspnDraftSync(authenticated = true, owner: DraftOwner = null) {
  /** The account the page is showing. Every request is made for it, and an answer counts only while it is still shown. */
  const { user } = useAuth();
  const accountId = authenticated ? user?.id ?? null : null;
  const shownAccountRef = useRef(accountId);
  const [enabled, setEnabled] = useState(false);
  const [leagues, setLeagues] = useState<EspnConnectionLeague[]>([]);
  const [selectedLeagueId, setSelectedLeagueId] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(() => restoredSessionId(owner));
  const [draftState, setDraftState] = useState<EspnDraftState | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollPromiseRef = useRef<Promise<void> | null>(null);

  // One account's leagues and live draft are gone before the next one's page is drawn.
  const [stateAccountId, setStateAccountId] = useState(accountId);
  if (stateAccountId !== accountId) {
    setStateAccountId(accountId);
    if (stateAccountId) {
      setEnabled(false);
      setLeagues([]);
      setSelectedLeagueId("");
      setSessionId(null);
      setDraftState(null);
      setIsLoading(false);
      setIsPolling(false);
      setError(null);
    }
  }
  // Before the other effects, so the next account never waits for the last one's request.
  useEffect(() => {
    if (shownAccountRef.current === accountId) return;
    shownAccountRef.current = accountId;
    pollPromiseRef.current = null;
  }, [accountId]);
  const requestFor = useCallback(<T,>(path: string, init: RequestInit = {}) =>
    accountId
      ? espnAccountRequest<T>(path, init, accountId)
      : Promise.reject<T>(new Error("Sign in to use ESPN Fantasy.")), [accountId]);

  const loadState = useCallback(async (id: string) => {
    try {
      const next = await requestFor<EspnDraftState>(
        `/api/v1/account/espn/draft-sessions/${encodeURIComponent(id)}`,
      );
      if (shownAccountRef.current !== accountId) return null;
      setDraftState(next);
      setSessionId(next.session.id);
      setSelectedLeagueId(next.session.externalLeagueId);
      persistSession(owner, next.session.id);
      setError(null);
      return next;
    } catch (requestError) {
      if (shownAccountRef.current !== accountId) return null;
      const message =
        requestError instanceof Error
          ? requestError.message
          : "ESPN draft state could not be loaded.";
      if (message.toLowerCase().includes("not found")) {
        setSessionId(null);
        setDraftState(null);
        persistSession(owner, null);
      }
      setError(message);
      return null;
    }
  }, [owner, accountId, requestFor]);

  const loadList = useCallback(async () => {
    if (!accountId) return;
    setIsLoading(true);
    try {
      const response = await requestFor<ListResponse>(
        "/api/v1/account/espn/draft-sessions",
      );
      if (shownAccountRef.current !== accountId) return;
      setEnabled(response.enabled);
      setLeagues(response.enabled ? response.leagues : []);
      setSelectedLeagueId((current) =>
        response.leagues.some((league) => league.id === current)
          ? current
          : response.leagues.find((league) => league.isDefault)?.id ??
            response.leagues[0]?.id ??
            "",
      );
      setError(null);
    } catch (requestError) {
      if (shownAccountRef.current !== accountId) return;
      setEnabled(false);
      setLeagues([]);
      setError(
        requestError instanceof Error
          ? requestError.message
          : "ESPN live draft could not be loaded.",
      );
    } finally {
      if (shownAccountRef.current === accountId) setIsLoading(false);
    }
  }, [accountId, requestFor]);

  useEffect(() => {
    if (!accountId) {
      setEnabled(false);
      setLeagues([]);
      return;
    }
    void loadList();
  }, [accountId, loadList]);

  useEffect(() => {
    if (!accountId || !sessionId) return;
    void loadState(sessionId);
  }, [accountId, loadState, sessionId]);

  const poll = useCallback(async () => {
    if (!sessionId) return;
    if (pollPromiseRef.current) return pollPromiseRef.current;
    setIsPolling(true);
    const request = (async () => {
      try {
        const next = await requestFor<EspnDraftState>(
          `/api/v1/account/espn/draft-sessions/${encodeURIComponent(sessionId)}/poll`,
          { method: "POST" },
        );
        if (shownAccountRef.current !== accountId) return;
        setDraftState(next);
        setError(null);
      } catch (requestError) {
        if (shownAccountRef.current !== accountId) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "ESPN draft poll failed.",
        );
      } finally {
        if (shownAccountRef.current === accountId) {
          setIsPolling(false);
          pollPromiseRef.current = null;
        }
      }
    })();
    pollPromiseRef.current = request;
    return request;
  }, [accountId, requestFor, sessionId]);

  useEffect(() => {
    const status = draftState?.session.status;
    if (!sessionId || (status !== "predraft" && status !== "active")) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, ESPN_DRAFT_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [draftState?.session.status, poll, sessionId]);

  const start = useCallback(async () => {
    if (!selectedLeagueId) {
      setError("Choose an ESPN league before starting live sync.");
      return false;
    }
    const league = leagues.find((candidate) => candidate.id === selectedLeagueId);
    if (!league?.settings.liveDraftSupported) {
      setError("This ESPN league does not expose a supported ordered draft.");
      return false;
    }
    setIsLoading(true);
    setError(null);
    try {
      const team = league.teams.find((candidate) => candidate.isOwned) ?? league.teams[0];
      const next = await requestFor<EspnDraftState>(
        "/api/v1/account/espn/draft-sessions",
        {
          method: "POST",
          body: JSON.stringify({
            externalLeagueId: league.id,
            externalTeamId: team?.id ?? null,
          }),
        },
      );
      if (shownAccountRef.current !== accountId) return false;
      setDraftState(next);
      setSessionId(next.session.id);
      persistSession(owner, next.session.id);
      return true;
    } catch (requestError) {
      if (shownAccountRef.current !== accountId) return false;
      setError(
        requestError instanceof Error
          ? requestError.message
          : "ESPN live draft could not start.",
      );
      return false;
    } finally {
      if (shownAccountRef.current === accountId) setIsLoading(false);
    }
  }, [owner, accountId, leagues, requestFor, selectedLeagueId]);

  const stop = useCallback(async () => {
    if (!sessionId) return null;
    setIsLoading(true);
    try {
      const next = await requestFor<EspnDraftState>(
        `/api/v1/account/espn/draft-sessions/${encodeURIComponent(sessionId)}/stop`,
        { method: "POST" },
      );
      if (shownAccountRef.current !== accountId) return null;
      setDraftState(next);
      setError(null);
      return next;
    } catch (requestError) {
      if (shownAccountRef.current !== accountId) return null;
      setError(
        requestError instanceof Error
          ? requestError.message
          : "ESPN live draft could not stop.",
      );
      return null;
    } finally {
      if (shownAccountRef.current === accountId) setIsLoading(false);
    }
  }, [accountId, requestFor, sessionId]);

  const clear = useCallback(() => {
    setSessionId(null);
    setDraftState(null);
    persistSession(owner, null);
  }, [owner]);

  return {
    enabled,
    leagues,
    selectedLeagueId,
    sessionId,
    draftState,
    isLoading,
    isPolling,
    error,
    setSelectedLeagueId,
    reload: loadList,
    refresh: poll,
    start,
    stop,
    clear,
  };
}
