-- Add an owner-only, one-time schedule revision for the existing EMPTY pilot.
-- This does not delete or reset pilot records. It only permits the current
-- singleton capture/worker policy and immutable retention deadline to move
-- together once, under a transaction-scoped owner-created context.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';

alter table luna_capture.policy
  add column schedule_revision smallint not null default 0
    check (schedule_revision between 0 and 1);
alter table luna_hosted.policy
  add column schedule_revision smallint not null default 0
    check (schedule_revision between 0 and 1);
alter table luna_retention.plan
  add column schedule_revision smallint not null default 0
    check (schedule_revision between 0 and 1);

create table luna_retention.reschedule_context (
  transaction_id bigint primary key,
  capture_policy_id uuid not null,
  worker_approval_id text not null,
  starts_at timestamptz not null,
  expires_at timestamptz not null,
  purge_after timestamptz not null
);
create table luna_retention.reschedule_receipt (
  capture_policy_id uuid primary key,
  worker_approval_id text not null unique,
  old_capture_starts_at timestamptz not null,
  old_capture_expires_at timestamptz not null,
  new_capture_starts_at timestamptz not null,
  new_capture_expires_at timestamptz not null,
  old_worker_starts_at timestamptz not null,
  old_worker_expires_at timestamptz not null,
  new_worker_starts_at timestamptz not null,
  new_worker_expires_at timestamptz not null,
  old_purge_after timestamptz not null,
  new_purge_after timestamptz not null,
  changed_at timestamptz not null default clock_timestamp(),
  changed_by text not null
);
alter table luna_retention.reschedule_context enable row level security;
alter table luna_retention.reschedule_receipt enable row level security;
revoke all on luna_retention.reschedule_context,luna_retention.reschedule_receipt
  from public,anon,authenticated,service_role;
create trigger immutable_reschedule_receipt before update or delete on luna_retention.reschedule_receipt
  for each row execute function luna_retention.no_change();

create function luna_retention.reschedule_guard_empty() returns boolean
language sql security definer set search_path=pg_catalog,luna_capture,luna_hosted,luna_retention as $$
  select not exists(select 1 from luna_capture.receipts)
    and not exists(select 1 from luna_capture.approvals)
    and not exists(select 1 from luna_capture.enrollments)
    and not exists(select 1 from luna_hosted.sources)
    and not exists(select 1 from luna_hosted.jobs)
    and not exists(select 1 from luna_hosted.attempts)
    and not exists(select 1 from luna_retention.source_references)
    and not exists(select 1 from luna_retention.attempt_tombstones)
    and not exists(select 1 from luna_retention.retirement)
    and not exists(select 1 from luna_retention.purge_context)
$$;
revoke all on function luna_retention.reschedule_guard_empty() from public,anon,authenticated,service_role;

create or replace function luna_capture.policy_guard() returns trigger
language plpgsql set search_path=pg_catalog,luna_capture,luna_hosted,luna_retention as $$
declare schedule_changed boolean;
begin
  if tg_op='DELETE' then
    raise exception 'capture policy cannot be deleted' using errcode='42501';
  end if;
  schedule_changed := row(new.starts_at,new.expires_at) is distinct from row(old.starts_at,old.expires_at);
  if schedule_changed then
    if old.schedule_revision<>0 or new.schedule_revision<>1
      or not exists(select 1 from luna_retention.reschedule_context x
        where x.transaction_id=txid_current() and x.capture_policy_id=old.id
          and x.starts_at=new.starts_at and x.expires_at=new.expires_at)
      or (to_jsonb(new)-array['starts_at','expires_at','schedule_revision']) is distinct from
         (to_jsonb(old)-array['starts_at','expires_at','schedule_revision'])
      or not old.enabled or old.stopped or new.stopped
      or old.attempts<>0 or old.receipts<>0 or old.retained_bytes<>0
      or new.starts_at<old.expires_at or new.starts_at<clock_timestamp()+interval '10 minutes'
      or new.expires_at<=new.starts_at or new.expires_at>new.starts_at+interval '1 hour'
      or not luna_retention.reschedule_guard_empty() then
      raise exception 'capture policy reschedule requires an empty one-time owner context' using errcode='42501';
    end if;
  elsif new.schedule_revision is distinct from old.schedule_revision
    or (to_jsonb(new)-array['enabled','stopped','attempts','receipts','retained_bytes','schedule_revision']) is distinct from
       (to_jsonb(old)-array['enabled','stopped','attempts','receipts','retained_bytes','schedule_revision'])
    or (old.stopped and not new.stopped) or new.attempts<old.attempts
    or new.receipts<old.receipts or new.retained_bytes<old.retained_bytes then
    raise exception 'capture policy cannot reset' using errcode='42501';
  end if;
  return new;
