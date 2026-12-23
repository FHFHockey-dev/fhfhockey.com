import { useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "contexts/AuthProviderContext";
import { type DraftProDustInput, type DraftProDustResult } from "lib/draft-pro/dust";
import { requireAccountSession } from "lib/user-settings/requireAccountSession";

export type UseDraftProDustState = {
  status: "idle" | "loading" | "ready" | "error";
  result: DraftProDustResult | null;
  error: string | null;
};

export const DRAFT_PRO_DUST_PRIVATE_IMPORT_SAVE_REQUIRED =
  "Save this private import to your account before using it for DUST.";

export type DraftProDustRequestInput = Omit<DraftProDustInput, "schedule"> & {
  gameKey?: string;
  startWeek: number;
  endWeek: number;
};

/** Adapter only: debounce and abort stale premium calculations; it owns no formulas. */
export function useDraftProDust(input: DraftProDustRequestInput | null, enabled: boolean): UseDraftProDustState {
  /** The account the page is showing. Advice is asked for by it, and shown only to it. */
  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const failed = useRef(false);
  const [attempt, setAttempt] = useState(0);
  // Signed in again: advice that could not load before can now.
  useEffect(() => { if (user && failed.current) setAttempt((current) => current + 1); }, [user]);
  const [state, setState] = useState<UseDraftProDustState & { key: string | null }>({ key: null, status: "idle", result: null, error: null });
  const privateImportSaveRequired = input?.inputOrigin === "private_import" && !input.privateImportAccountSaved;
  const body = useMemo(() => input && !privateImportSaveRequired ? JSON.stringify({
    season: input.season,
    lineupMode: input.lineupMode,
    sort: input.sort,
    inputOrigin: input.inputOrigin,
    privateImportAccountSaved: input.privateImportAccountSaved,
    ...(input.gameKey ? { gameKey: input.gameKey } : {}),
    startWeek: input.startWeek,
    endWeek: input.endWeek,
    roster: input.roster,
    candidates: input.candidates,
    rosterSlots: input.rosterSlots,
  }) : null, [input, privateImportSaveRequired]);
  const key = body && `${accountId}:${body}`;

  useEffect(() => {
    failed.current = false;
    if (privateImportSaveRequired) {
      setState({
        key,
        status: "error",
        result: null,
        error: DRAFT_PRO_DUST_PRIVATE_IMPORT_SAVE_REQUIRED,
      });
      return;
    }
    if (!enabled || !body) {
      setState({ key, status: "idle", result: null, error: null });
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        setState({ key, status: "loading", result: null, error: null });
        if (!accountId) throw new Error("Sign in to use DUST.");
        const session = await requireAccountSession(accountId);
        if (controller.signal.aborted) return;
        const response = await fetch("/api/v1/draft-pro/dust", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body,
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.success) throw new Error(payload?.error?.message ?? "DUST could not be calculated.");
        if (!controller.signal.aborted) setState({ key, status: "ready", result: payload.data as DraftProDustResult, error: null });
      })().catch((error: unknown) => {
        if (controller.signal.aborted) return;
        failed.current = true;
        setState({ key, status: "error", result: null, error: error instanceof Error ? error.message : "DUST could not be calculated." });
      });
    }, 200);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [accountId, attempt, body, enabled, key, privateImportSaveRequired]);
  const { key: _key, ...visible } = state;
  return enabled && state.key === key
    ? visible
    : { status: enabled && body ? "loading" as const : "idle" as const, result: null, error: privateImportSaveRequired ? DRAFT_PRO_DUST_PRIVATE_IMPORT_SAVE_REQUIRED : null };
}
