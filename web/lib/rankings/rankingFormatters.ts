import type {
  ContextualRankingApiRow,
  ContextualRankingsRequest,
} from "./rankingTypes";

export function formatToiClock(seconds: number | null) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "-";
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function formatPercentile(value: number | null) {
  return value == null || !Number.isFinite(value) ? "-" : `${value.toFixed(1)}%`;
}

/** Visitor-only skater display; stored percentiles and rank/sort values stay exact. */
export function formatSkaterPercentile(value: number | null | undefined, peers?: number | null) {
  if (value == null || !Number.isFinite(value) || value < 0 || value > 100) return "N/A";
  if (peers != null && Number.isInteger(peers) && peers >= 0 && peers < 5) return "N/A";
  return `${value === 0 || value === 100 ? value : Math.max(1, Math.min(99, Math.round(value)))}%`;
}

export function skaterPeerCaution(peers: number | null | undefined) {
  if (peers == null || !Number.isInteger(peers) || peers < 0 || peers >= 10) return null;
  return `${peers < 5 ? "Very small" : "Small"} peer group: ${peers} qualified peers`;
}

// Goalie and team publication rows already supply the exact qualified count.
// Old cached answers or malformed counts cannot establish that a percentile is displayable.
function knownQualifiedPeerCount(peers: number | null | undefined): peers is number {
  return typeof peers === "number" && Number.isSafeInteger(peers) && peers >= 0;
}

export function formatQualifiedPercentile(value: number | null | undefined, peers: number | null | undefined) {
  return knownQualifiedPeerCount(peers) ? formatSkaterPercentile(value, peers) : "N/A";
}

export function hasVisibleQualifiedPercentile(value: number | null | undefined, peers: number | null | undefined) {
  return formatQualifiedPercentile(value, peers) !== "N/A";
}

export function qualifiedPeerCaution(peers: number | null | undefined) {
  return knownQualifiedPeerCount(peers) ? skaterPeerCaution(peers) : "Peer count unknown";
}

export const SKATER_ROLE_WINDOW_HELP =
  "Observed roles use team games in the selected window; production uses the player's own appearances. Roles without enough observed evidence may be unavailable.";

function skaterPeerLabel(row: ContextualRankingApiRow) {
  const {type,key} = row.peerGroup;
  if (type === "all_skaters") return "all qualified skaters";
  if (type === "position") return key === "forward" ? "qualified forwards" : key === "defense" ? "qualified defensemen" : "position group unavailable";
  if (type === "team") return key === String(row.team.id) && row.team.name ? `qualified skaters on ${row.team.name}` : "team group unavailable";
  const labels: Record<string,string> = {L1:"first-line skaters",L2:"second-line skaters",L3:"third-line skaters",L4:"fourth-line skaters",P1:"first-pair defensemen",P2:"second-pair defensemen",P3:"third-pair defensemen",PP1:"first power-play unit",PP2:"second power-play unit",PP3:"third power-play unit",PK1:"first penalty-kill unit",PK2:"second penalty-kill unit"};
  return labels[key] ?? "deployment group unavailable";
}

export function formatRank(value: number | null) {
  return value == null || !Number.isFinite(value) ? "-" : String(value);
}

export function formatSampleConfidence(value: string | null | undefined) {
  if (value === "high") return "At least twice selected minimums";
  if (value === "medium") return "Meets selected minimums";
  if (value === "low") return "Below selected minimums or sample unavailable";
  return "Sample unavailable";
}

export function formatSampleMinimums(
  sample: Pick<ContextualRankingApiRow["sample"], "gamesPlayed" | "toiSeconds" | "minimumSampleMet">,
) {
  if (sample.gamesPlayed == null || sample.toiSeconds == null ||
    !Number.isFinite(sample.gamesPlayed) || !Number.isFinite(sample.toiSeconds)) return "Sample unavailable";
  return sample.minimumSampleMet ? "Meets selected minimums" : "Below selected minimums";
}

export function formatDeploymentLabel(
  deployment: ContextualRankingApiRow["deployment"],
) {
  const buckets: string[] = [];
  if (deployment.ev) buckets.push(deployment.ev);
  if (deployment.pp) buckets.push(deployment.pp);
  if (deployment.pk) buckets.push(deployment.pk);
  return buckets.length > 0 ? buckets.join(" / ") : "-";
}

export function formatWindowLabel(window: ContextualRankingsRequest["window"]) {
  if (window === "season") return "season to date";
  return `${window.replace("last", "last ")} player games`;
}

export function buildRankingExplanationItems(args: {
  row: ContextualRankingApiRow;
  request: ContextualRankingsRequest;
}) {
  const { row, request } = args;
  // Render the two known generated legacy rank/percentile lines from the
  // structured fields instead of repeating stale decimal or code-word copy.
  const items = request.entity === "skaters"
    ? row.explanationItems.filter(item => !/^Rank \d+ of \d+ in (all_skaters|position|deployment|team):[^.]+\.$/.test(item) &&
        !/^Mid-rank percentile (?:[\d.]+|undefined) among qualified peers after metric directionality is applied \(ties share the mid-rank\)\.$/.test(item))
    : [...row.explanationItems];

  items.push(
    `Window: ${formatWindowLabel(request.window)} at ${request.strength.toUpperCase()} strength.`,
  );
  if (request.entity === "skaters") {
    items.push(SKATER_ROLE_WINDOW_HELP, `Peer group: ${skaterPeerLabel(row)}.`);
  } else items.push(`Peer group: ${row.peerGroup.type}:${row.peerGroup.key}.`);

  if (request.entity === "skaters" && row.metric.rawRank != null) {
    const percentile = formatSkaterPercentile(row.metric.percentile, row.metric.qualifiedPeerCount);
    items.push(`Rank ${row.metric.rawRank} of ${row.metric.qualifiedPeerCount} qualified peers.`);
    items.push(`Percentile ${percentile}; counts peers with worse values plus half of the other tied peers, out of all other peers.`);
    const caution = skaterPeerCaution(row.metric.qualifiedPeerCount);
    if (caution) items.push(caution + ".");
  } else if (row.metric.rawRank != null) {
    items.push(
      `Raw rank ${row.metric.rawRank} of ${row.metric.qualifiedPeerCount}; mid-rank percentile ${formatPercentile(row.metric.percentile)} (ties share the mid-rank).`,
    );
  }

  if (!row.sample.minimumSampleMet) {
    items.push("Sample caveat: minimum GP or TOI was not met before ranking.");
  } else if (row.sample.confidence === "low") {
    items.push("Sample caveat: the sample tier is low relative to selected minimums; it does not measure forecast reliability.");
  }

  if (request.entity !== "skaters" && row.warnings.includes("small_peer_group")) {
    items.push("Peer caveat: this peer group is small, so percentile movement can be noisy.");
  }

  return Array.from(new Set(items));
}
