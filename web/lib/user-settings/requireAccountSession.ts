import supabase from "lib/supabase/client";

/**
 * Returns the stored session only while it belongs to the account the page was
 * loaded for. The session is read again on every call because another tab can
 * change it before this page hears about it, so call this right before each write.
 */
export async function requireAccountSession(accountId: string) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error(
      "Your session expired, so nothing was changed. Sign in again to continue.",
    );
  }
  if (session.user?.id !== accountId) {
    throw new Error(
      "You're signed in to a different account now, so nothing was changed. Refresh the page to continue.",
    );
  }
  return session;
}

// Also use between writes. A later failed check cannot say nothing was changed.
export async function confirmAccount(accountId: string) {
  await requireAccountSession(accountId).catch(() => {
    throw new Error(
      "We couldn't load this account's latest details. Refresh the page to continue.",
    );
  });
}

/**
 * Runs a direct table read for the account the page was loaded for. The tables
 * answer "no rows", not an error, to any other session, so an answer counts
 * only if this account is signed in both before and after the read.
 */
export async function readAsAccount<T>(
  accountId: string,
  read: () => PromiseLike<T>,
): Promise<T> {
  await confirmAccount(accountId);
  const answer = await read();
  await confirmAccount(accountId);
  return answer;
}
