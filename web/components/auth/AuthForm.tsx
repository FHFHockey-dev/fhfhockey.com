import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";

import supabase from "lib/supabase/client";
import { resetSupabaseBrowserAuthState } from "lib/supabase/browser-auth";
import { sanitizeAuthReturnPath } from "lib/supabase/auth-callback-location";

import type { AuthModalMode } from "./AuthModal";
import styles from "./AuthForm.module.scss";

type AuthFormProps = {
  mode: AuthModalMode;
  onSuccess?: () => void;
  /** Hide the "Open /auth" link when the form is already on /auth. */
  showFallbackLink?: boolean;
};

type FormState = {
  email: string;
  password: string;
  confirmPassword: string;
};

type AuthFeedbackTone = "error" | "notice" | "success";

type AuthFeedback = {
  message: string;
  tone: AuthFeedbackTone;
};

function getAuthRedirectUrl(path: string) {
  let origin =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXT_PUBLIC_VERCEL_URL ||
    (typeof window !== "undefined" ? window.location.origin : "http://localhost:3000");

  if (!origin.startsWith("http")) {
    origin = `https://${origin}`;
  }

  const normalizedOrigin = origin.endsWith("/") ? origin : `${origin}/`;
  return new URL(path, normalizedOrigin).toString();
}

function getCurrentReturnPath() {
  if (typeof window === "undefined") {
    return "/";
  }

  return sanitizeAuthReturnPath(`${window.location.pathname}${window.location.search}`);
}

function buildCallbackRedirectUrl() {
  return buildCallbackRedirectUrlForPath(getCurrentReturnPath());
}

function buildCallbackRedirectUrlForPath(nextPath: string) {
  const redirectUrl = new URL(getAuthRedirectUrl("/auth/callback"));
  redirectUrl.searchParams.set("next", sanitizeAuthReturnPath(nextPath));
  return redirectUrl.toString();
}

function buildPasswordResetRedirectUrl() {
  return getAuthRedirectUrl("/auth/reset-password");
}

function rememberPasswordResetReturnPath() {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem("fhfh:post-password-reset-next", getCurrentReturnPath());
  } catch {
    // Ignore storage failures and fall back to default account routing later.
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string) {
  return new Promise<T>((resolve, reject) => {
    const timeoutHandle = window.setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);

    promise
      .then((value) => {
        window.clearTimeout(timeoutHandle);
        resolve(value);
      })
      .catch((error) => {
        window.clearTimeout(timeoutHandle);
        reject(error);
      });
  });
}

const ANSWER_TIMEOUT_MS = 12000;

/** What the user started last, in any form on the page. Only something newer ends it, not closing the form. */
let current: AbortController | null = null;

/**
 * Starts the password sign-in so that it can be cancelled. The library acts on an answer by itself, whatever the form shows,
 * so only a cancelled request is really over.
 * It takes no cancel signal, but reads its request function once, at the call: only this one request gets the signal.
 */
function startPasswordSignIn(email: string, password: string, signal: AbortSignal) {
  const auth = supabase.auth as unknown as { fetch?: typeof fetch };
  const send = auth.fetch;
  if (send) auth.fetch = (input, init) => send(input, { ...init, signal });
  try {
    return supabase.auth.signInWithPassword({ email, password });
  } finally {
    if (send) auth.fetch = send;
  }
}

