-- BLSH native capture v6: durable dispatch attribution (lane blsh, 2026-12-04). FILE ONLY: drafted offline,
-- never applied by the drafting lane. Applying it needs TJ's approval. Inert while blsh_capture_control.enabled
-- is false: nothing here sends a request, and the pg_cron invoker that writes dispatch receipts is a separate
-- reviewed artifact (tasks/artifacts/blsh-cron-v6-2026-11-15/schedule/DISPATCH-INVOKER.sql).
--
-- The chain it makes durable, so it survives pg_net response expiry and scheduler-history pruning:
--   scheduler job/run/minute --(invoker, same transaction as net.http_post)--> blsh_capture_dispatches
--   (request_id, dispatch_id) --(x-blsh-dispatch-id header -> claim deployment.dispatchId, bound by the
--   AFTER INSERT trigger in the claim's own transaction)--> blsh_capture_runs (native run, manifest)
--   --> blsh_signer_decisions (grant or refusal, naming the native run and its manifest).
-- Non-claim application outcomes (skipped: disabled, already_claimed, pre-claim refusals) are the route's
-- cron_job_audit row, whose response now echoes dispatchId (handler.ts).
--
-- blsh_capture_claim_v1 and blsh_capture_enabled_v1 are untouched: their reviewed definitions stay pinned.
--
-- Release order (each step separately approved; the switch stays off throughout):
--   1. this migration (inert: a claim naming no dispatch stays unbound, so the serving app is unaffected);
--   2. DISPATCH-INVOKER.sql (receipts + x-blsh-dispatch-id; the serving app ignores the header);
--   3. the app with handler gate 4.5 (refuses to claim without the header).
-- Rollback is the reverse: app, then SCHEDULE.sql's original invoker, then
-- supabase/tests/blsh_capture_dispatch_v1_rollback.sql (which refuses unless the original invoker is back).
-- Rolling back only the database while gate 4.5 is serving leaves captures impossible (409 dispatch_required)
-- once the switch is on; with the switch off the route still answers skipped:disabled before gate 4.5.
begin;
set local lock_timeout = '5s';

-- One row per invoker call. 'enqueued' rows commit atomically with their pg_net request (a rolled-back
-- transaction leaves neither). A 'refused_*' row records a call that did not enqueue: the invoker could not
-- identify exactly one running BLSH scheduler run for its backend within its bounded wait, or the command
-- was not running in READ COMMITTED (where that wait cannot see a newly committed history row). Every row
-- carries the scheduled minute (the command's transaction start); a refusal names no job or run.
create table public.blsh_capture_dispatches (
  dispatch_id uuid primary key,
  disposition text not null check (disposition in ('enqueued', 'refused_scheduler_run_unidentified', 'refused_scheduler_isolation')),
  job_id bigint,
  job_name text check (job_name in ('blsh-native-capture', 'blsh-native-capture-backup')),
  scheduler_run_id bigint unique,
  scheduled_minute timestamptz not null check (scheduled_minute = pg_catalog.date_trunc('minute', scheduled_minute)),
  scheduler_candidates integer not null check (scheduler_candidates >= 0),
  backend_pid integer not null,
  dispatched_at timestamptz not null default pg_catalog.clock_timestamp(),
  request_id bigint unique,
  native_run_id uuid unique references public.blsh_capture_runs (run_id),
  bound_at timestamptz,
  constraint blsh_capture_dispatches_enqueued check ((disposition = 'enqueued') = (job_id is not null and job_name is not null
    and scheduler_run_id is not null and request_id is not null and scheduler_candidates = 1)),
  constraint blsh_capture_dispatches_refused check (disposition = 'enqueued' or (job_id is null and job_name is null
    and scheduler_run_id is null and request_id is null and native_run_id is null and scheduler_candidates <> 1)),
  constraint blsh_capture_dispatches_bound check ((native_run_id is null) = (bound_at is null)),
  constraint blsh_capture_dispatches_one_per_run unique (job_id, scheduler_run_id)
);
create index blsh_capture_dispatches_slot on public.blsh_capture_dispatches (job_name, scheduled_minute);

-- The signer's grant or refusal for one source date. A grant names the native run and manifest it signed;
-- a refusal names the run whenever the signer's evidence identified one, and its manifest when the run has
-- one (a failed or abandoned run has none). One grant per (kind, source_date).
create table public.blsh_signer_decisions (
  decision_id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('request-context', 'official')),
  source_date date not null,
  native_run_id uuid references public.blsh_capture_runs (run_id),
  native_manifest_sha256 text check (native_manifest_sha256 ~ '^[0-9a-f]{64}$'),
  decision text not null check (decision in ('issued', 'refused')),
  reason text check (reason ~ '^[a-z][a-z0-9_:]{2,100}$'),
  message_sha256 text check (message_sha256 ~ '^[0-9a-f]{64}$'),
  signer_request_id bigint unique,
  decided_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint blsh_signer_decisions_issued check ((decision = 'issued') = (reason is null)),
  constraint blsh_signer_decisions_grant check (decision = 'refused' or (native_run_id is not null
    and native_manifest_sha256 is not null and message_sha256 is not null)),
  constraint blsh_signer_decisions_run_manifest check (native_manifest_sha256 is null or native_run_id is not null)
);
create unique index blsh_signer_decisions_one_grant on public.blsh_signer_decisions (kind, source_date) where decision = 'issued';

alter table public.blsh_capture_dispatches enable row level security;
alter table public.blsh_signer_decisions enable row level security;
revoke all on public.blsh_capture_dispatches, public.blsh_signer_decisions from public, anon, authenticated, service_role;
grant select on public.blsh_capture_dispatches, public.blsh_signer_decisions to service_role;

-- Receipts are never deleted. A dispatch row changes once: an enqueued, unbound row gains its native run.
-- Signer decisions are immutable.
create function public.blsh_capture_dispatch_guard_v1() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'BLSH dispatch receipts are append-only'; end if;
  if tg_table_name = 'blsh_signer_decisions' then raise exception 'BLSH signer decisions are append-only'; end if;
  if (new.dispatch_id, new.disposition, new.job_id, new.job_name, new.scheduler_run_id, new.scheduled_minute,
      new.scheduler_candidates, new.backend_pid, new.dispatched_at, new.request_id)
     is distinct from (old.dispatch_id, old.disposition, old.job_id, old.job_name, old.scheduler_run_id, old.scheduled_minute,
      old.scheduler_candidates, old.backend_pid, old.dispatched_at, old.request_id)
     or old.native_run_id is not null or new.native_run_id is null then
    raise exception 'BLSH dispatch receipt is immutable except its one native-run binding';
  end if;
  return new;
end $$;
create trigger blsh_capture_dispatches_guard before update or delete on public.blsh_capture_dispatches
  for each row execute function public.blsh_capture_dispatch_guard_v1();
create trigger blsh_signer_decisions_guard before update or delete on public.blsh_signer_decisions
  for each row execute function public.blsh_capture_dispatch_guard_v1();

-- Binds a new native run to its dispatch in the claim's own transaction. A claim that names a dispatch
-- must bind exactly one enqueued, unbound dispatch dispatched within the last 5 minutes, or the claim
-- (and the run row) roll back. A claim naming no dispatch stays unbound; the route never makes one
-- (handler.ts gate 4.5), and readers treat an unbound run as unattributed. The refusal uses SQLSTATE PT428,
-- which PostgREST returns as HTTP 428, so the route reports claim_dispatch_unbound (date not burned)
-- instead of the generic claim_unacknowledged.
create function public.blsh_capture_bind_dispatch_v1() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_dispatch text := new.deployment ->> 'dispatchId';
begin
  if v_dispatch is null then return new; end if;
  if v_dispatch !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception using errcode = 'PT428', message = 'blsh_capture_dispatch_invalid';
  end if;
  update public.blsh_capture_dispatches as d set native_run_id = new.run_id, bound_at = pg_catalog.clock_timestamp()
  where d.dispatch_id = v_dispatch::uuid and d.disposition = 'enqueued' and d.native_run_id is null
    and pg_catalog.clock_timestamp() < d.dispatched_at + interval '5 minutes';
  if not found then raise exception using errcode = 'PT428', message = 'blsh_capture_dispatch_unbound'; end if;
  return new;
end $$;
create trigger blsh_capture_runs_bind_dispatch after insert on public.blsh_capture_runs
  for each row execute function public.blsh_capture_bind_dispatch_v1();

-- Records one signer decision, called by the signer step as it reads the signer's response and before
-- that response can expire. A named run must be this date's native run; a named manifest must be that run's
-- recorded manifest. A grant needs both, and the run complete.
create function public.blsh_signer_decision_v1(p_kind text, p_source_date date, p_native_run_id uuid, p_native_manifest_sha256 text,
  p_decision text, p_reason text, p_message_sha256 text, p_signer_request_id bigint)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_native_run_id is not null and not exists (select 1 from public.blsh_capture_runs as r where r.run_id = p_native_run_id
       and r.pipeline = 'native-v6' and r.source_date = p_source_date
       and (p_native_manifest_sha256 is null or r.manifest_sha256 = p_native_manifest_sha256)
       and (p_decision = 'refused' or r.state = 'packet_complete_pending_review')) then
    raise exception 'blsh_signer_decision_run_mismatch';
  end if;
  insert into public.blsh_signer_decisions (kind, source_date, native_run_id, native_manifest_sha256, decision, reason, message_sha256, signer_request_id)
  values (p_kind, p_source_date, p_native_run_id, p_native_manifest_sha256, p_decision, p_reason, p_message_sha256, p_signer_request_id)
  returning decision_id into v_id;
  return v_id;
end $$;

revoke all on function public.blsh_capture_dispatch_guard_v1(), public.blsh_capture_bind_dispatch_v1(),
  public.blsh_signer_decision_v1(text, date, uuid, text, text, text, text, bigint)
  from public, anon, authenticated, service_role;
-- No grants: the invoker (pg_cron, as postgres) and the signer step (pg_cron, as postgres) own every write.

commit;
