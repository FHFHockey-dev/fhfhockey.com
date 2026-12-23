import supabase from "lib/supabase/client";
import { requireAccountSession } from "lib/user-settings/requireAccountSession";

export type DraftRankerClientErrorBody = {
  code: string;
  message: string;
  requestId?: string;
  details?: Record<string, unknown>;
};

export class DraftRankerClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: DraftRankerClientErrorBody,
  ) {
    super(body.message);
    this.name = "DraftRankerClientError";
  }
}

async function currentSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) {
    throw new DraftRankerClientError(401, {
      code: "authentication_required",
      message: "Sign in to access your personal draft ranking.",
    });
  }
  return data.session;
}

/**
 * Pass `accountId` for calls that don't name a ranking, placement or prompt:
 * they are sent only with the session of the account the page is showing.
 */
export async function draftRankerRequest<T>(
  url: string,
  init?: RequestInit,
  accountId?: string,
): Promise<T> {
  const session =
    accountId === undefined
      ? await currentSession()
      : await requireAccountSession(accountId);

  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${session.access_token}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const body = payload?.error ?? {
      code: "internal_error",
      message: "The Draft Ranker request could not be completed.",
    };
    throw new DraftRankerClientError(response.status, body);
  }
  return payload.data as T;
}
