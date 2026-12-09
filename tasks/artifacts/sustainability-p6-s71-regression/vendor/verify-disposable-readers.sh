#!/bin/bash
set -euo pipefail
root=$1
shift
pgbin=/opt/homebrew/opt/postgresql@15/bin
cluster=$(mktemp -d /tmp/fhfh-natural-pg.XXXXXX)
trap '"$pgbin/pg_ctl" -D "$cluster/data" -m fast -w stop >/dev/null 2>&1 || true; rm -rf "$cluster"' EXIT
"$pgbin/initdb" -D "$cluster/data" -A trust --no-locale -E UTF8 > "$root/pg-init.log"
"$pgbin/pg_ctl" -D "$cluster/data" -l "$cluster/postgres.log" -o "-k $cluster -c listen_addresses='' -p 56220" -w start >/dev/null
python3 - "$root" <<'PY' > "$root/pg-fixture-schema.sql"
from pathlib import Path
import sys
root=Path(sys.argv[1]); m=root/'supabase/migrations'
version=(m/'20260725223034_add_sustainability_version_provenance.sql').read_text()
base=(m/'20260716112908_production_schema_baseline.sql').read_text()
print('CREATE ROLE anon LOGIN; CREATE ROLE authenticated LOGIN; CREATE ROLE service_role LOGIN BYPASSRLS; CREATE SCHEMA internal_stats; GRANT USAGE ON SCHEMA internal_stats TO anon,authenticated,service_role;')
for table in ('sustainability_scores','player_baselines'):
 print('CREATE TABLE public.'+table+base.split('CREATE TABLE public.'+table,1)[1].split('\n);',1)[0]+'\n);')
print('''ALTER TABLE public.player_baselines ADD PRIMARY KEY (player_id,snapshot_date);
ALTER TABLE public.sustainability_scores ADD PRIMARY KEY (player_id,snapshot_date,window_code), ADD COLUMN model_version text NOT NULL, ADD COLUMN config_hash text NOT NULL, ADD COLUMN sustainability_quintile smallint;
CREATE INDEX idx_susscore_date_win ON public.sustainability_scores (snapshot_date, window_code);
CREATE INDEX sustainability_scores_version_hash_idx ON public.sustainability_scores(model_version,config_hash,snapshot_date DESC);
CREATE TABLE public.sustainability_window_z (player_id int, season_id int, snapshot_date date, position_group text, window_code text, stat_code text, eb_z double precision, primary key(player_id,snapshot_date,window_code,stat_code));
CREATE TABLE public.player_stats_unified (player_id int, date date, nst_ixg numeric, nst_icf numeric, nst_hdcf numeric, nst_toi numeric, primary key (player_id,date));
CREATE TABLE public.player_totals_unified (player_id int, season_id int, position_code text, nst_ixg_per_60 numeric, nst_icf_per_60 numeric, nst_hdcf_per_60 numeric, primary key (player_id,season_id));
ALTER TABLE public.player_totals_unified ADD COLUMN player_name text, ADD COLUMN games_played integer;
CREATE TABLE public.sustainability_trend_bands (player_id int, snapshot_date date, window_code text, metric_key text);
CREATE TABLE public.players (id int, fullname text, position text, team_id int, image_url text);
GRANT SELECT ON public.players, public.player_baselines TO service_role;
CREATE TABLE public.sustainability_projections (player_id int, snapshot_date date, projection_type text, horizon_games int, metric_key text);
ALTER TABLE public.sustainability_scores ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_read ON public.sustainability_scores FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT ON public.sustainability_scores, public.player_totals_unified, public.sustainability_trend_bands, public.sustainability_projections TO anon,authenticated,service_role;
CREATE TABLE public.model_sustainability_config (model_version int primary key,score_model_version text,config_hash text,weights_json jsonb,toggles_json jsonb,constants_json jsonb,sd_mode text,freshness_days int,active boolean);
''')
print('create table if not exists public.sustainability_distribution_snapshots'+version.split('create table if not exists public.sustainability_distribution_snapshots',1)[1].split('\n);',1)[0]+'\n);')
print('create or replace function public.finalize_sustainability_score_snapshot'+version.split('create or replace function public.finalize_sustainability_score_snapshot',1)[1].split('$function$;',1)[0]+'$function$;')
PY
psql=("$pgbin/psql" -h "$cluster" -p 56220 -d postgres -X -v ON_ERROR_STOP=1)
"${psql[@]}" -q -f "$root/pg-fixture-schema.sql" -f "$root/supabase/migrations/20261128000000_sustainability_natural_score_cycle.sql"
cd "$root/web"
SUSTAINABILITY_FIXTURE_SOCKET="$cluster" npm test -- run "$@"
