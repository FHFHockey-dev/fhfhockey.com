import { useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "contexts/AuthProviderContext";
import { buildPersonalizedRecommendations, type RecommendationCandidate, type RecommendationOptions, type RecommendationResult } from "lib/draft-pro/recommendations";
import { draftProRecommendationsInputSchema } from "lib/draft-pro/recommendationsContract";
import { requireAccountSession } from "lib/user-settings/requireAccountSession";

type Input = RecommendationOptions & { candidates: RecommendationCandidate[]; dataOrigin: "server" | "local_csv" | "private_import" };

export function useDraftProRecommendations(input: Input | null, enabled: boolean) {
  /** The account the page is showing. Advice is asked for by it, and shown only to it. */
  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const failed = useRef(false);
  const [attempt, setAttempt] = useState(0);
  // Signed in again: advice that could not load before can now.
  useEffect(() => { if (user && failed.current) setAttempt((current) => current + 1); }, [user]);
  const [state, setState] = useState<{ key: string | null; status: "idle" | "loading" | "ready" | "error"; results: RecommendationResult[] | null; error: string | null }>({ key: null, status: "idle", results: null, error: null });
  const body = useMemo(() => input ? JSON.stringify(input) : null, [input]);
  const key = body && `${accountId}:${body}`;

  useEffect(() => {
    failed.current = false;
    if (!enabled || !body) {
      setState({ key, status: "idle", results: null, error: null });
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        setState({ key, status: "loading", results: null, error: null });
        if (!accountId) throw new Error("Sign in to use Draft Pro recommendations.");
        const session = await requireAccountSession(accountId);
        if (controller.signal.aborted) return;
        const localInput = JSON.parse(body) as Input;
        const isPrivate = localInput.dataOrigin !== "server";
        // Validate locally without transmitting private player names or statistics.
        if (isPrivate) draftProRecommendationsInputSchema.parse(localInput);
        const response = await fetch("/api/v1/draft-pro/recommendations", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: isPrivate ? JSON.stringify({ dataOrigin: localInput.dataOrigin, authorizeOnly: true }) : body,
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.data) throw new Error(payload?.error?.message ?? "Draft Pro recommendations are unavailable.");
        if (controller.signal.aborted) return;
        if (isPrivate && payload.data.authorized !== true) throw new Error("Draft Pro access could not be verified.");
        const results = isPrivate
          ? buildPersonalizedRecommendations(localInput.candidates, localInput)
          : payload.data as RecommendationResult[];
        setState({ key, status: "ready", results, error: null });
      })().catch((error: unknown) => {
        if (controller.signal.aborted) return;
        failed.current = true;
        setState({ key, status: "error", results: null, error: error instanceof Error ? error.message : "Draft Pro recommendations are unavailable." });
      });
    }, 200);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [accountId, attempt, body, enabled, key]);

  return enabled && state.key === key
    ? state
    : { key, status: enabled && body ? "loading" as const : "idle" as const, results: null, error: null };
}
