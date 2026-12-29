import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";

import Container from "components/Layout/Container";
import PageTitle from "components/PageTitle";
import ClientOnly from "components/ClientOnly";
import {
  consumeAuthCallbackLocation,
  navigateToAuthFallback,
  sanitizeAuthReturnPath
} from "lib/supabase/auth-callback-location";
import supabase from "lib/supabase/client";
import {
  isRecoveryCurrent,
  recoveryFromCode,
  recoveryFromVerifiedToken,
  takeHandedOverRecovery,
  type PasswordRecovery
} from "lib/supabase/password-recovery";

import styles from "./ResetPassword.module.scss";

type PageState = "checking" | "ready" | "success" | "error";
type FormError = {
  message: string;
  field?: "password" | "confirmPassword";
};
const VALID_OTP_TYPES = new Set(["recovery"]);
const PASSWORD_UPDATE_TIMEOUT_MS = 15000;
const SAFE_DOCUMENT_TITLE = "Reset Password | FHFHockey";
const EXPIRED_LINK_MESSAGE =
  "This reset link has expired or was already used. Request a new reset email and try again.";
const UNCONFIRMED_LINK_MESSAGE =
  "We couldn't verify this reset link. Request a new reset email and try again.";
const NO_LINK_MESSAGE =
  "Open the link in your reset email to choose a new password. If you reloaded or came back to this page, request a new reset email.";
const TIMED_OUT_MESSAGE =
  "This reset has timed out. Request a new reset email and try again.";
const ACCOUNT_LEFT_MESSAGE =
  "This form is closed because the account it was opened for is no longer signed in here. Request a new reset email and try again.";

function reasonEnded(recovery: PasswordRecovery) {
  return Date.now() >= recovery.expiresAt ? TIMED_OUT_MESSAGE : ACCOUNT_LEFT_MESSAGE;
}

function getStoredNextPath() {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    return window.localStorage.getItem("fhfh:post-password-reset-next");
  } catch {
    return null;
  }
}

function clearStoredNextPath() {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.removeItem("fhfh:post-password-reset-next");
  } catch {
    // Ignore storage failures.
  }
}

