// Grouped alias review is a runtime switch: the public.feature_switches row "alias.grouped" (see
// ./switches.server.ts and lib/featureSwitches.ADOPT.md). This module is client-safe on purpose (client pages reach it
// through tweetPlayerEvents and newsFeed), so it holds only a fail-closed snapshot. The server-only loader registers
// itself (instrumentation.ts and the server entry points import ./switches.server); without it every getter reads OFF.
export type AliasSwitchSnapshot = { readonly grouped: boolean; readonly writes: boolean; readonly readerOrigin: string | null };

export const ALIAS_SWITCHES_OFF: AliasSwitchSnapshot = Object.freeze({ grouped: false, writes: false, readerOrigin: null });
// Vitest re-reads every time, so tests can change the switch between cases.
const snapshotTtlMs = () => (process.env.VITEST ? 0 : 30_000);

let snapshot: AliasSwitchSnapshot = ALIAS_SWITCHES_OFF;
let readAt = Number.NEGATIVE_INFINITY;
let loader: (() => Promise<AliasSwitchSnapshot>) | null = null;
let pending: Promise<AliasSwitchSnapshot> | null = null;

export function registerAliasSwitchLoader(next: () => Promise<AliasSwitchSnapshot>) {
  loader = next;
  readAt = Number.NEGATIVE_INFINITY;
}

/** Server entry points await this before reading the getters. A failed read is OFF. */
export function refreshAliasSwitches(): Promise<AliasSwitchSnapshot> {
  if (!loader) return Promise.resolve(ALIAS_SWITCHES_OFF);
  const age = Date.now() - readAt;
  if (snapshotTtlMs() > 0 && age >= 0 && age < snapshotTtlMs()) return Promise.resolve(snapshot);
  pending ??= loader()
    .catch(() => ALIAS_SWITCHES_OFF)
    .then((next) => {
      snapshot = next;
      readAt = Date.now();
      return next;
    })
    .finally(() => { pending = null; });
  return pending;
}

function current(): AliasSwitchSnapshot {
  const ttl = snapshotTtlMs();
  const age = Date.now() - readAt;
  if (loader && ttl > 0 && !(age >= 0 && age < ttl)) void refreshAliasSwitches();   // lazy refresh; entries await it
  return snapshot;
}

export const groupedAliasReviewEnabled = () => current().grouped;

export const groupedAliasWritesReady = () => {
  const state = current();
  return state.grouped && state.writes;
};

export const pendingReleaseScopeMessage = "Archive discovery and corrections are unavailable in this pending-queue release.";

// Archive (history) review is a separate release scope. It stays off unless explicitly enabled,
// so a deployment with only the pending-pilot flags behaves exactly like the pending-only release.
export const aliasHistoryReviewEnabled = () => process.env.PLAYER_ALIAS_HISTORY_REVIEW_ENABLED === "true";
