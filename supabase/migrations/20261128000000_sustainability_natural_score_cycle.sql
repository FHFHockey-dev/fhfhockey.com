-- One dated qualification generation. Historical readers and existing score writers retain their contracts.
CREATE TABLE public.sustainability_score_cycles (
  snapshot_date date PRIMARY KEY,
  season_id integer NOT NULL,
  generation uuid NOT NULL DEFAULT gen_random_uuid(),
  release_sha text NOT NULL,
  config jsonb NOT NULL,
  league_inputs jsonb NOT NULL,
  player_count integer NOT NULL CHECK (player_count BETWEEN 1 AND 1000),
  inputs_complete boolean NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  final_receipt jsonb
);

CREATE TABLE public.sustainability_score_cycle_pages (
  snapshot_date date REFERENCES public.sustainability_score_cycles NOT NULL,
  page_offset integer CHECK (page_offset IN (0, 250, 500, 750)),
  inputs jsonb NOT NULL,
  input_digest text NOT NULL,
  outcomes jsonb NOT NULL,
  recorded_at timestamptz,
  PRIMARY KEY (snapshot_date, page_offset)
);

ALTER TABLE public.sustainability_score_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sustainability_score_cycle_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sustainability_score_cycles, public.sustainability_score_cycle_pages
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.sustainability_score_cycles, public.sustainability_score_cycle_pages TO service_role;

-- Apply before reader ordering and pagination. Service-role operations retain the physical evidence.
CREATE FUNCTION internal_stats.unpublished_sustainability_score_dates()
RETURNS date[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT coalesce(array_agg(snapshot_date), ARRAY[]::date[])
  FROM public.sustainability_score_cycles
  WHERE final_receipt ->> 'status' IS DISTINCT FROM 'finalized';
$$;
REVOKE ALL ON FUNCTION internal_stats.unpublished_sustainability_score_dates() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION internal_stats.unpublished_sustainability_score_dates() TO anon, authenticated;

CREATE POLICY published_qualification_dates_only ON public.sustainability_scores
  AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (snapshot_date <> ALL ((SELECT internal_stats.unpublished_sustainability_score_dates())::date[]));

CREATE FUNCTION public.capture_sustainability_score_cycle(p_date date, p_season integer, p_release text)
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
    (SELECT bool_and(season_id IS NOT DISTINCT FROM p_season AND luck_count = 16) FROM player_inputs),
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

CREATE FUNCTION public.record_sustainability_score_cycle_page(
  p_date date, p_generation uuid, p_offset integer, p_digest text, p_outcomes jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_cycle public.sustainability_score_cycles%ROWTYPE;
  v_page public.sustainability_score_cycle_pages%ROWTYPE;
  v_written integer;
  v_failed integer;
  v_ready boolean;
BEGIN
  SELECT * INTO STRICT v_cycle FROM public.sustainability_score_cycles
    WHERE snapshot_date = p_date AND generation = p_generation FOR UPDATE;
  IF NOT v_cycle.inputs_complete THEN RAISE EXCEPTION 'Natural score cycle input coverage is incomplete'; END IF;
  SELECT * INTO STRICT v_page FROM public.sustainability_score_cycle_pages
    WHERE snapshot_date = p_date AND page_offset = p_offset;
  IF v_page.input_digest IS DISTINCT FROM p_digest OR jsonb_typeof(p_outcomes) IS DISTINCT FROM 'array'
    OR p_digest IS DISTINCT FROM encode(sha256(convert_to(
      jsonb_build_array(v_cycle.config, v_cycle.league_inputs, v_page.inputs)::text, 'UTF8')), 'hex') THEN
    RAISE EXCEPTION 'Natural score cycle page identity differs';
  END IF;
  IF v_page.recorded_at IS NOT NULL THEN
    IF v_page.outcomes IS DISTINCT FROM p_outcomes THEN RAISE EXCEPTION 'Natural score cycle page is sealed'; END IF;
  ELSE
    IF jsonb_array_length(p_outcomes) <> 4 * jsonb_array_length(v_page.inputs) OR EXISTS (
      WITH expected AS (
        SELECT (input ->> 'player_id')::integer AS player_id, w AS window_code
        FROM jsonb_array_elements(v_page.inputs) input CROSS JOIN unnest(ARRAY['l3','l5','l10','l20']) w
      )
      SELECT 1 FROM expected FULL JOIN jsonb_to_recordset(p_outcomes) AS o(
        player_id integer, window_code text, status text, reason text, score jsonb
      ) USING (player_id, window_code)
      WHERE expected.player_id IS NULL OR o.player_id IS NULL
        OR NOT coalesce(CASE o.status
          WHEN 'written' THEN o.reason IS NULL AND jsonb_typeof(o.score -> 's_raw') = 'number'
            AND jsonb_typeof(o.score -> 's_100') = 'number' AND jsonb_typeof(o.score -> 'components') = 'object'
          WHEN 'excluded' THEN o.score IS NULL AND o.reason IN ('missing_luck','missing_skill','missing_luck_and_skill')
          WHEN 'failed' THEN o.score IS NULL AND nullif(btrim(o.reason), '') IS NOT NULL
          ELSE false END, false)
    ) THEN RAISE EXCEPTION 'Natural score cycle contains an unexplained key outcome'; END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_outcomes) o WHERE o ->> 'status' = 'failed')
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_outcomes) o WHERE o ->> 'status' = 'written') THEN
      RAISE EXCEPTION 'A failed score page cannot write a partial batch';
    END IF;
    INSERT INTO public.sustainability_scores (player_id, season_id, snapshot_date, position_group, window_code,
      s_raw, s_100, components, model_version, config_hash)
    SELECT o.player_id, v_cycle.season_id, p_date, input ->> 'position_group', o.window_code,
      (o.score ->> 's_raw')::double precision, (o.score ->> 's_100')::double precision,
      (o.score -> 'components') || jsonb_build_object('qualificationGeneration', p_generation, 'qualificationInputDigest', p_digest),
      v_cycle.config ->> 'score_model_version', v_cycle.config ->> 'config_hash'
    FROM jsonb_to_recordset(p_outcomes) AS o(player_id integer,window_code text,status text,score jsonb)
    JOIN jsonb_array_elements(v_page.inputs) input ON o.player_id = (input ->> 'player_id')::integer
    WHERE o.status = 'written';
    UPDATE public.sustainability_score_cycle_pages SET outcomes = p_outcomes, recorded_at = now()
      WHERE snapshot_date = p_date AND page_offset = p_offset;
  END IF;
  SELECT count(*) FILTER (WHERE o ->> 'status' = 'written'), count(*) FILTER (WHERE o ->> 'status' = 'failed')
    INTO v_written, v_failed FROM jsonb_array_elements(p_outcomes) o;
  SELECT count(*) = 4 AND bool_and(recorded_at IS NOT NULL) INTO v_ready
    FROM public.sustainability_score_cycle_pages WHERE snapshot_date = p_date;
  RETURN jsonb_build_object('written', v_written, 'failed', v_failed,
    'excluded', jsonb_array_length(p_outcomes) - v_written - v_failed, 'ready', v_ready,
    'reused', v_page.recorded_at IS NOT NULL);
