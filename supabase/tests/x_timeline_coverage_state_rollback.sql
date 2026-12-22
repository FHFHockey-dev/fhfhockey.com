-- FxTwitter coverage state: GUARDED ROLLBACK FORM for migration 20261220200000. Needs TJ's own yes.
-- Use this INSTEAD of the accepted 11-line rollback, which drops the reset log unconditionally and must never be sent alone.
-- First set X_TIMELINE_CATCHUP_SOURCE_KEYS empty. ONE connector call: execute_sql(query = this whole file). Retries 0; after an
-- error or timeout run ROLLBACK-READBACK.sql once.
-- One DO statement: lock both tables, copy every row to public.x_timeline_rollback_archive, prove the stored copy rebuilds
-- the same rows, and only then run the accepted rollback byte for byte (sha256 0bb00c3de659767687fecb8009939b862392cab830ebf945a2cf6cbb97679e1f)
-- and remove the ledger row. If the copy fails or does not match, it raises: nothing is dropped and no row is lost.
-- The archive table stays (owner only, RLS on). Dropping it is a separate decision.
do $fx_rollback$
declare
  v_src constant text := $fx_src$-- Rollback for supabase/migrations/20261220200000_x_timeline_coverage_state.sql. DRAFT for review.
-- Removes the coverage state, its reset audit and the four functions. Run only with the catch-up switch
-- (X_TIMELINE_CATCHUP_SOURCE_KEYS) empty: a switched-on poller would then see unreadable state and fall back to
-- lease-free v15 first-page intake for those accounts. The audit rows are dropped with the table; export them first
-- if they are to be kept.
drop function if exists public.x_timeline_coverage_rebootstrap(text, bigint, text[], text);
drop function if exists public.x_timeline_coverage_bootstrap(text, text[], text);
drop function if exists public.x_timeline_coverage_finish(text, uuid, bigint, boolean, text[], text);
drop function if exists public.x_timeline_coverage_acquire(text, integer);
drop table if exists public.x_timeline_coverage_resets;
drop table if exists public.x_timeline_coverage_state;
$fx_src$;
  v_sha text := encode(sha256(convert_to(v_src, 'UTF8')), 'hex');
  v_table text; v_rel regclass; v_rows bigint; v_id bigint; v_diff bigint; v_live bigint; v_ids bigint[] := '{}';
begin
  if v_sha <> '0bb00c3de659767687fecb8009939b862392cab830ebf945a2cf6cbb97679e1f' then raise exception 'fx_rollback_source_changed: %', v_sha; end if;
  if current_user <> 'postgres' then raise exception 'fx_rollback_wrong_role: %', current_user; end if;
  if (select count(*) from pg_catalog.pg_class c where c.relnamespace = 'public'::regnamespace and c.relname like 'x\_timeline\_coverage%' and c.relkind in ('r', 'S'))
      + (select count(*) from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'x\_timeline\_coverage%') = 0 then raise exception 'fx_rollback_nothing_present'; end if;
  perform set_config('lock_timeout', '5s', true);

  create table if not exists public.x_timeline_rollback_archive (
    id bigint generated always as identity primary key,
    archived_at timestamptz not null default clock_timestamp(),
    migration_version text not null,
    table_name text not null,
    row_count bigint not null,
    rows jsonb not null check (jsonb_typeof(rows) = 'array')
  );
  alter table public.x_timeline_rollback_archive enable row level security;
  revoke all on table public.x_timeline_rollback_archive from public, anon, authenticated, service_role;
  revoke all on sequence public.x_timeline_rollback_archive_id_seq from public, anon, authenticated, service_role;

  -- State first: every function locks the state row before it writes the reset log, so this order cannot deadlock with them.
  foreach v_table in array array['x_timeline_coverage_state', 'x_timeline_coverage_resets'] loop
    v_rel := to_regclass('public.' || v_table);
    continue when v_rel is null; -- a partly installed state: nothing to keep for this table
    execute format('lock table %s in access exclusive mode', v_rel);
    if v_table = 'x_timeline_coverage_state' then
      execute format('select count(*) from %s where lease_until > clock_timestamp()', v_rel) into v_live;
      if v_live > 0 then raise exception 'fx_rollback_live_lease: % (is the switch really empty? wait 5 minutes)', v_live; end if;
    end if;
    v_id := null;
    execute format('insert into public.x_timeline_rollback_archive (migration_version, table_name, row_count, rows)
      select ''20261220200000'', %L, count(*), coalesce(jsonb_agg(to_jsonb(t)), ''[]'') from %s t returning id', v_table, v_rel) into v_id;
    if v_id is null then raise exception 'fx_rollback_archive_not_written: %', v_table; end if;
    -- Re-read the stored copy and rebuild the rows from it; compare with the source in both directions, and by count.
    execute format('with kept as (select r.* from public.x_timeline_rollback_archive a, jsonb_populate_recordset(null::%1$s, a.rows) r
        where a.id = $1 and a.table_name = %2$L and a.migration_version = ''20261220200000'')
      select (select count(*) from (select * from %1$s except all select * from kept) x) + (select count(*) from (select * from kept except all select * from %1$s) y)
        + abs((select count(*) from %1$s) - coalesce((select a.row_count from public.x_timeline_rollback_archive a where a.id = $1), -1))', v_rel, v_table) into v_diff using v_id;
    if v_diff is distinct from 0 then raise exception 'fx_rollback_archive_mismatch: % (% differences)', v_table, v_diff; end if;
    v_ids := v_ids || v_id;
  end loop;

  execute v_src;
  delete from supabase_migrations.schema_migrations m where m.version = '20261220200000';
  if (select count(*) from pg_catalog.pg_class c where c.relnamespace = 'public'::regnamespace and c.relname like 'x\_timeline\_coverage%' and c.relkind in ('r', 'S'))
      + (select count(*) from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'x\_timeline\_coverage%') <> 0 then raise exception 'fx_rollback_objects_remain'; end if;
  if (select count(*) from public.x_timeline_rollback_archive a where a.id = any (v_ids)) <> cardinality(v_ids) then raise exception 'fx_rollback_archive_lost'; end if;
end
$fx_rollback$;
