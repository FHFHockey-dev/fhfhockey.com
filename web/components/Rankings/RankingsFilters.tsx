import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import {
  CONTEXTUAL_RANKING_METRIC_DEFINITIONS,
  type ContextualRankingMetricKey,
} from "lib/rankings/metricDefinitions";
import { GOALIE_ROLE_FILTER_OPTIONS } from "lib/rankings/goalieMethodology";
import type {
  MatrixMetricColumnDefinition,
  MatrixMetricGroup,
} from "lib/rankings/matrixMetricRegistry";
import type {
  ContextualRankingsDeploymentFilter,
  ContextualRankingsPositionFilter,
} from "lib/rankings/rankingTypes";
import { FANTASY_RANKINGS_PRESET, type RankingsFilterState } from "lib/rankings/rankingUrlState";

import styles from "styles/Rankings.module.scss";

export type { RankingsFilterState };

type RankingsFiltersProps = {
  value: RankingsFilterState;
  seasonNavigationKey?: string;
  defaultSeason?: string;
  onChange: (patch: Partial<RankingsFilterState>) => void;
  onReset?: () => void;
  showMetric?: boolean;
  matrixMetricGroups?: readonly MatrixMetricGroup[];
  matrixMetricColumns?: readonly MatrixMetricColumnDefinition[];
  methodologyControl?: ReactNode;
};

const WINDOW_OPTIONS = [
  { value: "season", label: "Season" },
  { value: "last5", label: "Last 5" },
  { value: "last10", label: "Last 10" },
  { value: "last20", label: "Last 20" },
] as const;

const POSITION_OPTIONS = [
  { value: "all", label: "All Skaters" },
  { value: "F", label: "Forwards" },
  { value: "D", label: "Defense" },
] as const;

const STRENGTH_OPTIONS = [
  { value: "5v5", label: "5v5" },
  { value: "all", label: "All" },
  { value: "ev", label: "EV" },
  { value: "pp", label: "PP" },
  { value: "pk", label: "PK" },
] as const;

const PRESET_LIMITS =
  "Skater fantasy categories and MCM at 5-on-5 for the selected season. Power-play points are not included.";
// What the sentence above is about. Sorting, searching or narrowing the list keeps it true.
const PRESET_KEYS = ["entity", "tab", "window", "strength", "metricColumns"] as const;

const DISPLAY_MODE_OPTIONS = [
  { value: "both", label: "Percentile + Rank" },
  { value: "metric_value", label: "Metric Value" },
] as const;

function deploymentOptions(position: ContextualRankingsPositionFilter) {
  const ev =
    position === "D"
      ? ["P1", "P2", "P3"]
      : position === "F"
        ? ["L1", "L2", "L3", "L4"]
        : ["L1", "L2", "L3", "L4", "P1", "P2", "P3"];
  return ["all", ...ev, "PP1", "PP2", "PP3", "PK1", "PK2"] as const;
}

function isDeploymentValid(
  deployment: ContextualRankingsDeploymentFilter,
  position: ContextualRankingsPositionFilter,
) {
  return deploymentOptions(position).includes(deployment as any);
}

