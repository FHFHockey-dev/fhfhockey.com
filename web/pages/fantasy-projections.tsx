import Head from "next/head";
import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useAuth } from "contexts/AuthProviderContext";
import {
  FANTASY_PROJECTION_BETA_LABEL,
  FANTASY_PROJECTION_SEASON_ID,
  expandFantasyProjectionSummaryNullable,
  fantasyProjectionTotalNullable,
  nullableProjectionNumber,
  GOALIE_SCORING_TARGETS,
  GOALIE_ADVANCED_V5_PRIMITIVE_TARGETS,
  SKATER_SCORING_TARGETS,
  SKATER_ADVANCED_V5_PRIMITIVE_TARGETS,
  type FantasyProjectionCompactPlayersResponse,
  type FantasyProjectionCompactPlayersResponseV2,
  type FantasyProjectionNullablePlayer,
  type FantasyProjectionNullablePlayersResponse,
  type NullableProjectionValues,
  type FantasyProjectionRelease,
  type FantasyProjectionTeam,
  type FantasyProjectionTeamsResponse,
  type FantasyProjectionView,
} from "lib/fantasy-projections/contracts";
import supabase from "lib/supabase";
import {
  calculateCategoryScoreDetails,
  calculateCategoryScores,
} from "lib/scoring/categoryScores";
import {
  defaultFantasyProjectionScoringSettings,
  readFantasyProjectionScoringSettings,
  saveFantasyProjectionScoringSettings,
  type FantasyProjectionScoringSettingsV2,
} from "lib/fantasy-projections/scoringSettings";
import {
  SIMPLE_MIX_PARTS,
  type FantasyProjectionPageParts,
} from "lib/fantasy-projections/pageParts";
import {
  SIMPLE_MIX_COVERED_STATS,
  simpleMixPagePlayer,
  type SimpleMixPayload,
  type SimpleMixPlayer,
  type SimpleMixValues,
} from "lib/fantasy-projections/simpleMix";
import {
  PROJECTIONS_NOT_PUBLISHED_MESSAGE,
  PROJECTIONS_UNAVAILABLE_MESSAGE,
} from "lib/fantasy-projections/publicMessages";
import {
  fantraxAccountRequest,
  useFantraxConnections,
} from "hooks/useFantraxConnections";
import type { FantraxConnectionLeague } from "lib/integrations/fantrax/contracts";
import EspnLeagueSettingsPanel, {
  type EspnLeagueSelection,
} from "components/integrations/EspnLeagueSettingsPanel";
import type { EspnConnectionLeague } from "lib/integrations/espn/contracts";
import {
  loadEspnScoringOverride,
  saveEspnScoringOverride,
} from "lib/integrations/espn/sessionOverride";
import { mapUserSettingsRowToLeagueSettings } from "lib/user-settings/mappers";
import type { Database } from "lib/supabase/database-generated.types";
import styles from "styles/FantasyProjections.module.scss";

const STAT_LABELS: Record<string, string> = {
  GAMES_PLAYED: "GP",
  GAMES_STARTED: "GS",
  TOTAL_TOI: "TOI",
  TOI_PER_GAME: "TOI/GP",
  EV_TOI: "EV TOI",
  PP_TOI: "PP TOI",
  PK_TOI: "PK TOI",
  GOALS: "G",
  PRIMARY_ASSISTS: "A1",
  SECONDARY_ASSISTS: "A2",
  ASSISTS: "A",
  POINTS: "P",
  PLUS_MINUS: "+/−",
  SHOTS_ON_GOAL: "SOG",
  HITS: "HIT",
  BLOCKED_SHOTS: "BLK",
  PENALTY_MINUTES: "PIM",
  PP_GOALS: "PPG",
  PP_ASSISTS: "PPA",
  PP_POINTS: "PPP",
  SH_GOALS: "SHG",
  SH_ASSISTS: "SHA",
  SH_POINTS: "SHP",
  FACEOFFS_WON: "FOW",
  FACEOFFS_LOST: "FOL",
  WINS_GOALIE: "W",
  LOSSES_GOALIE: "L",
  OTL_GOALIE: "OTL",
  SHOTS_AGAINST_GOALIE: "SA",
  SAVES_GOALIE: "SV",
  GOALS_AGAINST_GOALIE: "GA",
  SHUTOUTS_GOALIE: "SO",
  SAVE_PERCENTAGE: "SV%",
  GOALS_AGAINST_AVERAGE: "GAA",
  TAKEAWAYS: "TK",
  GIVEAWAYS: "GV",
  MISSED_SHOTS: "MISS",
  PENALTIES_DRAWN: "PEN Drawn",
  PENALTIES_TAKEN: "PEN Taken",
  GAME_WINNING_GOALS: "GWG",
  OVERTIME_GOALS: "OTG",
  EMPTY_NET_GOALS: "ENG",
  EMPTY_NET_POINTS: "ENP",
  EV_GOALS: "EV G",
  EV_PRIMARY_ASSISTS: "EV A1",
  EV_SECONDARY_ASSISTS: "EV A2",
  EV_ASSISTS: "EV A",
  EV_POINTS: "EV P",
  PP_PRIMARY_ASSISTS: "PP A1",
  PP_SECONDARY_ASSISTS: "PP A2",
  SH_PRIMARY_ASSISTS: "SH A1",
  SH_SECONDARY_ASSISTS: "SH A2",
  EN_PRIMARY_ASSISTS: "EN A1",
  EN_SECONDARY_ASSISTS: "EN A2",
  SHOOTING_PERCENTAGE: "Shooting%",
  FACEOFF_PERCENTAGE: "FO%",
  POINTS_PER_GAME: "P/GP",
  QUALITY_STARTS_GOALIE: "QS",
  RELIEF_APPEARANCES_GOALIE: "Relief",
  START_PERCENTAGE_GOALIE: "Start%",
  WIN_PERCENTAGE_GOALIE: "Win%",
  SHOT_ATTEMPTS: "iCF",
  UNBLOCKED_SHOT_ATTEMPTS: "iFF",
  EXPECTED_GOALS: "ixG",
  EXPECTED_PRIMARY_ASSISTS: "ixA1",
  EXPECTED_SECONDARY_ASSISTS: "ixA2",
  EXPECTED_ASSISTS: "ixA",
  HIGH_DANGER_SHOTS: "HD shots",
  MID_RANGE_SHOTS: "Mid shots",
  LONG_RANGE_SHOTS: "Long shots",
  RUSH_SHOTS: "Rush shots",
  REBOUND_SHOTS: "Rebound shots",
  REBOUNDS_CREATED: "Rebounds created",
  ON_ICE_SHOT_ATTEMPTS_FOR: "On-ice CF",
  ON_ICE_SHOT_ATTEMPTS_AGAINST: "On-ice CA",
  ON_ICE_UNBLOCKED_ATTEMPTS_FOR: "On-ice FF",
  ON_ICE_UNBLOCKED_ATTEMPTS_AGAINST: "On-ice FA",
  ON_ICE_EXPECTED_GOALS_FOR: "On-ice xGF",
  ON_ICE_EXPECTED_GOALS_AGAINST: "On-ice xGA",
  ON_ICE_CF_PERCENTAGE: "CF%",
  ON_ICE_FF_PERCENTAGE: "FF%",
  ON_ICE_XGF_PERCENTAGE: "xGF%",
  EXPECTED_GOALS_AGAINST_GOALIE: "xGA",
  GOALS_SAVED_ABOVE_EXPECTED: "GSAx",
  HIGH_DANGER_SHOTS_AGAINST_GOALIE: "HD SA",
  HIGH_DANGER_GOALS_AGAINST_GOALIE: "HD GA",
  HIGH_DANGER_SAVES_GOALIE: "HD SV",
  HIGH_DANGER_SAVE_PERCENTAGE_GOALIE: "HD SV%",
  MID_RANGE_SHOTS_AGAINST_GOALIE: "Mid SA",
  MID_RANGE_GOALS_AGAINST_GOALIE: "Mid GA",
  MID_RANGE_SAVES_GOALIE: "Mid SV",
  MID_RANGE_SAVE_PERCENTAGE_GOALIE: "Mid SV%",
  LONG_RANGE_SHOTS_AGAINST_GOALIE: "Long SA",
  LONG_RANGE_GOALS_AGAINST_GOALIE: "Long GA",
  LONG_RANGE_SAVES_GOALIE: "Long SV",
  LONG_RANGE_SAVE_PERCENTAGE_GOALIE: "Long SV%",
};

const EXPECTED_TOI_TARGETS: Record<string, string> = {
  total: "TOTAL_TOI",
  evenStrength: "EV_TOI",
  powerPlay: "PP_TOI",
  penaltyKill: "PK_TOI",
};
const SKATER_COLUMNS = [
  "GAMES_PLAYED",
  "GOALS",
  "ASSISTS",
  "POINTS",
  "SHOTS_ON_GOAL",
  "HITS",
  "BLOCKED_SHOTS",
  "PP_POINTS",
];
const GOALIE_COLUMNS = [
  "GAMES_PLAYED",
  "GAMES_STARTED",
  "WINS_GOALIE",
  "SAVES_GOALIE",
  "GOALS_AGAINST_GOALIE",
  "SHUTOUTS_GOALIE",
  "SAVE_PERCENTAGE",
  "GOALS_AGAINST_AVERAGE",
];

type PlayerMode = "all" | "skater" | "goalie";
/** The projection routes serve skaters. */
const SHOW_GOALIES: boolean = false;
const SIMPLE_MIX_WHO = "Only skaters who have played this season are listed.";
// Unknown projection values are null (or absent), never 0 (W3-5 F6/PR3).
type FantasyProjectionPlayer = FantasyProjectionNullablePlayer;
type FantasyProjectionPlayerDetailResponse = {
  success: true;
  betaLabel: string;
  release: FantasyProjectionRelease;
  player: FantasyProjectionPlayer;
  releaseHistory: Array<{
    view: FantasyProjectionView;
    releaseNumber: number;
    issuedAt: string;
    publishedValues: NullableProjectionValues;
    teamAbbreviation: string | null;
  }>;
};
type ProductView = "players" | "teams";
type ColumnPreset = "standard" | "fantasy" | "deployment" | "advanced" | "custom";

