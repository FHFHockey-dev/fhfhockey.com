import { format } from "date-fns";

// NHL's stats API accepts only its canonical date filter (probes get7 and get13, 2026-12-17, forge-rso/f46-goalie-400):
// the upper bound as "D 23:59:59", the lower bound as a bare date "D", then gameTypeId=2, with the
// games-played fact filter. The /variance/goalies requests used a timed lower bound and no fact filter, and NHL
// refused every one of them (502 from the proxy, 2026-12-19). Parameter order follows get13 (isAggregate=true).
const GOALIE_SUMMARY_URL = "https://api.nhle.com/stats/rest/en/goalie/summary";

type DateInput = Date | string | number;

const WEEKLY_SORT =
  '[{"property":"wins","direction":"DESC"},{"property":"savePct","direction":"DESC"},{"property":"playerId","direction":"ASC"}]';
const GAME_SORT = '[{"property":"gameDate","direction":"DESC"},{"property":"playerId","direction":"ASC"}]';

export const goalieDateRangeCayenne = (startDate: DateInput, endDate: DateInput): string =>
  `gameDate<="${format(new Date(endDate), "yyyy-MM-dd")} 23:59:59" and gameDate>="${format(
    new Date(startDate),
    "yyyy-MM-dd"
  )}" and gameTypeId=2`;

const buildGoalieSummaryUrl = (
  isAggregate: boolean,
  sort: string,
  startDate: DateInput,
  endDate: DateInput,
  start: number,
  limit: number
): string => {
  const params: Array<[string, string]> = [
    ["isAggregate", String(isAggregate)],
    ["isGame", "true"],
    ["sort", sort],
    ["start", String(start)],
    ["limit", String(limit)],
    ["factCayenneExp", "gamesPlayed>=1"],
    ["cayenneExp", goalieDateRangeCayenne(startDate, endDate)]
  ];
  return `${GOALIE_SUMMARY_URL}?${params
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&")}`;
};

export const buildGoalieWeeklySummaryUrl = (
  weekRange: { start: DateInput; end: DateInput },
  start: number,
  limit: number
): string => buildGoalieSummaryUrl(true, WEEKLY_SORT, weekRange.start, weekRange.end, start, limit);

export const buildGoalieGameSummaryUrl = (
  startDate: DateInput,
  endDate: DateInput,
  start: number,
  limit: number
): string => buildGoalieSummaryUrl(false, GAME_SORT, startDate, endDate, start, limit);