export default function AuthForm({ mode, onSuccess, showFallbackLink = true }: AuthFormProps) {
  const [formState, setFormState] = useState<FormState>({
    email: "",
    password: "",
    confirmPassword: ""
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<AuthFeedback | null>(null);
  // Counts what the user starts. A late answer may speak only while nothing newer has begun.
  const attemptRef = useRef(0);

  useEffect(() => {
    const attempts = attemptRef;
    return () => {
      attempts.current += 1;
    };
  }, [mode]);

  useEffect(() => {
    setFeedback(null);
    setFormState((current) => ({
      email: current.email,
      password: "",
      confirmPassword: ""
    }));
  }, [mode]);

  const isForgotPasswordMode = mode === "forgot-password";
  const isSignUpMode = mode === "sign-up";

  const submitLabel = useMemo(() => {
    if (mode === "sign-up") return "Create Account";
    if (mode === "forgot-password") return "Send Recovery Email";
    return "Sign In";
  }, [mode]);

  function updateField(field: keyof FormState, value: string) {
    setFormState((current) => ({
      ...current,
      [field]: value
    }));
  }

  function setError(message: string) {
    setFeedback({ tone: "error", message });
  }

  function setNotice(message: string) {
    setFeedback({ tone: "notice", message });
  }

  function setSuccess(message: string) {
    setFeedback({ tone: "success", message });
  }

  function startAttempt() {
    const attempt = ++attemptRef.current;
    current?.abort();
    const controller = new AbortController();
    current = controller;
    return { controller, isLatest: () => attemptRef.current === attempt };
  }

  /** The request failed or gave no answer in time: say so and switch the form on again. */
  function giveUp(error: unknown) {
    setError(normalizeAuthErrorMessage(error instanceof Error ? error.message : String(error), mode));
    setIsSubmitting(false);
  }

  /** After "No answer yet": a refusal means that no mail will come. After a server fault or a lost connection it still may. */
  function showLateRefusal(error: { message: string; status?: number }) {
    if (error.status && error.status >= 400 && error.status < 500) {
      setError(normalizeAuthErrorMessage(error.message, mode));
    }
  }

  async function handleResetLocalSession() {
    startAttempt();
    setIsSubmitting(true);
    setFeedback(null);

    await resetSupabaseBrowserAuthState(supabase);

    setSuccess(
      "Local FHFH auth storage was reset. Try signing in again without clearing your full browser history."
    );
    setIsSubmitting(false);
  }

  function normalizeAuthErrorMessage(message: string, activeMode: AuthModalMode) {
    const normalized = message.toLowerCase();

    if (
      normalized.includes("invalid login credentials") ||
      normalized.includes("invalid credentials")
    ) {
      return "That email/password combination did not match an active account.";
    }

    if (
      normalized.includes("email not confirmed") ||
      normalized.includes("email not confirmed")
    ) {
      return "Your email is not verified yet. Check your inbox and confirm your account before signing in.";
    }

    if (normalized.includes("user already registered")) {
      return activeMode === "sign-up"
        ? "An account with that email already exists. Use Sign In or Google instead."
        : "That account already exists. Try signing in instead of creating a new account.";
    }

    if (normalized.includes("provider is not enabled")) {
      return "This sign-in provider is not enabled yet in Supabase. Finish the provider setup first.";
    }

    if (normalized.includes("popup") || normalized.includes("redirect")) {
      return "The authentication redirect could not be started. Check your provider and redirect URL configuration.";
    }

    return message;
  }

  async function handleOAuthAuth(provider: "google" | "github") {
    const { controller } = startAttempt();
    setIsSubmitting(true);
    setFeedback(null);

    await resetSupabaseBrowserAuthState(supabase);
    if (controller.signal.aborted) {
      setIsSubmitting(false);
      return;
    }

    const providerLabel = provider === "github" ? "GitHub" : "Google";
    const timeoutMessage = `${providerLabel} sign-in did not start cleanly. Reset the local auth session and try again.`;
    let error: { message: string } | null;
    try {
      ({ error } = await withTimeout(
        supabase.auth.signInWithOAuth({
          provider,
          options: {
            redirectTo: buildCallbackRedirectUrl()
          }
        }),
        ANSWER_TIMEOUT_MS,
        timeoutMessage
      ));
    } catch (failure) {
      giveUp(failure);
      return;
    }

    if (error) {
      setError(
        normalizeAuthErrorMessage(
          error.message.replace(/^provider/i, providerLabel),
          mode
        )
      );
      setIsSubmitting(false);
      return;
    }

    // The browser is on its way to the provider. If this page is still here later, it didn't get there.
    window.setTimeout(() => giveUp(new Error(timeoutMessage)), ANSWER_TIMEOUT_MS);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isForgotPasswordMode) {
      const normalizedEmail = formState.email.trim();
      if (!normalizedEmail) {
        setError("Enter the email address attached to your account.");
        return;
      }

      const { isLatest } = startAttempt();
      setIsSubmitting(true);
      setFeedback(null);

      rememberPasswordResetReturnPath();

      const showSent = () =>
        setSuccess(
          "Password reset email sent. Open the recovery link from your inbox to choose a new password."
        );
      const request = supabase.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: buildPasswordResetRedirectUrl()
      });
      let error: { message: string } | null;
      try {
        ({ error } = await withTimeout(
          request,
          ANSWER_TIMEOUT_MS,
          "No answer yet. The recovery email may still arrive: check your inbox before you ask again."
        ));
      } catch (failure) {
        giveUp(failure);
        // Not cancelled: the mail may be on its way, and the library would delete the key its link needs.
        void request.then((late) => {
          if (!isLatest()) return;
          if (late.error) showLateRefusal(late.error);
          else showSent();
        }, () => {});
        return;
      }

      if (error) {
        setError(normalizeAuthErrorMessage(error.message, mode));
        setIsSubmitting(false);
        return;
      }

      showSent();
      setIsSubmitting(false);
      return;
    }

    const normalizedEmail = formState.email.trim();
    if (!normalizedEmail || !formState.password) {
      setError("Enter both your email and password.");
      return;
    }

    if (isSignUpMode && formState.password !== formState.confirmPassword) {
      setError("Your password confirmation does not match.");
      return;
    }

    const { controller, isLatest } = startAttempt();
    setIsSubmitting(true);
    setFeedback(null);

    if (mode === "sign-in") {
      await resetSupabaseBrowserAuthState(supabase);
      if (controller.signal.aborted) {
        setIsSubmitting(false);
        return;
      }

      const request = startPasswordSignIn(normalizedEmail, formState.password, controller.signal);
      let error: { message: string } | null;
      try {
        ({ error } = await withTimeout(
          request,
          ANSWER_TIMEOUT_MS,
          "Sign-in timed out while reusing stale local auth state. Reset the local auth session and try again."
        ));
      } catch (failure) {
        controller.abort();
        giveUp(failure);
        // Only if the answer had arrived in time and the library was still storing it: the user is signed in after all.
        void request.then((late) => {
          if (!late.error && isLatest()) onSuccess?.();
        }, () => {});
        return;
      }

      if (error) {
        // Cancelled because the user went on elsewhere: nothing to report.
        if (!controller.signal.aborted) setError(normalizeAuthErrorMessage(error.message, mode));
        setIsSubmitting(false);
        return;
      }

      onSuccess?.();
      return;
    }

    const request = supabase.auth.signUp({
      email: normalizedEmail,
      password: formState.password,
      options: {
        emailRedirectTo: buildCallbackRedirectUrl()
      }
    });
    let answer: Awaited<typeof request>;
    try {
      answer = await withTimeout(
        request,
        ANSWER_TIMEOUT_MS,
        "No answer yet. Your account may already have been created: check your inbox before you try again."
      );
    } catch (failure) {
      giveUp(failure);
      // Not cancelled, for the same reasons as the recovery email.
      void request.then((late) => {
        if (!isLatest()) return;
        if (late.error) showLateRefusal(late.error);
        else finishSignUp(late.data);
      }, () => {});
      return;
    }

    if (answer.error) {
      setError(normalizeAuthErrorMessage(answer.error.message, mode));
      setIsSubmitting(false);
      return;
    }

    finishSignUp(answer.data);
  }

  function finishSignUp(data: { user: unknown; session: unknown }) {
    if (data.session) {
      onSuccess?.();
      return;
    }

    if (data.user && !data.session) {
      setSuccess(
        "Check your email to verify your account before using protected settings."
      );
      setIsSubmitting(false);
      return;
    }

    setNotice(
      "Account creation was accepted, but the auth state still needs confirmation. Check your inbox before trying to sign in."
    );
    setIsSubmitting(false);
  }

  return (
    <div className={styles.authFormWrap}>
      {!isForgotPasswordMode ? (
        <>
          <div className={styles.oauthButtonStack}>
            <button
              type="button"
              className={`${styles.oauthButton} ${styles.googleButton}`}
              onClick={() => void handleOAuthAuth("google")}
              disabled={isSubmitting}
            >
              {mode === "sign-up" ? "Sign Up with Google" : "Continue with Google"}
            </button>
            <button
              type="button"
              className={`${styles.oauthButton} ${styles.githubButton}`}
              onClick={() => void handleOAuthAuth("github")}
              disabled={isSubmitting}
            >
              {mode === "sign-up" ? "Sign Up with GitHub" : "Continue with GitHub"}
            </button>
          </div>

          <div className={styles.divider}>
            <span className={styles.dividerLine} />
            <span className={styles.dividerLabel}>or use email and password</span>
            <span className={styles.dividerLine} />
          </div>
        </>
      ) : null}

      <form className={styles.form} onSubmit={(event) => void handleSubmit(event)}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Email</span>
          <input
            type="email"
            value={formState.email}
            onChange={(event) => updateField("email", event.target.value)}
            className={styles.input}
            autoComplete="email"
            placeholder="you@example.com"
            disabled={isSubmitting}
          />
        </label>

        {!isForgotPasswordMode ? (
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Password</span>
            <input
              type="password"
              value={formState.password}
              onChange={(event) => updateField("password", event.target.value)}
              className={styles.input}
              autoComplete={isSignUpMode ? "new-password" : "current-password"}
              placeholder={
                isSignUpMode ? "Create a password" : "Enter your password"
              }
              disabled={isSubmitting}
            />
          </label>
        ) : null}

        {isSignUpMode ? (
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Confirm Password</span>
            <input
              type="password"
              value={formState.confirmPassword}
              onChange={(event) =>
                updateField("confirmPassword", event.target.value)
              }
              className={styles.input}
              autoComplete="new-password"
              placeholder="Confirm your password"
              disabled={isSubmitting}
            />
          </label>
        ) : null}

        {isForgotPasswordMode ? (
          <div className={styles.pendingState}>
            Send a recovery email to the address on your account. The recovery
            link will land on the dedicated password reset screen before you are
            returned to the rest of the site.
          </div>
        ) : null}

        {feedback ? (
          <div
            className={
              feedback.tone === "error"
                ? styles.errorMessage
                : feedback.tone === "success"
                ? styles.successMessage
                : styles.noticeMessage
            }
            role={feedback.tone === "error" ? "alert" : undefined}
            aria-live={feedback.tone === "error" ? undefined : "polite"}
          >
            {feedback.message}
          </div>
        ) : null}

        <button
          type="submit"
          className={styles.submitButton}
          disabled={
            isSubmitting ||
            !formState.email.trim() ||
            (!isForgotPasswordMode && !formState.password)
          }
        >
          {isSubmitting ? "Working..." : submitLabel}
        </button>
      </form>

      <div className={showFallbackLink ? styles.fallbackRow : styles.resetRow}>
        {showFallbackLink ? (
          <>
            <span className={styles.fallbackLabel}>Need the full fallback page?</span>
            <Link href={`/auth?mode=${mode}`} className={styles.fallbackLink}>
              Open /auth
            </Link>
          </>
        ) : null}
        <button
          type="button"
          className={styles.resetSessionButton}
          onClick={() => void handleResetLocalSession()}
          disabled={isSubmitting}
        >
          Reset Local Auth
        </button>
      </div>
    </div>
  );
}
