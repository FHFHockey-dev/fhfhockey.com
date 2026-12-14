# Offline Front Office valuation

From `web/` run the synthetic [examples and regressions](./valuation.test.ts).

```sh
npm test -- --run lib/frontOffice/valuation/valuation.test.ts --reporter=verbose
./node_modules/.bin/eslint lib/frontOffice/valuation/*.ts
```

Call [evaluateTradeValuation](./index.ts) with `normalizeManualLeague(input)` or `adaptYahooPlanningRead(read, review).league` and the same trade request. Player IDs must identify the same players across both rosters, the wire, the supplied rates and any matched market observations.

## Reading the result

- **Mine and theirs** each compare holding with the same one-for-one exchange effective before the first day. Each side has its own before and after assignments, benched IDs, conditional totals, scheduled and usable changes, and meters. A meter is the raw after-minus-before change in league points or a single category, with its preferred direction. There is no composite category score.
- **Daily lineups** use the [RSO matcher](../../rosterScheduleOptimizer/matching.ts). Under points rules the [Front Office scorer](../production.ts) applies the league weights. Negative points starts can sit out. Under counting categories the solver fills the most legal starts and optimizes one explicitly supplied priority per side within those lineups. All other categories are measured on those same starters. The priorities are scenario assumptions, including the peer's. Rates are conditional per start over the stated future dates. They do not attest to actual participation, goalie starts or a validated forecast.
- **Replacement** removes the outgoing player, then puts each eligible, immediately available player into the same roster vacancy and solves again. The benchmark for each compatible slot and metric is the best resulting team total in that metric's preferred direction. The replacement can move other starters. Marginals compare with the vacant roster. Above replacement is the player's marginal minus the best alternative's marginal, positive when better. The report names that alternative and gives its starts and full totals. Different categories may select different players. Never add those alternatives together. A draft pool or a pending claim cannot establish this benchmark.
- **Market** retains separately dated, exact-pair public observations from the [trusted evidence selector](../../tradeValue/observationEvidence.ts), including sample, attribution, sightings and proven event count. Supply the matching game key, season ID as a string and verified identities. A sighting establishes neither price nor acceptance likelihood. Ownership is ignored. **Grade** stays unavailable. A future grade needs a validated rule version, supporting evidence as of a stated date and a label.
- **Missing evidence** returns `status: "unavailable"` with reasons. Both rosters, supported daily rules, future schedule coverage and source dates must be verified. Weekly or locked lineups and ratio categories are unsupported. Missing player rates invalidate affected lineups. A complete, dated league roster set and wire are required for replacement. Missing rates or calendar coverage for an eligible alternative withhold the affected position. No eligible free agent means no benchmark. A supported zero is different. Independently qualified market evidence can survive stale roster data.

## Worked two-day example

The fixture uses Dec 14–15, 2026, one LW slot, one D slot and one bench spot. Goals earn 3 points and blocks earn 1. Each Flex can play LW or D and contributes 1 goal and 1 block per start. Wing scores 1 goal on day one. Defender blocks 4 shots each day. Anchor blocks 6 on day two.

| Manager and choice | Day one | Day two | Scheduled / usable | G | BLK | Points |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Mine, hold | Wing + Flex | Flex + Anchor | 4 / 4 | 3 | 8 | 17 |
| Mine, trade | Flex + Defender | Flex + Anchor | 5 / 4 | 2 | 12 | 18 |
| Theirs, hold | Peer Flex + Defender | Peer Flex + Defender | 4 / 4 | 2 | 10 | 16 |
| Theirs, trade | Wing + Peer Flex | Peer Flex | 3 / 3 | 3 | 2 | 11 |

My gain is 4 blocks less 1 goal, or **+1 point**. Anchor takes the second D start, so the extra scheduled game yields **zero extra starts**. The other manager gains a goal and loses 8 blocks, or **−5 points**.

With blocks prioritized on my side, a free D who also blocks 4 per start adds the same 4 usable blocks. Defender is **0 blocks above replacement**, while Wing is **1 goal above** a scoreless free LW. Change the wire to a scoreless D and a one-goal LW and the gaps become **+4 blocks and 0 goals**. The trade's lineup deltas stay fixed. On the other roster Defender can start twice, so his second-wire gap is **+8 blocks**.

## Yahoo read and evidence limits

The [fixture](./yahooPlanningRead.fixture.ts) is the serialized result of [loadYahooPlanningSnapshot](../../integrations/yahoo/rosterPlanning.ts) after four offline reads with synthetic provider and database responses. The [adapter](./yahooPlanningRead.ts) accepts that result directly. At 12:00 UTC the schedule was from 11:28, settings from 11:30, availability from 11:50 and the roster from 11:59. Automatic refresh can reuse these inputs. Only an explicit provider refresh bypasses the optional caches. A new snapshot time never refreshes old evidence.

The [parity case](./valuation.test.ts) supplies separate, synthetic confirmations bound to this snapshot, owner team, league and season. The read alone has three limits.

- The waiver-settings receipt cannot verify the scoring configuration, category directions, daily slots or time zone. Confirm them against the exact settings read. Supply dated production rates independently.
- The scoreboard provides matched opponent IDs with flattened active status. Confirm the opponent ID, roster date, completeness, statuses and dual eligibility. The matchup cannot establish league size or cover other teams.
- An ended scan can include unmatched rows. The response has diagnostic counts but no complete pre-match key list. Check an independently supplied list against the exact scan, including claims. Unseen players stay unknown. A partial or stale wire withholds both replacement comparisons while the +1 and −5 point impacts can stand. Stale participant evidence withholds the trade itself.

Keep manual entries separate across refreshes. This adapter does not save edits or access a provider. A future [route integration](../../../pages/api/v1/roster-schedule-optimizer/provider.ts) must retain the existing principal and connected-account boundaries.