function csvValues(value: string) {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function selectedSet(value: string, allValues: readonly string[]) {
  return new Set(value === "" ? allValues : csvValues(value));
}

function toggleCsvValue(args: {
  current: string;
  value: string;
  allValues: readonly string[];
  checked: boolean;
}) {
  const next = selectedSet(args.current, args.allValues);
  if (args.checked) {
    next.add(args.value);
  } else {
    next.delete(args.value);
  }
  const selected = args.allValues.filter((value) => next.has(value));
  return selected.length === args.allValues.length ? "" : selected.join(",");
}

type IconName =
  | "barChart"
  | "book"
  | "calendar"
  | "chevron"
  | "display"
  | "goalie"
  | "info"
  | "layers"
  | "line"
  | "reset"
  | "search"
  | "shield"
  | "sliders"
  | "spark"
  | "strength"
  | "team"
  | "users";

function ToolbarIcon({ name }: { name: IconName }) {
  const imageIconPaths: Partial<Record<IconName, string>> = {
    barChart: "/pictures/bar-chart.png",
    book: "/pictures/book.svg",
    goalie: "/pictures/hockey-mask-188584-the-noun-project-icon-lg.png",
    line: "/pictures/sticks.svg",
    shield: "/pictures/shield.webp",
    sliders: "/pictures/filtersAbacus.svg",
    strength: "/pictures/barbell.png",
    team: "/pictures/multiplePeople.png",
    users: "/pictures/twoPeople.png",
  };
  const imageSrc = imageIconPaths[name];

  if (imageSrc) {
    const imageClassName =
      name === "goalie"
        ? `${styles.toolbarIcon} ${styles.toolbarImageIcon} ${styles.goalieToolbarIcon}`
        : `${styles.toolbarIcon} ${styles.toolbarImageIcon}`;

    return (
      <img
        className={imageClassName}
        src={imageSrc}
        alt=""
        aria-hidden="true"
      />
    );
  }

  const paths: Partial<Record<IconName, ReactNode>> = {
    book: (
      <>
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H11v15H6.5A2.5 2.5 0 0 0 4 20.5z" />
        <path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H13v15h4.5A2.5 2.5 0 0 1 20 20.5z" />
      </>
    ),
    calendar: (
      <>
        <path d="M7 3v4M17 3v4M4.5 9h15" />
        <rect x="4.5" y="5" width="15" height="15" rx="2" />
      </>
    ),
    chevron: <path d="m7 10 5 5 5-5" />,
    display: (
      <>
        <rect x="5" y="5" width="14" height="14" rx="2" />
        <path d="M8 9h8M8 13h4M14 13h2M8 16h8" />
      </>
    ),
    goalie: (
      <>
        <path d="M12 3c4 2 6 5 6 9 0 4-2.4 7-6 9-3.6-2-6-5-6-9 0-4 2-7 6-9Z" />
        <path d="M9 9h.01M15 9h.01M9 14c2 1.2 4 1.2 6 0" />
      </>
    ),
    info: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 11v5M12 8h.01" />
      </>
    ),
    layers: (
      <>
        <path d="m12 3 8 4-8 4-8-4 8-4Z" />
        <path d="m4 12 8 4 8-4M4 17l8 4 8-4" />
      </>
    ),
    line: (
      <>
        <path d="M4 12h5M15 12h5M9 8v8M15 8v8" />
        <path d="M9 12h6" />
      </>
    ),
    reset: (
      <>
        <path d="M5 12a7 7 0 1 0 2-5" />
        <path d="M5 4v5h5" />
      </>
    ),
    search: (
      <>
        <circle cx="11" cy="11" r="6" />
        <path d="m16 16 4 4" />
      </>
    ),
    shield: (
      <>
        <path d="M12 3 19 6v5c0 4.5-2.6 8-7 10-4.4-2-7-5.5-7-10V6l7-3Z" />
        <path d="M12 8v8M9 12h6" />
      </>
    ),
    sliders: (
      <>
        <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h10M18 17h2" />
        <circle cx="15" cy="7" r="2" />
        <circle cx="9" cy="12" r="2" />
        <circle cx="16" cy="17" r="2" />
      </>
    ),
    spark: (
      <>
        <path d="M4 19V9M9 19V5M14 19v-7M19 19V3" />
        <path d="M4 19h16" />
      </>
    ),
    team: (
      <>
        <circle cx="8" cy="9" r="3" />
        <circle cx="16" cy="9" r="3" />
        <path d="M3.5 20c.8-3 2.3-5 4.5-5s3.7 2 4.5 5M11.5 20c.8-3 2.3-5 4.5-5s3.7 2 4.5 5" />
      </>
    ),
    users: (
      <>
        <circle cx="9" cy="8" r="3" />
        <path d="M3.5 18c1-3.2 2.8-5 5.5-5s4.5 1.8 5.5 5" />
        <path d="M16 6.5a2.5 2.5 0 0 1 0 5M17 13c1.8.7 3 2.3 3.5 5" />
      </>
    ),
  };

  return (
    <svg
      className={styles.toolbarIcon}
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
    >
      {paths[name]}
    </svg>
  );
}

