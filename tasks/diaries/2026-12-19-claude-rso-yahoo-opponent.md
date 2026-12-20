# 2026-12-19 · Claude · RSO Yahoo matchup opponent

## Scope
Find whether Yahoo exposes the current-week matchup opponent; if so fill the RSO "Opponent" tile (data layer only; the parent session owns the RSO component files).

## Findings (read-only, no live Yahoo reads)
- Already read on every Yahoo snapshot: `league/{key}/scoreboard` (current week) via `fetchYahooPlanningResource({type:"scoreboard"})` in `web/lib/integrations/yahoo/providerClient.ts`; cached in `leagueFactsCache`.
- `web/lib/integrations/yahoo/rosterPlanning.ts` (~L754-774) already finds our matchup, checks week_start/week_end against the horizon, and builds `snapshot.opponent = { roster, realized (team_stats), remaining: null }`; `capabilities.matchup = opponent !== null`.
- Not kept: opponent team name, `team_points.total`, `team_projected_points.total` (both are standard Yahoo matchup team fields, present in the same payload; no fixture of a real payload in repo, so parse defensively, null when absent).
- The tile is hard-coded `value="—"` in RosterScheduleOptimizer.tsx (~L1671): the gap is mostly UI.
- OAuth scope: scoreboard already succeeds under the existing read scope; no change.
- Extra Yahoo reads needed: 0.

## Plan (pending TJ go-ahead via parent)
Add optional `teamName`, `points`, `projectedPoints` to the opponent type (planningTypes.ts L213), set them in rosterPlanning.ts, extend the scoreboard fixture in dailyAcceptance.yahoo.test.ts.

## State
Report sent to parent; no code changed yet.

## Scope addition (parent, 12-19): automate goalie starts
- Already automated: `required` = Yahoo league settings `min_games_played` (liveDraft.ts ~L522, already read); `credited` = `yahooCreditedGoalieAppearances` in rosterPlanning.ts (~L109): goalies in active G slots on each elapsed day (from the past-day roster reads we already make) x `wgo_goalie_stats.games_played`. It returns null (UI then asks "Goalie credited") if any elapsed game has no goalie rows.
- Root cause today (read-only SQL, 12-19): `wgo_goalie_stats` has no rows after 2026-12-16; `forge_goalie_game` has 12-17 (8 games) and 12-18 (7 games). So credited went null.
- Yahoo: no documented per-team "goalie GP this week" field confirmed; scoreboard team_stats carries only the league's scoring stats. Not relying on it.
- Plan: fall back to `forge_goalie_game` (toi_seconds > 0 = appearance) per game when wgo rows are missing. 0 extra Yahoo reads. Stale wgo goalie ETL is a separate follow-up.

## 12-19 implementation (TJ "Go: all three" via parent; uncommitted)
- Done: opponent `teamName`/`points`/`projectedPoints` (planningTypes.ts opponent type, workspaceSchema.ts zod `opponent`, rosterPlanning.ts scoreboard parse); fixture in dailyAcceptance.yahoo.test.ts.
- Done: Yahoo `acquisitionCost` always 1 (rosterPlanning.ts rules); tests updated in rosterPlanning.test.ts (2) and dailyAcceptance.yahoo.test.ts (counter-withheld cases).
- Checks: vitest dailyAcceptance.yahoo + rosterPlanning + lib/in-season: 609 passed. `vitest related` full set: one 1000-player planning test failed under load, passes alone. `npm run typecheck` exit 0.
- Gotcha: wgo_goalie_stats and forge_goalie_game hold only goalies who appeared (games_played always 1; forge toi_seconds null), so a sat G-slot goalie forces credited=null. Proposed "his team's row landed => 0" rule; waiting on parent/TJ (reverses pinned test).
- Adds left: waiting on the exact limitation text TJ sees, and whether "no weekly limit" should read as unlimited.
- Other lanes share rosterPlanning.ts, planningTypes.ts, workspaceSchema.ts, dailyAcceptance.yahoo.test.ts; any commit needs hunk-level staging.

## 12-19 round 2 (TJ approved: sat goalie = 0; no limit = "No limit"; uncommitted)
- Goalies: `yahooCreditedGoalieAppearances` reads wgo_goalie_stats (with team_abbreviation), falls back to forge_goalie_game (team_id -> abbreviation) for games wgo hasn't landed. Absent own row + his dated team's row for that final game = 0; no team row = null. Pinned test rewritten; forge fallback tests added (table-aware mock).
- Adds: no positive max_weekly_adds (with a settings block present) = unlimited: evidence.limit.unlimited, remaining YAHOO_NO_LIMIT_ADDS (1000, non-binding), provider period flagged `unlimited: true` (type + zod). Streaming chain budget capped at 2 x days (non-binding, avoids a 1000-wide split loop). Acquisition limitation sentences rewritten in plain words, one per failed check.
- Files touched by me: rosterPlanning.ts (+test), planningTypes.ts, workspaceSchema.ts, streamingChain.ts, dailyAcceptance.yahoo.test.ts. Shared with other lanes; commit needs hunk staging.
- Checks: focused suites 660 passed; vitest related 2771 passed, 3 failed (CandidateCard x2 pass alone, parent editing concurrently; 1000-player planning timing flake passes alone). `npm run typecheck` exit 0.
