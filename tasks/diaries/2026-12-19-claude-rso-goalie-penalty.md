# 2026-12-19 · Claude · RSO goalie-minimum penalty for points leagues

## Scope
Engine, inference and schema rule from TJ: in a points league, missing the goalie minimum wipes out every goalie point, both positive and negative. The UI dropdowns belong to the parent session (superstyle lane), so this lane only reported the exact change to make there.

## Where
Branch: octoberBranch, uncommitted. Files changed:
- `web/lib/rosterScheduleOptimizer/planningTypes.ts`: the penalty union gains `"lose_goalie_points"`.
- `web/lib/in-season/workspaceSchema.ts`: zod enum.
- `web/lib/rosterScheduleOptimizer/leagueConfirmations.ts`: stored-answer allow-list, plus the label "lose all goalie points".
- `web/lib/integrations/yahoo/rosterPlanning.ts`: only `yahooInferredGoalieMinimum`. A points league with a positive minimum now infers `lose_goalie_points`, with a plain-words note.
- `web/lib/rosterScheduleOptimizer/planning.ts`:
  - New `goaliePoints` helper.
  - `evaluatePreparedPlan` tracks goalie-only stats: realized GOALIE_STATS keys plus lined-up goalies' forecasts. When `risk` is set and the penalty is `lose_goalie_points` in points mode, it subtracts their points from `projectedValue` and adds a limitation. `projectedStats` is unchanged.
  - The points `score` in `refineOutcomeLineup` subtracts goalie points when the lineup misses the minimum (see below).
- Tests:
  - `planning.test.ts`: new describe block with 9 cases.
  - `leagueConfirmations.test.ts`: round trip and label.
  - `dailyAcceptance.yahoo.test.ts`: points-league expectations now `lose_goalie_points` with the new note.

## Engine behaviour (after the advisor review)
- Goalie points are forfeited only on a known shortfall: the minimum is at risk, projected starts are known and not partial, and the window is verified.
  - Unknown progress (credited null, an unverified or short range, unknown counts, or start chances above 1) keeps the goalie points.
  - In that case it adds the limitation "Goalie minimum progress is unknown, so projected points still count goalie points that a missed minimum would wipe out."
- A known miss subtracts the goalie points from `projectedValue` and adds "This plan misses the goalie minimum, so projected points leave out every goalie point, plus and minus: the league wipes them out." `projectedStats` is untouched.
- Lineup choice: with `lose_goalie_points` and known start chances, `refineOutcomeLineup` now runs even without "cover" (new `pointsForfeitTarget`).
  - It compares lineups on points after the forfeit. Coverage outranks points only under "cover", as before.
  - The forfeit test mirrors the evaluation: lined-up planned starts, or projected starts, meet the minimum.
- Realized goalie stats are the `GOALIE_STATS` keys plus any `*_GOALIE` key (the Yahoo convention). A goalie's goal or assist stays with the skaters because it can't be split out.

## Checks
- First `vitest related` run: 4 files failed (5 tests).
  - Two failures were mine, in leagueConfirmations.test (it called the label helper wrongly) and dailyAcceptance.yahoo.test (an old expectation). Both are fixed.
  - The time-zone failures in inputReadiness and RosterScheduleOptimizer.test.tsx came from another session's uncommitted `inputReadiness.ts` change. I confirmed this from its diff ("Yahoo leagues plan in the browser's time zone", TJ 2026-12-19), not by reverting.
- Final `vitest related --run` on the 5 sources: 2760 passed and 1 failed. The failure is the 1000-player population test hitting its 5 s timeout under parallel load; run alone, it passes in 2.7 s.
- `planning.test.ts` alone: 218 tests pass, including 9 new goalie-forfeit cases.
- `npm run typecheck`: exit 0.

## Gotchas
- `streamingChain.ts:108` now targets the goalie minimum in points leagues, because the inferred penalty is no longer "none". This is intended.
- `player-forecasts/planComparison.ts:117` re-scores plans from `projectedStats` × weights for the ±20% sensitivity scenarios, so it doesn't apply the forfeit. It is out of scope and was reported as a follow-up.
- Fixture keys must be in the reviewed list (`goalsAgainst`, not `goalsagainst`).

## Next / approvals
- The parent session adds `<option value="lose_goalie_points">Lose all goalie points</option>` to the three penalty selects in `RosterScheduleOptimizer.tsx`, at about lines 1550, 1551 and 2024.
- Commit only if TJ approves, via the parent.
