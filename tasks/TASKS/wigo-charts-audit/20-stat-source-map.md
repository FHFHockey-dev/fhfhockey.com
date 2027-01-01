# WiGO metric source map — C12 source inventory

Scope: static developer documentation of the current skater comparison matrix and row charts; C12 1ba5dec12757b3c6ba379bdb6dcfb20e4e38eb5e (2027-01-01). No metric, unit, source, query, chart, or runtime changes. A code assumption is not provider-unit validation. Where scale/denominator authority is unresolved, the map states unknown rather than normalizing from observed magnitude. This does not attest deployed data or independent chart tests.

## Entry points and two actual transforms

- pages/wigoCharts.tsx -> components/WiGO/WigoDashboardSections.tsx (comparison matrix mount at 432; production summary at 295; C14–C19 charts at 326–386). The matrix uses WigoComparisonMatrix.tsx and its dynamic StatsTableRowChart.tsx. These are actual callers, not proposed widgets.
- **Comparison period path:** pages/api/v1/db/calculate-wigo-stats.ts (writePeriod ~610–760; recent writer ~860–964, coverage guards ~984+) -> wigo_career (std_, ly_, ya3_, ca_) and wigo_recent (l5_, l10_, l20_) -> utils/fetchWigoPlayerStats.ts: buildPlayerAggregatedStats (~240–374), fetchPlayerAggregateSources (~680+) -> hooks/useWigoPlayerDashboard.ts (~181–190), buildWigoAggregatedStatsResult -> statMetadata.ts normalizeWigoAggregateValue -> tableUtils.ts computeDiffColumn / formatCell -> WigoComparisonMatrix. Source keys below are suffixes; e.g. Points / STD uses std_pts. Optional ratesData supplied to buildPlayerAggregatedStats can replace four long-period rates via key_suffix; the current page does not pass it: fetchPlayerAggregateSources reads career/recent only, and useWigoPlayerDashboard calls buildWigoAggregatedStatsResult using the shared totals hook. Legacy wigo_rates is explicitly not read. STD missing counts G/A/PTS/SOG/HIT/BLK/PIM/PPP alone may use exact matching WGO totals season; no rate reconstruction from another table. Published null rate stays null. Long periods use per-season counts and per-season GP (one season for STD/LY), pooled eligible exposure rates; recent counts are sums over selected actual games. Recent rates require positive GP and corresponding TOI/PPTOI from same snapshot.
- **Expanded game chart path:** same UI's selected label -> fetchPlayerGameLogForStat / statToGameLogColumnMap in utils/fetchWigoPlayerStats.ts (~78–190, ~455–625) -> per-game WGO or NST source mapping below -> regular-season WGO ledger reconciliation (game_id for WGO; date for NST), one slot per actual game, missing/conflicting value stays null, extra rows dropped -> StatsTableRowChart. For percentage rows, only WGO S%/PP% get fraction×100; NST percentage game values pass through unscaled because their stored scale is unverified. PTS1% is separately calculated ×100. Time values in seconds become minutes on numeric chart axis; tooltip/ticks multiply by60 then MM:SS. Other labels are raw plotted values; true count period references divide by matching positive GP; time, percentages, per60 reference stays direct. Game mean is arithmetic mean of available game values, not pooled season rate. No inference that NST and WGO game counts, season means, or rate denominators are equivalent.
- **DIFF** tableUtils.ts: compare selected left/right period, relative percent = 100*(L−R)/abs(R), baseline zero or absent => unavailable. C below divides each side by its own positive GP before difference. D compares normalized values directly. GP has no DIFF even though metadata diffMode says direct. Signed formatting in tableUtils.ts (compact row 0 decimals, otherwise 1 with width guard) is separate from metric value format; percentages compare percent values relatively, not percentage-point difference.

## Matrix + expanded row chart: all 36 metadata entries, in exact WIGO_STAT_ORDER

A = persisted aggregate key suffix, not raw provider field. W = wgo_skater_stats; NC = nst_gamelog_as_counts; NR = nst_gamelog_as_rates; NO = nst_gamelog_as_counts_oi. F = statMetadata.ts format kind: I integer, D1 decimal1, D2 decimal2, P1 percent1, T MM:SS using seconds. C/D/— are DIFF behavior as above. Count numeric chart values are per actual game; period counts displayed as stored (per season or recent selected sum). Per60 means per 60 minutes, PP per60 specifically per 60 minutes of PP time; textual label/code contract only for direct NST rate columns, not independently verified provider denominator. Unknown means no numeric transform authority for raw source. Chart axis/tooltip uses F except reference count/GP uses D2 per StatsTableRowChart.formatDisplayValue.

