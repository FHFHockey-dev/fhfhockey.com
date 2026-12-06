export const groupedAliasReviewEnabled = () => process.env.PLAYER_ALIAS_GROUPED_REVIEW_ENABLED === "true";

export const groupedAliasWritesReady = () =>
  groupedAliasReviewEnabled() && process.env.PLAYER_ALIAS_GROUPED_REPLAY_POST_READY === "true";

export const pendingReleaseScopeMessage = "Archive discovery and corrections are unavailable in this pending-queue release.";
