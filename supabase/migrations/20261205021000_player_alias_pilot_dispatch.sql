-- An operator can arm one exact pending decision. Runtime can inspect the permit,
-- and only the scoped claim can turn it into a lease and a durable receipt.
begin;

create table public.player_alias_pending_pilot (
  singleton boolean primary key default true check (singleton),
  approval_id uuid not null,
  decision_id uuid not null,
  reviewer_id text not null check (btrim(reviewer_id) <> ''),
  player_id bigint not null check (player_id > 0),
  expires_at timestamptz not null check (isfinite(expires_at)),
  targets jsonb not null check (
    case when jsonb_typeof(targets) = 'array' then jsonb_array_length(targets) between 1 and 2 else false end
  )
);
alter table public.player_alias_pending_pilot enable row level security;
revoke all on public.player_alias_pending_pilot from public, anon, authenticated, service_role;
grant select on public.player_alias_pending_pilot to service_role;

-- Always present, even with no permit. Locking an updated tuple under an older
-- repeatable snapshot fails instead of interpreting an invisible permit as disarmed.
create table public.player_alias_pilot_epoch (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0 check (revision>=0)
);
insert into public.player_alias_pilot_epoch default values;
alter table public.player_alias_pilot_epoch enable row level security;
revoke all on public.player_alias_pilot_epoch from public, anon, authenticated, service_role;

create function public.alias_review_lock_pilot_epoch() returns void
language plpgsql volatile security definer set search_path='' as $$
begin
  perform from public.player_alias_pilot_epoch where singleton for share nowait;
  if not found then raise object_not_in_prerequisite_state using message='Pilot fence is unavailable'; end if;
end $$;

-- The lease and audit triggers need the effective current_user, so they remain
-- SECURITY INVOKER. The permit/claim share the same owner at migration time.
create function public.alias_review_guard_pilot_event() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if current_user <> pg_get_userbyid((select relowner from pg_class
      where oid='public.player_alias_pending_pilot'::regclass)) then
    raise insufficient_privilege using message='Pilot dispatch receipts require the scoped claim';
  end if;
  return new;
end $$;
create trigger alias_review_guard_pilot_event before insert on public.player_alias_review_events
for each row when (new.kind='pilot_dispatched' or new.effect_key like 'pilot-dispatch:%')
execute function public.alias_review_guard_pilot_event();

create function public.alias_review_guard_pilot_job() returns trigger
language plpgsql security invoker set search_path='' as $$
declare permit public.player_alias_pending_pilot; archived uuid;
begin
  -- Ordinary attribution and other queues never enter this trigger. Historical
  -- decision ownership is immutable, and continues using its original worker.
  select d.id into archived from public.player_alias_review_decisions d
    where new.job_key='alias-decision:'||d.id and d.scope='history';
  if found and (new.payload->>'decisionId'=archived::text
      or (tg_op='INSERT' and not (new.payload ? 'decisionId'))) then return new; end if;

  -- Stable unarmed snapshots keep the original lease behavior in every isolation level.
  -- Propagate serialization_failure if this snapshot can no longer read the epoch.
  begin
    perform public.alias_review_lock_pilot_epoch();
  exception when lock_not_available then
    return null;
  end;
  select * into permit from public.player_alias_pending_pilot where singleton;
  if not found then return new; end if;

  if current_user=pg_get_userbyid((select relowner from pg_class where oid='public.player_alias_pending_pilot'::regclass))
    and new.job_key='alias-decision:'||permit.decision_id and new.payload->>'decisionId'=permit.decision_id::text
    and new.attempts=1 and new.lease_expires_at<=permit.expires_at and new.lease_expires_at>clock_timestamp() and exists (
      select from public.player_alias_review_events e where e.effect_key='pilot-dispatch:'||permit.approval_id
        and e.kind='pilot_dispatched' and e.decision_id=permit.decision_id and e.data->>'owner'=new.owner::text
        and e.data->>'transaction'=pg_current_xact_id()::text
        and (e.data->>'leaseUntil')::timestamptz=new.lease_expires_at)
  then return new; end if;
  return null;
