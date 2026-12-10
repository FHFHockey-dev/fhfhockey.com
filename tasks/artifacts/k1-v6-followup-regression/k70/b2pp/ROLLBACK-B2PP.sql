-- K-70 b'' rollback (needs its own yes). Restores publish_ranking_pair to step 2's pinned definition (c11b603a) and
-- removes ledger row 20261212140000. Run it BEFORE ROLLBACK-STEP2 if step 2 is ever rolled back (that form drops the function
-- by signature and would leave this ledger row behind). One transaction; any failed guard raises and nothing changes.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
do $g$
begin
  if not (select encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = 'cc750a340c7a23fcadc85163d7d8d4aeaf8874b31f2ff7bbc651c8b1627918d1' and p.proconfig::text = '{"search_path=\"\"",statement_timeout=60s}'
          from pg_catalog.pg_proc p where p.oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure) then
    raise exception 'K70-b2pp rollback refused: publish_ranking_pair is not body cc750a34 with b'''' config; nothing changed';
  end if;
  if not exists (select 1 from supabase_migrations.schema_migrations where version = '20261212140000') then
    raise exception 'K70-b2pp rollback refused: ledger row 20261212140000 is absent; nothing changed';
  end if;
end $g$;
ALTER FUNCTION public.publish_ranking_pair(uuid, integer, date) RESET statement_timeout;
delete from supabase_migrations.schema_migrations where version = '20261212140000';
do $c$
begin
  if not (select md5(pg_catalog.pg_get_functiondef(p.oid)) = 'c11b603a395e8a077272763fe4e7f68b' from pg_catalog.pg_proc p where p.oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure)
     or exists (select 1 from supabase_migrations.schema_migrations where version = '20261212140000') then
    raise exception 'K70-b2pp rollback post-check failed: rolled back, nothing changed';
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