function isGoalieOnlyTarget(target: string): boolean {
  return (GOALIE_SCORING_TARGETS as readonly string[]).includes(target) &&
    !(SKATER_SCORING_TARGETS as readonly string[]).includes(target);
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readableKey(value: string): string {
  const spaced = value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function ratingValue(
  player: FantasyProjectionPlayer,
  key?: string,
): number {
  const preferred =
    key ??
    (player.population === "goalie"
      ? "goaltending"
      : player.population === "defense"
        ? "defense"
        : "offense");
  const value = player.ratings[preferred];
  return typeof value === "number" ? value : numberValue(value?.value);
}

/** "2026-12-25" as a local-looking date, without a time zone shift. */
function formatDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

function formatValue(target: string, value: number): string {
  if (target.includes("PERCENTAGE") || target.endsWith("_PERCENTAGE") || target.endsWith("_PERCENT")) {
    return value.toFixed(3).replace(/^0/, "");
  }
  if (target === "GOALS_AGAINST_AVERAGE") return value.toFixed(2);
  if (target === "TOI_PER_GAME") {
    const roundedSeconds = Math.max(0, Math.round(value));
    const minutes = Math.floor(roundedSeconds / 60);
    const seconds = String(roundedSeconds % 60).padStart(2, "0");
    return `${minutes}:${seconds}`;
  }
  if (target.endsWith("_TOI") || target === "TOTAL_TOI") {
    const minutes = value / 60;
    return minutes >= 100 ? minutes.toFixed(0) : minutes.toFixed(1);
  }
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1);
}

function confidenceLabel(confidence: number): string {
  if (confidence >= 0.8) return "High";
  if (confidence >= 0.55) return "Medium";
  return "Low";
}

/** Decision 122: a post-freeze newcomer carries a labelled population prior. */
function isPopulationPrior(player: FantasyProjectionPlayer): boolean {
  return player.fallbackFlags.includes("population_prior") ||
    player.fallbackFlags.includes("runtime_new_identity_population_prior");
}

function roleLabel(player: FantasyProjectionPlayer): string {
  // A population prior has no role evidence, so no role is shown.
  if (isPopulationPrior(player)) return "Role unknown";
  const role = player.deployment.mostLikelyRole;
  if (!role) return "Role pending";
  const labels: Record<string, string> = {
    forwardLine: "L",
    defensePair: "D",
    powerPlayUnit: "PP",
    penaltyKillUnit: "PK",
    goalieOrder: "G",
  };
  return Object.entries(role)
    .filter(([, value]) => value != null && String(value).trim())
    .map(([key, value]) => {
      const prefix = labels[key];
      const text = String(value);
      return prefix && !text.toUpperCase().startsWith(prefix) ? `${prefix}${text}` : text;
    })
    .join(" · ") || "Role pending";
}

function ProjectionInterval({
  player,
  target,
}: {
  player: FantasyProjectionPlayer;
  target: string;
}) {
  const mean = nullableProjectionNumber(player.publishedValues[target]);
  const low = nullableProjectionNumber(player.p10[target]);
  const high = nullableProjectionNumber(player.p90[target]);
  if (mean === null) {
    return <span className={styles.interval} title="Projection unknown">—</span>;
  }
  // Null, absent or reversed bounds: no interval is shown (never a 0-width band).
  if (low === null || high === null || low > high) {
    return <span className={styles.interval}>{formatValue(target, mean)}</span>;
  }
  const label = `${STAT_LABELS[target] ?? target}: ${formatValue(target, mean)}; 10th to 90th percentile ${formatValue(target, low)} to ${formatValue(target, high)}`;
  return (
    <span className={styles.interval} title={label} aria-label={label}>
      {formatValue(target, mean)}
      <small>{formatValue(target, low)}–{formatValue(target, high)}</small>
    </span>
  );
}

function ScoringEditor({
  settings,
  onChange,
  onReset,
  onSaveBrowser,
  onSaveAccount,
  canSave,
  feedback,
}: {
  settings: FantasyProjectionScoringSettingsV2;
  onChange: (next: FantasyProjectionScoringSettingsV2) => void;
  onReset: () => void;
  onSaveBrowser: () => void;
  onSaveAccount: () => void;
  canSave: boolean;
  feedback: string | null;
}) {
  const pointTargets = [
    { label: "Skater points", key: "skaterPoints" as const, targets: SKATER_SCORING_TARGETS },
    ...(SHOW_GOALIES
      ? [{ label: "Goalie points", key: "goaliePoints" as const, targets: GOALIE_SCORING_TARGETS }]
      : []),
  ];
  const categoryTargets = Array.from(
    new Set([
      ...Object.keys(settings.categoryWeights),
      ...SKATER_SCORING_TARGETS,
      ...GOALIE_SCORING_TARGETS,
    ]),
  ).filter((target) => SHOW_GOALIES || !isGoalieOnlyTarget(target));
  const doubleCounting =
    settings.leagueType === "points" &&
    ((numberValue(settings.skaterPoints.ASSISTS) !== 0 &&
      (numberValue(settings.skaterPoints.PRIMARY_ASSISTS) !== 0 ||
        numberValue(settings.skaterPoints.SECONDARY_ASSISTS) !== 0)) ||
      (numberValue(settings.skaterPoints.POINTS) !== 0 &&
        (numberValue(settings.skaterPoints.GOALS) !== 0 ||
          numberValue(settings.skaterPoints.ASSISTS) !== 0)) ||
      (SHOW_GOALIES &&
        (numberValue(settings.goaliePoints.SAVE_PERCENTAGE) !== 0 ||
          numberValue(settings.goaliePoints.GOALS_AGAINST_AVERAGE) !== 0)));
  const updateMap = (
    key: "skaterPoints" | "goaliePoints" | "categoryWeights",
    target: string,
    rawValue: number,
  ) =>
    onChange({
      ...settings,
      [key]: {
        ...settings[key],
        [target]: Number.isFinite(rawValue) ? rawValue : 0,
      },
    });
  return (
    <details className={styles.scoring}>
      <summary>Customize fantasy scoring</summary>
      <p>
        Points mode uses separate role-specific maps. Categories mode shows FHFH&apos;s
        projected category-value composite: full-pool, role-specific weighted z-scores.
      </p>
      <div className={styles.modeToggle}>
        <button
          type="button"
          aria-pressed={settings.leagueType === "points"}
          onClick={() => onChange({ ...settings, leagueType: "points" })}
        >
          Points
        </button>
        <button
          type="button"
          aria-pressed={settings.leagueType === "categories"}
          onClick={() => onChange({ ...settings, leagueType: "categories" })}
        >
          Categories
        </button>
      </div>
      {doubleCounting ? (
        <p className={styles.warning} role="status">
          Your map scores a ratio or overlapping categories. FHFH honors it, but the
          same underlying event may be counted more than once.
        </p>
      ) : null}
      {settings.leagueType === "points"
        ? pointTargets.map((group) => (
            <section key={group.key} className={styles.scoringGroup}>
              <h3>{group.label}</h3>
              <div className={styles.scoringGrid}>
                {group.targets.map((target) => (
                  <label key={target}>
                    <span>{STAT_LABELS[target] ?? target}</span>
                    <input
                      type="number"
                      step="0.05"
                      value={settings[group.key][target] ?? 0}
                      onChange={(event) =>
                        updateMap(group.key, target, Number(event.target.value))
                      }
                    />
                  </label>
                ))}
              </div>
            </section>
          ))
        : (
          <section className={styles.scoringGroup}>
            <h3>Category weights</h3>
            <div className={styles.scoringGrid}>
              {categoryTargets.map((target) => (
                <label key={target}>
                  <span>{STAT_LABELS[target] ?? target}</span>
                  <input
                    type="number"
                    step="0.1"
                    value={settings.categoryWeights[target] ?? 0}
                    onChange={(event) =>
                      updateMap("categoryWeights", target, Number(event.target.value))
                    }
                  />
                </label>
              ))}
            </div>
          </section>
        )}
      <div className={styles.actions}>
        <button type="button" onClick={onReset}>Reset to FHFH defaults</button>
        <button type="button" onClick={onSaveBrowser}>Save in this browser</button>
        <button type="button" onClick={onSaveAccount} disabled={!canSave}>
          Save as account default
        </button>
        {feedback ? <span role="status">{feedback}</span> : null}
      </div>
    </details>
  );
}

function fantraxWarnings(league: FantraxConnectionLeague) {
  return [
    ...league.settings.diagnostics.unsupported.map(
      (item) => `${item.label} (${item.code}): ${item.reason}`,
    ),
    ...league.settings.diagnostics.warnings,
  ];
}

function confirmFantraxMapping(league: FantraxConnectionLeague) {
  if (league.settings.diagnostics.status !== "partial") return true;
  return window.confirm(
    `Apply this partial Fantrax mapping? These rules will be omitted:\n\n${fantraxWarnings(league).join("\n")}`,
  );
}

function FantraxProjectionLeaguePicker({
  enabled,
  onApply,
  onMakeDefault,
}: {
  enabled: boolean;
  onApply: (league: FantraxConnectionLeague) => void;
  onMakeDefault: (league: FantraxConnectionLeague, teamId: string | null) => void;
}) {
  const { data, isLoading, error } = useFantraxConnections(enabled);
  const [accountId, setAccountId] = useState("");
  const [leagueId, setLeagueId] = useState("");
  const [teamId, setTeamId] = useState("");
  const account = data.accounts.find((candidate) => candidate.id === accountId) ?? null;
  const league = account?.leagues.find((candidate) => candidate.id === leagueId) ?? null;

  useEffect(() => {
    if (accountId && data.accounts.some((candidate) => candidate.id === accountId)) return;
    const next =
      data.accounts.find((candidate) =>
        candidate.leagues.some((candidateLeague) => candidateLeague.isDefault),
      ) ?? data.accounts[0];
    setAccountId(next?.id ?? "");
  }, [accountId, data.accounts]);
  useEffect(() => {
    if (leagueId && account?.leagues.some((candidate) => candidate.id === leagueId)) return;
    setLeagueId(
      (account?.leagues.find((candidate) => candidate.isDefault) ?? account?.leagues[0])
        ?.id ?? "",
    );
  }, [account, leagueId]);
  useEffect(() => {
    if (teamId && league?.teams.some((candidate) => candidate.id === teamId)) return;
    setTeamId(
      (league?.teams.find((candidate) => candidate.isOwned) ?? league?.teams[0])
        ?.id ?? "",
    );
  }, [league, teamId]);

  if (!enabled || (!data.accounts.length && !error)) return null;
  const warnings = league ? fantraxWarnings(league) : [];
  return (
    <section className={styles.fantraxPicker} aria-labelledby="projection-fantrax-title">
      <div>
        <h2 id="projection-fantrax-title">Linked Fantrax league</h2>
        <p>
          Applying here is session-only until you explicitly save in this browser or
          make the league your account default.
        </p>
      </div>
      {error ? <p className={styles.warning}>{error}</p> : null}
      <div className={styles.fantraxControls}>
        <label>
          Linked account
          <select
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
            disabled={isLoading}
          >
            <option value="">Choose account</option>
            {data.accounts.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>{candidate.label}</option>
            ))}
          </select>
        </label>
        <label>
          League
          <select
            value={leagueId}
            onChange={(event) => setLeagueId(event.target.value)}
            disabled={!account}
          >
            <option value="">Choose league</option>
            {account?.leagues.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
            ))}
          </select>
        </label>
        <label>
          Owned team
          <select
            value={teamId}
            onChange={(event) => setTeamId(event.target.value)}
            disabled={!league || league.teams.length === 0}
          >
            <option value="">No team identity</option>
            {league?.teams.map((team) => (
              <option key={team.id} value={team.id}>{team.name}</option>
            ))}
          </select>
        </label>
      </div>
      {league ? (
        <div className={styles.fantraxMapping}>
          <strong>
            {league.settings.leagueType} · {league.settings.diagnostics.status}
            {league.settingsChanged ? " · upstream settings changed" : ""}
          </strong>
          {warnings.length ? (
            <ul>
              {warnings.map((warning, index) => (
                <li key={`${warning}-${index}`}>{warning}</li>
              ))}
            </ul>
          ) : (
            <span>Exact supported mapping.</span>
          )}
        </div>
      ) : null}
      <div className={styles.actions}>
        <button
          type="button"
          disabled={!league || league.settings.diagnostics.status === "unsupported"}
          onClick={() => {
            if (league && confirmFantraxMapping(league)) onApply(league);
          }}
        >
          Apply for this session
        </button>
        <button
          type="button"
          disabled={
            !data.apiEnabled ||
            !league ||
            league.settings.diagnostics.status === "unsupported"
          }
          onClick={() => {
            if (league && confirmFantraxMapping(league)) {
              onMakeDefault(league, teamId || null);
            }
          }}
        >
          Make account default
        </button>
      </div>
    </section>
  );
}

