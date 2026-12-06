// Public shapes are shared by the existing admin page, its API and the offline adapters.
// Timings and revisions from PostgreSQL stay strings, including fractional microseconds.
export type ReviewActor = { kind: "admin" | "link" | "system"; id: string };
export type ReviewScope = "pending" | "history";
export type ReviewMode = "mention" | "apply" | "save" | "save_apply" | "ignore" | "defer" | "undo" | "replace";
export type ReviewClass = "eligible" | "held" | "unchanged" | "unavailable";
export type FilterValue = string | number | boolean | null | Array<string | number>;
export type ReviewDependency = {
  table: string;
  where: Record<string, FilterValue>;
  columns: string[];
};
export type ReviewGuard = ReviewDependency & { revision: string };
export type OriginalSpan = {
  family: "general" | "ccc";
  captureKey: string;
  originalId: string;
  carrierId: string | null;
  role: "primary" | "quote";
  author: string;
  publishedAt: string;
  receivedAt: string | null;
  revision: string;
  body: string;
  hash: string;
  start: number;
  end: number;
  literal: string;
  units: "utf16";
};
export type ReviewQueueRow = {
  id: string;
  updated_at: string;
  created_at: string;
  raw_name: string;
  normalized_name: string;
  status: string;
  resolved_player_id: number | null;
  resolved_alias_id: string | null;
  tweet_id: string | null;
  source: string;
  source_url: string | null;
  team_id: number | null;
  team_abbreviation: string | null;
  context_text: string | null;
  metadata: Record<string, any> | null;
};
export type ReusableRule = {
  alias: string;
  normalized: string;
  playerId: number;
  playerName: string;
  teamId: number | null;
  positionGroup: "F" | "D" | "G" | null;
  basis: string;
  guards: ReviewGuard[];
  existing?: {
    aliasId: string;
    teamId: number | null;
    positionGroup: string | null;
    source: string;
    updatedAt: string;
  };
};
export type IdentityProof = {
  classification: ReviewClass;
  reason: string;
  original: OriginalSpan | null;
  teamId: number | null;
  role: string | null;
  guards: ReviewGuard[];
  reusable: ReusableRule | null;
};
export type ReaderExpectation = {
  surface: "news" | "lines";
  outcome: "change" | "already_correct" | "withheld" | "not_applicable";
  key: string;
  policy: string;
  baseline: Record<string, unknown>;
  expected: Record<string, unknown>;
  guards: ReviewGuard[];
};
export type ReviewTarget = {
  key: string;
  queueId: string | null;
  revision: string;
  classification: ReviewClass;
  reason: string;
  original: OriginalSpan | null;
  teamId: number | null;
  role: string | null;
  guards: ReviewGuard[];
  readers: ReaderExpectation[];
  supersedesTarget?: { id: string; generation: number; state: string; correctionId: string | null };
};
export type ReviewPreviewRequest = {
  scope: ReviewScope;
  mode: ReviewMode;
  spelling?: string;
  queueId?: string;
  playerId?: number;
  decisionId?: string;
  reason?: string;
  references?: string[];
};
export type ReviewPreview = {
  id: string;
  snapshot: string;
  scope: ReviewScope;
  mode: ReviewMode;
  playerId: number | null;
  targets: ReviewTarget[];
  reusable: ReusableRule | null;
  total: number;
  counts: Record<ReviewClass, number>;
  expiresAt: string;
};
export type ReviewConfirmation = { previewId: string; idempotencyKey: string };
export type ReaderWitness = {
  surface: "news" | "lines";
  key: string;
  state: "verified" | "stale" | "conflict" | "unavailable";
  revision: string | null;
  correctionId: string;
  changes: number;
  reason: string;
  observed: Record<string, unknown>;
  guards?: ReviewGuard[];
};