end $$;
create trigger alias_review_guard_pilot_job before insert or update on public.tweet_pipeline_jobs
for each row when (new.status='running' and new.job_key like 'alias-decision:%')
execute function public.alias_review_guard_pilot_job();

create function public.alias_review_guard_pilot_change() returns trigger
language plpgsql security invoker set search_path='' as $$
declare lease record;
begin
  -- Ordinary claims lock the epoch without updating it. Read the leases from a
  -- fresh snapshot after taking the exclusive lock, even when the epoch is unchanged.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise feature_not_supported using message='Pilot permit changes require read committed';
  end if;
  perform from public.player_alias_pilot_epoch where singleton for no key update nowait;
  if not found then raise object_not_in_prerequisite_state using message='Pilot fence is unavailable'; end if;
  -- Include empty/expired clocks in the lock check. A worker can already own
  -- an expired row inside its last transaction, even though it cannot renew it.
  for lease in select j.lease_expires_at from public.tweet_pipeline_jobs j
    join public.player_alias_review_decisions d on j.job_key='alias-decision:'||d.id
    where d.scope='pending' and j.status='running' for update of j nowait
  loop
    if lease.lease_expires_at is null or lease.lease_expires_at>clock_timestamp() then
      raise lock_not_available using message='A pending worker lease is live';
    end if;
  end loop;
  update public.player_alias_pilot_epoch set revision=revision+1 where singleton;
  if tg_op='TRUNCATE' then return null; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger alias_review_guard_pilot_change before insert or update or delete
on public.player_alias_pending_pilot for each row execute function public.alias_review_guard_pilot_change();
create trigger alias_review_guard_pilot_truncate before truncate
on public.player_alias_pending_pilot for each statement execute function public.alias_review_guard_pilot_change();

