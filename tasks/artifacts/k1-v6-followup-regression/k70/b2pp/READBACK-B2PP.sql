-- K-70 b'' readback (read only; needs the same yes as the apply). Expect: body cc750a34, config
-- {search_path="",statement_timeout=60s}, secdef false, ledger_rows 1, ledger_statement_sha256 = the migration file's sha256.
begin transaction isolation level repeatable read read only;
select current_setting('transaction_read_only') as ro, x.* from (select md5(pg_catalog.pg_get_functiondef(p.oid)) as def_md5, encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') as body_sha256,
  p.proconfig as config, p.prosecdef as secdef, p.proowner::regrole::text as owner, p.proacl::text as acl,
  (select count(*) from supabase_migrations.schema_migrations where version = '20261212140000') as ledger_rows,
  (select encode(sha256(convert_to(array_to_string(statements, ''), 'UTF8')), 'hex') from supabase_migrations.schema_migrations
   where version = '20261212140000') as ledger_statement_sha256
from pg_catalog.pg_proc p where p.oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure) as x;
