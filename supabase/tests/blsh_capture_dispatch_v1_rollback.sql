-- Rollback for 20261205000000_blsh_capture_dispatch_v1.sql. Order (reverse of release):
--   1. roll the app back past handler gate 4.5 (with gate 4.5 serving and no x-blsh-dispatch-id header, the route
--      answers 409 dispatch_required once the switch is on; with the switch off it still answers skipped:disabled);
--   2. restore SCHEDULE.sql's original invoker (lines 12-36);
--   3. this file. It refuses unless step 2 is done: the restored definition must hash to the Nov 16/28 baseline.
-- Export both tables before dropping them: they are the only durable attribution.
begin;
do $$
begin
  if pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.pg_get_functiondef(
       'fhfh_internal.invoke_blsh_endpoint(text)'::regprocedure), 'UTF8')), 'hex')
     is distinct from 'f13018e06f4772a63f3ae707d7ebec93a90c4ac80d4b76cede0f2001ed9c0a4a' then
    raise exception 'blsh_dispatch_rollback_needs_original_invoker';
  end if;
end $$;
drop trigger if exists blsh_capture_runs_bind_dispatch on public.blsh_capture_runs;
drop function if exists public.blsh_capture_bind_dispatch_v1();
drop function if exists public.blsh_signer_decision_v1(text, date, uuid, text, text, text, text, bigint);
drop table if exists public.blsh_signer_decisions;
drop table if exists public.blsh_capture_dispatches;
drop function if exists public.blsh_capture_dispatch_guard_v1();
commit;
