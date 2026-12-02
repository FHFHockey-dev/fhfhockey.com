CREATE OR REPLACE FUNCTION public.sustainability_score_cycle_diff(p_date date, p_window text DEFAULT NULL)
RETURNS TABLE(player_id integer, window_code text, issue text)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  WITH pages AS MATERIALIZED (
    SELECT * FROM public.sustainability_score_cycle_pages WHERE snapshot_date = p_date
  ), players AS (
    SELECT page.page_offset, (p ->> 'player_id')::integer AS player_id, p ->> 'position_group' AS position_group
    FROM pages page CROSS JOIN jsonb_array_elements(page.inputs) p
  ), expected AS MATERIALIZED (
    SELECT o.*, page.input_digest, player.position_group
    FROM pages page
    CROSS JOIN jsonb_to_recordset(page.outcomes) AS o(player_id integer, window_code text, status text, reason text, score jsonb)
    LEFT JOIN players player ON player.page_offset = page.page_offset AND player.player_id = o.player_id
    WHERE p_window IS NULL OR o.window_code = p_window
  ), stored AS (
    SELECT s.* FROM public.sustainability_scores s
    WHERE s.snapshot_date = p_date AND (p_window IS NULL OR s.window_code = p_window)
  ), checked AS (
    SELECT coalesce(e.player_id, s.player_id) AS player_id, coalesce(e.window_code, s.window_code) AS window_code,
      CASE
        WHEN e.player_id IS NULL OR (e.status = 'excluded' AND s.player_id IS NOT NULL) THEN 'extra'
        WHEN (e.status = 'excluded' AND e.reason IN ('missing_luck','missing_skill','missing_luck_and_skill')) IS TRUE THEN NULL
        WHEN e.status IS DISTINCT FROM 'written' THEN 'unexplained'
        WHEN s.player_id IS NULL THEN 'missing'
        WHEN s.season_id IS DISTINCT FROM c.season_id OR s.model_version IS DISTINCT FROM c.config ->> 'score_model_version'
          OR s.config_hash IS DISTINCT FROM c.config ->> 'config_hash'
          OR s.position_group IS DISTINCT FROM e.position_group
          OR s.components ->> 'qualificationGeneration' IS DISTINCT FROM c.generation::text
          OR s.components ->> 'qualificationInputDigest' IS DISTINCT FROM e.input_digest
          OR s.s_raw IS DISTINCT FROM (e.score ->> 's_raw')::double precision
          OR s.s_100 IS DISTINCT FROM (e.score ->> 's_100')::double precision
          OR s.components - 'qualificationGeneration' - 'qualificationInputDigest' IS DISTINCT FROM e.score -> 'components'
          THEN 'stale'
      END AS issue
    FROM expected e FULL JOIN stored s USING (player_id, window_code)
    JOIN public.sustainability_score_cycles c ON c.snapshot_date = p_date
  )
  SELECT checked.* FROM checked WHERE checked.issue IS NOT NULL;
$$;