/** Fantasy total or category score; null when any weighted input is unknown. */
function playerTotal(
  player: FantasyProjectionPlayer,
  scoringSettings: FantasyProjectionScoringSettingsV2,
  categoryScores: Map<string, number>,
): number | null {
  if (scoringSettings.leagueType === "categories") {
    // An absent category score is unknown (L13 ticket), not 0.
    return categoryScores.get(player.id) ?? null;
  }
  return fantasyProjectionTotalNullable(
    player.publishedValues,
    player.population === "goalie"
      ? scoringSettings.goaliePoints
      : scoringSettings.skaterPoints,
  ).value;
}

/** Sort comparator that always places unknown values last. */
function compareKnownFirst(
  left: number | null,
  right: number | null,
  direction: 1 | -1,
): number {
  if (left === null || right === null) {
    return left === right ? 0 : left === null ? 1 : -1;
  }
  return (left - right) * direction;
}

function playerBadges(player: FantasyProjectionPlayer): string[] {
  const badges: string[] = [];
  if (player.rookieProfile.rookie) badges.push("Rookie");
  if (player.poolStatus === "active_prospect") badges.push("Prospect");
  if (isPopulationPrior(player)) badges.push("Population prior");
  else if (player.fallbackFlags.includes("prior_based_projection")) badges.push("Prior-based");
  if (player.fallbackFlags.includes("few_games")) badges.push("Few games");
  if (player.adjusted) badges.push("Adjusted");
  if (player.fallbackFlags.some((flag) => flag.includes("roster_changed"))) badges.push("Roster changed");
  if (
    (player.rosterStatus === "unresolved" && player.poolStatus === "review_required") ||
    player.fallbackFlags.some((flag) => flag.includes("conflict"))
  ) {
    badges.push("Conflict");
  }
  if (
    player.sourceFreshAt &&
    Date.now() - Date.parse(player.sourceFreshAt) > 7 * 24 * 60 * 60 * 1000
  ) {
    badges.push("Stale data");
  }
  return badges;
}

function allModeTarget(player: FantasyProjectionPlayer, target: string): string {
  if (target === "ROLE_PRIMARY") return player.population === "goalie" ? "WINS_GOALIE" : "POINTS";
  if (target === "ROLE_VOLUME") return player.population === "goalie" ? "SAVES_GOALIE" : "SHOTS_ON_GOAL";
  if (target === "ROLE_PERIPHERAL") return player.population === "goalie" ? "SHUTOUTS_GOALIE" : "HITS";
  if (target === "ROLE_ADVANCED_EXPECTED_GOALS") {
    return player.population === "goalie" ? "EXPECTED_GOALS_AGAINST_GOALIE" : "EXPECTED_GOALS";
  }
  if (target === "ROLE_ADVANCED_EXPECTED_IMPACT") {
    return player.population === "goalie" ? "GOALS_SAVED_ABOVE_EXPECTED" : "EXPECTED_ASSISTS";
  }
  if (target === "ROLE_ADVANCED_VOLUME") {
    return player.population === "goalie" ? "HIGH_DANGER_SHOTS_AGAINST_GOALIE" : "SHOT_ATTEMPTS";
  }
  if (target === "ROLE_ADVANCED_SHARE") {
    return player.population === "goalie" ? "HIGH_DANGER_SAVE_PERCENTAGE_GOALIE" : "ON_ICE_XGF_PERCENTAGE";
  }
  return target;
}

function columnLabel(target: string): string {
  if (target === "ROLE_PRIMARY") return "Production";
  if (target === "ROLE_VOLUME") return "Volume";
  if (target === "ROLE_PERIPHERAL") return "Peripheral";
  if (target === "ROLE_ADVANCED_EXPECTED_GOALS") return "ixG / xGA";
  if (target === "ROLE_ADVANCED_EXPECTED_IMPACT") return "ixA / GSAx";
  if (target === "ROLE_ADVANCED_VOLUME") return "iCF / HD SA";
  if (target === "ROLE_ADVANCED_SHARE") return "xGF% / HD SV%";
  return STAT_LABELS[target] ?? target;
}

const PHONE = "(max-width: 767px)";

