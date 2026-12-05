-- Fixture helpers for rankings_atomic_pair.sh. Disposable local cluster only. Synthetic rows at
-- production scale: 796 skaters x 17 metrics x 4 windows, served pair 2026-11-19, target 2026-11-29.
create table public.fx_state (k text primary key, v text not null);
create table public.fx_hold (like public.entity_metric_rankings);

create function public.fx_ids() returns bigint[] language sql immutable as $$
  select array_agg(8470000 + g order by g) from generate_series(1, 796) g
$$;
create function public.fx_metrics() returns text[] language sql immutable as $$
  select array['points_per_60'] || array_agg(format('metric_%s', lpad(g::text, 2, '0')) order by g)
  from generate_series(2, 17) g
$$;

create function public.fx_expect(p_ok boolean, p_message text) returns void language plpgsql as $$
begin
  if p_ok is distinct from true then raise exception 'FX FAILED: %', p_message; end if;
end $$;

-- Runs p_sql in a subtransaction; it must fail with a message matching p_pattern. Its effects roll
-- back, exactly as a failed RPC transaction would.
create function public.fx_expect_error(p_sql text, p_pattern text) returns void language plpgsql as $$
declare failed boolean := false; msg text;
begin
  begin
    execute p_sql;
  exception when others then
    failed := true; msg := sqlerrm;
  end;
  if not failed then raise exception 'FX FAILED: expected an error from: %', p_sql; end if;
  if msg !~ p_pattern then raise exception 'FX FAILED: error "%" does not match "%"', msg, p_pattern; end if;
  raise notice 'FX ok (refused): %', msg;
end $$;

-- Byte-for-byte fingerprint of the whole public marker table: row count and md5 of every row's text.
create function public.fx_public_hash() returns text language sql as $$
  select count(*) || ':' || md5(coalesce(string_agg(p::text, E'\n' order by p.surface, p.season_id, p.snapshot_date,
    p.strength_state, p.window_type, p.window_size, p.peer_group_type, p.peer_group_key), ''))
  from public.ranking_publications p
$$;
create function public.fx_snapshot(p_label text) returns void language sql as $$
  insert into public.fx_state values ('hash:' || p_label, public.fx_public_hash())
  on conflict (k) do update set v = excluded.v
$$;
create function public.fx_expect_hash(p_label text, p_context text) returns void language plpgsql as $$
declare want text := (select v from public.fx_state where k = 'hash:' || p_label); got text := public.fx_public_hash();
begin
  perform public.fx_expect(want is not null and got = want,
    format('%s: public ranking_publications %s, expected %s (%s)', p_context, got, want, p_label));
  raise notice 'FX public markers unchanged [%]: %', p_context, got;
end $$;

create function public.fx_dispatch() returns uuid language sql as $$
  select v::uuid from public.fx_state where k = 'dispatch'
$$;
create function public.fx_claim(p_date date) returns void language plpgsql as $$
declare x jsonb := public.claim_ranking_publication_dispatch(20262027, p_date, 'manual_pair', true, array[p_date]);
begin
  perform public.fx_expect(x->>'outcome' = 'claimed', format('manual_pair claim for %s: %s', p_date, x));
  insert into public.fx_state values ('dispatch', x->>'id') on conflict (k) do update set v = excluded.v;
end $$;

-- Physical rows as the writers upsert them.
create function public.fx_write_rankings(p_date date) returns void language sql as $$
  insert into public.entity_metric_rankings (entity_type, entity_id, season_id, snapshot_date, window_type, window_size,
    window_semantics, strength_state, metric_key, peer_group_type, peer_group_key, percentile, qualified_peer_count)
  select 'skater', i, 20262027, p_date, w.t, w.s, w.sem, '5v5', k, 'all_skaters', 'all', 50, 796
  from unnest(public.fx_ids()) i, unnest(public.fx_metrics()) k,
    (values ('season', 0, 'season_to_date'), ('last_5', 5, 'player_last_n_games_played'),
      ('last_10', 10, 'player_last_n_games_played'), ('last_20', 20, 'player_last_n_games_played')) w(t, s, sem)
  on conflict do nothing
