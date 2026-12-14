-- Load with PREPARE in one read-only, repeatable-read session. No execution here.
-- Parameter order: approved UTC date, naturally recorded generation, released Git SHA.
PREPARE sustainability_readback(date, uuid, text) AS
WITH cycle AS MATERIALIZED (
  SELECT * FROM public.sustainability_score_cycles
  WHERE snapshot_date = $1 AND generation = $2 AND release_sha = $3
), pages AS MATERIALIZED (
  SELECT p.*, encode(sha256(convert_to(
    jsonb_build_array(c.config, c.league_inputs, p.inputs)::text, 'UTF8')), 'hex') AS recomputed_digest
  FROM cycle c CROSS JOIN (VALUES (0), (250), (500), (750)) offsets(n)
  CROSS JOIN LATERAL (
    SELECT p.* FROM public.sustainability_score_cycle_pages p
    WHERE (p.snapshot_date, p.page_offset) = ($1, offsets.n) LIMIT 1
  ) p
), slots AS MATERIALIZED (
  SELECT p.page_offset, e.player_id, w.window_code
  FROM pages p
  CROSS JOIN LATERAL (
    SELECT (input->>'player_id')::integer AS player_id
    FROM jsonb_array_elements(p.inputs) input LIMIT 250
  ) e
  CROSS JOIN (VALUES ('l3'), ('l5'), ('l10'), ('l20')) w(window_code)
), forward_rows AS (
  SELECT k.*, s.score FROM slots k LEFT JOIN LATERAL (
    SELECT to_jsonb(s) AS score FROM public.sustainability_scores s
    WHERE (s.player_id, s.snapshot_date, s.window_code) = (k.player_id, $1, k.window_code)
    LIMIT 1
  ) s ON true
), date_slice AS MATERIALIZED (
  -- Bound the physical date BEFORE inspecting season/model/window. Row 4001 is a sentinel.
  SELECT player_id, season_id, window_code FROM public.sustainability_scores
  WHERE snapshot_date = $1 ORDER BY window_code LIMIT 4001
), distributions AS (
  SELECT w.code, d.distribution FROM cycle c
  CROSS JOIN (VALUES ('l3'), ('l5'), ('l10'), ('l20')) w(code)
  LEFT JOIN LATERAL (
    SELECT to_jsonb(d) AS distribution FROM public.sustainability_distribution_snapshots d
    WHERE (d.config_revision, d.season_id, d.snapshot_date, d.window_code) =
      ((c.config->>'model_version')::integer, c.season_id, $1, w.code)
    LIMIT 1
  ) d ON true
)
SELECT 'header' AS section, to_jsonb(c) AS payload FROM cycle c
UNION ALL SELECT 'page', to_jsonb(p) FROM pages p
UNION ALL SELECT 'physical', to_jsonb(f) FROM forward_rows f
UNION ALL SELECT 'date_key', to_jsonb(s) FROM date_slice s
UNION ALL SELECT 'distribution', to_jsonb(d) FROM distributions d;
