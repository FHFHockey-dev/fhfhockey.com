export const groupedAliasReviewEnabled = () => process.env.PLAYER_ALIAS_GROUPED_REVIEW_ENABLED === "true";

export const groupedAliasWritesReady = () =>
  groupedAliasReviewEnabled() && process.env.PLAYER_ALIAS_GROUPED_REPLAY_POST_READY === "true";

export const pendingReleaseScopeMessage = "Archive discovery and corrections are unavailable in this pending-queue release.";

// Archive (history) review is a separate release scope. It stays off unless explicitly enabled,
// so a deployment with only the pending-pilot flags behaves exactly like the pending-only release.
export const aliasHistoryReviewEnabled = () => process.env.PLAYER_ALIAS_HISTORY_REVIEW_ENABLED === "true";