end $$;

create or replace function luna_retention.worker_policy_guard() returns trigger
language plpgsql set search_path=pg_catalog,luna_capture,luna_hosted,luna_retention as $$
declare schedule_changed boolean;
begin
  if tg_op='DELETE' or exists(select 1 from luna_retention.retirement) then
    raise exception 'retired or protected worker policy cannot change' using errcode='42501';
  end if;
  schedule_changed := row(new.starts_at,new.expires_at) is distinct from row(old.starts_at,old.expires_at);
  if schedule_changed then
    if old.schedule_revision<>0 or new.schedule_revision<>1
      or not exists(select 1 from luna_retention.reschedule_context x
        where x.transaction_id=txid_current() and x.worker_approval_id=old.approval_id
          and x.starts_at=new.starts_at and x.expires_at=new.expires_at)
      or (to_jsonb(new)-array['starts_at','expires_at','schedule_revision']) is distinct from
         (to_jsonb(old)-array['starts_at','expires_at','schedule_revision'])
      or old.enabled or old.stopped or new.enabled or new.stopped
      or old.max_calls<>1 or old.prior_exposure_nano_usd<0
      or not luna_retention.reschedule_guard_empty() then
      raise exception 'worker policy reschedule requires an empty one-time owner context' using errcode='42501';
    end if;
  elsif new.schedule_revision is distinct from old.schedule_revision
    or (to_jsonb(new)-array['enabled','stopped','prior_exposure_nano_usd','schedule_revision']) is distinct from
       (to_jsonb(old)-array['enabled','stopped','prior_exposure_nano_usd','schedule_revision'])
    or (old.stopped and not new.stopped)
    or (new.prior_exposure_nano_usd is distinct from old.prior_exposure_nano_usd and
      (new.prior_exposure_nano_usd<old.prior_exposure_nano_usd or new.enabled or not new.stopped
       or not exists(select 1 from luna_retention.purge_context where transaction_id=txid_current()))) then
    raise exception 'enrolled worker policy cannot reset' using errcode='42501';
  end if;
  return new;
end $$;

create or replace function luna_retention.reschedule_plan_guard() returns trigger
language plpgsql set search_path=pg_catalog,luna_capture,luna_hosted,luna_retention as $$
begin
  if tg_op<>'UPDATE' or old.schedule_revision<>0 or new.schedule_revision<>1
    or row(new.singleton,new.capture_policy_id,new.worker_approval_id) is distinct from
       row(old.singleton,old.capture_policy_id,old.worker_approval_id)
    or not exists(select 1 from luna_retention.reschedule_context x
      join luna_capture.policy c on c.id=x.capture_policy_id
      join luna_hosted.policy w on w.singleton
      where x.transaction_id=txid_current() and x.capture_policy_id=old.capture_policy_id
        and x.worker_approval_id=old.worker_approval_id
        and x.starts_at=c.starts_at and x.expires_at=c.expires_at
        and x.starts_at=w.starts_at and x.expires_at=w.expires_at
        and x.purge_after=new.purge_after and c.schedule_revision=1 and w.schedule_revision=1
        and new.purge_after=x.starts_at+interval '7 days'
        and new.purge_after>=x.expires_at+interval '1 hour'
        and new.purge_after<=x.starts_at+interval '7 days')
    or not luna_retention.reschedule_guard_empty() then
    raise exception 'retention plan reschedule requires an empty one-time owner context' using errcode='42501';
  end if;
  return new;
end $$;
drop trigger immutable_plan on luna_retention.plan;
create trigger immutable_plan before update or delete on luna_retention.plan
  for each row execute function luna_retention.reschedule_plan_guard();