/** True below 768 px. Read at the first render: the table only appears in the browser, after loading, so nothing jumps. */
function useIsPhone(): boolean {
  const [phone, setPhone] = useState(
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(PHONE);
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return phone;
}

function PlayerProjectionTable({
  parts,
  players,
  columns,
  scoringSettings,
  categoryScores,
  sortKey,
  sortDirection,
  onSort,
  onSelect,
}: {
  parts: FantasyProjectionPageParts;
  players: FantasyProjectionPlayer[];
  columns: string[];
  scoringSettings: FantasyProjectionScoringSettingsV2;
  categoryScores: Map<string, number>;
  sortKey: string;
  sortDirection: "asc" | "desc";
  onSort: (key: string) => void;
  onSelect: (player: FantasyProjectionPlayer) => void;
}) {
  const shownColumns = columns.includes(sortKey) || !STAT_LABELS[sortKey]
    ? columns
    : [...columns, sortKey];
  // On a phone the total stands right after the name; the order in the page follows, so screen readers hear the same.
  const phone = useIsPhone();
  const totalName = scoringSettings.leagueType === "categories" ? "Category score" : "Fantasy total";
  const shortName = scoringSettings.leagueType === "categories" ? "Score" : "FP";
  const totalHead = (
    <th>
      <button
        type="button"
        aria-label={phone ? `${shortName}, ${totalName.toLowerCase()}` : undefined}
        onClick={() => onSort("fantasyTotal")}
      >
        {phone ? shortName : totalName}
      </button>
    </th>
  );
  return (
    <div className={styles.tableScroll}>
      <table className={phone ? `${styles.table} ${styles.phoneTable}` : styles.table}>
        <thead>
          <tr>
            <th><button type="button" onClick={() => onSort("player")}>Player</button></th>
            {phone ? totalHead : null}
            <th><button type="button" onClick={() => onSort("team")}>Team</button></th>
            <th><button type="button" onClick={() => onSort("position")}>Pos</button></th>
            {phone ? null : totalHead}
            {parts.rating ? <th><button type="button" onClick={() => onSort("rating")}>Rating</button></th> : null}
            {parts.deployment ? <th><button type="button" onClick={() => onSort("deployment")}>Deployment</button></th> : null}
            {shownColumns.map((target) => (
              <th key={target}>
                <button type="button" onClick={() => onSort(target)}>
                  {columnLabel(target)}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {players.map((player) => {
            const total = playerTotal(player, scoringSettings, categoryScores);
            const rating = ratingValue(player);
            const totalCell = (
              <td
                className={styles.total}
                title={
                  total === null
                    ? "Unknown: a scored projection is missing"
                    : scoringSettings.leagueType === "categories"
                      ? "FHFH projected category-value composite"
                      : undefined
                }
              >
                {total === null
                  ? "—"
                  : total.toFixed(scoringSettings.leagueType === "categories" ? 2 : 1)}
              </td>
            );
            return (
              <tr key={player.id} className={styles.dataRow}>
                <th scope="row">
                  <button type="button" title={phone ? player.playerName : undefined} className={styles.playerButton} onClick={() => onSelect(player)}>
                    {player.playerName}
                  </button>
                  <span className={styles.badges}>
                    {playerBadges(player).map((badge) => (
                      <span key={badge} className={styles.badge}>{badge}</span>
                    ))}
                  </span>
                </th>
                {phone ? totalCell : null}
                <td>{player.teamAbbreviation ?? "FA"}</td>
                <td>{player.position}</td>
                {phone ? null : totalCell}
                {parts.rating ? (
                  <td>
                    {Object.keys(player.ratings).length === 0 ? "—" : (
                      <>
                        <strong>{rating.toFixed(0)}</strong>
                        <small>{confidenceLabel(player.rosterConfidence)} confidence</small>
                      </>
                    )}
                  </td>
                ) : null}
                {parts.deployment ? (
                  <td>
                    {Object.keys(player.deployment).length === 0 ? "—" : (
                      <>
                        <span>{roleLabel(player)}</span>
                        <small>{confidenceLabel(numberValue(player.deployment.confidence))}</small>
                      </>
                    )}
                  </td>
                ) : null}
                {shownColumns.map((target) => (
                  <td key={target}>
                    {player.publishedValues[allModeTarget(player, target)] == null ? "—" : (
                      <ProjectionInterval player={player} target={allModeTarget(player, target)} />
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {players.length === 0 ? (
        <p className={styles.empty}>
          No players match these filters.{parts.source === "simple-mix" ? ` ${SIMPLE_MIX_WHO}` : ""}
        </p>
      ) : null}
      <span className={styles.srOnly} aria-live="polite">
        Sorted by {sortKey}, {sortDirection}.
      </span>
    </div>
  );
}

function TeamProjectionTable({
  teams,
  players,
}: {
  teams: FantasyProjectionTeam[];
  players: FantasyProjectionPlayer[];
}) {
  const ratingKeys = [
    "overall",
    "offense",
    "defense",
    "goaltending",
    "powerPlay",
    "penaltyKill",
    "pace",
  ].filter((key) => SHOW_GOALIES || (key !== "overall" && key !== "goaltending"));
  const advancedMetrics = [
    ["TEAM_EXPECTED_GOALS_FOR", "xGF"],
    ["TEAM_EXPECTED_GOALS_AGAINST", "xGA"],
    ["TEAM_SHOT_ATTEMPTS_FOR", "CF"],
    ["TEAM_SHOT_ATTEMPTS_AGAINST", "CA"],
    ["TEAM_UNBLOCKED_ATTEMPTS_FOR", "FF"],
    ["TEAM_UNBLOCKED_ATTEMPTS_AGAINST", "FA"],
    ["TEAM_HIGH_DANGER_SHOTS_FOR", "HD shots for"],
    ["TEAM_HIGH_DANGER_SHOTS_AGAINST", "HD shots against"],
    ["TEAM_PACE", "Pace / game"],
  ] as const;
  const playerNames = new Map(
    players.map((player) => [player.fhfhPlayerId, player.playerName]),
  );
  const names = (raw: unknown): string =>
    (Array.isArray(raw) ? raw : [])
      .map((id) => playerNames.get(Number(id)) ?? `Player ${id}`)
      .join(" · ");
  return (
    <div className={styles.teamGrid}>
      {teams.map((team) => (
        <article key={team.id} className={styles.teamCard}>
          <header>
            <div>
              <span>{team.abbreviation}</span>
              <h2>{team.teamName}</h2>
            </div>
            <span>{confidenceLabel(team.confidence)} confidence</span>
          </header>
          <dl className={styles.ratings}>
            {ratingKeys.map((key) => {
              const raw = team.publishedRatings[key];
              const value = typeof raw === "number" ? raw : numberValue(raw?.value);
              return <div key={key}><dt>{key}</dt><dd>{value.toFixed(0)}</dd></div>;
            })}
          </dl>
          {Object.keys(team.publishedValues).length > 0 ? (
            <div className={styles.lines}>
              <h3>Advanced season forecast</h3>
              <dl>
                {advancedMetrics.map(([target, label]) => {
                  const value = team.publishedValues[target];
                  if (value == null) return null;
                  const lower = team.p10[target];
                  const upper = team.p90[target];
                  const digits = target === "TEAM_PACE" ? 1 : 0;
                  return (
                    <div key={target}>
                      <dt>{label}</dt>
                      <dd title={lower == null || upper == null ? undefined : `80% interval: ${lower.toFixed(digits)}–${upper.toFixed(digits)}`}>
                        {value.toFixed(digits)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          ) : null}
          <div className={styles.lines}>
            {/* Decision 123: an expected-TOI sort, not inferred line combinations. */}
            <h3>Projected ice-time order</h3>
            {Object.keys(team.deployment).length === 0 ? (
              <p>Ice-time order pending.</p>
            ) : (
              <>
                <p>Skaters ranked by projected ice time, not line combinations.</p>
                <dl>
                  {(team.deployment.forwardLines as unknown[] | undefined)?.map((group, index) => (
                    <div key={`F${index + 1}`}><dt>Forwards {index * 3 + 1}–{index * 3 + 3}</dt><dd>{names(group)}</dd></div>
                  ))}
                  {(team.deployment.defensePairs as unknown[] | undefined)?.map((group, index) => (
                    <div key={`D${index + 1}`}><dt>Defense {index * 2 + 1}–{index * 2 + 2}</dt><dd>{names(group)}</dd></div>
                  ))}
                  {SHOW_GOALIES ? (
                    <div><dt>Goalie order</dt><dd>{names(team.deployment.goalieOrder)}</dd></div>
                  ) : null}
                </dl>
                <p>Power-play and penalty-kill units are withheld until strength-specific ice time is modelled.</p>
              </>
            )}
          </div>
          {team.adjusted ? <span className={styles.adjusted}>Adjusted</span> : null}
        </article>
      ))}
    </div>
  );
}

/** Where a skater's simple projection comes from: both seasons, and the rest of this one. */
function SimpleMixDetail({ player }: { player: SimpleMixPlayer }) {
  const columns: Array<[string, SimpleMixValues | null, boolean]> = [
    ["Last season", player.lastSeason, true],
    ["This season so far", player.thisSeason, true],
    ["Rest of season", player.restOfSeason, false],
  ];
  return (
    <>
      <p className={styles.eyebrow}>{player.team} · {player.position}</p>
      <h2>{player.name}</h2>
      <p>
        {player.lastSeason
          ? "Half last season, half this season so far, per team game."
          : "No NHL games last season, so only this season counts."}{" "}
        {player.team} has {player.teamGamesLeft} games left.
      </p>
      {player.fewGames ? <p>Few games: fewer than 20 NHL games in the two seasons together.</p> : null}
      {columns.map(([title, values, counted]) => (
        <section key={title}>
          <h3>{title}</h3>
          {values ? (
            <dl className={styles.detailStats}>
              {Object.entries(values).map(([target, value]) => (
                <div key={target}>
                  <dt>{columnLabel(target)}</dt>
                  <dd>{value === null ? "Unknown" : counted && target !== "TOTAL_TOI" ? value.toFixed(0) : formatValue(target, value)}</dd>
                </div>
              ))}
            </dl>
          ) : <p>No NHL games.</p>}
        </section>
      ))}
    </>
  );
}

export default function FantasyProjectionsPage({
  parts = SIMPLE_MIX_PARTS,
}: {
  parts?: FantasyProjectionPageParts;
}) {
  const simple = parts.source === "simple-mix";
  const { user } = useAuth();
  const [view, setView] = useState<FantasyProjectionView>(
    simple && parts.firstView === "opening" ? "ros" : parts.firstView,
  );
  const [simpleMix, setSimpleMix] = useState<SimpleMixPayload | null>(null);
  const simpleMixRef = useRef<SimpleMixPayload | null>(null);
  const [productView, setProductView] = useState<ProductView>("players");
  const [mode, setMode] = useState<PlayerMode>(SHOW_GOALIES ? "all" : "skater");
  const [players, setPlayers] = useState<FantasyProjectionPlayer[]>([]);
  const [teams, setTeams] = useState<FantasyProjectionTeam[]>([]);
  const [releaseLabel, setReleaseLabel] = useState(FANTASY_PROJECTION_BETA_LABEL);
  const [issuedAt, setIssuedAt] = useState<string | null>(null);
  const [release, setRelease] = useState<FantasyProjectionRelease | null>(null);
  const [teamFilter, setTeamFilter] = useState("");
  const [positionFilter, setPositionFilter] = useState("");
  const [rosterFilter, setRosterFilter] = useState("");
  const [rookieFilter, setRookieFilter] = useState<"" | "rookie" | "prospect">("");
  const [confidenceFilter, setConfidenceFilter] = useState("");
  const [adjustedFilter, setAdjustedFilter] = useState("");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [sortKey, setSortKey] = useState("fantasyTotal");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [columnPreset, setColumnPreset] = useState<ColumnPreset>("standard");
  const [customColumns, setCustomColumns] = useState<string[]>(SKATER_COLUMNS);
  const [pageSize, setPageSize] = useState(100);
  const [page, setPage] = useState(1);
  const [selectedPlayerId, setSelectedPlayerId] = useState<number | null>(null);
  const [playerDetail, setPlayerDetail] = useState<FantasyProjectionPlayerDetailResponse | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [scoringSettings, setScoringSettings] =
    useState<FantasyProjectionScoringSettingsV2>(() =>
      defaultFantasyProjectionScoringSettings(),
    );
  const [scoringSettingsReady, setScoringSettingsReady] = useState(false);
  const hasBrowserPresetRef = useRef(false);
  const hasSessionOverrideRef = useRef(false);
  const manualScoringEditRef = useRef(false);
  const activeLeagueOverrideRef = useRef<{
    provider: "fantrax" | "espn";
    externalLeagueId: string;
  } | null>(null);
  const accountDefaultsUserRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scoringFeedback, setScoringFeedback] = useState<string | null>(null);

  useEffect(() => {
    const stored = readFantasyProjectionScoringSettings(window.localStorage);
    hasBrowserPresetRef.current = stored.source !== "default";
    manualScoringEditRef.current = hasBrowserPresetRef.current;
    const espnOverride = hasBrowserPresetRef.current
      ? null
      : loadEspnScoringOverride(window.sessionStorage, "fantasy-projections");
    if (espnOverride) {
      hasSessionOverrideRef.current = true;
      activeLeagueOverrideRef.current = {
        provider: "espn",
        externalLeagueId: espnOverride.externalLeagueId,
      };
      setScoringSettings({
        ...stored.settings,
        leagueType: espnOverride.settings.leagueType,
        ...(espnOverride.settings.leagueType === "points"
          ? {
              skaterPoints: espnOverride.settings.skaterScoringCategories,
              goaliePoints: espnOverride.settings.goalieScoringCategories,
            }
          : { categoryWeights: espnOverride.settings.categoryWeights }),
      });
    } else {
      setScoringSettings(stored.settings);
    }
    setScoringSettingsReady(true);
  }, []);

  useEffect(() => {
    const userId = user?.id ?? null;
    if (!scoringSettingsReady || !userId || hasBrowserPresetRef.current) return;
    if (accountDefaultsUserRef.current === userId) return;
    accountDefaultsUserRef.current = userId;
    let active = true;
    void supabase
      .from("user_settings")
      .select(
        "league_type, scoring_categories, goalie_scoring_categories, category_weights, roster_config, team_count, draft_order_type, ui_preferences, active_context",
      )
      .eq("user_id", userId)
      .maybeSingle()
      .then(({ data, error: settingsError }) => {
        if (!active || settingsError || !data || hasSessionOverrideRef.current) return;
        const accountSettings = mapUserSettingsRowToLeagueSettings(data);
        setScoringSettings((current) => ({
          ...current,
          leagueType: accountSettings.leagueType,
          skaterPoints: accountSettings.scoringCategories,
          goaliePoints: accountSettings.goalieScoringCategories,
          categoryWeights: accountSettings.categoryWeights,
        }));
      });
    return () => {
      active = false;
    };
  }, [scoringSettingsReady, user?.id]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        if (simple) {
          let payload = simpleMixRef.current;
          if (!payload) {
            const response = await fetch("/api/v1/fantasy-projections/simple");
            const body = await response.json();
            if (response.status === 404) {
              if (!cancelled) setError(PROJECTIONS_NOT_PUBLISHED_MESSAGE);
              return;
            }
            if (!response.ok || !body.success) throw new Error(body.message ?? "Unable to load projections.");
            payload = body as SimpleMixPayload;
          }
          if (cancelled) return;
          simpleMixRef.current = payload;
          setSimpleMix(payload);
          setPlayers(payload.players.map((player) =>
            simpleMixPagePlayer(player, view === "ros" ? "ros" : "current")));
          setError(null);
          return;
        }
        const releasesResponse = await fetch(
          `/api/v1/fantasy-projections/releases?seasonId=${FANTASY_PROJECTION_SEASON_ID}`,
          { cache: "no-store" },
        );
        const releasesPayload = await releasesResponse.json();
        if (!releasesResponse.ok || !releasesPayload.success) {
          throw new Error(releasesPayload.message ?? "Unable to inspect projection releases.");
        }
        const activeRelease = (releasesPayload.releases as FantasyProjectionRelease[])
          .find((release) => release.active && release.view === view);
        if (!activeRelease) {
          if (!cancelled) {
            setPlayers([]);
            setTeams([]);
            setReleaseLabel(FANTASY_PROJECTION_BETA_LABEL);
            setIssuedAt(null);
            setRelease(null);
            setError(PROJECTIONS_NOT_PUBLISHED_MESSAGE);
          }
          return;
        }
        const playersRequest = fetch(
          `/api/v1/fantasy-projections/players?seasonId=${FANTASY_PROJECTION_SEASON_ID}&view=${view}&format=summary&releaseId=${activeRelease.id}`,
        ).then(async (response) => {
          const payload = await response.json();
          if (!response.ok || !payload.success) throw new Error(payload.message ?? "Unable to load player projections.");
          return payload.encoding
            ? expandFantasyProjectionSummaryNullable(
                payload as
                  | FantasyProjectionCompactPlayersResponse
                  | FantasyProjectionCompactPlayersResponseV2,
              )
            : payload as FantasyProjectionNullablePlayersResponse;
        });
        const teamsRequest =
          view === "ros"
            ? Promise.resolve(null)
            : fetch(
                `/api/v1/fantasy-projections/teams?seasonId=${FANTASY_PROJECTION_SEASON_ID}&view=${view}&releaseId=${activeRelease.id}`,
              ).then(async (response) => {
                const payload = await response.json();
                if (!response.ok || !payload.success) throw new Error(payload.message ?? "Unable to load team projections.");
                return payload as FantasyProjectionTeamsResponse;
              });
        const [playerPayload, teamPayload] = await Promise.all([
          playersRequest,
          teamsRequest,
        ]);
        if (cancelled) return;
        setPlayers(playerPayload.players);
        setTeams(teamPayload?.teams ?? []);
        setReleaseLabel(playerPayload.release.label);
        setIssuedAt(playerPayload.release.issuedAt);
        setRelease(playerPayload.release);
        setError(null);
      } catch {
        if (!cancelled) {
          setPlayers([]);
          setTeams([]);
          setReleaseLabel(FANTASY_PROJECTION_BETA_LABEL);
          setIssuedAt(null);
          setRelease(null);
          setError(PROJECTIONS_UNAVAILABLE_MESSAGE);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [simple, view]);

  useEffect(() => {
    if (simple) return;
    if (selectedPlayerId == null) {
      setPlayerDetail(null);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    void fetch(
      `/api/v1/fantasy-projections/players/${selectedPlayerId}?seasonId=${FANTASY_PROJECTION_SEASON_ID}&view=${view}&releaseId=${release?.id ?? ""}`,
    )
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok || !payload.success) {
          throw new Error(payload.message ?? "Unable to load player detail.");
        }
        if (!cancelled) setPlayerDetail(payload as FantasyProjectionPlayerDetailResponse);
      })
      .catch(() => {
        if (!cancelled) {
          setPlayerDetail(null);
          setDetailError(PROJECTIONS_UNAVAILABLE_MESSAGE);
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPlayerId, simple, view, release?.id]);

  const teamsForFilter = useMemo(
    () => Array.from(new Set(players.map((player) => player.teamAbbreviation).filter(Boolean) as string[])).sort(),
    [players],
  );
  const positionsForFilter = useMemo(
    () => Array.from(new Set(players.map((player) => player.position))).sort(),
    [players],
  );
  const categoryScores = useMemo(
    () =>
      calculateCategoryScores(
        players.map((player) => ({
          id: player.id,
          role: player.population === "goalie" ? "goalie" : "skater",
          values: player.publishedValues,
        })),
        scoringSettings.categoryWeights,
      ),
    [players, scoringSettings.categoryWeights],
  );
  const sortedPlayers = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    const filtered = players.filter((player) => {
      if (mode === "goalie" && player.population !== "goalie") return false;
      if (mode === "skater" && player.population === "goalie") return false;
      if (teamFilter && player.teamAbbreviation !== teamFilter) return false;
      if (positionFilter && player.position !== positionFilter) return false;
      if (rosterFilter && player.rosterStatus !== rosterFilter) return false;
      if (rookieFilter === "rookie" && !player.rookieProfile.rookie) return false;
      if (rookieFilter === "prospect" && player.poolStatus !== "active_prospect") return false;
      if (adjustedFilter === "adjusted" && !player.adjusted) return false;
      if (confidenceFilter && confidenceLabel(player.rosterConfidence).toLowerCase() !== confidenceFilter) {
        return false;
      }
      return !query || player.playerName.toLowerCase().includes(query);
    });
    const direction = sortDirection === "asc" ? 1 : -1;
    return filtered.sort((left, right) => {
      if (sortKey === "player") {
        return left.playerName.localeCompare(right.playerName) * direction;
      }
      if (sortKey === "team") {
        return (left.teamAbbreviation ?? "ZZZ").localeCompare(right.teamAbbreviation ?? "ZZZ") * direction;
      }
      if (sortKey === "position") {
        return left.position.localeCompare(right.position) * direction;
      }
      let leftValue: number | null;
      let rightValue: number | null;
      if (sortKey === "fantasyTotal") {
        leftValue = playerTotal(left, scoringSettings, categoryScores);
        rightValue = playerTotal(right, scoringSettings, categoryScores);
      } else if (sortKey === "rating") {
        leftValue = ratingValue(left);
        rightValue = ratingValue(right);
      } else if (sortKey === "deployment") {
        leftValue = numberValue(left.deployment.confidence);
        rightValue = numberValue(right.deployment.confidence);
      } else {
        leftValue = nullableProjectionNumber(left.publishedValues[allModeTarget(left, sortKey)]);
        rightValue = nullableProjectionNumber(right.publishedValues[allModeTarget(right, sortKey)]);
      }
      // Unknown values sort last in either direction (L13 ticket, rule 5).
      return compareKnownFirst(leftValue, rightValue, direction);
    });
  }, [
    deferredSearch,
    mode,
    adjustedFilter,
    confidenceFilter,
    players,
    positionFilter,
    rookieFilter,
    rosterFilter,
    categoryScores,
    scoringSettings,
    sortDirection,
    sortKey,
    teamFilter,
  ]);

  // Stats the league scores that the simple mix has no number for; they leave the total unknown.
  const missingScoredStats = useMemo(() => {
    if (!simple) return [];
    let missing: string[];
    if (scoringSettings.leagueType === "categories") {
      // The score itself knows which rates it can work out, such as shooting %.
      const details = [...calculateCategoryScoreDetails(
        players.map((player) => ({ id: player.id, role: "skater" as const, values: player.publishedValues })),
        scoringSettings.categoryWeights,
      ).players.values()];
      missing = (details[0]?.missing ?? []).filter((target) =>
        details.every((detail) => detail.missing.includes(target)));
    } else {
      const weights = scoringSettings.skaterPoints;
      missing = Object.keys(weights).filter((target) => numberValue(weights[target]) !== 0 &&
        !SIMPLE_MIX_COVERED_STATS.includes(target));
    }
    return missing.map((target) => columnLabel(target)).sort();
  }, [players, scoringSettings, simple]);
  const availableColumns = useMemo(
    () => Array.from(new Set([
      ...(simple ? SIMPLE_MIX_COVERED_STATS : SKATER_SCORING_TARGETS),
      ...(SHOW_GOALIES ? GOALIE_SCORING_TARGETS : []),
      ...players.flatMap((player) => Object.keys(player.publishedValues)),
    ])).sort((left, right) => columnLabel(left).localeCompare(columnLabel(right))),
    [players, simple],
  );
  const selectedColumns = useMemo(() => {
    if (columnPreset === "custom") return customColumns;
    if (columnPreset === "advanced") {
      return mode === "goalie"
        ? [...GOALIE_ADVANCED_V5_PRIMITIVE_TARGETS, "GOALS_SAVED_ABOVE_EXPECTED"]
        : mode === "skater"
          ? [...SKATER_ADVANCED_V5_PRIMITIVE_TARGETS, "ON_ICE_XGF_PERCENTAGE"]
          : [
              "ROLE_ADVANCED_EXPECTED_GOALS",
              "ROLE_ADVANCED_EXPECTED_IMPACT",
              "ROLE_ADVANCED_VOLUME",
              "ROLE_ADVANCED_SHARE",
            ];
    }
    if (columnPreset === "deployment") {
      return mode === "goalie"
        ? ["GAMES_PLAYED", "GAMES_STARTED", "START_PERCENTAGE_GOALIE", "TOTAL_TOI"]
        : ["GAMES_PLAYED", "TOTAL_TOI", "EV_TOI", "PP_TOI", "PK_TOI"];
    }
    if (columnPreset === "fantasy") {
      return mode === "goalie"
        ? GOALIE_COLUMNS
        : mode === "skater"
          ? ["GAMES_PLAYED", "GOALS", "ASSISTS", "POINTS", "SHOTS_ON_GOAL", "HITS", "BLOCKED_SHOTS", "PENALTY_MINUTES"]
          : ["GAMES_PLAYED", "ROLE_PRIMARY", "ROLE_VOLUME", "ROLE_PERIPHERAL"];
    }
    return mode === "goalie"
      ? GOALIE_COLUMNS
      : mode === "skater"
        ? SKATER_COLUMNS
        : ["GAMES_PLAYED", "ROLE_PRIMARY", "ROLE_VOLUME", "ROLE_PERIPHERAL"];
  }, [columnPreset, customColumns, mode]);
  const pageCount = Math.max(1, Math.ceil(sortedPlayers.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pagedPlayers = sortedPlayers.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

  useEffect(() => {
    setPage(1);
  }, [
    adjustedFilter,
    confidenceFilter,
    deferredSearch,
    mode,
    pageSize,
    positionFilter,
    rookieFilter,
    rosterFilter,
    sortDirection,
    sortKey,
    teamFilter,
  ]);

  function changeSort(next: string) {
    if (next === sortKey) {
      setSortDirection((current) => current === "asc" ? "desc" : "asc");
    } else {
      setSortKey(next);
      setSortDirection(next === "player" || next === "team" || next === "position" ? "asc" : "desc");
    }
  }

  function exportFilteredCsv() {
    const targets = Array.from(new Set(
      sortedPlayers.flatMap((player) => Object.keys(player.publishedValues)),
    )).sort();
    const escape = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const lines = [
      ["Player", "Team", "Position", ...(simple ? [] : ["Roster status", "Role"]), ...targets]
        .map(escape)
        .join(","),
      ...sortedPlayers.map((player) => [
        player.playerName,
        player.teamAbbreviation ?? "FA",
        player.position,
        ...(simple ? [] : [player.rosterStatus, roleLabel(player)]),
        ...targets.map((target) => player.publishedValues[target] ?? ""),
      ].map(escape).join(",")),
    ];
    const url = URL.createObjectURL(new Blob([`\uFEFF${lines.join("\n")}`], {
      type: "text/csv;charset=utf-8",
    }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `fhfh-${FANTASY_PROJECTION_SEASON_ID}-${view}-projections.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function changeScoring(next: FantasyProjectionScoringSettingsV2) {
    hasSessionOverrideRef.current = true;
    manualScoringEditRef.current = true;
    setScoringSettings(next);
    setScoringFeedback(null);
  }

  function saveScoringInBrowser() {
    try {
      saveFantasyProjectionScoringSettings(window.localStorage, scoringSettings);
      hasBrowserPresetRef.current = true;
      setScoringFeedback("Saved in this browser.");
    } catch {
      setScoringFeedback("Browser storage is unavailable.");
    }
  }

  async function saveScoringToAccount() {
    if (!user?.id) return;
    setScoringFeedback("Saving…");
    const { error: saveError } = await supabase
      .from("user_settings")
      .upsert(
        {
          user_id: user.id,
          league_type: scoringSettings.leagueType,
          scoring_categories: scoringSettings.skaterPoints,
          goalie_scoring_categories: scoringSettings.goaliePoints,
          category_weights: scoringSettings.categoryWeights,
        },
        { onConflict: "user_id" },
      );
    setScoringFeedback(saveError ? saveError.message : "Saved to your account.");
  }

  function applyFantraxLeague(league: FantraxConnectionLeague) {
    hasSessionOverrideRef.current = true;
    manualScoringEditRef.current = false;
    activeLeagueOverrideRef.current = {
      provider: "fantrax",
      externalLeagueId: league.id,
    };
    setScoringSettings((current) => ({
      ...current,
      leagueType: league.settings.leagueType,
      ...(league.settings.leagueType === "points"
        ? {
            skaterPoints: league.settings.skaterScoringCategories,
            goaliePoints: league.settings.goalieScoringCategories,
          }
        : { categoryWeights: league.settings.categoryWeights }),
    }));
    setScoringFeedback(`${league.name} applied for this session only.`);
  }

  function confirmEspnLeague(
    league: EspnConnectionLeague,
    selection: EspnLeagueSelection,
  ) {
    const active = activeLeagueOverrideRef.current;
    const replacesActiveWork =
      manualScoringEditRef.current ||
      (active != null &&
        (active.provider !== "espn" ||
          active.externalLeagueId !== selection.externalLeagueId));
    return (
      !replacesActiveWork ||
      window.confirm(
        `Replace the active league scoring with ${league.name} (${league.seasonKey})?`,
      )
    );
  }

  function applyEspnLeague(
    league: EspnConnectionLeague,
    teamId: string | null,
    selection: EspnLeagueSelection,
  ) {
    hasSessionOverrideRef.current = true;
    manualScoringEditRef.current = false;
    activeLeagueOverrideRef.current = {
      provider: "espn",
      externalLeagueId: league.id,
    };
    setScoringSettings((current) => ({
      ...current,
      leagueType: league.settings.leagueType,
      ...(league.settings.leagueType === "points"
        ? {
            skaterPoints: league.settings.skaterScoringCategories,
            goaliePoints: league.settings.goalieScoringCategories,
          }
        : { categoryWeights: league.settings.categoryWeights }),
    }));
    try {
      saveEspnScoringOverride(window.sessionStorage, "fantasy-projections", {
        version: 1,
        namespace: selection.namespace,
        externalLeagueId: league.id,
        externalTeamId: teamId,
        leagueName: league.name,
        settings: league.settings,
      });
    } catch {
      // The in-memory override still applies when browser storage is unavailable.
    }
    setScoringFeedback(`${league.name} applied for this session only.`);
  }

  async function makeFantraxLeagueDefault(
    league: FantraxConnectionLeague,
    teamId: string | null,
  ) {
    setScoringFeedback("Saving Fantrax default…");
    try {
      const result = await fantraxAccountRequest<{
        settings: Database["public"]["Tables"]["user_settings"]["Row"];
      }>("/api/v1/account/fantrax/apply-settings", {
        method: "POST",
        body: JSON.stringify({
          externalLeagueId: league.id,
          externalTeamId: teamId,
          settingsHash: league.settings.sourceHash,
          acknowledgeWarnings: league.settings.diagnostics.status === "partial",
        }),
      }, user?.id ?? "");
      const accountSettings = mapUserSettingsRowToLeagueSettings(result.settings);
      hasSessionOverrideRef.current = true;
      setScoringSettings((current) => ({
        ...current,
        leagueType: accountSettings.leagueType,
        skaterPoints: accountSettings.scoringCategories,
        goaliePoints: accountSettings.goalieScoringCategories,
        categoryWeights: accountSettings.categoryWeights,
      }));
      setScoringFeedback(`${league.name} is now your account default.`);
    } catch (requestError) {
      setScoringFeedback(
        requestError instanceof Error
          ? requestError.message
          : "Fantrax default could not be saved.",
      );
    }
  }

  const sortTargets = simple ? SIMPLE_MIX_COVERED_STATS : Array.from(
    new Set<string>([...SKATER_SCORING_TARGETS, ...(SHOW_GOALIES ? GOALIE_SCORING_TARGETS : [])]),
  );
  const selectedSimplePlayer = simple
    ? simpleMix?.players.find((player) => player.nhlPlayerId === selectedPlayerId) ?? null
    : null;
  return (
    <>
      <Head>
        <title>2026–27 Fantasy Hockey Projections | FHFH</title>
        <meta
          name="description"
          content={simple
            ? "Simple 2026–27 NHL skater projections for the rest of the season, with customizable fantasy scoring."
            : "Customizable 2026–27 NHL player and team fantasy projections with confidence intervals and deployment probabilities."}
        />
      </Head>
      <main className={styles.page}>
        <header className={styles.hero}>
          <div>
            <p className={styles.eyebrow}>{simple ? "Simple projections, skaters only" : "Full-season skater forecasts"}</p>
            <h1>2026–27 Fantasy Projections</h1>
            {simple ? (
              <p>
                Half last season, half this season so far, per team game, times the games left.
                Not included: injuries, line changes, call-ups. No ranges yet.
                Missed games count as zero. {SIMPLE_MIX_WHO}
              </p>
            ) : <p>Independent game projections, deployment, confidence, and customizable scoring.</p>}
          </div>
          <div className={styles.release}>
            {simple ? (
              <>
                <span>{simpleMix?.gamesThrough
                  ? `Games through ${formatDay(simpleMix.gamesThrough)}`
                  : loading ? "Loading projections…"
                  : error === PROJECTIONS_UNAVAILABLE_MESSAGE ? "Not available right now" : "Nothing published yet"}</span>
                <small>{view === "ros" ? "Rest of season" : "Full season: so far plus the rest"}</small>
                {simpleMix?.partlyRefreshed ? <small>Some of these stats are from an earlier day.</small> : null}
                {simpleMix?.stale ? <small>These stats are more than three days old.</small> : null}
              </>
            ) : (
              <>
                <span>{releaseLabel}</span>
                <small>{issuedAt ? `Issued ${new Date(issuedAt).toLocaleString()}` : "Nothing published yet"}</small>
              </>
            )}
            {release ? (
              <small>
                {release.metricSetVersion} · {release.healthStatus}
                {release.rosterObservedAt
                  ? ` · roster ${new Date(release.rosterObservedAt).toLocaleDateString()}`
                  : ""}
              </small>
            ) : null}
          </div>
        </header>

        {parts.teamsTab ? (
          <nav className={styles.viewTabs} aria-label="Projection product view">
            <button type="button" aria-pressed={productView === "players"} onClick={() => setProductView("players")}>
              Player projections
            </button>
            <button
              type="button"
              aria-pressed={productView === "teams"}
              disabled={view === "ros"}
              onClick={() => setProductView("teams")}
            >
              Team Ratings &amp; Ice Time
            </button>
          </nav>
        ) : null}

        <section className={styles.controls} aria-label="Projection filters">
          <label>
            Projection view
            <select value={view} onChange={(event) => {
              const next = event.target.value as FantasyProjectionView;
              setView(next);
              if (next === "ros") setProductView("players");
            }}>
              {parts.openingView && !simple ? <option value="opening">Opening</option> : null}
              {simple ? <option value="ros">Rest of season</option> : null}
              <option value="current">{simple ? "Full season" : "Current full season"}</option>
              {simple ? null : <option value="ros">Rest of season</option>}
            </select>
          </label>
          {productView === "players" ? (
            <>
              {SHOW_GOALIES ? (
                <label>
                  Population
                  <select value={mode} onChange={(event) => setMode(event.target.value as PlayerMode)}>
                    <option value="all">All</option>
                    <option value="skater">Skaters</option>
                    <option value="goalie">Goalies</option>
                  </select>
                </label>
              ) : null}
              <label>
                Team
                <select value={teamFilter} onChange={(event) => setTeamFilter(event.target.value)}>
                  <option value="">All teams</option>
                  {teamsForFilter.map((team) => <option key={team}>{team}</option>)}
                </select>
              </label>
              <label>
                Position
                <select value={positionFilter} onChange={(event) => setPositionFilter(event.target.value)}>
                  <option value="">All positions</option>
                  {positionsForFilter.map((position) => <option key={position}>{position}</option>)}
                </select>
              </label>
              {parts.rosterStatusFilter ? (
                <label>
                  Roster status
                  <select value={rosterFilter} onChange={(event) => setRosterFilter(event.target.value)}>
                    <option value="">All statuses</option>
                    <option value="active_nhl">Active NHL</option>
                    <option value="injured_nhl">Injured NHL</option>
                    <option value="affiliate">Affiliate / AHL</option>
                    <option value="prospect_reserve">Prospect reserve</option>
                    <option value="unsigned">Unsigned</option>
                    <option value="unresolved">Unresolved</option>
                  </select>
                </label>
              ) : null}
              {parts.playerTypeFilter ? (
                <label>
                  Player type
                  <select value={rookieFilter} onChange={(event) => setRookieFilter(event.target.value as "" | "rookie" | "prospect")}>
                    <option value="">Everyone</option>
                    <option value="rookie">Rookies</option>
                    <option value="prospect">Prospects</option>
                  </select>
                </label>
              ) : null}
              {parts.confidenceFilter ? (
                <label>
                  Confidence
                  <select value={confidenceFilter} onChange={(event) => setConfidenceFilter(event.target.value)}>
                    <option value="">All confidence</option>
                    <option value="high">High</option>
                    <option value="medium">Medium</option>
                    <option value="low">Low</option>
                  </select>
                </label>
              ) : null}
              {parts.adjustmentsFilter ? (
                <label>
                  Adjustments
                  <select value={adjustedFilter} onChange={(event) => setAdjustedFilter(event.target.value)}>
                    <option value="">All rows</option>
                    <option value="adjusted">Adjusted only</option>
                  </select>
                </label>
              ) : null}
              <label>
                Search
                <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Player name" />
              </label>
              <label>
                Sort statistic
                <select value={STAT_LABELS[sortKey] ? sortKey : ""} onChange={(event) => changeSort(event.target.value)}>
                  <option value="">Choose statistic</option>
                  {sortTargets.map((target) => <option key={target} value={target}>{STAT_LABELS[target] ?? target}</option>)}
                </select>
              </label>
              <label>
                Columns
                <select value={columnPreset} onChange={(event) => setColumnPreset(event.target.value as ColumnPreset)}>
                  <option value="standard">Standard</option>
                  {parts.extraColumnSets ? (
                    <>
                      <option value="fantasy">Fantasy</option>
                      <option value="deployment">Deployment</option>
                      <option value="advanced">Advanced</option>
                    </>
                  ) : null}
                  <option value="custom">Custom</option>
                </select>
              </label>
              <button type="button" className={styles.exportButton} onClick={exportFilteredCsv}>
                Export filtered CSV
              </button>
            </>
          ) : null}
        </section>
        {productView === "players" && columnPreset === "custom" ? (
          <details className={styles.columnPicker}>
            <summary>Choose visible columns</summary>
            <div>
              {availableColumns.map((target) => (
                <label key={target}>
                  <input
                    type="checkbox"
                    checked={customColumns.includes(target)}
                    onChange={(event) => setCustomColumns((current) =>
                      event.target.checked
                        ? [...current, target]
                        : current.filter((candidate) => candidate !== target)
                    )}
                  />
                  {columnLabel(target)}
                </label>
              ))}
            </div>
          </details>
        ) : null}

        {productView === "players" ? (
          <>
            <FantraxProjectionLeaguePicker
              enabled={Boolean(user?.id)}
              onApply={applyFantraxLeague}
              onMakeDefault={(league, teamId) =>
                void makeFantraxLeagueDefault(league, teamId)
              }
            />
            <EspnLeagueSettingsPanel
              enabled={Boolean(user?.id)}
              disabled={false}
              contextLabel="projection session"
              onApply={applyEspnLeague}
              onConfirmApply={confirmEspnLeague}
            />
            <ScoringEditor
              settings={scoringSettings}
              onChange={changeScoring}
              onReset={() => {
                hasSessionOverrideRef.current = true;
                manualScoringEditRef.current = true;
                setScoringSettings(defaultFantasyProjectionScoringSettings());
                setScoringFeedback("FHFH defaults restored for this session.");
              }}
              onSaveBrowser={saveScoringInBrowser}
              onSaveAccount={() => void saveScoringToAccount()}
              canSave={Boolean(user?.id)}
              feedback={scoringFeedback}
            />
          </>
        ) : null}

        {error ? (
          <div className={styles.error} role="alert">
            <strong>No projections to show</strong>
            <span>{error}</span>
          </div>
        ) : null}
        {loading ? <p className={styles.empty}>Loading projections…</p> : null}
        {!loading && !error && productView === "players" ? (
          <>
            <div className={styles.pagination}>
              <span>{sortedPlayers.length.toLocaleString()} players</span>
              <label>
                Rows
                <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                </select>
              </label>
              <button type="button" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>
                Previous
              </button>
              <span>Page {currentPage} of {pageCount}</span>
              <button type="button" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>
                Next
              </button>
            </div>
            {missingScoredStats.length ? (
              <p className={styles.warning} role="status">
                Your scoring counts stats these projections don&apos;t cover: {missingScoredStats.join(", ")}.
                Totals show — until you set them to 0.
              </p>
            ) : null}
            <PlayerProjectionTable
              parts={parts}
              players={pagedPlayers}
              columns={selectedColumns}
              scoringSettings={scoringSettings}
              categoryScores={categoryScores}
              sortKey={sortKey}
              sortDirection={sortDirection}
              onSort={changeSort}
              onSelect={(player) => setSelectedPlayerId(player.fhfhPlayerId)}
            />
          </>
        ) : null}
        {!loading && !error && productView === "teams" ? (
          <TeamProjectionTable teams={teams} players={players} />
        ) : null}
        {selectedPlayerId != null ? (
          <div className={styles.drawerBackdrop} role="presentation" onMouseDown={(event) => {
            if (event.currentTarget === event.target) setSelectedPlayerId(null);
          }}>
            <aside className={styles.drawer} role="dialog" aria-modal="true" aria-label="Player projection details">
              <button type="button" className={styles.drawerClose} onClick={() => setSelectedPlayerId(null)}>
                Close
              </button>
              {selectedSimplePlayer ? <SimpleMixDetail player={selectedSimplePlayer} /> : null}
              {detailLoading ? <p>Loading player detail…</p> : null}
              {detailError ? <p className={styles.warning}>{detailError}</p> : null}
              {playerDetail ? (() => {
                const adjustmentEntries = Object.entries(
                  playerDetail.player.adjustmentDelta,
                ).filter(([, delta]) => {
                  const known = nullableProjectionNumber(delta);
                  return known !== null && Math.abs(known) > 1e-9;
                });
                // Decision 122: no role odds for a population prior.
                const deploymentFamilies = isPopulationPrior(playerDetail.player)
                  ? []
                  : Object.entries(
                      playerDetail.player.deployment.roleProbabilities ?? {},
                    );
                const provenanceEntries = Object.entries(
                  playerDetail.player.provenance,
                ).filter(([, value]) =>
                  typeof value === "string" ||
                  typeof value === "number" ||
                  typeof value === "boolean"
                );
                const advancedProvenance = recordValue(
                  playerDetail.player.provenance.advancedV5,
                );
                const edgeContext = recordValue(advancedProvenance.edgeContext);
                const edgeMetrics = Object.entries(recordValue(edgeContext.metrics));
                return (
                  <>
                  <p className={styles.eyebrow}>{playerDetail.player.teamAbbreviation ?? "Unsigned"} · {playerDetail.player.position}</p>
                  <h2>{playerDetail.player.playerName}</h2>
                  <div className={styles.badges}>
                    {playerBadges(playerDetail.player).map((badge) => <span key={badge} className={styles.badge}>{badge}</span>)}
                  </div>
                  <p>{roleLabel(playerDetail.player)} · {confidenceLabel(playerDetail.player.rosterConfidence)} roster confidence</p>
                  {isPopulationPrior(playerDetail.player) ? (
                    <section>
                      <h3>Population prior</h3>
                      <p>
                        This player was added after the model froze, so the line is a heuristic
                        population prior built from rookie-cohort medians, not a player-specific
                        forecast. Stats the cohort cannot support are left blank, and no role odds
                        are shown.
                      </p>
                    </section>
                  ) : playerDetail.player.rookieProfile.rookie ? (
                    <section>
                      <h3>Rookie translation</h3>
                      <p>
                        {playerDetail.player.rookieProfile.sourceLeague ?? "Non-NHL history"} · {playerDetail.player.rookieProfile.nhleMethod ?? "prior fallback"}
                        {playerDetail.player.rookieProfile.rosterProbability == null
                          ? ""
                          : ` · ${(playerDetail.player.rookieProfile.rosterProbability * 100).toFixed(0)}% roster probability`}
                      </p>
                      {playerDetail.player.rookieProfile.sourceCoverage.length ? (
                        <p>Sources: {playerDetail.player.rookieProfile.sourceCoverage.join(" · ")}</p>
                      ) : null}
                    </section>
                  ) : null}
                  {edgeMetrics.length ? (
                    <section>
                      <h3>NHL EDGE context</h3>
                      <p>
                        Observed through {String(edgeContext.snapshotDate ?? "the recorded snapshot")}.
                        These cutoff-safe traits are model context, not projected season totals.
                        {typeof edgeContext.sourceUrl === "string" ? (
                          <> <a href={edgeContext.sourceUrl} target="_blank" rel="noreferrer">Official source</a>.</>
                        ) : null}
                      </p>
                      <dl className={styles.detailStats}>
                        {edgeMetrics.map(([key, value]) => (
                          <div key={key}>
                            <dt>{readableKey(key)}</dt>
                            <dd>{numberValue(value).toLocaleString(undefined, { maximumFractionDigits: 3 })}</dd>
                          </div>
                        ))}
                      </dl>
                    </section>
                  ) : null}
                  <section>
                    <h3>Deployment and opportunity</h3>
                    <dl className={styles.detailStats}>
                      <div><dt>Expected games</dt><dd>{playerDetail.player.expectedGames == null ? "Unknown" : playerDetail.player.expectedGames.toFixed(1)}</dd></div>
                      {playerDetail.player.expectedStarts == null ? null : (
                        <div><dt>Expected starts</dt><dd>{playerDetail.player.expectedStarts.toFixed(1)}</dd></div>
                      )}
                      {Object.entries(playerDetail.player.expectedToi).map(([key, value]) => {
                        const target = EXPECTED_TOI_TARGETS[key] ?? key;
                        const known = nullableProjectionNumber(value);
                        return (
                          <div key={key}><dt>{columnLabel(target)}</dt><dd>{known === null ? "Unknown" : formatValue(target, known)}</dd></div>
                        );
                      })}
                    </dl>
                    {deploymentFamilies.map(([family, probabilities]) => (
                      <p key={family}>
                        <strong>{family.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ")}:</strong>{" "}
                        {Object.entries(probabilities)
                          .sort((left, right) => right[1] - left[1])
                          .map(([role, probability]) => `${role} ${(probability * 100).toFixed(0)}%`)
                          .join(" · ")}
                      </p>
                    ))}
                  </section>
                  <section>
                    <h3>Projection intervals</h3>
                    <dl className={styles.detailStats}>
                      {Object.keys(playerDetail.player.publishedValues).map((target) => (
                        <div key={target}>
                          <dt>{columnLabel(target)}</dt>
                          <dd><ProjectionInterval player={playerDetail.player} target={target} /></dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                  <section>
                    <h3>Model and editorial comparison</h3>
                    {adjustmentEntries.length ? (
                      <dl className={styles.detailStats}>
                        {adjustmentEntries.map(([target, delta]) => {
                          const model = nullableProjectionNumber(playerDetail.player.modelValues[target]);
                          const published = nullableProjectionNumber(playerDetail.player.publishedValues[target]);
                          const change = numberValue(delta);
                          return (
                            <div key={target}>
                              <dt>{columnLabel(target)}</dt>
                              <dd>
                                Model {model === null ? "unknown" : formatValue(target, model)}
                                {" → "}
                                published {published === null ? "unknown" : formatValue(target, published)}
                                {` (${change >= 0 ? "+" : ""}${formatValue(target, change)})`}
                              </dd>
                            </div>
                          );
                        })}
                      </dl>
                    ) : <p>No editorial changes in this release.</p>}
                  </section>
                  <section>
                    <h3>Release history</h3>
                    <ul>
                      {playerDetail.releaseHistory.map((history) => (
                        <li key={`${history.view}-${history.releaseNumber}`}>
                          {history.view} #{history.releaseNumber} · {new Date(history.issuedAt).toLocaleDateString()}
                          {history.teamAbbreviation ? ` · ${history.teamAbbreviation}` : ""}
                          {history.publishedValues.POINTS == null
                            ? ""
                            : ` · ${formatValue("POINTS", history.publishedValues.POINTS)} P`}
                        </li>
                      ))}
                    </ul>
                  </section>
                  <section>
                    <h3>Sources and model provenance</h3>
                    <dl className={styles.detailStats}>
                      <div><dt>Metric set</dt><dd>{playerDetail.release.metricSetVersion}</dd></div>
                      <div><dt>Contract</dt><dd>{playerDetail.release.contractVersion}</dd></div>
                      <div><dt>Artifact</dt><dd>{playerDetail.release.artifactChecksum.slice(0, 12)}…</dd></div>
                      <div><dt>Forecast cutoff</dt><dd>{new Date(playerDetail.release.cutoffAt).toLocaleString()}</dd></div>
                      <div><dt>Source watermark</dt><dd>{playerDetail.release.sourceHighWatermark}</dd></div>
                      <div><dt>Roster snapshot</dt><dd>{playerDetail.release.rosterRevisionHash.slice(0, 12)}…</dd></div>
                      <div><dt>Schedule snapshot</dt><dd>{playerDetail.release.scheduleRevisionHash.slice(0, 12)}…</dd></div>
                      <div><dt>Player source freshness</dt><dd>{playerDetail.player.sourceFreshAt ? new Date(playerDetail.player.sourceFreshAt).toLocaleString() : "Unavailable"}</dd></div>
                      {provenanceEntries.map(([key, value]) => (
                        <div key={key}><dt>{readableKey(key)}</dt><dd>{String(value)}</dd></div>
                      ))}
                    </dl>
                    {playerDetail.player.fallbackFlags.length ? (
                      <>
                        <h4>Fallback disclosures</h4>
                        <ul>{playerDetail.player.fallbackFlags.map((flag) => <li key={flag}>{flag}</li>)}</ul>
                      </>
                    ) : <p>No model fallback flags.</p>}
                  </section>
                  </>
                );
              })() : null}
            </aside>
          </div>
        ) : null}
      </main>
    </>
  );
}
