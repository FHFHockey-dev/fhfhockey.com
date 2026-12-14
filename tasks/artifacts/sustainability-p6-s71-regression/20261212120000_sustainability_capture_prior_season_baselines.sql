-- S-71 (TJ, Dec 9): the natural score cycle's coverage accepts a skater whose dated baseline carries last season.
-- Replaces only public.capture_sustainability_score_cycle from 20261128000000 (prosrc 1b7850bd -> b481c7f5).
-- Signature, owner, SECURITY DEFINER, search_path and grants are unchanged (CREATE OR REPLACE keeps them).
CREATE OR REPLACE FUNCTION public.capture_sustainability_score_cycle(p_date date, p_season integer, p_release text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_cycle public.sustainability_score_cycles%ROWTYPE;
  v_pages jsonb;
  v_inputs jsonb;
  v_offset integer;
  v_complete boolean;
BEGIN
  IF p_date IS DISTINCT FROM (statement_timestamp() AT TIME ZONE 'UTC')::date
    OR p_season IS NULL OR p_release IS NULL OR p_release !~ '^[0-9a-f]{40}$' THEN
    RAISE EXCEPTION 'Invalid natural score cycle scope';
  END IF;
  IF NOT pg_try_advisory_xact_lock(17493831, p_date - date '2000-01-01') THEN
    RAISE EXCEPTION 'Natural score cycle capture is busy';
  END IF;
  IF EXISTS (SELECT 1 FROM public.sustainability_score_cycles WHERE snapshot_date = p_date) THEN
    RETURN;
  END IF;

  -- One statement snapshot for roster, active config, reference rows, and both scoring input families.
  WITH roster AS MATERIALIZED (
    SELECT player_id, season_id, CASE WHEN position_code = 'D' THEN 'D' ELSE 'F' END AS position_group,
      (row_number() OVER (ORDER BY player_id) - 1)::integer AS player_index
    FROM public.player_baselines
    WHERE snapshot_date = p_date AND position_code IN ('C','L','R','LW','RW','D')
    ORDER BY player_id LIMIT 1001
  ), player_inputs AS MATERIALIZED (
    SELECT r.player_index, r.season_id, z.n AS luck_count,
      jsonb_build_object('player_id', r.player_id, 'position_group', r.position_group,
        'luck', coalesce(z.rows, '[]'), 'games', coalesce(g.rows, '[]')) AS input
    FROM roster r
    LEFT JOIN LATERAL (
      SELECT count(*) AS n, jsonb_agg(jsonb_build_object('window_code', window_code,
          'stat_code', stat_code, 'eb_z', eb_z) ORDER BY window_code, stat_code) AS rows
      FROM public.sustainability_window_z
      WHERE player_id = r.player_id AND snapshot_date = p_date AND season_id = p_season
        AND position_group = r.position_group AND window_code IN ('l3','l5','l10','l20')
        AND stat_code IN ('shp','oishp','ipp','ppshp')
    ) z ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(to_jsonb(game) ORDER BY game.date DESC) AS rows
      FROM (
        SELECT date, nst_ixg, nst_icf, nst_hdcf, nst_toi FROM public.player_stats_unified
        WHERE player_id = r.player_id AND date <= p_date ORDER BY date DESC LIMIT 20
      ) game
    ) g ON true
  ), page_inputs AS (
    SELECT (player_index / 250) * 250 AS page_offset, jsonb_agg(input ORDER BY player_index) AS inputs
    FROM player_inputs GROUP BY 1
  )
  SELECT (SELECT count(*) FROM roster),
    -- The roster is the dated baseline snapshot, as the ordinary scorer's loadPlayersForSnapshot uses it. A baseline's
    -- season_id is that player's latest totals season, so it does not gate coverage: each roster skater needs all 16
    -- current-season Window Z rows (luck_count counts only season_id = p_season, this date and position group).
    (SELECT bool_and(luck_count = 16) FROM player_inputs),
    (SELECT jsonb_object_agg(page_offset, inputs) FROM page_inputs),
    (SELECT to_jsonb(c) FROM public.model_sustainability_config c WHERE active),
    (SELECT jsonb_agg(to_jsonb(ref) ORDER BY ref.player_id) FROM (
      SELECT player_id, position_code, nst_ixg_per_60, nst_icf_per_60, nst_hdcf_per_60
      FROM public.player_totals_unified WHERE season_id = p_season
        AND position_code IN ('C','L','R','LW','RW','D') ORDER BY player_id LIMIT 1501
    ) ref)
  INTO v_cycle.player_count, v_complete, v_pages, v_cycle.config, v_cycle.league_inputs;

  IF v_cycle.player_count NOT BETWEEN 1 AND 1000 OR v_cycle.config IS NULL
    OR coalesce(jsonb_array_length(v_cycle.league_inputs), 0) NOT BETWEEN 1 AND 1500 THEN
    RAISE EXCEPTION 'Natural score cycle roster or references are unavailable or exceed capacity';
  END IF;
  INSERT INTO public.sustainability_score_cycles
    (snapshot_date, season_id, release_sha, config, league_inputs, player_count, inputs_complete)
    VALUES (p_date, p_season, p_release, v_cycle.config, v_cycle.league_inputs, v_cycle.player_count, coalesce(v_complete,false));

  FOREACH v_offset IN ARRAY ARRAY[0,250,500,750] LOOP
    v_inputs := coalesce(v_pages -> v_offset::text, '[]');
    INSERT INTO public.sustainability_score_cycle_pages
      (snapshot_date, page_offset, inputs, input_digest, outcomes)
    SELECT p_date, v_offset, v_inputs,
      encode(sha256(convert_to(jsonb_build_array(v_cycle.config, v_cycle.league_inputs, v_inputs)::text, 'UTF8')), 'hex'),
      coalesce(jsonb_agg(jsonb_build_object('player_id', input -> 'player_id', 'window_code', w,
        'status', 'failed', 'reason', CASE WHEN v_complete THEN 'page_not_committed' ELSE 'frozen_inputs_incomplete' END)), '[]')
    FROM jsonb_array_elements(v_inputs) input CROSS JOIN unnest(ARRAY['l3','l5','l10','l20']) w;
  END LOOP;
END;
$$;
