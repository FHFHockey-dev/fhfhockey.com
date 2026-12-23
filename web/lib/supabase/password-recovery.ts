import type { Session } from "@supabase/supabase-js";

import { requireAccountSession } from "lib/user-settings/requireAccountSession";

const PASSWORD_RECOVERY_LIFETIME_MS = 10 * 60 * 1000;

/** One verified reset link: its account and the session it created. Kept in this tab's memory only. */
export type PasswordRecovery = Readonly<{
  accountId: string;
  email: string;
  sessionId: string;
  accessToken: string;
  expiresAt: number;
}>;

let handedOver: PasswordRecovery | null = null;

function sessionIdOf(accessToken: string): string | null {
  try {
    const payload = accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { session_id: sessionId } = JSON.parse(window.atob(payload));
    return typeof sessionId === "string" && sessionId ? sessionId : null;
  } catch {
    return null;
  }
}

function recoveryFor(session: Session | null | undefined): PasswordRecovery | null {
  const sessionId = session ? sessionIdOf(session.access_token) : null;
  if (!session?.user?.id || !session.user.email || !sessionId) {
    return null;
  }

  return {
    accountId: session.user.id,
    email: session.user.email,
    sessionId,
    accessToken: session.access_token,
    expiresAt: Math.min(
      Date.now() + PASSWORD_RECOVERY_LIFETIME_MS,
      (session.expires_at ?? Infinity) * 1000
    )
  };
}

/** For `exchangeCodeForSession`: the client reports whether the code answers a reset request. */
export function recoveryFromCode(
  data: { session: Session | null; redirectType?: string | null } | null | undefined
): PasswordRecovery | null {
  return data?.redirectType === "PASSWORD_RECOVERY" ? recoveryFor(data.session) : null;
}

/** For `verifyOtp` called with the type "recovery", which the server checks. */
export function recoveryFromVerifiedToken(
  data: { session: Session | null } | null | undefined
): PasswordRecovery | null {
  return recoveryFor(data?.session);
}

/** Passes a recovery from the callback page to the reset page, within this tab. */
export function handOverRecovery(recovery: PasswordRecovery) {
  handedOver = recovery;
}

/** Can be taken once. */
export function takeHandedOverRecovery(): PasswordRecovery | null {
  const recovery = handedOver;
  handedOver = null;
  return recovery;
}

/** Whether the recovery is still in time and its own session is still the one stored. */
export async function isRecoveryCurrent(recovery: PasswordRecovery): Promise<boolean> {
  if (Date.now() >= recovery.expiresAt) {
    return false;
  }

  try {
    const session = await requireAccountSession(recovery.accountId);
    return sessionIdOf(session.access_token) === recovery.sessionId;
  } catch {
    return false;
  }
}
