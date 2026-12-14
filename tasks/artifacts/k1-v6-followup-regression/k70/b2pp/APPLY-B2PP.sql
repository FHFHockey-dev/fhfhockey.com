-- K-70 b'' apply (needs TJ's yes; one connector call, or psql). Only after Thursday's MIG-VERIFY-STEP2 is VERIFIED:
-- that read pins this function's definition md5 (c11b603a), which b'' changes. One transaction: any failed
-- guard raises and nothing changes. Expect the receipt: body cc750a34, config {search_path="",statement_timeout=60s}, ledger 1.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
do $g$
begin
  if not (select md5(pg_catalog.pg_get_functiondef(p.oid)) = 'c11b603a395e8a077272763fe4e7f68b' and p.proconfig::text = '{"search_path=\"\""}'
          from pg_catalog.pg_proc p where p.oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure) then
    raise exception 'K70-b2pp refused: publish_ranking_pair is not step 2''s pinned definition c11b603a with config {search_path=""}; nothing changed';
  end if;
  if not exists (select 1 from supabase_migrations.schema_migrations where version = '20261201150000') then
    raise exception 'K70-b2pp refused: step 2 (20261201150000) is not recorded; nothing changed';
  end if;
  if exists (select 1 from supabase_migrations.schema_migrations where version = '20261212140000') then
    raise exception 'K70-b2pp refused: ledger row 20261212140000 exists; nothing changed';
  end if;
end $g$;
-- b'' (K-70) for the Rankings pair publish. E2 and the daily dispatch call publish_ranking_pair through PostgREST
-- 12.0.2 as service_role, which has no statement_timeout of its own, so the authenticator's 8 s applies. PostgREST
-- hoists a function's statement_timeout into the request's transaction (b', and v6's two read_* wrappers, rely on the
-- same), lifting the 8 s for this call only. A direct SQL caller keeps its own limit.
-- Changes only proconfig: {search_path=""} -> {search_path="",statement_timeout=60s}. Body (prosrc cc750a34), owner,
-- SECURITY INVOKER and grants unchanged.
ALTER FUNCTION public.publish_ranking_pair(uuid, integer, date) SET statement_timeout = '60s';
insert into supabase_migrations.schema_migrations (version, name, statements) values ('20261212140000', 'rankings_publish_pair_statement_timeout', array[$b2pp_mig$-- b'' (K-70) for the Rankings pair publish. E2 and the daily dispatch call publish_ranking_pair through PostgREST
-- 12.0.2 as service_role, which has no statement_timeout of its own, so the authenticator's 8 s applies. PostgREST
-- hoists a function's statement_timeout into the request's transaction (b', and v6's two read_* wrappers, rely on the
-- same), lifting the 8 s for this call only. A direct SQL caller keeps its own limit.
-- Changes only proconfig: {search_path=""} -> {search_path="",statement_timeout=60s}. Body (prosrc cc750a34), owner,
-- SECURITY INVOKER and grants unchanged.
ALTER FUNCTION public.publish_ranking_pair(uuid, integer, date) SET statement_timeout = '60s';
$b2pp_mig$]);
do $c$
begin
  if not (select encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = 'cc750a340c7a23fcadc85163d7d8d4aeaf8874b31f2ff7bbc651c8b1627918d1' and p.proconfig::text = '{"search_path=\"\"",statement_timeout=60s}'
          from pg_catalog.pg_proc p where p.oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure) then
    raise exception 'K70-b2pp post-check failed: rolled back, nothing changed';
  end if;
end $c$;
notify pgrst, 'reload schema';
select md5(pg_catalog.pg_get_functiondef(p.oid)) as def_md5, encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') as body_sha256,
  p.proconfig as config, p.prosecdef as secdef, p.proowner::regrole::text as owner, p.proacl::text as acl,
  (select count(*) from supabase_migrations.schema_migrations where version = '20261212140000') as ledger_rows,
  (select encode(sha256(convert_to(array_to_string(statements, ''), 'UTF8')), 'hex') from supabase_migrations.schema_migrations
   where version = '20261212140000') as ledger_statement_sha256
from pg_catalog.pg_proc p where p.oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure;
commit;