create function public.alias_review_claim_pilot(p_owner uuid, p_approval uuid, p_decision uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  permit public.player_alias_pending_pilot;
  approved public.player_alias_review_decisions;
  draft public.player_alias_review_previews;
  job public.tweet_pipeline_jobs;
  target public.player_alias_review_targets;
  queued public.lineup_unresolved_player_names;
  original jsonb; reader jsonb; news jsonb; lines jsonb;
  frozen_targets jsonb := '[]'; snapshots jsonb := '[]'; claimed_targets jsonb := '[]'; guards jsonb := '[]';
  lease_until timestamptz;
begin
  if p_owner is null or p_approval is null or p_decision is null then return jsonb_build_object('status','unauthorized'); end if;
  perform from public.player_alias_pilot_epoch where singleton for no key update nowait;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  select * into permit from public.player_alias_pending_pilot where singleton;
  if not found or permit.approval_id<>p_approval or permit.decision_id<>p_decision then
    return jsonb_build_object('status','unauthorized');
  end if;
  if exists (select from public.player_alias_review_events e where e.effect_key='pilot-dispatch:'||p_approval
      or (e.decision_id=p_decision and e.kind='pilot_dispatched')) then
    return jsonb_build_object('status','duplicate');
  end if;
  if permit.expires_at<=clock_timestamp() then return jsonb_build_object('status','stale'); end if;

  -- Child target FK inserts take KEY SHARE here. Prevent phantoms through claim.
  select * into approved from public.player_alias_review_decisions where id=p_decision for update nowait;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  if approved.scope<>'pending' or approved.mode<>'apply' or approved.alias_id is not null or approved.supersedes is not null
    or approved.actor->>'kind' is distinct from 'admin' or approved.actor->>'id' is distinct from permit.reviewer_id
    or approved.player_id is distinct from permit.player_id
    or exists (select from public.player_alias_rule_versions v where v.decision_id=p_decision) then
    return jsonb_build_object('status','stale');
  end if;
  select * into draft from public.player_alias_review_previews where id=approved.preview_id for share nowait;
  if not found or draft.actor<>approved.actor or draft.request->>'scope' is distinct from 'pending'
    or draft.request->>'mode' is distinct from 'apply' or draft.request->>'playerId' is distinct from permit.player_id::text
    or draft.manifest->'complete' is distinct from 'true'::jsonb
    or draft.manifest->>'idempotencyKey' is distinct from approved.idempotency_key::text
    or jsonb_typeof(draft.manifest->'targets') is distinct from 'array'
    or approved.created_at<draft.created_at or approved.created_at>draft.expires_at then
    return jsonb_build_object('status','stale');
  end if;
  if draft.manifest->'total' is distinct from to_jsonb(jsonb_array_length(draft.manifest->'targets')) then
    return jsonb_build_object('status','stale');
  end if;

  select * into job from public.tweet_pipeline_jobs where job_key='alias-decision:'||p_decision for update nowait;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  if job.status='running' and (job.lease_expires_at is null or job.lease_expires_at>clock_timestamp()) then
    return jsonb_build_object('status','busy');
  end if;
  if job.status<>'pending' or job.owner is not null or job.lease_expires_at is not null or job.attempts<>0
    or job.payload->>'decisionId' is distinct from p_decision::text or job.next_attempt_at>clock_timestamp() then
    return jsonb_build_object('status','stale');
  end if;

  for target in select t.* from public.player_alias_review_targets t where decision_id=p_decision
    order by id limit 3 for update of t nowait
  loop
    original:=target.frozen->'original';
    if jsonb_array_length(snapshots)=2 or target.state<>'queued' or target.generation<>1 or target.attempts<>0
      or target.serviced_at is not null or target.prior_row is not null or target.written_row is not null
      or target.correction_id is not null or target.due_at>clock_timestamp() or target.queue_id is null
      or target.frozen->>'queueId' is distinct from target.queue_id::text
      or target.frozen->>'key' is distinct from target.target_key or target.frozen->>'classification' is distinct from 'eligible'
      or jsonb_typeof(original) is distinct from 'object' or nullif(original->>'captureKey','') is null
      or nullif(original->>'originalId','') is null
      or jsonb_typeof(target.frozen->'guards') is distinct from 'array'
      or jsonb_typeof(target.frozen->'readers') is distinct from 'array' then
      return jsonb_build_object('status','stale');
    end if;
    if not exists (select from jsonb_array_elements(target.frozen->'guards') g
        where g->>'table'=case original->>'family' when 'general' then 'line_source_snapshots' when 'ccc' then 'lines_ccc' end
          and (g#>>'{where,capture_key}'=original->>'captureKey'
            or g#>>'{where,tweet_id}' in (original->>'originalId',original->>'carrierId')
            or g#>>'{where,quoted_tweet_id}'=original->>'originalId'))
      or jsonb_array_length(target.frozen->'readers')<>2 then return jsonb_build_object('status','stale'); end if;
    select r into news from jsonb_array_elements(target.frozen->'readers') r where r->>'surface'='news';
    select r into lines from jsonb_array_elements(target.frozen->'readers') r where r->>'surface'='lines';
    if news->>'outcome' is distinct from 'change' or news#>>'{expected,audience}' is distinct from 'published'
      or news#>>'{expected,after,subject,eventAfter,playerId}' is distinct from permit.player_id::text
      or news#>>'{expected,after,subject,linkAfter,player_id}' is distinct from permit.player_id::text
      or lines->>'outcome' is distinct from 'not_applicable'
      or coalesce(lines#>'{expected,after}','null'::jsonb)<>'null'::jsonb
      then return jsonb_build_object('status','stale'); end if;
    if jsonb_typeof(news->'guards') is distinct from 'array' or jsonb_typeof(lines->'guards') is distinct from 'array'
      then return jsonb_build_object('status','stale'); end if;
    if not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='news_feed_items' and (
          (g#>'{where,original_tweet_id}') @> to_jsonb(original->>'originalId')
          or (g#>'{where,source_tweet_id}') @> to_jsonb(original->>'originalId')
          or g#>>'{where,id}'=news->>'key'))
      or not exists (select from jsonb_array_elements(lines->'guards') g where g->>'table'='line_source_captures'
          and (g#>'{where,original_identity}') @> to_jsonb(original->>'originalId'))
      then return jsonb_build_object('status','stale'); end if;
    for reader in select value from jsonb_array_elements(target.frozen->'readers') loop
      if jsonb_typeof(reader->'guards') is distinct from 'array' then return jsonb_build_object('status','stale'); end if;
      if jsonb_array_length(reader->'guards')=0 then return jsonb_build_object('status','stale'); end if;
      guards:=guards||(reader->'guards');
    end loop;
    guards:=guards||(target.frozen->'guards');
    select * into queued from public.lineup_unresolved_player_names where id=target.queue_id for update nowait;
    if not found or queued.status<>'pending' or queued.resolved_player_id is not null or queued.resolved_alias_id is not null
      or queued.updated_at is distinct from (target.frozen->>'revision')::timestamptz
      or exists (select from jsonb_array_elements(snapshots) s where s->>'queueId'=queued.id::text) then
      return jsonb_build_object('status','stale');
    end if;
    snapshots:=snapshots||jsonb_build_array(jsonb_build_object('id',target.id,'queueId',target.queue_id,'generation',target.generation,
      'revision',target.frozen->>'revision','frozenSha256',encode(sha256(convert_to(target.frozen::text,'UTF8')),'hex')));
    frozen_targets:=frozen_targets||jsonb_build_array(target.frozen);
    claimed_targets:=claimed_targets||jsonb_build_array(to_jsonb(target));
  end loop;
  if snapshots is distinct from (select jsonb_agg(s order by s->>'id') from jsonb_array_elements(permit.targets) s)
    or (select jsonb_agg(t order by t->>'key') from jsonb_array_elements(frozen_targets) t) is distinct from (
      select jsonb_agg(t order by t->>'key') from jsonb_array_elements(draft.manifest->'targets') t where t->>'classification'='eligible')
  then return jsonb_build_object('status','stale'); end if;

  perform public.alias_review_check_guards(guards);
  lease_until:=least(permit.expires_at,clock_timestamp()+interval '5 minutes');
  if lease_until<=clock_timestamp() then return jsonb_build_object('status','stale'); end if;

  insert into public.player_alias_review_events(effect_key,decision_id,kind,data)
    values('pilot-dispatch:'||p_approval,p_decision,'pilot_dispatched',jsonb_build_object(
      'approvalId',p_approval,'owner',p_owner,'transaction',pg_current_xact_id()::text,'leaseUntil',lease_until))
    on conflict (effect_key) do nothing;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  update public.tweet_pipeline_jobs set status='running',owner=p_owner,lease_expires_at=lease_until,
    attempts=attempts+1,updated_at=clock_timestamp() where job_key=job.job_key;
  if not found then
    if lease_until<=clock_timestamp() then raise serialization_failure using message='Pilot permit expired before lease assignment'; end if;
    raise object_not_in_prerequisite_state using message='Pilot lease was not assigned';
  end if;
  return jsonb_build_object('status','claimed','job',jsonb_build_object('key',job.job_key,'decision',to_jsonb(approved),'targets',claimed_targets));
exception
  when lock_not_available or deadlock_detected then return jsonb_build_object('status','busy');
  when serialization_failure then return jsonb_build_object('status','stale');
  when others then return jsonb_build_object('status','unavailable');
end $$;

revoke all on function public.alias_review_lock_pilot_epoch(), public.alias_review_guard_pilot_event(), public.alias_review_guard_pilot_job(),
  public.alias_review_guard_pilot_change(), public.alias_review_claim_pilot(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.alias_review_lock_pilot_epoch(), public.alias_review_claim_pilot(uuid,uuid,uuid) to service_role;

commit;