function formatSeasonLabel(season: string) {
  const compact = season.replace(/\D/g, "");
  if (compact.length === 8) {
    return `${compact.slice(0, 4)}-${compact.slice(4)}`;
  }
  return season;
}

// Keep an unfinished edit out of the URL (and out of data request keys).
// A navigation to a different season clears the draft without remounting the input.
function SeasonInput({ season, navigationKey, defaultSeason, onChange }: { season: string; navigationKey: string; defaultSeason?: string; onChange: (season: string) => void }) {
  const empty = { base: navigationKey, draft: null, submitted: false };
  const [edit, setEdit] = useState<{ base: string; draft: string | null; submitted: boolean }>(empty);
  // Clearing when this is already the resolved default may be an identical URL replace.
  // Acknowledge that no-op rather than waiting forever for a navigation key change.
  const acknowledged = edit.submitted && (edit.draft === "" ? season === defaultSeason : edit.draft?.replace("-", "") === season);
  if (edit.base !== navigationKey || acknowledged) setEdit(empty);
  const active = edit.base === navigationKey && !acknowledged ? edit : empty;
  const draft = active.draft;
  const discard = () => setEdit(empty);
  const finish = () => {
    if (active.submitted) return; // Keep the committed text visible until the URL responds.
    if (draft === "") {
      if (season === defaultSeason) discard();
      else setEdit({ base: navigationKey, draft: "", submitted: true });
      onChange("");
    } else discard();
  };
  return <input
    inputMode="numeric"
    pattern="[0-9]{4}-?[0-9]{4}"
    value={draft ?? formatSeasonLabel(season)}
    onChange={(event) => {
      const typed = event.target.value;
      const compact = /^\d{4}-?\d{4}$/.test(typed) ? typed.replace("-", "") : null;
      const submitted = compact !== null && (compact !== season || active.submitted);
      setEdit({ base: navigationKey, draft: typed, submitted });
      if (submitted) onChange(compact);
    }}
    onBlur={finish}
    onKeyDown={(event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish();
      } else if (event.key === "Escape") {
        event.preventDefault();
        discard();
      }
    }}
  />;
}

