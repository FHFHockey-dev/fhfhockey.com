import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  formatClock,
  formatMonthDay,
  formatMonthDayYear,
  parseMomentLike,
  zonedParts,
} from "./homepageTime";
import Link from "next/link";

import ExternalNewsLink from "components/common/ExternalNewsLink";
import PanelStatus from "components/common/PanelStatus";
import { buildHomepageModulePresentation } from "lib/dashboard/freshness";
import { homepageStandingsSource } from "lib/homepageStandingsSource";
import OptimizedImage from "components/common/OptimizedImage";
import { fallbackNHLLogo, getTeamLogoSvg } from "lib/images";
import {
  formatNewsClaimLabel,
  getNewsItemTeamColors,
  formatNewsFeedLabel,
  getPublicNewsItemDetails,
  getPublicNewsClaimPresentation,
  getPublicNewsReportTopic,
  sanitizePublicNewsFeedItem,
  type NewsFeedItem,
} from "lib/newsFeed";
import styles from "styles/Home.module.scss";

type HomepageStandingsInjuriesSectionProps = {
  standings: any[];
  standingsRegularSeasonEnd?: string | null;
  injuries: any[];
  recentTransactions?: any[];
  recentInjuryNews?: NewsFeedItem[];
  snapshotGeneratedAt: string | null;
  standingsError: string | null;
  injuriesError: string | null;
  injuryListReadAt?: string | null;
};

const HOMEPAGE_UPDATES_PER_PAGE = 10;
const SHOW_PIPELINE_TIMES = process.env.NODE_ENV !== "production";
const HOMEPAGE_TIME_ZONE = "America/New_York";