$$;
create function public.fx_write_composite(p_date date) returns void language sql as $$
  insert into public.skater_composite_ratings (player_id, season_id, snapshot_date, window_type, window_size,
    window_semantics, strength_state, peer_group_type, peer_group_key, mcm_score)
  select i, 20262027, p_date, 'season', 0, 'season_to_date', '5v5', 'all_skaters', 'all_skaters', 50
  from unnest(public.fx_ids()) i
  on conflict do nothing
$$;

-- The writers' stage mode: rows, then one private receipt per window through the real RPC.
create function public.fx_stage_rankings(p_date date) returns void language plpgsql as $$
declare w record;
begin
  perform public.fx_write_rankings(p_date);
  for w in select * from (values ('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)) v(t, s) loop
    perform public.stage_ranking_pair_receipt(public.fx_dispatch(), 'entity_metric_rankings', w.t, w.s,
      'contextual_rankings_v1', public.fx_metrics(), 13532, 13532, 796, 796);
  end loop;
end $$;
create function public.fx_stage_composite(p_date date) returns void language plpgsql as $$
begin
  perform public.fx_write_composite(p_date);
  perform public.stage_ranking_pair_receipt(public.fx_dispatch(), 'skater_composite_ratings', 'season', 0,
    'contextual_rankings_v1', '{}', 796, 796, 796, 796);
end $$;

-- Deterministic barrier: wait until ANOTHER backend holds session advisory lock p_key (no timing
-- assumption; the 60 s bound only turns a dead peer into a failure instead of a hang).
create function public.fx_wait_lock(p_key bigint) returns void language plpgsql as $$
declare deadline timestamptz := clock_timestamp() + interval '60 seconds';
begin
  loop
    exit when exists (select 1 from pg_locks where locktype = 'advisory' and granted and pid <> pg_backend_pid()
      and classid = (p_key >> 32)::oid and objid = (p_key & 4294967295)::oid and objsubid = 1);
    if clock_timestamp() > deadline then raise exception 'FX barrier: lock % was never taken', p_key; end if;
    perform pg_sleep(0.01);
  end loop;
end $$;

-- The consumer rule of web/lib/rankings/entityMetricRankingReader.ts, independent of
-- latest_ranking_publication_cutoff.
create function public.fx_reader_serves(p_date date) returns boolean language sql as $$
  select count(*) = 4 from public.ranking_publications r
  join public.ranking_publications c on c.surface = 'skater_composite_ratings' and c.season_id = r.season_id
    and c.snapshot_date = r.snapshot_date and c.strength_state = '5v5' and c.window_type = 'season' and c.window_size = 0
    and c.peer_group_type = 'all_skaters' and c.peer_group_key = 'all' and c.status = 'complete'
    and c.written_entities = c.expected_entities and c.db_written_rows = c.expected_rows
  where r.surface = 'entity_metric_rankings' and r.season_id = 20262027 and r.snapshot_date = p_date
    and r.strength_state = '5v5' and r.peer_group_type = 'all_skaters' and r.peer_group_key = 'all'
    and (r.window_type, r.window_size) in (('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20))
    and r.status = 'complete' and r.expected_entities = c.expected_entities and r.completed_at <= c.started_at
$$;

create function public.fx_observe(p_date date, p_cutoff date, p_complete integer, p_label text) returns void
language plpgsql as $$
declare cutoff date := public.latest_ranking_publication_cutoff(20262027); complete integer; total integer;
begin
  select count(*) filter (where status = 'complete'), count(*) into complete, total from public.ranking_publications
  where season_id = 20262027 and snapshot_date = p_date and strength_state = '5v5';
  perform public.fx_expect(cutoff = p_cutoff, format('%s: served cutoff %s, expected %s', p_label, cutoff, p_cutoff));
  perform public.fx_expect(complete = p_complete,
    format('%s: %s complete markers at %s, expected %s', p_label, complete, p_date, p_complete));
  perform public.fx_expect(public.fx_reader_serves(p_date) = (p_complete = 5),
    format('%s: reader rule disagrees at %s', p_label, p_date));
  perform public.fx_expect(public.fx_reader_serves(p_cutoff), format('%s: reader does not serve %s', p_label, p_cutoff));
  raise notice 'FX observe [%]: served %, at % % public markers (% complete)', p_label, cutoff, p_date, total, complete;
end $$;