export default function RankingsFilters({
  value,
  seasonNavigationKey = value.season,
  defaultSeason,
  onChange,
  onReset,
  showMetric = true,
  matrixMetricGroups = [],
  matrixMetricColumns = [],
  methodologyControl,
}: RankingsFiltersProps) {
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [columnSearch, setColumnSearch] = useState("");
  const metrics = CONTEXTUAL_RANKING_METRIC_DEFINITIONS.filter(
    (metric) => metric.entityType === "skater",
  );
  const availableDeploymentOptions = deploymentOptions(value.position);
  const groupKeys = useMemo(
    () => matrixMetricGroups.map((group) => group.key),
    [matrixMetricGroups],
  );
  const columnKeys = useMemo(
    () => matrixMetricColumns.map((column) => column.metricKey),
    [matrixMetricColumns],
  );
  const selectedGroups = selectedSet(value.metricGroups, groupKeys);
  const selectedColumns = selectedSet(value.metricColumns, columnKeys);
  const availableColumnKeys = new Set(columnKeys);
  const chosenColumnCount = Array.from(availableColumnKeys).filter((key) => selectedColumns.has(key)).length;
  const columnSearchTerm = columnSearch.trim().toLowerCase();
  const matchingColumns = matrixMetricColumns.filter((column) =>
    column.shortLabel.toLowerCase().includes(columnSearchTerm) ||
    column.fullLabel.toLowerCase().includes(columnSearchTerm),
  );
  const roleOptions =
    value.entity === "goalies"
      ? GOALIE_ROLE_FILTER_OPTIONS
      : availableDeploymentOptions.map((option) => ({
          value: option,
          label: option === "all" ? "All Deployments" : option,
        }));
  const showMoreFilters = true;
  const presetOn = PRESET_KEYS.every((key) => value[key] === FANTASY_RANKINGS_PRESET[key]);

  return (
    <section className={styles.filters} aria-label="Ranking filters">
      <div className={`${styles.filterControl} ${styles.playerTypeControl}`}>
        <span>View</span>
        <div
          className={styles.segmentedControl}
          role="group"
          aria-label="Ranking entity"
        >
          <button
            type="button"
            aria-pressed={
              value.entity === "skaters" && value.position === "all"
            }
            onClick={() =>
              onChange({
                entity: "skaters",
                position: "all",
                deployment: "all",
                goalieRole: "all",
                selectedGoalieId: "",
                selectedTeam: "",
              })
            }
          >
            <ToolbarIcon name="users" />
            All Skaters
          </button>
          <button
            type="button"
            aria-pressed={value.entity === "skaters" && value.position === "F"}
            onClick={() =>
              onChange({
                entity: "skaters",
                position: "F",
                deployment: "all",
                goalieRole: "all",
                selectedGoalieId: "",
                selectedTeam: "",
              })
            }
          >
            <ToolbarIcon name="line" />
            Forwards
          </button>
          <button
            type="button"
            aria-pressed={value.entity === "skaters" && value.position === "D"}
            onClick={() =>
              onChange({
                entity: "skaters",
                position: "D",
                deployment: "all",
                goalieRole: "all",
                selectedGoalieId: "",
                selectedTeam: "",
              })
            }
          >
            <ToolbarIcon name="shield" />
            Defensemen
          </button>
          <button
            type="button"
            aria-pressed={value.entity === "goalies"}
            onClick={() =>
              onChange({
                entity: "goalies",
                position: "all",
                deployment: "all",
                goalieRole: "all",
                tab: "rankings",
                selectedPlayerId: "",
                selectedTeam: "",
              })
            }
          >
            <ToolbarIcon name="goalie" />
            Goalies
          </button>
          <button
            type="button"
            aria-pressed={value.entity === "teams"}
            onClick={() =>
              onChange({
                entity: "teams",
                position: "all",
                deployment: "all",
                goalieRole: "all",
                tab: "rankings",
                team: "",
                selectedPlayerId: "",
                selectedGoalieId: "",
              })
            }
          >
            <ToolbarIcon name="team" />
            Teams
          </button>
        </div>
      </div>

      {value.tab === "rankings" ? (
        <label className={`${styles.filterControl} ${styles.searchControl}`}>
          <span>Search</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="search" />
            <input
              type="search"
              placeholder={
                value.entity === "teams"
                  ? "Team name or code"
                  : value.entity === "goalies"
                    ? "Goalie or team"
                    : "Player or team"
              }
              value={value.search}
              onChange={(event) =>
                onChange({ search: event.target.value, page: "1" })
              }
            />
          </div>
        </label>
      ) : null}

      <label className={`${styles.filterControl} ${styles.filterSeason}`}>
        <span>Season</span>
        <div className={styles.controlField}>
          <ToolbarIcon name="calendar" />
          <SeasonInput season={value.season} navigationKey={seasonNavigationKey} defaultSeason={defaultSeason} onChange={(season) => onChange({ season })} />
          <ToolbarIcon name="chevron" />
        </div>
      </label>

      <label className={`${styles.filterControl} ${styles.filterWindow}`}>
        <span>Window</span>
        <div className={styles.controlField}>
          <ToolbarIcon name="calendar" />
          {/* The team API has no window; the link keeps its value for skaters and goalies. */}
          <select
            value={value.entity === "teams" ? "by_metric" : value.window}
            disabled={value.entity === "teams"}
            aria-describedby={value.entity === "teams" ? "rankings-team-window-note" : undefined}
            onChange={(event) =>
              onChange({
                window: event.target.value as RankingsFilterState["window"],
              })
            }
          >
            {value.entity === "teams" ? (
              <option value="by_metric">By metric</option>
            ) : null}
            {WINDOW_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <ToolbarIcon name="chevron" />
        </div>
      </label>

      {value.entity === "skaters" && value.window !== "season" ? (
        // Decision 103: last-N defaults to this season with the actual number
        // of games; the cross-season window is an explicit, labelled choice.
        <label className={`${styles.filterControl} ${styles.filterWindowScope}`}>
          <span>Games from</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="calendar" />
            <select
              value={value.windowScope}
              onChange={(event) =>
                onChange({
                  windowScope: event.target.value as RankingsFilterState["windowScope"],
                })
              }
            >
              <option value="current_season">This season (actual n)</option>
              <option value="cross_season">Across seasons</option>
            </select>
            <ToolbarIcon name="chevron" />
          </div>
        </label>
      ) : null}

      {value.tab === "rankings" ? (
        <label className={`${styles.filterControl} ${styles.filterDisplay}`}>
          <span>Display</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="display" />
            <select
              value={value.displayMode}
              onChange={(event) =>
                onChange({
                  displayMode: event.target
                    .value as RankingsFilterState["displayMode"],
                })
              }
            >
              {DISPLAY_MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ToolbarIcon name="chevron" />
          </div>
        </label>
      ) : null}

      {value.entity !== "teams" ? (
        <label className={`${styles.filterControl} ${styles.filterDeployment}`}>
          <span>{value.entity === "goalies" ? "Role" : "Deployment"}</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="sliders" />
            <select
              value={
                value.entity === "goalies" ? value.goalieRole : value.deployment
              }
              onChange={(event) =>
                value.entity === "goalies"
                  ? onChange({
                      goalieRole: event.target
                        .value as RankingsFilterState["goalieRole"],
                      selectedGoalieId: "",
                      page: "1",
                    })
                  : onChange({
                      deployment: event.target
                        .value as ContextualRankingsDeploymentFilter,
                    })
              }
            >
              {roleOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ToolbarIcon name="chevron" />
          </div>
        </label>
      ) : null}

      {value.entity !== "teams" ? (
        <label className={`${styles.filterControl} ${styles.filterMinGp}`}>
          <span>{value.entity === "goalies" ? "Min Starts" : "Min GP"}</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="barChart" />
            <input
              inputMode="numeric"
              pattern="[0-9]*"
              value={value.entity === "goalies" ? value.goalieMinStarts : value.minGp}
              onChange={(event) =>
                onChange(
                  value.entity === "goalies"
                    ? { goalieMinStarts: event.target.value }
                    : { minGp: event.target.value },
                )
              }
            />
            <ToolbarIcon name="chevron" />
          </div>
        </label>
      ) : (
        // Decision 98: the team sample floor is visible and user-lowerable;
        // teams below it show "insufficient sample".
        <label className={`${styles.filterControl} ${styles.filterMinGp}`}>
          <span>Min GP</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="barChart" />
            <input
              inputMode="numeric"
              pattern="[0-9]*"
              value={value.teamMinGp}
              onChange={(event) => onChange({ teamMinGp: event.target.value })}
            />
            <ToolbarIcon name="chevron" />
          </div>
        </label>
      )}

      {value.entity === "skaters" ? (
        <label className={`${styles.filterControl} ${styles.filterStrength}`}>
          <span>Strength</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="strength" />
            <select
              value={value.strength}
              onChange={(event) =>
                onChange({
                  strength: event.target
                    .value as RankingsFilterState["strength"],
                })
              }
            >
              {STRENGTH_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ToolbarIcon name="chevron" />
          </div>
        </label>
      ) : null}

      {value.entity === "goalies" ? (
        <label className={`${styles.filterControl} ${styles.filterStrength}`}>
          <span>Strength</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="strength" />
            <select
              value={value.goalieStrength}
              onChange={(event) =>
                onChange({
                  goalieStrength: event.target
                    .value as RankingsFilterState["goalieStrength"],
                  page: "1",
                })
              }
            >
              <option value="5v5">5v5</option>
              <option value="all">All situations</option>
            </select>
            <ToolbarIcon name="chevron" />
          </div>
        </label>
      ) : null}

      {value.entity === "goalies" ? (
        <label className={`${styles.filterControl} ${styles.filterMinShots}`}>
          <span>Min Shots</span>
          <div className={styles.controlField}>
            <ToolbarIcon name="spark" />
            <input
              inputMode="numeric"
              pattern="[0-9]*"
              value={value.goalieMinShots}
              onChange={(event) => onChange({ goalieMinShots: event.target.value })}
            />
          </div>
        </label>
      ) : null}

      {value.entity === "teams" ? (
        <p id="rankings-team-window-note" className={styles.teamWindowNote}>
          Off, Def, Pace, Special, Trend, xGF/60 and xGA/60 favor recent games.
          Other columns use the season so far.
        </p>
      ) : null}

      {presetOn ? <p className={styles.presetOnNote}>{PRESET_LIMITS}</p> : null}

      <div className={styles.filtersSideRail}>
        <div className={styles.filtersActions}>
          {showMoreFilters ? (
            <div
              className={`${styles.filterControl} ${styles.moreFiltersControl}`}
            >
              <span>Tools</span>
              <button
                type="button"
                aria-label="More Filters"
                aria-expanded={moreFiltersOpen}
                aria-controls="rankings-more-filters"
                onClick={() => {
                  setMoreFiltersOpen((open) => !open);
                  setColumnSearch("");
                }}
              >
                <ToolbarIcon name="sliders" />
                More Filters
                <ToolbarIcon name="chevron" />
              </button>
              {moreFiltersOpen ? (
                <div
                  id="rankings-more-filters"
                  className={styles.moreFiltersPopover}
                  role="dialog"
                  aria-label="More ranking filters"
                >
                  <div className={styles.moreFiltersGrid}>
                    <label className={styles.filterControl}>
                      <span>Sample versus minimums</span>
                      <select
                        value={value.sampleConfidence}
                        onChange={(event) =>
                          onChange({
                            sampleConfidence: event.target
                              .value as RankingsFilterState["sampleConfidence"],
                            page: "1",
                          })
                        }
                      >
                        <option value="all">All Samples</option>
                        <option value="medium_plus">Meets minimums</option>
                        <option value="high">At least 2× minimums</option>
                      </select>
                    </label>

                    {value.entity === "skaters" ? (
                      <label className={styles.filterControl}>
                        <span>Min TOI</span>
                        <input
                          inputMode="numeric"
                          pattern="[0-9]*"
                          value={value.minToi}
                          onChange={(event) =>
                            onChange({ minToi: event.target.value, page: "1" })
                          }
                        />
                      </label>
                    ) : null}

                    <label className={styles.filterControl}>
                      <span>Source Quality</span>
                      <select
                        value={value.sourceQuality}
                        onChange={(event) =>
                          onChange({
                            sourceQuality: event.target
                              .value as RankingsFilterState["sourceQuality"],
                          })
                        }
                      >
                        <option value="all">All Metrics</option>
                        <option value="clean_only">No Caveats</option>
                        <option value="caveats_only">Caveats Only</option>
                      </select>
                    </label>

                    {value.entity !== "teams" ? (
                      <label className={styles.filterControl}>
                        <span>Team</span>
                        <input
                          type="text"
                          inputMode="text"
                          placeholder="Team code or name"
                          value={value.team}
                          onChange={(event) =>
                            onChange({ team: event.target.value, page: "1" })
                          }
                        />
                      </label>
                    ) : null}

                    {value.entity === "skaters" && showMetric ? (
                      <label className={styles.filterControl}>
                        <span>Position</span>
                        <select
                          value={value.position}
                          onChange={(event) => {
                            const position = event.target
                              .value as ContextualRankingsPositionFilter;
                            onChange({
                              position,
                              deployment: isDeploymentValid(
                                value.deployment,
                                position,
                              )
                                ? value.deployment
                                : "all",
                            });
                          }}
                        >
                          {POSITION_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}

                    {showMetric ? (
                      <label className={styles.filterControl}>
                        <span>Metric</span>
                        <select
                          value={value.metric}
                          onChange={(event) =>
                            onChange({
                              metric: event.target
                                .value as ContextualRankingMetricKey,
                            })
                          }
                        >
                          {metrics.map((metric) => (
                            <option
                              key={metric.metricKey}
                              value={metric.metricKey}
                            >
                              {metric.displayName} · {metric.higherIsBetter ? "Higher is better" : "Lower raw value is better"}
                              {metric.availabilityStatus === "available"
                                ? ""
                                : " (soon)"}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>

                  <fieldset className={styles.moreFiltersFieldset}>
                    <legend>Metric Groups</legend>
                    <div className={styles.moreFiltersChecks}>
                      {matrixMetricGroups.map((group) => (
                        <label key={group.key}>
                          <input
                            type="checkbox"
                            checked={selectedGroups.has(group.key)}
                            onChange={(event) =>
                              onChange({
                                metricGroups: toggleCsvValue({
                                  current: value.metricGroups,
                                  value: group.key,
                                  allValues: groupKeys,
                                  checked: event.target.checked,
                                }),
                              })
                            }
                          />
                          <span>{group.label}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  <fieldset className={styles.moreFiltersFieldset}>
                    <legend>Columns</legend>
                    {availableColumnKeys.size > 0 ? (
                      <div className={styles.columnChooserTools}>
                        <label>
                          <span>Search columns</span>
                          <input
                            type="search"
                            value={columnSearch}
                            onChange={(event) => setColumnSearch(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.preventDefault();
                              if (event.key === "Escape" && columnSearch) {
                                event.preventDefault();
                                event.stopPropagation();
                                setColumnSearch("");
                              }
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          aria-label="Clear column search"
                          disabled={!columnSearch}
                          onClick={() => setColumnSearch("")}
                        >
                          Clear
                        </button>
                        <p role="status" className={styles.columnChooserCount}>
                          {value.metricColumns === ""
                            ? `All columns shown (${availableColumnKeys.size})`
                            : `${chosenColumnCount} of ${availableColumnKeys.size} chosen`}
                        </p>
                      </div>
                    ) : null}
                    {availableColumnKeys.size > 0 && matchingColumns.length === 0 ? (
                      <p className={styles.columnChooserCount}>No columns match</p>
                    ) : null}
                    <div className={styles.moreFiltersChecks}>
                      {matchingColumns.map((column) => (
                        <label key={column.metricKey}>
                          <input
                            type="checkbox"
                            checked={selectedColumns.has(column.metricKey)}
                            onChange={(event) =>
                              onChange({
                                metricColumns: toggleCsvValue({
                                  current: value.metricColumns,
                                  value: column.metricKey,
                                  allValues: columnKeys,
                                  checked: event.target.checked,
                                }),
                              })
                            }
                          />
                          <span>
                            {column.shortLabel}
                            {!column.shortLabel.toLowerCase().includes(columnSearchTerm)
                              ? ` · ${column.fullLabel}`
                              : ""}
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
              ) : null}
            </div>
          ) : null}

          <button
            className={styles.resetFiltersButton}
            type="button"
            aria-describedby="fantasy-preset-description"
            onClick={() => onChange(FANTASY_RANKINGS_PRESET)}
          >
            Fantasy preset
          </button>

          <details className={styles.presetNote}>
            <summary>
              <span aria-hidden="true">i</span>
              <span className={styles.visuallyHidden}>About the preset</span>
            </summary>
            <p id="fantasy-preset-description">
              {PRESET_LIMITS}{" "}
              Uses existing minimums of {FANTASY_RANKINGS_PRESET.minGp} GP and {FANTASY_RANKINGS_PRESET.minToi} TOI seconds;
              these are eligibility rules, not reliability guarantees. Historical comparison, not a forecast.
              Missing components remain unavailable. Expert filters stay editable.
            </p>
          </details>

          {onReset ? (
            <button
              className={styles.resetFiltersButton}
              type="button"
              onClick={onReset}
            >
              <ToolbarIcon name="reset" />
              Reset
            </button>
          ) : null}
        </div>


        {methodologyControl ? (
          <div
            className={`${styles.filterControl} ${styles.filterMethodologyControl}`}
          >
            {methodologyControl}
          </div>
        ) : null}
      </div>
    </section>
  );
}