END;
$$;

-- The full join disallows an extra even if the total population matches, and detects wrong-version rows at expected keys.
CREATE FUNCTION public.sustainability_score_cycle_diff(p_date date, p_window text DEFAULT NULL)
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
    SELECT s.* FROM public.sustainability_scores s JOIN public.sustainability_score_cycles cycle
      ON cycle.snapshot_date = s.snapshot_date
    WHERE s.snapshot_date = p_date AND (p_window IS NULL OR s.window_code = p_window)
      AND (s.season_id = cycle.season_id
        OR EXISTS (SELECT 1 FROM expected e WHERE (e.player_id, e.window_code) = (s.player_id, s.window_code)))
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

CREATE FUNCTION public.finalize_sustainability_score_cycle(p_date date, p_generation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_cycle public.sustainability_score_cycles%ROWTYPE;
  v_received jsonb;
  v_blocked jsonb;
  v_drift jsonb;
BEGIN
  SELECT * INTO STRICT v_cycle FROM public.sustainability_score_cycles
    WHERE snapshot_date = p_date AND generation = p_generation FOR UPDATE;
  IF NOT v_cycle.inputs_complete THEN RETURN jsonb_build_object('status', 'blocked', 'reason', 'frozen_inputs_incomplete'); END IF;
  -- Legacy score writers do not cooperate with cycle locks. Fail fast instead of racing them.
  LOCK TABLE public.sustainability_scores IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  SELECT jsonb_object_agg(issue, n) INTO v_blocked FROM (
    SELECT issue, count(*) AS n FROM public.sustainability_score_cycle_diff(p_date) GROUP BY issue
  ) problems;
  IF v_blocked IS NOT NULL THEN RETURN jsonb_build_object('status', 'blocked', 'issues', v_blocked); END IF;
  IF (SELECT count(*) FROM public.sustainability_score_cycle_pages WHERE snapshot_date = p_date AND recorded_at IS NOT NULL) <> 4
    OR (SELECT sum(jsonb_array_length(outcomes)) FROM public.sustainability_score_cycle_pages WHERE snapshot_date = p_date)
      IS DISTINCT FROM 4 * v_cycle.player_count
    OR (SELECT count(DISTINCT window_code) FROM public.sustainability_scores
      WHERE snapshot_date = p_date AND components ->> 'qualificationGeneration' = p_generation::text) <> 4 THEN
    RETURN jsonb_build_object('status', 'blocked', 'reason', 'incomplete_pages_or_empty_window');
  END IF;
  IF v_cycle.final_receipt IS NOT NULL THEN RETURN v_cycle.final_receipt; END IF;

  v_received := public.finalize_sustainability_score_snapshot((v_cycle.config ->> 'model_version')::integer,
    v_cycle.config ->> 'score_model_version', v_cycle.config ->> 'config_hash', v_cycle.season_id, p_date);

  -- Use only prior days that passed this guard and still reconcile for l10.
  WITH eligible_days AS MATERIALIZED (
    SELECT h.snapshot_date FROM public.sustainability_score_cycles h
    WHERE h.snapshot_date BETWEEN p_date - 7 AND p_date - 1 AND h.season_id = v_cycle.season_id
      AND h.release_sha = v_cycle.release_sha
      AND h.config ->> 'model_version' = v_cycle.config ->> 'model_version'
      AND h.config ->> 'config_hash' = v_cycle.config ->> 'config_hash'
      AND h.config ->> 'score_model_version' = v_cycle.config ->> 'score_model_version'
      AND h.final_receipt ->> 'status' = 'finalized'
      AND h.final_receipt ->> 'generation' = h.generation::text
      AND (SELECT count(*) FROM public.sustainability_score_cycle_pages p
        CROSS JOIN jsonb_array_elements(p.outcomes) outcome
        WHERE p.snapshot_date = h.snapshot_date AND p.recorded_at IS NOT NULL AND outcome ->> 'window_code' = 'l10') = h.player_count
      AND NOT EXISTS (SELECT 1 FROM public.sustainability_score_cycle_diff(h.snapshot_date, 'l10'))
  ), daily AS (
    SELECT s.snapshot_date, count(*) AS population, avg(s.s_100) AS mean, stddev_pop(s.s_100) AS stdev
    FROM public.sustainability_scores s JOIN public.sustainability_score_cycles c USING (snapshot_date)
    WHERE s.window_code = 'l10' AND s.components ->> 'qualificationGeneration' = c.generation::text
      AND (s.snapshot_date = p_date OR s.snapshot_date IN (SELECT snapshot_date FROM eligible_days))
    GROUP BY s.snapshot_date
  ), prior AS (
    SELECT avg(mean) AS mean, avg(stdev) AS stdev, jsonb_agg(to_jsonb(daily) ORDER BY snapshot_date) AS days
    FROM daily WHERE snapshot_date < p_date
  )
  SELECT CASE WHEN prior.days IS NULL THEN jsonb_build_object('status', 'unavailable', 'reason', 'no_complete_compatible_l10_history')
    ELSE jsonb_build_object('status', CASE WHEN abs(daily.mean - prior.mean) > 5 OR abs(daily.stdev - prior.stdev) > 5
      THEN 'alert' ELSE 'ok' END, 'history', prior.days, 'current', to_jsonb(daily),
      'mean_delta', daily.mean - prior.mean, 'stdev_delta', daily.stdev - prior.stdev, 'tolerance', 5) END
  INTO v_drift FROM daily CROSS JOIN prior WHERE daily.snapshot_date = p_date;
  v_received := v_received || jsonb_build_object('status', 'finalized', 'generation', p_generation, 'drift', v_drift);
  UPDATE public.sustainability_score_cycles SET final_receipt = v_received WHERE snapshot_date = p_date;
  RETURN v_received;
END;
$$;

REVOKE ALL ON FUNCTION public.capture_sustainability_score_cycle(date,integer,text),
  public.record_sustainability_score_cycle_page(date,uuid,integer,text,jsonb),
  public.sustainability_score_cycle_diff(date,text), public.finalize_sustainability_score_cycle(date,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.capture_sustainability_score_cycle(date,integer,text),
  public.record_sustainability_score_cycle_page(date,uuid,integer,text,jsonb),
  public.sustainability_score_cycle_diff(date,text), public.finalize_sustainability_score_cycle(date,uuid)
  TO service_role;