| Label | Family | A suffix; aggregate stored → display | F; DIFF | Game source field / formula | Chart numerical unit |
|---|---|---|---|---|---|
| GP | games | gp; games → games | I; — | W.games_played | games per game row |
| ATOI | average time | atoi; min/game ×60 → MM:SS | T; D | W.toi_per_game seconds | minutes |
| Points | event count | pts; points → points | I; C | W.points | points/game |
| Goals | event count | g; goals → goals | I; C | W.goals | goals/game |
| Assists | event count | a; assists → assists | I; C | W.assists | assists/game |
| SOG | event count | sog; shots → shots | I; C | W.shots | shots/game |
| S% | fraction/share | s_pct; G/SOG fraction ×100 → % | P1; D | W.shooting_percentage ×100 (reader WGO fraction contract) | 0–100 percent scale |
| PPP | PP count | ppp; PP points → points | I; C | W.pp_points | PP points/game |
| PPG | PP count | ppg; PP goals → goals | I; C | W.pp_goals | PP goals/game |
| PPA | PP count | ppa; PP assists → assists | I; C | W.pp_assists | PP assists/game |
| PPTOI | average PP time | pptoi; sec/game → MM:SS | T; D | W.pp_toi_per_game seconds | minutes |
| PP% | PP share | pp_pct; fraction ×100 → % | P1; D | W.pp_toi_pct_per_game ×100 (reader WGO fraction contract) | 0–100 percent scale; PP clock authority remains unqualified |
| HIT | event count | hit; hits → hits | I; C | W.hits | hits/game |
| BLK | event count | blk; blocks → blocks | I; C | W.blocked_shots | blocks/game |
| PIM | penalty duration total | pim; penalty minutes → minutes | I; C | W.penalty_minutes | penalty minutes/game (not MM:SS) |
| ixG | expected count | ixg; expected goals → expected goals | D1; C | NC.ixg, passed unchanged | expected goals/game, code contract |
| iCF | event count | icf; attempts → attempts | I; C | NC.icf, passed unchanged | attempts/game, code contract |
| G/60 | rate | g_per_60; G/60 → G/60 | D2; D | NR.goals_per_60, unchanged | goals/60, reader intent |
| A/60 | rate | a_per_60; A/60 → A/60 | D2; D | NR.total_assists_per_60, unchanged | assists/60, reader intent |
| PTS/60 | rate | pts_per_60; points/60 → points/60 | D2; D | NR.total_points_per_60, unchanged | points/60, reader intent |
| SOG/60 | rate | sog_per_60; shots/60 → shots/60 | D2; D | NR.shots_per_60, unchanged | shots/60, reader intent |
| ixG/60 | expected rate | ixg_per_60; expected goals/60 → same | D2; D | NR.ixg_per_60, unchanged | expected goals/60, reader intent |
| iCF/60 | rate | icf_per_60; attempts/60 → same | D2; D | NR.icf_per_60, unchanged | attempts/60, reader intent |
| PPP/60 | PP rate | ppp_per_60; PP points/60 PP min → same | D2; D | W.pp_points ×3600 / W.pp_toi_per_game sec | PP points/60 PP min |
| PPG/60 | PP rate | ppg_per_60; PP goals/60 PP min → same | D2; D | W.pp_goals ×3600 / W.pp_toi_per_game sec | PP goals/60 PP min |
| PPA/60 | PP rate | ppa_per_60; PP assists/60 PP min → same | D2; D | W.pp_assists ×3600 / W.pp_toi_per_game sec | PP assists/60 PP min |
| iHDCF/60 | rate | ihdcf_per_60; chances/60 → same | D2; D | NR.hdcf_per_60, unchanged | individual high-danger chances/60, reader intent |
| iSCF/60 | rate | iscf_per_60; chances/60 → same | D2; D | NR.iscfs_per_60, unchanged | individual scoring chances/60, reader intent |
| HIT/60 | rate | hit_per_60; hits/60 → same | D2; D | NR.hits_per_60, unchanged | hits/60, reader intent |
| BLK/60 | rate | blk_per_60; blocks/60 → same | D2; D | NR.shots_blocked_per_60, unchanged | blocks/60, reader intent |
| PIM/60 | rate | pim_per_60; penalty minutes/60 → same | D2; D | NR.pim_per_60, unchanged | penalty minutes/60, reader intent |
| IPP | fraction/share | ipp; WGO points / NST on-ice GF ×100 → % | P1; D | NC.ipp, unchanged | **unknown raw scale**; chart formatter adds percent sign |
| oiSH% | fraction/share | oi_sh_pct; NST on-ice GF/SF ×100 → % | P1; D | NO.on_ice_sh_pct, unchanged | **unknown raw scale**; chart formatter adds percent sign |
| OZS% | fraction/share | ozs_pct; NST OZS/(OZS+DZS) ×100 → % | P1; D | NO.off_zone_start_pct, unchanged | **unknown raw scale**; chart formatter adds percent sign |
| PTS1% | fraction/share | pts1_pct; (G+A1)/PTS fraction ×100 → % | P1; D | W.(goals + total_primary_assists) ×100 / points | 0–100 percent scale |
| PTS1/60 | rate | pts1_per_60; (G+A1)/60 → same | D2; D | NR.goals_per_60 + NR.first_assists_per_60 | primary points/60, reader intent |

