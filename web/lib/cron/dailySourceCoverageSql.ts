// Report-only morning coverage: past calendar dates minus PPD/SUSP/CNCL; not proof of game finality. Derived from approved T60 count-only source. No values beyond dates, aggregate counts and transient team-calendar digest leave SQL.
export const DAILY_COVERAGE_SQL = `/* daily_source_coverage_v1 */
WITH bounds AS (SELECT $2::date AS lo,$3::date-1 AS hi),
schedule AS MATERIALIZED (SELECT id,date,"homeTeamId" AS home,"awayTeamId" AS away,game_schedule_state
 FROM public.games CROSS JOIN bounds WHERE "seasonId"=$1::integer AND type=2
 AND (date BETWEEN lo AND hi OR game_schedule_state IN ('PPD','SUSP','CNCL'))),
g AS MATERIALIZED (SELECT id,date,home,away FROM schedule CROSS JOIN bounds WHERE date BETWEEN lo AND hi
 AND coalesce(game_schedule_state,'') NOT IN ('PPD','SUSP','CNCL')),
sides AS MATERIALIZED (SELECT id,date,home AS team_id FROM g UNION ALL SELECT id,date,away FROM g),
teams AS MATERIALIZED (SELECT s.*,btrim(t.abbreviation::text) AS abbreviation FROM sides s LEFT JOIN public.teams t ON t.id=s.team_id),
-- Morning expected coverage uses witnessed past calendar dates, not stored finality.
calendar AS (SELECT g.date,count(*) AS games FROM g GROUP BY g.date),
identity AS (SELECT date,count(*) AS sides,count(DISTINCT team_id) AS teams,count(DISTINCT abbreviation) AS abbreviations,
 count(*) FILTER(WHERE abbreviation IS NULL OR abbreviation !~ '^[A-Z]{2,3}$' OR team_id IS NULL) AS unmapped FROM teams GROUP BY date),
catalog(tbl,basis) AS (VALUES
 ('pp_timeframes','game'),('goalie_start_projections','day'),('sko_skater_stats','day'),
 ('wgo_skater_stats','game'),('wgo_goalie_stats','game'),('wgo_team_stats','game-team'),
 ('nst_team_gamelogs_as_counts','date-team'),('nst_team_gamelogs_as_rates','date-team'),
 ('nst_team_gamelogs_es_counts','date-team'),('nst_team_gamelogs_es_rates','date-team'),
 ('nst_team_gamelogs_pp_counts','special-team'),('nst_team_gamelogs_pp_rates','special-team'),
 ('nst_team_gamelogs_pk_counts','special-team'),('nst_team_gamelogs_pk_rates','special-team'),
 ('lineCombinations','game-team'),('powerPlayCombinations','pp-game'),('expected_goals','game')),
pp_source AS MATERIALIZED (SELECT p.game_date AS date,p.game_id,p.pp_timeframes
 FROM public.pp_timeframes p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.game_type=2 AND p.game_date BETWEEN lo AND hi),
pp_game_evidence AS (SELECT date,game_id,count(*)=1 AND bool_and(jsonb_typeof(pp_timeframes)='array' AND pp_timeframes='[]'::jsonb) AS explicit_empty,
 count(*)=1 AND bool_and(jsonb_typeof(pp_timeframes)='array' AND pp_timeframes<>'[]'::jsonb) AS has_pp
 FROM pp_source GROUP BY date,game_id),
pp_evidence AS (SELECT g.date,count(*) FILTER(WHERE p.explicit_empty) AS explicit_empty_pp_games,
 count(*) FILTER(WHERE p.has_pp) AS games_with_pp_timeframes
 FROM g LEFT JOIN pp_game_evidence p ON p.game_id=g.id AND p.date=g.date GROUP BY g.date),
-- Date-only compatibility projections deliberately use no player or forecast fields.
r(tbl,date,unit_key,duplicate_key,invalid) AS MATERIALIZED (
 SELECT 'pp_timeframes',p.date,p.game_id::text,p.game_id::text,
 NOT EXISTS(SELECT 1 FROM g WHERE id=p.game_id AND date=p.date) OR jsonb_typeof(p.pp_timeframes) IS DISTINCT FROM 'array' FROM pp_source p
 UNION ALL SELECT DISTINCT 'goalie_start_projections',p.game_date,NULL,NULL,false FROM public.goalie_start_projections p CROSS JOIN bounds WHERE p.game_date BETWEEN lo AND hi AND p.game_date NOT BETWEEN date '2026-10-04' AND date '2026-10-06'
 UNION ALL SELECT 'sko_skater_stats',p.date,NULL,p.player_id::text,p.player_id IS NULL OR p.player_id<=0 FROM public.sko_skater_stats p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'wgo_skater_stats',p.date,p.game_id::text,p.player_id::text||':'||p.game_id::text,
 p.game_id IS NULL OR p.player_id IS NULL OR p.player_id<=0 OR NOT EXISTS(SELECT 1 FROM g WHERE id=p.game_id AND date=p.date)
 FROM public.wgo_skater_stats p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'wgo_goalie_stats',p.date,p.game_id::text,p.goalie_id::text||':'||p.game_id::text,
 p.game_id IS NULL OR p.goalie_id IS NULL OR p.goalie_id<=0 OR NOT EXISTS(SELECT 1 FROM g WHERE id=p.game_id AND date=p.date)
 FROM public.wgo_goalie_stats p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi AND p.date NOT BETWEEN date '2026-10-04' AND date '2026-10-06'
 UNION ALL SELECT 'wgo_team_stats',p.date,p.game_id::text||':'||p.team_id::text,p.game_id::text||':'||p.team_id::text,
 p.game_id IS NULL OR p.team_id IS NULL OR NOT EXISTS(SELECT 1 FROM sides s WHERE s.id=p.game_id AND s.date=p.date AND s.team_id=p.team_id)
 FROM public.wgo_team_stats p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'nst_team_gamelogs_as_counts',p.date,btrim(p.team_abbreviation::text),btrim(p.team_abbreviation::text),
 p.gp IS DISTINCT FROM 1 OR NOT EXISTS(SELECT 1 FROM teams t WHERE t.date=p.date AND t.abbreviation=btrim(p.team_abbreviation::text))
 FROM public.nst_team_gamelogs_as_counts p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'nst_team_gamelogs_as_rates',p.date,btrim(p.team_abbreviation::text),btrim(p.team_abbreviation::text),
 p.gp IS DISTINCT FROM 1 OR NOT EXISTS(SELECT 1 FROM teams t WHERE t.date=p.date AND t.abbreviation=btrim(p.team_abbreviation::text))
 FROM public.nst_team_gamelogs_as_rates p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'nst_team_gamelogs_es_counts',p.date,btrim(p.team_abbreviation::text),btrim(p.team_abbreviation::text),
 p.gp IS DISTINCT FROM 1 OR NOT EXISTS(SELECT 1 FROM teams t WHERE t.date=p.date AND t.abbreviation=btrim(p.team_abbreviation::text))
 FROM public.nst_team_gamelogs_es_counts p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'nst_team_gamelogs_es_rates',p.date,btrim(p.team_abbreviation::text),btrim(p.team_abbreviation::text),
 p.gp IS DISTINCT FROM 1 OR NOT EXISTS(SELECT 1 FROM teams t WHERE t.date=p.date AND t.abbreviation=btrim(p.team_abbreviation::text))
 FROM public.nst_team_gamelogs_es_rates p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'nst_team_gamelogs_pp_counts',p.date,btrim(p.team_abbreviation::text),btrim(p.team_abbreviation::text),
 p.gp IS DISTINCT FROM 1 OR NOT EXISTS(SELECT 1 FROM teams t WHERE t.date=p.date AND t.abbreviation=btrim(p.team_abbreviation::text))
 FROM public.nst_team_gamelogs_pp_counts p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'nst_team_gamelogs_pp_rates',p.date,btrim(p.team_abbreviation::text),btrim(p.team_abbreviation::text),
 p.gp IS DISTINCT FROM 1 OR NOT EXISTS(SELECT 1 FROM teams t WHERE t.date=p.date AND t.abbreviation=btrim(p.team_abbreviation::text))
 FROM public.nst_team_gamelogs_pp_rates p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'nst_team_gamelogs_pk_counts',p.date,btrim(p.team_abbreviation::text),btrim(p.team_abbreviation::text),
 p.gp IS DISTINCT FROM 1 OR NOT EXISTS(SELECT 1 FROM teams t WHERE t.date=p.date AND t.abbreviation=btrim(p.team_abbreviation::text))
 FROM public.nst_team_gamelogs_pk_counts p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'nst_team_gamelogs_pk_rates',p.date,btrim(p.team_abbreviation::text),btrim(p.team_abbreviation::text),
 p.gp IS DISTINCT FROM 1 OR NOT EXISTS(SELECT 1 FROM teams t WHERE t.date=p.date AND t.abbreviation=btrim(p.team_abbreviation::text))
 FROM public.nst_team_gamelogs_pk_rates p CROSS JOIN bounds WHERE p.season_id=$1::integer AND p.date BETWEEN lo AND hi
 UNION ALL SELECT 'lineCombinations',g.date,p."gameId"::text||':'||p."teamId"::text,p."gameId"::text||':'||p."teamId"::text,
 NOT EXISTS(SELECT 1 FROM sides s WHERE s.id=p."gameId" AND s.team_id=p."teamId") FROM public."lineCombinations" p JOIN g ON g.id=p."gameId"
 UNION ALL SELECT 'powerPlayCombinations',g.date,p."gameId"::text,p."gameId"::text||':'||p."playerId"::text,p."playerId" IS NULL OR p."playerId"<=0
 FROM public."powerPlayCombinations" p JOIN g ON g.id=p."gameId"
 UNION ALL SELECT 'expected_goals',p.game_date,p.game_id::text,p.game_id::text,
 NOT EXISTS(SELECT 1 FROM g WHERE g.id=p.game_id AND g.date=p.game_date AND g.home=p.home_team_id AND g.away=p.away_team_id)
 FROM public.expected_goals p CROSS JOIN bounds WHERE p.game_date BETWEEN lo AND hi
 AND NOT EXISTS(SELECT 1 FROM schedule s WHERE s.id=p.game_id AND s.game_schedule_state IN ('PPD','SUSP','CNCL'))
 AND (EXISTS(SELECT 1 FROM g WHERE g.id=p.game_id) OR p.game_id/1000000=$1::integer/10000 AND (p.game_id/10000)%100=2)),
per_day AS (
 SELECT tbl,date,count(*) AS rows,count(DISTINCT unit_key) FILTER(WHERE invalid IS FALSE) AS valid_units,
 count(*) FILTER(WHERE invalid IS NOT FALSE) AS invalid_rows,
 count(duplicate_key)-count(DISTINCT duplicate_key) AS duplicate_rows FROM r GROUP BY tbl,date
), special_pairs(pp,pk) AS (VALUES
 ('nst_team_gamelogs_pp_counts','nst_team_gamelogs_pk_counts'),
 ('nst_team_gamelogs_pp_rates','nst_team_gamelogs_pk_rates')
), special_presence AS MATERIALIZED (
 SELECT DISTINCT tbl,date,unit_key FROM r
 WHERE tbl IN ('nst_team_gamelogs_pp_counts','nst_team_gamelogs_pk_counts','nst_team_gamelogs_pp_rates','nst_team_gamelogs_pk_rates')
 AND invalid IS FALSE
), reciprocal_sides AS (
 -- For each expected side, absent PP is paired with opponent's absent PK.
 -- This is T55's reciprocal set rule, applied independently to counts/rates.
 SELECT pair.pp,pair.pk,t.date,
 count(*) FILTER(WHERE sp.unit_key IS NULL AND sk.unit_key IS NOT NULL) AS unmatched_pp,
 count(*) FILTER(WHERE sk.unit_key IS NULL AND sp.unit_key IS NOT NULL) AS unmatched_pk
 FROM special_pairs pair CROSS JOIN teams t
 JOIN teams o ON o.id=t.id AND o.date=t.date AND o.team_id<>t.team_id
 LEFT JOIN special_presence sp ON sp.tbl=pair.pp AND sp.date=t.date AND sp.unit_key=t.abbreviation
 LEFT JOIN special_presence sk ON sk.tbl=pair.pk AND sk.date=t.date AND sk.unit_key=o.abbreviation
 GROUP BY pair.pp,pair.pk,t.date
), special_pair_evidence AS (
 SELECT sides.*,k.games*2 AS scheduled_sides,
 coalesce(pp.valid_units,0) AS pp_units,coalesce(pk.valid_units,0) AS pk_units,
 -- REC's explicitly approved AS-counts schedule-completeness proxy for T55's 5v5 check.
 -- Both reciprocal tables must have some valid data; wholly empty stays missing.
 (coalesce(a.valid_units,0)=k.games*2 AND coalesce(a.invalid_rows,0)=0 AND coalesce(a.duplicate_rows,0)=0
 AND coalesce(pp.valid_units,0)>0 AND coalesce(pk.valid_units,0)>0
 AND coalesce(pp.invalid_rows,0)=0 AND coalesce(pp.duplicate_rows,0)=0
 AND coalesce(pk.invalid_rows,0)=0 AND coalesce(pk.duplicate_rows,0)=0) AS pair_valid
 FROM reciprocal_sides sides JOIN calendar k USING(date)
 LEFT JOIN per_day a ON a.tbl='nst_team_gamelogs_as_counts' AND a.date=sides.date
 LEFT JOIN per_day pp ON pp.tbl=sides.pp AND pp.date=sides.date
 LEFT JOIN per_day pk ON pk.tbl=sides.pk AND pk.date=sides.date
), special_checks AS (
 SELECT pp AS tbl,date,pair_valid AND unmatched_pp=0 AND unmatched_pk=0 AS reciprocal,
 pair_valid AND unmatched_pp>0 AS known_missing,
 NOT pair_valid OR scheduled_sides-pp_units>unmatched_pp AS unproven
 FROM special_pair_evidence
 UNION ALL
 SELECT pk,date,pair_valid AND unmatched_pp=0 AND unmatched_pk=0,
 pair_valid AND unmatched_pk>0,
 NOT pair_valid OR scheduled_sides-pk_units>unmatched_pk
 FROM special_pair_evidence
), pp_missing AS (
 SELECT g.date,count(*) FILTER(WHERE p.has_pp AND NOT EXISTS(SELECT 1 FROM r WHERE tbl='powerPlayCombinations' AND r.date=g.date AND unit_key=g.id::text AND invalid IS FALSE)) AS missing,
 count(*) FILTER(WHERE NOT coalesce(p.has_pp OR p.explicit_empty,false) OR (p.explicit_empty AND EXISTS(SELECT 1 FROM r WHERE tbl='powerPlayCombinations' AND r.date=g.date AND unit_key=g.id::text AND invalid IS FALSE))) AS uncertain,
 count(*) FILTER(WHERE p.explicit_empty) AS explicit_empty,
 count(*) FILTER(WHERE p.has_pp) AS expected_pp
 FROM g LEFT JOIN pp_game_evidence p ON p.game_id=g.id AND p.date=g.date GROUP BY g.date
), checks AS (
 SELECT c.tbl,c.basis,k.date,k.games,coalesce(p.rows,0) AS rows,coalesce(p.valid_units,0) AS units,
 coalesce(p.invalid_rows,0) AS invalid,coalesce(p.duplicate_rows,0) AS duplicates,
 coalesce(m.missing,0) AS missing_pp,coalesce(m.uncertain,0) AS pp_unknown,coalesce(m.explicit_empty,0) AS empty_pp,coalesce(m.expected_pp,0) AS expected_pp,
 coalesce(sc.known_missing,false) AS special_missing,coalesce(sc.unproven,true) AS special_unproven,
 (i.unmapped=0 AND i.sides=i.teams AND i.sides=i.abbreviations AND i.sides=2*k.games) AS identity_verified,
 CASE WHEN c.basis='game' THEN k.games WHEN c.basis='special-team' AND sc.reciprocal THEN coalesce(p.valid_units,0)
 WHEN c.basis IN ('game-team','date-team','special-team') THEN k.games*2 WHEN c.basis='pp-game' THEN coalesce(m.expected_pp,0) ELSE 1 END AS expected_units
 FROM catalog c CROSS JOIN calendar k JOIN identity i USING(date)
 LEFT JOIN per_day p ON p.tbl=c.tbl AND p.date=k.date LEFT JOIN pp_missing m ON m.date=k.date
 LEFT JOIN special_checks sc ON sc.tbl=c.tbl AND sc.date=k.date
 WHERE NOT(c.tbl IN ('goalie_start_projections','wgo_goalie_stats') AND k.date BETWEEN date '2026-10-04' AND date '2026-10-06')
), flags AS (
 SELECT *,
 CASE WHEN basis='day' THEN CASE WHEN rows>0 AND invalid=0 THEN 1 ELSE 0 END
      WHEN basis='pp-game' THEN expected_units-missing_pp ELSE units END AS matched,
 (identity_verified AND CASE WHEN basis='day' THEN rows=0 WHEN basis='pp-game' THEN missing_pp>0
   WHEN basis='special-team' THEN units=0 OR special_missing ELSE units<expected_units END) AS missing,
 (NOT identity_verified OR invalid>0 OR duplicates>0 OR (basis='special-team' AND units>0 AND units<expected_units AND special_unproven) OR (basis='pp-game' AND pp_unknown>0)) AS uncertain
 FROM checks
), stored AS (
 SELECT tbl,min(date) AS first_stored,max(date) AS last_stored,count(DISTINCT date)::integer AS stored_days
 FROM r GROUP BY tbl
), outside_days AS (
 SELECT tbl, count(DISTINCT r.date)::integer AS off_calendar
 FROM r WHERE NOT EXISTS(SELECT 1 FROM calendar k WHERE k.date=r.date) GROUP BY tbl
), team_calendar AS (
 SELECT k.date::text AS date, CASE WHEN i.unmapped=0 AND i.sides=i.teams AND i.sides=i.abbreviations AND i.sides=2*k.games
 THEN encode(sha256(convert_to(string_agg(t.abbreviation||':'||o.abbreviation,',' ORDER BY t.abbreviation COLLATE "C"),'UTF8')),'hex') ELSE NULL END AS digest
 FROM calendar k JOIN identity i USING(date)
 JOIN teams t USING(date) LEFT JOIN teams o ON o.id=t.id AND o.date=t.date AND o.team_id<>t.team_id
 GROUP BY k.date,k.games,i.unmapped,i.sides,i.teams,i.abbreviations
)
SELECT c.tbl,c.basis,s.first_stored::text,s.last_stored::text,coalesce(s.stored_days,0) AS stored_days,
 count(f.date)::integer AS scheduled_days,count(*) FILTER(WHERE identity_verified)::integer AS checked_days,
 coalesce(sum(expected_units) FILTER(WHERE identity_verified),0)::integer AS expected_units,
 coalesce(sum(matched) FILTER(WHERE identity_verified),0)::integer AS matched_units,
 (max(f.date) FILTER(WHERE identity_verified AND NOT missing AND NOT uncertain))::text AS newest_complete,
 coalesce(jsonb_agg(f.date::text ORDER BY f.date) FILTER(WHERE missing),'[]'::jsonb) AS missing_dates,
 coalesce(jsonb_agg(f.date::text ORDER BY f.date) FILTER(WHERE uncertain),'[]'::jsonb) AS unknown_dates,
 coalesce(sum(invalid),0)::integer AS invalid_rows,coalesce(sum(duplicates),0)::integer AS duplicate_rows,coalesce(o.off_calendar,0) AS off_calendar_days,
 CASE WHEN c.tbl='powerPlayCombinations' THEN coalesce(sum(empty_pp) FILTER(WHERE identity_verified),0)::integer END AS explicit_empty_pp,
 CASE WHEN c.tbl='pp_timeframes' THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('date',date,'digest',digest) ORDER BY date),'[]'::jsonb) FROM team_calendar) END AS team_calendar,
 CASE WHEN c.tbl='pp_timeframes' THEN (SELECT coalesce(jsonb_agg(d::date::text ORDER BY d),'[]'::jsonb)
 FROM bounds CROSS JOIN LATERAL generate_series(lo,hi,'1 day'::interval) d
 WHERE NOT EXISTS(SELECT 1 FROM calendar k WHERE k.date=d::date)) END AS unwitnessed_dates
FROM catalog c LEFT JOIN stored s USING(tbl) LEFT JOIN flags f USING(tbl) LEFT JOIN outside_days o USING(tbl)
GROUP BY c.tbl,c.basis,s.first_stored,s.last_stored,s.stored_days,o.off_calendar ORDER BY c.tbl;
`;
