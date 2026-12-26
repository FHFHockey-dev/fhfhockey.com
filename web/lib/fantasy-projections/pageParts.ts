import type { FantasyProjectionView } from "./contracts";

/**
 * What /fantasy-projections shows. To bring a part back, set it to true in SIMPLE_MIX_PARTS.
 * The simple mix has no data for these parts, so a part that is switched on there says little or misleads:
 * - rating, deployment, extraColumnSets: every value reads "—";
 * - teamsTab: an empty area;
 * - confidenceFilter, rosterStatusFilter: every skater counts as "Low" and "Unresolved";
 * - playerTypeFilter, adjustmentsFilter: they find nobody.
 * The page ignores openingView and firstView "opening" for the simple mix: it has no opening projections.
 */
export type FantasyProjectionPageParts = {
  source: "release" | "simple-mix";
  firstView: FantasyProjectionView;
  openingView: boolean;
  teamsTab: boolean;
  rating: boolean;
  deployment: boolean;
  confidenceFilter: boolean;
  rosterStatusFilter: boolean;
  playerTypeFilter: boolean;
  adjustmentsFilter: boolean;
  /** Fantasy, Deployment and Advanced column sets. */
  extraColumnSets: boolean;
};

/** A published model release: every part has data. */
export const RELEASE_PARTS: FantasyProjectionPageParts = {
  source: "release",
  firstView: "current",
  openingView: true,
  teamsTab: true,
  rating: true,
  deployment: true,
  confidenceFilter: true,
  rosterStatusFilter: true,
  playerTypeFilter: true,
  adjustmentsFilter: true,
  extraColumnSets: true,
};

/** The simple mix has no data for the parts set to false. */
export const SIMPLE_MIX_PARTS: FantasyProjectionPageParts = {
  source: "simple-mix",
  firstView: "ros",
  openingView: false,
  teamsTab: false,
  rating: false,
  deployment: false,
  confidenceFilter: false,
  rosterStatusFilter: false,
  playerTypeFilter: false,
  adjustmentsFilter: false,
  extraColumnSets: false,
};