Period writer details: long WGO count/rate seasons and NST individual/on-ice seasons are filtered for their own available inputs; average TOI uses WGO minutes (or NST minutes for season without WGO) over corresponding GP; recent writer starts with seconds then stores average minutes for ATOI. PPTOI remains seconds. Long PP% is GP-weighted provider share, recent PP% pools player/team PP seconds; these are distinct semantics. IPP requires equal WGO and NST on-ice game coverage for long periods; recent per-field coverage guards may null metrics. No PP exposure, zero points for PTS1%, missing denominator or incomplete support are not equivalent to actual numeric zero. Source-key map documents code, not proof every displayed value is valid.

## Other mounted stat components — separate contracts, not a second copy of the matrix

| Caller | Display families and units already visible in source | Remaining authority / mapping |
|---|---|---|
| PerGameStatsTable (C04/C05) | useWigoPlayerTotals -> exact season WGO totals: GP, G/A/PTS/SOG/PPP/HIT/BLK/PIM count or penalty minutes / GP (D2), per84 = perGP×84 (integer); S% = goals/shots×100 (P1), no pace; actual GP integer. | Separate general numeric formatter, not matrix metadata-driven for counts. No claim same period semantics; CW13155 separate. |
| ConsistencyChart (C14) | WGO game log points distribution per game plus Cardio (zero points/shots/hits/blocks); count and percentage-of-game bucket display. | Separate chart aggregate; no matrix DIFF. Whole distribution/denominator documentation and qualification independent. |
| CategoryCoverageChart (C15, SEASON) | Percentile radar shows all-skater season 0–100 comparison categories. | Separate cohort/calculation, not raw per-game unit; full field-level category/source inventory not completed here. |
| ToiLineChart (C16) | WGO game logs / shared totals; TOI and PP TOI in seconds (MM:SS); PP share in percent (WGO reader fraction conversion); season reference from totals. | PP share clock authority not proven; separate denominator and mode tests. |
| PpgLineChart (C17) | WGO game actual points bars, fixed 5/10 actual-game rolling arithmetic means and canonical season points/GP line; count or points/game. | Separate chart data/options and reference policy; no DIFF. |
| GameScoreSection (C18) | Per-game FHFH all-situation weighted Game Score and 5/10 rolling means; score unit (not points, no percent); negative values possible. | Distinct RPC/model and deployed SQL/version proof still open; not part of this docs change. |
| RateStatPercentiles (C19) | 16 rank/percentile bars of TOI/GP, G/A/Pts/SOG/iSCF/iHDCF/ixG/iCF/SCF/HDCF per60, CF/SF/GF/SCF/HDCF%; plotted percentile 0–100, emitted rank/cohort, source raw metric unit distinct. NST requested/applied season/strength with WGO GP gates. | Raw NST percentage scale and exact per-metric source qualification still independent; rank uses raw stored values, not matrix source map. No matrix DIFF. |
| PlayerRatingsDisplay and TeamPerformanceDrivers (C07–C11) | Separate ratings and team-driver cards, not matrix stats or chart series. | Full field-level inventory, unit/source and transform authority not completed in this document; no model assumptions. |
| OpponentGamelog (C06) and player identity/header | Schedule, scores/status and player context rather than the matrix metric pipeline. | Separate source/temporal/format criteria; no expansion in this change. |

## Completion boundary
CW13109: 36 documentary metadata rows explicit, but runtime metadata fields untouched and some raw unit authorities missing — HOLD whole criterion. CW13132: 36 comparison and expanded-chart entries inventoried; distinct mounted chart/card families identified, not every nonmatrix field proven — HOLD whole-page inventory until separate source/field authority is available. CW13123: actual dual paths traced above; there is not one shared end-to-end transform for all metrics, and no authorization to consolidate or alter source normalization — HOLD single-path claim. This document is a kind-A documentation improvement, not a product or completion claim. Do not fill gaps by magnitude guessing, live queries, provider calls, protected/model inputs, or code changes under this approval.