async function updatePassword(accessToken: string, password: string) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => {
    controller.abort();
  }, PASSWORD_UPDATE_TIMEOUT_MS);

  try {
    const response = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/user`,
      {
        method: "PUT",
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLIC_KEY || "",
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ password }),
        signal: controller.signal
      }
    );

    const rawBody = await response.text();
    const parsedBody = rawBody ? JSON.parse(rawBody) : null;

    if (!response.ok) {
      const message =
        parsedBody?.msg ||
        parsedBody?.message ||
        `Failed to update password (${response.status}).`;
      throw new Error(message);
    }

    return parsedBody;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(
        "Updating your password took too long. Try again, and if it keeps happening, request a new reset email."
      );
    }

    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export default function ResetPasswordPage() {
  const router = useRouter();
  const replaceRoute = router.replace;
  const consumedCallbackRef = useRef<
    ReturnType<typeof consumeAuthCallbackLocation> | null
  >(null);
  const sessionLoadRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(false);
  const recoveryRef = useRef<PasswordRecovery | null>(null);
  const isSubmittingRef = useRef(false);
  const [pageState, setPageState] = useState<PageState>("checking");
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [message, setMessage] = useState(
    "Checking your reset link…"
  );
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [formError, setFormError] = useState<FormError | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [callbackNextPath, setCallbackNextPath] = useState<string | null>(null);

  const nextPath = useMemo(() => {
    const nextParam = router.query.next;
    return sanitizeAuthReturnPath(
      Array.isArray(nextParam)
        ? nextParam[0]
        : nextParam || getStoredNextPath() || "/account",
      "/account"
    );
  }, [router.query.next]);

  /** Ends the recovery: no form, nothing typed left behind, no address shown. */
  const closeForm = useCallback((reason: string) => {
    recoveryRef.current = null;
    setAccountEmail(null);
    setPassword("");
    setConfirmPassword("");
    setFormError(null);
    setPageState("error");
    setMessage(reason);
  }, []);

  const closeIfNotCurrent = useCallback(async () => {
    const recovery = recoveryRef.current;
    if (!recovery || (await isRecoveryCurrent(recovery))) {
      return;
    }

    // While a change is on its way, its own answer decides what the page says.
    if (mountedRef.current && recoveryRef.current === recovery && !isSubmittingRef.current) {
      closeForm(reasonEnded(recovery));
    }
  }, [closeForm]);

  const openForm = useCallback(
    async (recovery: PasswordRecovery | null, reasonIfNone: string) => {
      const isCurrent = recovery !== null && (await isRecoveryCurrent(recovery));
      if (!mountedRef.current) {
        return;
      }

      if (!recovery || !isCurrent) {
        closeForm(recovery ? reasonEnded(recovery) : reasonIfNone);
        return;
      }

      recoveryRef.current = recovery;
      setAccountEmail(recovery.email);
      setPageState("ready");
      setMessage("Choose a new password for your account.");
    },
    [closeForm]
  );

  useEffect(() => {
    if (!accountEmail || isSubmitting || !recoveryRef.current) {
      return;
    }

    const timeoutId = window.setTimeout(
      () => void closeIfNotCurrent(),
      Math.max(0, recoveryRef.current.expiresAt - Date.now())
    );
    return () => window.clearTimeout(timeoutId);
  }, [accountEmail, closeIfNotCurrent, isSubmitting]);

  // A page restored by the back button starts over.
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted && recoveryRef.current) {
        closeForm(NO_LINK_MESSAGE);
      }
    };
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, [closeForm]);

  useEffect(() => {
    mountedRef.current = true;
    document.title = SAFE_DOCUMENT_TITLE;
    let callback: ReturnType<typeof consumeAuthCallbackLocation>;
    try {
      callback = consumedCallbackRef.current || consumeAuthCallbackLocation();
      consumedCallbackRef.current = callback;
    } catch {
      setPageState("error");
      setMessage(
        "We couldn't open this reset link. Request a new reset email and try again."
      );
      navigateToAuthFallback((url) => replaceRoute(url));
      return () => {
        mountedRef.current = false;
      };
    }

    if (callback.nextValue) {
      setCallbackNextPath(sanitizeAuthReturnPath(callback.nextValue, "/account"));
    }

    async function loadSession() {
      const {
        code,
        tokenHash,
        verificationType,
        accessToken,
        refreshToken
      } = callback;

      // The link reported an error, so there is no account to open the form for.
      if (callback.hasProviderError) {
        closeForm(EXPIRED_LINK_MESSAGE);
        return;
      }

      if (code) {
        const { data, error } = await supabase.auth.exchangeCodeForSession(code);

        if (!mountedRef.current) {
          return;
        }

        if (error) {
          closeForm(UNCONFIRMED_LINK_MESSAGE);
          return;
        }

        await openForm(recoveryFromCode(data), UNCONFIRMED_LINK_MESSAGE);
        return;
      }

      if (tokenHash && VALID_OTP_TYPES.has(verificationType)) {
        const { data, error } = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: "recovery"
        });

        if (!mountedRef.current) {
          return;
        }

        if (error) {
          closeForm(UNCONFIRMED_LINK_MESSAGE);
          return;
        }

        await openForm(recoveryFromVerifiedToken(data), UNCONFIRMED_LINK_MESSAGE);
        return;
      }

      // Reset links always arrive as a code or a token hash.
      if (tokenHash || accessToken || refreshToken) {
        closeForm(UNCONFIRMED_LINK_MESSAGE);
        return;
      }

      await openForm(takeHandedOverRecovery(), NO_LINK_MESSAGE);
    }

    if (!sessionLoadRef.current) {
      sessionLoadRef.current = loadSession().catch(() => {
        if (!mountedRef.current) {
          return;
        }

        closeForm(UNCONFIRMED_LINK_MESSAGE);
      });
    }

    // Not awaited: the client finishes telling its listeners before it answers.
    const { data: authListener } = supabase.auth.onAuthStateChange(() => {
      void closeIfNotCurrent();
    });

    return () => {
      mountedRef.current = false;
      authListener.subscription.unsubscribe();
    };
  }, [closeForm, closeIfNotCurrent, openForm, replaceRoute]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const recovery = recoveryRef.current;
    if (isSubmittingRef.current || !recovery) {
      return;
    }

    if (password.length < 8) {
      setFormError({
        message: "Use a password with at least 8 characters.",
        field: "password"
      });
      return;
    }

    if (password !== confirmPassword) {
      setFormError({
        message: "The two passwords don't match.",
        field: "confirmPassword"
      });
      return;
    }

    setFormError(null);
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setMessage("Updating your password now.");

    // Confirm the recovery again, then send with its own session.
    const current = await isRecoveryCurrent(recovery);
    if (!mountedRef.current || recoveryRef.current !== recovery) return;
    if (!current || Date.now() >= recovery.expiresAt) {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
      closeForm(reasonEnded(recovery));
      return;
    }

    try {
      await updatePassword(recovery.accessToken, password);
    } catch (error) {
      if (!mountedRef.current || recoveryRef.current !== recovery) return;
      isSubmittingRef.current = false;
      setFormError({
        message: error instanceof Error ? error.message : "Failed to update password."
      });
      setIsSubmitting(false);
      await closeIfNotCurrent();
      return;
    }

    if (!mountedRef.current || recoveryRef.current !== recovery) return;
    recoveryRef.current = null;
    isSubmittingRef.current = false;
    setPageState("success");
    setMessage(`Password updated for ${recovery.email}.`);
    clearStoredNextPath();
    setIsSubmitting(false);
    setPassword("");
    setConfirmPassword("");
  }

  return (
    <>
      <Head>
        <title>{SAFE_DOCUMENT_TITLE}</title>
        <meta name="robots" content="noindex,nofollow" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <Container className={styles.container}>
        <PageTitle className={styles.pageTitle}>Reset Password</PageTitle>
        <ClientOnly>
          <div className={styles.card}>
            <h2 className={styles.title}>
              {pageState === "error"
                ? "Let's try that again"
                : pageState === "success"
                ? "Password saved"
                : "Choose a new password"}
            </h2>
            <div
              id="reset-password-message"
              role={pageState === "error" || formError ? "alert" : "status"}
              className={
                pageState === "error" || formError
                  ? styles.errorNote
                  : pageState === "success"
                  ? styles.successNote
                  : styles.processingNote
              }
            >
              {formError?.message || message}
            </div>

            {pageState === "ready" && accountEmail ? (
              <form
                className={styles.form}
                onSubmit={(event) => void handleSubmit(event)}
                aria-describedby="reset-password-message"
              >
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>Account</span>
                  <input
                    type="email"
                    value={accountEmail}
                    readOnly
                    className={styles.input}
                    autoComplete="username"
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.fieldLabel}>New Password</span>
                  <input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className={styles.input}
                    autoComplete="new-password"
                    placeholder="Create a new password"
                    disabled={isSubmitting}
                    aria-invalid={formError?.field === "password"}
                    aria-describedby={formError?.field === "password" ? "reset-password-message" : undefined}
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.fieldLabel}>Confirm Password</span>
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    className={styles.input}
                    autoComplete="new-password"
                    placeholder="Confirm your new password"
                    disabled={isSubmitting}
                    aria-invalid={formError?.field === "confirmPassword"}
                    aria-describedby={formError?.field === "confirmPassword" ? "reset-password-message" : undefined}
                  />
                </label>

                <button
                  type="submit"
                  className={styles.submitButton}
                  disabled={isSubmitting || !password || !confirmPassword}
                >
                  {isSubmitting ? "Updating..." : "Update Password"}
                </button>
              </form>
            ) : null}

            <div className={styles.actions}>
              <Link
                href={pageState === "success" ? callbackNextPath || nextPath : "/auth?mode=forgot-password"}
                className={styles.primaryAction}
              >
                {pageState === "success" ? "Continue to site" : "Request a new reset email"}
              </Link>
              <Link href="/" className={styles.secondaryAction}>
                Return to site
              </Link>
            </div>
          </div>
        </ClientOnly>
      </Container>
    </>
  );
}

export async function getServerSideProps() {
  return {
    props: {}
  };
}
