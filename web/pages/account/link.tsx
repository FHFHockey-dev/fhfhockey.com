import { useEffect, useRef, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";

import Container from "components/Layout/Container";
import PageTitle from "components/PageTitle";
import { useAuth } from "contexts/AuthProviderContext";
import supabase from "lib/supabase/client";
import { requireAccountSession } from "lib/user-settings/requireAccountSession";

import styles from "../auth/Callback.module.scss";

const PROVIDERS = {
  yahoo: { name: "Yahoo", settings: "/account?section=connected-accounts" },
  patreon: { name: "Patreon", settings: "/account?section=patreon" },
} as const;
type Problem = { message: string; signIn?: boolean };

/**
 * Why the callback already refused the link. It says so to anyone, signed in or not.
 * An earlier link may have worked before this one was refused, so these say that nothing new was linked.
 */
const REFUSED: Record<string, (name: string) => string> = {
  browser: (name) => `Nothing new was linked. This page may have opened in a different browser or app from the one you started in, or the connection has expired. Go back to the browser you started in and press Connect ${name} again there. If it opens the app again, connect on a computer instead.`,
  newer: (name) => `Nothing new was linked here, because you started connecting ${name} again in another tab. Finish it in that tab, or press Connect ${name} again.`,
};

const SESSION_CHECKS = 8;
const SESSION_CHECK_MS = 1000;

/** Yahoo or Patreon has sent the browser back. The link is finished here, once, by the checked signed-in person. */
export default function AccountLinkPage() {
  const router = useRouter();
  const addressReady = router.isReady;
  const { user, isLoading } = useAuth();
  const personId = user?.id ?? null;
  const requested = Array.isArray(router.query.provider) ? router.query.provider[0] : router.query.provider;
  const provider = requested === "yahoo" || requested === "patreon" ? requested : null;
  const { name, settings } = provider ? PROVIDERS[provider] : { name: "account", settings: "/account" };

  const refusal = Array.isArray(router.query.problem) ? router.query.problem[0] : router.query.problem;
  const refused = refusal && Object.hasOwn(REFUSED, refusal) ? REFUSED[refusal] : null;

  const [problem, setProblem] = useState<Problem | null>(null);
  const [checks, setChecks] = useState(0);
  const sent = useRef(false);
  const shownPerson = useRef(personId);
  shownPerson.current = personId;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!addressReady || sent.current) return;
    if (!provider) {
      setProblem({ message: "There is no connection to finish here." });
      return;
    }
    if (refused) {
      setProblem({ message: refused(name) });
      return;
    }
    if (isLoading) return;
    let current = true;
    let timer: number | undefined;

    if (!personId) {
      // A slow or failed check is not the same as nobody being signed in.
      void supabase.auth.getSession()
        .then(({ data, error }) => !error && !data.session, () => false)
        .then((nobody) => {
          if (!current) return;
          if (nobody) {
            // Whoever signs in later may not be the one who approved. Without a sign-in this only deletes the waiting approval.
            sent.current = true;
            void fetch(`/api/v1/account/${provider}/finish`, { method: "POST" }).catch(() => undefined);
            setProblem({ message: `You're not signed in, so nothing new was linked. Sign in, then connect ${name} again.`, signIn: true });
          } else if (checks < SESSION_CHECKS) timer = window.setTimeout(() => setChecks((count) => count + 1), SESSION_CHECK_MS);
          else setProblem({ message: "We couldn't confirm who is signed in, so nothing new was linked yet. Reload this page to try again." });
        });
      return () => { current = false; window.clearTimeout(timer); };
    }

    setProblem(null);
    const finish = async () => {
      let token: string;
      try {
        token = (await requireAccountSession(personId)).access_token;
      } catch (cause) {
        if (current) setProblem({ message: cause instanceof Error ? cause.message : "Sign in again to continue." });
        return;
      }
      if (!current || sent.current) return;
      sent.current = true;
      const isShown = () => mounted.current && shownPerson.current === personId;
      try {
        const response = await fetch(`/api/v1/account/${provider}/finish`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await response.json().catch(() => null);
        if (!isShown()) {
          if (mounted.current) setProblem({ message: `You're signed in to a different account now. Check your account settings to see if ${name} is connected.` });
          return;
        }
        if (response.ok && typeof body?.next === "string" && /^\/(?![/\\])/.test(body.next)) {
          await router.replace(body.next);
          return;
        }
        setProblem(response.status === 401
          ? { message: `Your sign-in has expired, so nothing new was linked. Sign in, then connect ${name} again.`, signIn: true }
          : { message: typeof body?.error === "string" ? body.error : `${name} could not be connected. Please try again.` });
      } catch {
        if (mounted.current) setProblem({ message: `We couldn't confirm whether ${name} was connected. Check your account settings before trying again.` });
      }
    };
    void finish();
    return () => { current = false; };
  }, [addressReady, checks, isLoading, name, personId, provider, refused, router]);

  return (
    <>
      <Head>
        <title>Connect your account | FHFHockey</title>
        <meta name="referrer" content="no-referrer" />
      </Head>
      <Container className={styles.container}>
        <PageTitle className={styles.pageTitle}>Connect your account</PageTitle>
        <div className={styles.card}>
          <h2 className={styles.title}>{problem ? `${provider ? name : "Account"} connection` : `Connecting ${name}`}</h2>
          {problem ? (
            <div className={styles.errorNote} role="alert">{problem.message}</div>
          ) : (
            <div className={styles.processingNote} role="status">One moment while we finish connecting your account. This can take a little while.</div>
          )}
          {problem && (
            <div className={styles.actions}>
              {problem.signIn && <Link href="/auth?mode=sign-in" className={styles.primaryAction}>Sign in</Link>}
              <Link href={settings} className={problem.signIn ? styles.secondaryAction : styles.primaryAction}>Account settings</Link>
            </div>
          )}
        </div>
      </Container>
    </>
  );
}
