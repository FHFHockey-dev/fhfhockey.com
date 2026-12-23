import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "contexts/AuthProviderContext";
import supabase from "lib/supabase/client";
import { requireAccountSession } from "lib/user-settings/requireAccountSession";
import type { FantraxConnectionsResponse } from "lib/integrations/fantrax/contracts";

const EMPTY_CONNECTIONS: FantraxConnectionsResponse = {
  apiEnabled: false,
  accounts: [],
  defaultExternalLeagueId: null,
  defaultExternalTeamId: null,
};

/** `accountId` is the account the page is showing: the request is made for it or not at all. */
export async function fantraxAccountRequest<T>(
  path: string,
  init: RequestInit = {},
  accountId?: string,
): Promise<T> {
  const session = accountId === undefined
    ? (await supabase.auth.getSession()).data.session
    : await requireAccountSession(accountId);
  if (!session?.access_token) {
    throw new Error("Your session expired. Sign in again to use Fantrax.");
  }
  const response = await fetch(path, {
    ...init,
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      typeof body.error === "string" ? body.error : "Fantrax request failed.",
    );
  }
  return body as T;
}

/** Shows the connections of the page's account. A page that already knows its account passes it. */
export function useFantraxConnections(requested = true, pageAccountId?: string) {
  const { user } = useAuth();
  const accountId = pageAccountId ?? user?.id;
  const enabled = requested && accountId !== undefined;
  const shownAccountRef = useRef(accountId);
  const [data, setData] = useState<FantraxConnectionsResponse>(EMPTY_CONNECTIONS);
  const [isLoading, setIsLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [stateAccountId, setStateAccountId] = useState(accountId);
  if (stateAccountId !== accountId) {
    setStateAccountId(accountId);
    if (stateAccountId !== undefined) {
      setData(EMPTY_CONNECTIONS);
      setError(null);
    }
  }
  useEffect(() => { shownAccountRef.current = accountId; }, [accountId]);

  const reload = useCallback(async () => {
    if (!enabled || accountId === undefined) return EMPTY_CONNECTIONS;
    const isShown = () => shownAccountRef.current === accountId;
    setIsLoading(true);
    setError(null);
    try {
      const response = await fantraxAccountRequest<
        Partial<FantraxConnectionsResponse>
      >(
        "/api/v1/account/fantrax/connections",
        {},
        accountId,
      );
      const next: FantraxConnectionsResponse = {
        ...EMPTY_CONNECTIONS,
        ...response,
        accounts: Array.isArray(response.accounts) ? response.accounts : [],
      };
      if (isShown()) setData(next);
      return next;
    } catch (requestError) {
      const message =
        requestError instanceof Error
          ? requestError.message
          : "Fantrax connections could not be loaded.";
      if (isShown()) setError(message);
      throw requestError;
    } finally {
      if (isShown()) setIsLoading(false);
    }
  }, [accountId, enabled]);

  useEffect(() => {
    let active = true;
    if (!enabled) {
      setIsLoading(false);
      return;
    }
    void reload().catch(() => {
      if (!active) return;
    });
    return () => {
      active = false;
    };
  }, [enabled, reload]);

  return { data, isLoading, error, reload };
}