create function luna_retention.reschedule_empty_pilot(
  p_capture_policy_id uuid,p_worker_approval_id text,p_starts_at timestamptz,p_expires_at timestamptz
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,luna_capture,luna_hosted,luna_retention
set lock_timeout='2s' as $$
declare c luna_capture.policy%rowtype; w luna_hosted.policy%rowtype; plan_row luna_retention.plan%rowtype;
  new_purge_after timestamptz;
begin
  select * into w from luna_hosted.policy where singleton for update;
  if not found or w.approval_id<>p_worker_approval_id then raise exception 'worker approval mismatch'; end if;
  select * into c from luna_capture.policy where id=p_capture_policy_id for update;
  if not found then raise exception 'capture policy missing'; end if;
  select * into plan_row from luna_retention.plan where singleton for update;
  if not found or plan_row.capture_policy_id<>p_capture_policy_id
     or plan_row.worker_approval_id<>p_worker_approval_id then raise exception 'retention plan mismatch'; end if;

  if c.schedule_revision<>0 or w.schedule_revision<>0 or plan_row.schedule_revision<>0
    or p_capture_policy_id<>'a55b0af0-451a-4c4c-a9d4-e32d27811760'::uuid
    or p_worker_approval_id<>'c7dc6d28-c834-47aa-abec-ce18c5167ce9'
    or c.applet_id<>'tJVuzREr' or c.source_account<>'CcCMiddleton'
    or not c.enabled or c.stopped or c.attempts<>0 or c.receipts<>0 or c.retained_bytes<>0
    or c.max_attempts<>10 or c.max_receipts<>1 or c.max_bytes<>65536
    or w.enabled or w.stopped or w.max_calls<>1 or w.cap_nano_usd<>1000000000
    or w.prior_exposure_nano_usd<>269790750
    or row(c.starts_at,c.expires_at) is distinct from row('2026-11-06T00:00:00Z'::timestamptz,'2026-11-06T01:00:00Z'::timestamptz)
    or plan_row.purge_after<>'2026-11-13T00:00:00Z'::timestamptz
    or exists(select 1 from luna_retention.reschedule_receipt where capture_policy_id=p_capture_policy_id)
    or p_starts_at is null or p_expires_at is null or not isfinite(p_starts_at) or not isfinite(p_expires_at)
    or p_starts_at<clock_timestamp()+interval '10 minutes' or p_starts_at<c.expires_at
    or p_expires_at<=p_starts_at or p_expires_at>p_starts_at+interval '1 hour'
    or row(w.starts_at,w.expires_at) is distinct from row(c.starts_at,c.expires_at)
    or plan_row.purge_after<>c.starts_at+interval '7 days'
    or not luna_retention.reschedule_guard_empty() then
    raise exception 'pilot is not eligible for one-time empty reschedule' using errcode='42501';
  end if;
  new_purge_after:=p_starts_at+interval '7 days';
  if new_purge_after<p_expires_at+interval '1 hour' then raise exception 'retention deadline too early'; end if;

  insert into luna_retention.reschedule_context(transaction_id,capture_policy_id,worker_approval_id,starts_at,expires_at,purge_after)
    values(txid_current(),p_capture_policy_id,p_worker_approval_id,p_starts_at,p_expires_at,new_purge_after);
  update luna_capture.policy set starts_at=p_starts_at,expires_at=p_expires_at,schedule_revision=1 where id=p_capture_policy_id;
  update luna_hosted.policy set starts_at=p_starts_at,expires_at=p_expires_at,schedule_revision=1 where singleton;
  update luna_retention.plan set purge_after=new_purge_after,schedule_revision=1 where singleton;
  insert into luna_retention.reschedule_receipt(capture_policy_id,worker_approval_id,
    old_capture_starts_at,old_capture_expires_at,new_capture_starts_at,new_capture_expires_at,
    old_worker_starts_at,old_worker_expires_at,new_worker_starts_at,new_worker_expires_at,
    old_purge_after,new_purge_after,changed_by)
  values(p_capture_policy_id,p_worker_approval_id,c.starts_at,c.expires_at,p_starts_at,p_expires_at,
    w.starts_at,w.expires_at,p_starts_at,p_expires_at,plan_row.purge_after,new_purge_after,session_user);
  delete from luna_retention.reschedule_context where transaction_id=txid_current();
  return jsonb_build_object('status','rescheduled','capturePolicyId',p_capture_policy_id,
    'workerApprovalId',p_worker_approval_id,'startsAt',p_starts_at,'expiresAt',p_expires_at,
    'purgeAfter',new_purge_after,'scheduleRevision',1);
end $$;
revoke all on function luna_retention.reschedule_empty_pilot(uuid,text,timestamptz,timestamptz)
  from public,anon,authenticated,service_role;
revoke all on function luna_retention.reschedule_plan_guard() from public,anon,authenticated,service_role;

commit;