// Calendar-only report dates must keep their day in every server and visitor timezone.
function parseUpdateDate(value: string, reportDay: boolean) {
  return parseMomentLike(reportDay && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00Z` : value);
}

export function formatHomepageDate(value: string | null | undefined, reportDay = false): string {
  if (!value) return "N/A";
  const parsed = parseUpdateDate(value, reportDay);
  if (!parsed) return "N/A";
  const parts = zonedParts(parsed, HOMEPAGE_TIME_ZONE);
  return `${parts.month}/${parts.day}/${String(parts.year).slice(-2)}`;
}

// Phones show "Nov 15" instead of "11/15/26": every row is recent, and the
// short form leaves room for the update text.
export function formatHomepageShortDate(value: string | null | undefined, reportDay = false): string {
  if (!value) return "N/A";
  const parsed = parseUpdateDate(value, reportDay);
  if (!parsed) return "N/A";
  return formatMonthDay(zonedParts(parsed, HOMEPAGE_TIME_ZONE));
}

export function formatHomepageTimestamp(value: string | null | undefined, reportDay = false): string {
  if (!value) return "";
  const parsed = parseUpdateDate(value, reportDay);
  if (!parsed) return "";
  const hasTime = /T\d{2}:\d{2}/.test(value);
  const parts = zonedParts(parsed, HOMEPAGE_TIME_ZONE);
  return hasTime
    ? `${formatMonthDay(parts)}, ${formatClock(parts)}`
    : formatMonthDayYear(parts);
}

export function buildHomepageTransactionTitle(transaction: any): string {
  // The upstream event contract does not yet bind transaction completion or
  // its subject, so the row names the team, never a player (TJ, 2026-11-15).
  return getNewsItemTeamColors(transaction?.team_abbreviation).name;
}

// One label per distinct claim: a passage naming two players with the same
// status read "Injury Ongoing report; Injury Ongoing report".
export function formatHomepageClaimStatus(
  claims: Array<{ kind: string; state: string; observation?: string | null }>,
): string {
  // Same fan-facing labels as the news cards ("Status unknown", not
  // "Injury Unknown report") (TJ, 2026-11-15).
  return [...new Set(claims.map(claim => formatNewsClaimLabel(claim)))].join("; ");
}

function newsItemToHomepageInjury(item: NewsFeedItem) {
  item = sanitizePublicNewsFeedItem(item);
  const presentation = getPublicNewsClaimPresentation(item);
  const playerNames = [...new Set(presentation.claims.map(claim => claim.playerName))];
  const onlyClaim = presentation.claims.length === 1 ? presentation.claims[0] : null;

  return {
    key: `news-${item.id}`,
    date: item.published_at,
    observedAt: item.observed_at,
    newsTimestamp: true,
    team: item.team_abbreviation ?? "NHL",
    player: {
      id: onlyClaim?.playerId ?? null,
      displayName: playerNames.join(", ") || getNewsItemTeamColors(item.team_abbreviation).name,
    },
    status: presentation.claims.length ? formatHomepageClaimStatus(presentation.claims) : getPublicNewsReportTopic(item),
    claimNote: presentation.claims.length ? null : "Source text only; player and status are not verified.",
    description: getPublicNewsItemDetails({ ...item, metadata: null, headline: "Source passage unavailable" }),
    sourceUrl: item.source_url,
    sourceAttribution: item.source_account ?? item.source_label,
    statusState:
      onlyClaim?.kind === "injury" && onlyClaim.state === "confirmed_return" && onlyClaim.availability === "available"
        ? "returning"
        : onlyClaim?.kind === "injury" && onlyClaim.availability === "out" ? "injured" : "unknown",
  };
}

export function buildHomepageInjuryUpdates(args: {
  injuries: any[];
  recentInjuryNews: NewsFeedItem[];
}) {
  const newsRows = args.recentInjuryNews.map(newsItemToHomepageInjury);
  const canonicalRows = (Array.isArray(args.injuries) ? args.injuries : []).map(
    (injury, index) => ({
      ...injury,
      key:
        injury.key ??
        `status-${injury.player?.id ?? injury.player?.displayName ?? "unknown"}-${injury.date ?? "unknown"}-${index}`,
    }),
  );

  return [...newsRows, ...canonicalRows];
}

function formatPointPercentage(value: unknown): string {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toFixed(3).replace(/^0/, "") : "—";
}

export default function HomepageStandingsInjuriesSection({
  standings,
  standingsRegularSeasonEnd,
  injuries,
  recentTransactions = [],
  recentInjuryNews = [],
  snapshotGeneratedAt,
  standingsError,
  injuriesError,
  injuryListReadAt,
}: HomepageStandingsInjuriesSectionProps) {
  // Phones show the top 16 until asked (TJ, 2026-11-15); desktop shows all.
  const [showAllStandings, setShowAllStandings] = useState(false);
  const [updatesPage, setUpdatesPage] = useState(0);
  const [pageSize, setPageSize] = useState(HOMEPAGE_UPDATES_PER_PAGE);
  const [panelHeight, setPanelHeight] = useState<number | null>(null);
  const standingsRef = useRef<HTMLDivElement>(null);
  const updatesRef = useRef<HTMLDivElement>(null);
  const [activeUpdatesTab, setActiveUpdatesTab] = useState<
    "all" | "transactions" | "injuries"
  >("all");
  const [expandedUpdateKey, setExpandedUpdateKey] = useState<string | null>(
    null,
  );

  const selectUpdatesTab = (tab: "all" | "transactions" | "injuries") => {
    setActiveUpdatesTab(tab);
    setUpdatesPage(0);
    setExpandedUpdateKey(null);
  };

  const toggleUpdate = (key: string) => {
    setExpandedUpdateKey((current) => (current === key ? null : key));
  };

  const sortedStandings = useMemo(() => {
    if (!Array.isArray(standings)) return [];

    return [...standings].sort((a, b) => {
      const left = Number.parseInt(a?.leagueSequence, 10) || 0;
      const right = Number.parseInt(b?.leagueSequence, 10) || 0;
      return left - right;
    });
  }, [standings]);

  const injuryUpdates = useMemo(
    () => buildHomepageInjuryUpdates({ injuries, recentInjuryNews }),
    [injuries, recentInjuryNews],
  );

  const updates = useMemo(() => {
    const rows = [
      ...(activeUpdatesTab === "transactions" ? [] : injuryUpdates.map((injury) => ({
        ...injury,
        kind: "injury",
        statusState: injury.statusState ??
          (/return|healthy/i.test(injury.status ?? "") ? "returning" : "injured"),
      }))),
      ...(activeUpdatesTab === "injuries" ? [] : recentTransactions.map(transaction => sanitizePublicNewsFeedItem(transaction)).map((transaction) => ({
        key: `transaction-${transaction.id}`,
        kind: "transaction",
        date: transaction.published_at,
        observedAt: transaction.observed_at,
        newsTimestamp: true,
        team: transaction.team_abbreviation,
        player: { displayName: buildHomepageTransactionTitle(transaction) },
        status: getPublicNewsReportTopic(transaction),
        claimNote: "Source text only; transaction completion is not verified.",
        statusState: "transaction",
        description: getPublicNewsItemDetails({ ...transaction, metadata: null, headline: "Source passage unavailable" }),
        sourceUrl: transaction.source_url,
        sourceAttribution: transaction.source_account ?? transaction.source_label,
      }))),
    ];
    return rows.sort((a, b) =>
      (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0),
    );
  }, [activeUpdatesTab, injuryUpdates, recentTransactions]);
  const pageCount = Math.max(1, Math.ceil(updates.length / pageSize));
  const currentPage = Math.min(updatesPage, pageCount - 1);
  const currentPageUpdates = updates.slice(currentPage * pageSize, (currentPage + 1) * pageSize);

  useEffect(() => {
    const standingsPanel = standingsRef.current;
    const updatesPanel = updatesRef.current;
    if (!standingsPanel || !updatesPanel || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      // The panels share a row only on desktop; stacked panels use compact pages.
      const sideBySide = Math.abs(
        standingsPanel.getBoundingClientRect().top - updatesPanel.getBoundingClientRect().top,
      ) < 2;
      const height = standingsPanel.getBoundingClientRect().height;
      const chromeHeight = Array.from(updatesPanel.children).reduce((sum, child) =>
        child.classList.contains(styles.tableWrapper) ? sum : sum + child.getBoundingClientRect().height,
      0);
      // Rows grew past 48px when the source moved under the details
      // (2026-11-15); size pages from the tallest rendered row so the last
      // row is never cut off.
      const rowHeight = Math.max(
        48,
        ...Array.from(
          updatesPanel.querySelectorAll<HTMLTableRowElement>("tbody tr:not([hidden])"),
        ).map((row) => Math.ceil(row.getBoundingClientRect().height)),
      );
      const usableHeight = Math.max(height, chromeHeight + 26 + rowHeight);
      setPanelHeight(sideBySide && height > 0 ? usableHeight : null);
      setPageSize(sideBySide && height > 0
        ? Math.max(1, Math.floor((usableHeight - chromeHeight - 26) / rowHeight))
        : HOMEPAGE_UPDATES_PER_PAGE);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(standingsPanel);
    Array.from(updatesPanel.children).forEach((child) => {
      if (!child.classList.contains(styles.tableWrapper)) observer.observe(child);
    });
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [activeUpdatesTab, updates.length]);

  // The shared page stamp fixes the comparison instant for SSR/hydration only;
  // it never supplies a standings source date.
  const standingsSource = homepageStandingsSource(
    sortedStandings, snapshotGeneratedAt ? new Date(snapshotGeneratedAt) : new Date(), standingsRegularSeasonEnd,
  );
  const standingsBasePresentation = buildHomepageModulePresentation({
    source: "homepage-standings",
    error: standingsError,
    isEmpty: sortedStandings.length === 0 && !standingsError,
    emptyMessage: "Standings are unavailable right now.",
    staleMessage: "Standings may be out of date.",
  });
  const standingsPresentation = standingsBasePresentation.panelState
    ? standingsBasePresentation
    : standingsSource.status === "old"
      ? { panelState: "info" as const, message: "Standings may be out of date." }
      : standingsSource.status === "unknown"
        ? { panelState: "info" as const, message: standingsSource.day
          ? "Standings freshness unknown. They may be out of date."
          : "Standings date unknown. They may be out of date." }
        : standingsBasePresentation;
  const showInjuries = activeUpdatesTab !== "transactions";
  const injuriesPresentation = buildHomepageModulePresentation({
    source: "homepage-injuries",
    error: injuriesError,
    isEmpty: injuryUpdates.length === 0 && !injuriesError,
    timestamp: injuryListReadAt ?? injuries[0]?.date ?? null,
    maxAgeHours: 18,
    emptyMessage: "No recent injury updates found.",
    staleMessage: "Injury updates may be out of date.",
  });

  return (
    <section
      className={styles.standingsInjuriesContainer}
      aria-label="NHL standings and roster updates"
    >
      <div ref={standingsRef} className={styles.standingsContainer}>
        <div className={styles.standingsHeader}>
          <h2>
            NHL <span>Standings</span>
          </h2>
          <span className={styles.panelMeta}>
            {sortedStandings.length} teams
            {!standingsError && standingsSource.label && <> · {standingsSource.label}</>}
          </span>
        </div>
        {standingsPresentation.panelState && (
          <PanelStatus
            state={standingsPresentation.panelState}
            message={standingsPresentation.message ?? ""}
            className={styles.moduleStatusPanel}
          />
        )}
        <div className={styles.tableWrapper}>
          {sortedStandings.length > 0 ? (
            <table
              id="homepage-standings-table"
              className={styles.standingsTable}
              data-collapsed={!showAllStandings || undefined}
            >
              <caption className={styles.visuallyHidden}>
                NHL League Standings
              </caption>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Team</th>
                  <th scope="col">GP</th>
                  <th scope="col">W</th>
                  <th scope="col">L</th>
                  <th scope="col">OTL</th>
                  <th scope="col">PTS</th>
                  <th scope="col">P%</th>
                  <th scope="col">STRK</th>
                </tr>
              </thead>
              <tbody>
                {sortedStandings.map((teamRecord) => {
                  const teamAbbreviation = teamRecord.teamAbbreviation ?? "NHL";
                  const teamContent = (
                    <>
                      <OptimizedImage
                        className={styles.standingsTeamLogo}
                        src={teamRecord.teamLogo}
                        alt={`${teamRecord.teamName} logo`}
                        width={22}
                        height={22}
                        priority={false}
                        fallbackSrc={fallbackNHLLogo}
                      />
                      <span className={styles.standingsTeamNameSpan}>
                        {teamRecord.teamName}
                      </span>
                    </>
                  );

                  return (
                    <tr key={`${teamAbbreviation}-${teamRecord.teamName}`}>
                      <th scope="row">{teamRecord.leagueSequence}</th>
                      <td>
                        {teamAbbreviation !== "NHL" ? (
                          <Link
                            href={`/stats/team/${teamAbbreviation}`}
                            className={styles.teamLink}
                          >
                            {teamContent}
                          </Link>
                        ) : (
                          <span className={styles.teamLink}>{teamContent}</span>
                        )}
                      </td>
                      <td>{teamRecord.gamesPlayed ?? 0}</td>
                      <td>{teamRecord.wins ?? 0}</td>
                      <td>{teamRecord.losses ?? 0}</td>
                      <td>{teamRecord.otLosses ?? 0}</td>
                      <td>{teamRecord.points ?? 0}</td>
                      <td>
                        {formatPointPercentage(teamRecord.pointPercentage)}
                      </td>
                      <td>{teamRecord.streak ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}
        </div>
        {sortedStandings.length > 16 ? (
          <button
            type="button"
            className={styles.standingsToggle}
            aria-expanded={showAllStandings}
            aria-controls="homepage-standings-table"
            onClick={() => setShowAllStandings((value) => !value)}
          >
            {showAllStandings ? "Show top 16" : `Show all ${sortedStandings.length} teams`}
          </button>
        ) : null}
      </div>

      <div ref={updatesRef} className={styles.injuriesContainer}
        style={{ "--updates-height": panelHeight ? `${panelHeight}px` : "auto" } as CSSProperties}>
        <div className={styles.injuriesHeader}>
          <h2>
            Transactions <span>&amp; Injuries</span>
          </h2>
          <Link href="/news" className={styles.panelViewAll}>
            View all
          </Link>
        </div>
        <div
          className={styles.updateTabs}
          role="tablist"
          aria-label="Roster updates"
        >
          <button type="button" role="tab" aria-selected={activeUpdatesTab === "all"}
            className={activeUpdatesTab === "all" ? styles.activeTab : ""}
            onClick={() => selectUpdatesTab("all")}>All updates</button>
          <button
            type="button"
            role="tab"
            aria-selected={activeUpdatesTab === "transactions"}
            className={
              activeUpdatesTab === "transactions" ? styles.activeTab : ""
            }
            onClick={() => selectUpdatesTab("transactions")}
          >
            Transactions
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeUpdatesTab === "injuries"}
            className={activeUpdatesTab === "injuries" ? styles.activeTab : ""}
            onClick={() => selectUpdatesTab("injuries")}
          >
            Injuries
          </button>
        </div>

        {showInjuries && injuryListReadAt ? (
          <time dateTime={injuryListReadAt} className={styles.injuryListReadAt}>
            List read at {formatClock(zonedParts(new Date(injuryListReadAt), HOMEPAGE_TIME_ZONE))} ET
          </time>
        ) : null}
        {showInjuries && injuriesPresentation.panelState ? (
          <PanelStatus
            state={injuriesPresentation.panelState}
            message={injuriesPresentation.message ?? ""}
            className={styles.moduleStatusPanel}
          />
        ) : null}

        <div className={styles.tableWrapper}>
          {currentPageUpdates.length > 0 ? (
            <table className={styles.injuryTable} aria-live="polite">
              <caption className={styles.visuallyHidden}>
                {activeUpdatesTab === "transactions" ? "Recent NHL transactions from the published news feed" : activeUpdatesTab === "injuries" ? "Recent NHL Injury Updates" : "Recent NHL transactions and injury updates"}
              </caption>
              <thead>
                <tr>
                  <th scope="col" className={styles.dateColumn}>
                    Date
                  </th>
                  <th scope="col" className={styles.teamColumn}>
                    Team
                  </th>
                  <th scope="col" className={styles.nameColumn}>
                    Update
                  </th>
                  <th scope="col" className={styles.statusColumn}>
                    Type
                  </th>
                  <th scope="col" className={styles.descriptionColumn}>
                    <span className={styles.desktopDetailsLabel}>Details</span>
                    <span className={styles.mobileSourceLabel}>Source</span>
                    <span className={styles.mobileExpandLabel}>
                      <span className={styles.visuallyHidden}>Expand</span>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {currentPageUpdates.map((injury) => {
                  const teamAbbrev = injury.team?.toUpperCase() ?? "NHL";
                  const reportDay = injury.kind === "injury" && !injury.newsTimestamp;
                  const playerId = injury.player?.id;
                  const rowClassName =
                    injury.statusState === "returning"
                      ? styles.returningRow
                      : injury.statusState === "injured"
                        ? styles.injuredRow
                        : styles.transactionRow;
                  const playerName = injury.player?.displayName ?? "N/A";
                  const updateKey = `${injury.kind}-${injury.key}`;
                  const detailId = `${updateKey.replace(
                    /[^a-zA-Z0-9_-]/g,
                    "-",
                  )}-details`;
                  const isExpanded = expandedUpdateKey === updateKey;
                  const summaryRowClassName = [
                    rowClassName,
                    isExpanded ? styles.expandedUpdateSummaryRow : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  return (
                    <Fragment key={injury.key}>
                      <tr className={summaryRowClassName}>
                        <td className={styles.dateColumn}>
                          <span className={styles.dateLong}>
                            {formatHomepageDate(injury.date, reportDay)}
                          </span>
                          <span className={styles.dateShort}>
                            {formatHomepageShortDate(injury.date, reportDay)}
                          </span>
                        </td>
                        <td className={styles.teamColumn}>
                          <OptimizedImage
                            className={styles.injuryTeamLogo}
                            src={getTeamLogoSvg(teamAbbrev)}
                            alt={`${teamAbbrev} logo`}
                            width={24}
                            height={24}
                            priority={false}
                            fallbackSrc={fallbackNHLLogo}
                          />
                        </td>
                        <td className={styles.nameColumn}>
                          {playerId ? (
                            <Link href={`/stats/player/${playerId}`}>
                              {playerName}
                            </Link>
                          ) : (
                            playerName
                          )}
                        </td>
                        <td className={styles.statusColumn} title={injury.claimNote ?? undefined}
                          aria-label={injury.claimNote ? `${injury.status}. ${injury.claimNote}` : undefined}>
                          <span className={styles.statusText}>
                            {injury.status ?? "N/A"}
                          </span>
                        </td>
                        <td className={styles.descriptionColumn}>
                          <span className={styles.desktopUpdateDetails}>
                            <span className={styles.descriptionContent} title={injury.description ?? undefined}>
                              {injury.description ?? "N/A"}
                            </span>
                            {injury.sourceAttribution || injury.sourceUrl ? (
                              <span className={styles.updateSourceLine}>
                                {injury.sourceAttribution ? <span>{injury.sourceAttribution}</span> : null}
                                {injury.sourceUrl ? (
                                  <ExternalNewsLink
                                    href={injury.sourceUrl}
                                    className={styles.externalNewsLink}
                                    label={`View original post for ${playerName}`}
                                  />
                                ) : null}
                              </span>
                            ) : null}
                          </span>
                          <button
                            type="button"
                            className={styles.expandUpdateButton}
                            aria-expanded={isExpanded}
                            aria-controls={detailId}
                            onClick={() => toggleUpdate(updateKey)}
                          >
                            <span aria-hidden="true">
                              {isExpanded ? "−" : "+"}
                            </span>
                            <span className={styles.visuallyHidden}>
                              {isExpanded ? "Collapse" : "Expand"} update for{" "}
                              {playerName}
                            </span>
                          </button>
                        </td>
                      </tr>
                      <tr
                        id={detailId}
                        className={styles.expandedUpdateRow}
                        hidden={!isExpanded}
                      >
                        <td colSpan={5} className={styles.expandedUpdateCell}>
                          <span>{injury.description ?? "N/A"}</span>
                          {injury.claimNote ? <span>{injury.claimNote}</span> : null}
                          <span className={styles.expandedUpdateMeta}>
                            {/* One time for fans (when the post was seen); the
                                pipeline's published/observed pair is dev-only. */}
                            {injury.newsTimestamp
                              ? SHOW_PIPELINE_TIMES
                                ? `Published ${formatHomepageTimestamp(injury.date) || "unavailable"} · Observed ${formatHomepageTimestamp(injury.observedAt) || "unavailable"}`
                                : formatHomepageTimestamp(injury.observedAt ?? injury.date) || "Time unavailable"
                              : formatHomepageTimestamp(injury.date, reportDay)}
                            {injury.sourceAttribution
                              ? ` · ${injury.sourceAttribution}`
                              : " · Source unavailable"}
                          </span>
                        </td>
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          ) : showInjuries && injuriesPresentation.panelState ? null : <p className={styles.inlineEmptyState}>
            {activeUpdatesTab === "transactions" ? "No published transaction updates are available right now." : "No recent updates are available right now."}
          </p>}
        </div>

        {updates.length > 0 ? (
          <div className={styles.pagination}>
            <button
              onClick={() => setUpdatesPage(Math.max(currentPage - 1, 0))}
              disabled={currentPage === 0}
            >
              <span aria-hidden="true">‹</span> Previous
            </button>
            <span>
              Page {currentPage + 1} of {pageCount}
            </span>
            <button
              onClick={() => setUpdatesPage(Math.min(currentPage + 1, pageCount - 1))}
              disabled={
                currentPage >= pageCount - 1
              }
            >
              Next <span aria-hidden="true">›</span>
            </button>
          </div>
        ) : null}
        <Link href="/news" className={styles.updatesBottomAction}>
          <span>View all transactions &amp; injuries</span>
          <span aria-hidden="true">›</span>
        </Link>
      </div>
    </section>
  );
}
