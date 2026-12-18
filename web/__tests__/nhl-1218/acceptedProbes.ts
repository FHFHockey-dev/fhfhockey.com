// URLs NHL's stats API accepted on 2026-12-17, copied from the forge-rso probe receipts
// (~/fhfh-release-evidence-20261204/forge-rso/f46-goalie-400/getNN-*.json). Each answered HTTP 200.
export const ACCEPTED = {
  // get11: 2026-12-17T20:19:49.509Z, HTTP 200, 35 rows
  get11GoalieTeamLog: "https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=false&isGame=true&sort=%5B%7B%22property%22%3A%22gameDate%22%2C%22direction%22%3A%22ASC%22%7D%2C%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%5D&start=0&limit=100&factCayenneExp=gamesPlayed%3E%3D1&cayenneExp=franchiseId%3D1%20and%20gameTypeId%3D2%20and%20seasonId%3C%3D20262027%20and%20seasonId%3E%3D20262027",
  // get12: 2026-12-17T20:35:01.849Z, HTTP 200, 9 rows
  get12WgoGoaliesDate: "https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22wins%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22savePct%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=0&limit=100&factCayenneExp=gamesPlayed%3E=0&cayenneExp=gameDate%3C%3D%222026-12-16%2023%3A59%3A59%22%20and%20gameDate%3E%3D%222026-12-16%22%20and%20gameTypeId%3D2",
  // get13: 2026-12-17T20:35:25.619Z, HTTP 200, 8 rows
  get13WgoTeamDate: "https://api.nhle.com/stats/rest/en/team/summary?isAggregate=true&isGame=true&sort=[{\"property\":\"points\",\"direction\":\"DESC\"},{\"property\":\"wins\",\"direction\":\"DESC\"},{\"property\":\"franchiseId\",\"direction\":\"ASC\"}]&start=0&limit=50&factCayenneExp=gamesPlayed>=1&cayenneExp=gameDate%3C%3D%222026-12-16%2023%3A59%3A59%22%20and%20gameDate%3E%3D%222026-12-16%22%20and%20gameTypeId%3D2",
  // get14: 2026-12-17T20:35:50.171Z, HTTP 200, 100 rows
  get14WgoSkaterTotals: "https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22points%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22goals%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22assists%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=0&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameTypeId%3D2%20and%20seasonId%3C%3D20262027%20and%20seasonId%3E%3D20262027",
  // get27: 2026-12-18T00:18:23.606Z, HTTP 200, 81 rows
  get27WgoGoalieTotalsSummary: "https://api.nhle.com/stats/rest/en/goalie/summary?cayenneExp=gameTypeId%3D2+and+seasonId%3C%3D20262027+and+seasonId%3E%3D20262027&isAggregate=true&isGame=false&limit=100&sort=%5B%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%5D&start=0&factCayenneExp=gamesPlayed%3E%3D1",
  // get29: 2026-12-18T14:01:10.518Z, HTTP 200, 81 rows (TJ #187)
  get29WgoGoalieTotalsBios: "https://api.nhle.com/stats/rest/en/goalie/bios?cayenneExp=gameTypeId%3D2+and+seasonId%3C%3D20262027+and+seasonId%3E%3D20262027&isAggregate=false&isGame=false&limit=100&sort=%5B%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%5D&start=0",
} as const;
