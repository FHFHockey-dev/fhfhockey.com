-- Local-only production migration candidate. Do not apply until independent review closes.
-- This narrow patch raises the reservation ceiling from 233m to 234m nano-USD.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';

do $$ declare definition text; begin
  if exists (select 1 from luna_hosted.attempts)
    or exists (select 1 from luna_retention.attempt_tombstones) then
    raise exception 'unexpected existing reservation rows; stop and review';
  end if;
  select pg_get_functiondef('luna_hosted.review_rpc(text,uuid,jsonb)'::regprocedure) into definition;
  if position('233000000' in definition) = 0 or position('234000000' in definition) <> 0 then
    raise exception 'review_rpc definition differs from expected 233m baseline';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='luna_hosted.attempts'::regclass
      and conname='attempts_reserved_nano_usd_check'
      and position('233000000' in pg_get_constraintdef(oid)) > 0
  ) or not exists (
    select 1 from pg_constraint
    where conrelid='luna_retention.attempt_tombstones'::regclass
      and conname='attempt_tombstones_reserved_nano_usd_check'
      and position('233000000' in pg_get_constraintdef(oid)) > 0
  ) then
    raise exception 'reservation constraints differ from expected 233m baseline';
  end if;
end $$;

alter table luna_hosted.attempts
  drop constraint attempts_reserved_nano_usd_check,
  add constraint attempts_reserved_nano_usd_check
    check (reserved_nano_usd = 234000000);
alter table luna_retention.attempt_tombstones
  drop constraint attempt_tombstones_reserved_nano_usd_check,
  add constraint attempt_tombstones_reserved_nano_usd_check
    check (reserved_nano_usd = 234000000);

create or replace function luna_hosted.review_rpc(p_action text, p_job_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, luna_hosted
set lock_timeout = '2s'
as $$
declare
  p luna_hosted.policy%rowtype; j luna_hosted.jobs%rowtype;
  s luna_hosted.sources%rowtype; a luna_hosted.attempts%rowtype;
  base jsonb := jsonb_build_object('version','luna-hosted-review-v1','jobId',p_job_id);
  exposure numeric; calls integer; target text; r jsonb; charge bigint;
begin
  if p_action is null or p_action not in ('claim','reserve','settle','uncertain','finish','hold')
    or jsonb_typeof(p_payload) is distinct from 'object' then
    return base || '{"status":"refused"}'::jsonb;
  end if;
  -- Shared row lock serializes admission and stop across every invocation/job.
  select * into p from luna_hosted.policy where singleton for update;
  if not found then return base || '{"status":"refused"}'::jsonb; end if;
  select * into j from luna_hosted.jobs where id = p_job_id for update;
  if not found or j.approval_id <> p.approval_id then return base || '{"status":"refused"}'::jsonb; end if;
  select * into a from luna_hosted.attempts where job_id = p_job_id;

  if p_action = 'hold' then
    update luna_hosted.policy set stopped = true where singleton;
    if j.state <> 'completed' then update luna_hosted.jobs set state = 'held' where id = j.id; end if;
    return base || '{"status":"held"}'::jsonb;
  elsif p_action = 'uncertain' then
    update luna_hosted.policy set stopped = true where singleton;
    update luna_hosted.attempts set state = 'uncertain', request_id = left(p_payload->>'requestId',200)
      where job_id = j.id and request_key = p_payload->>'key' and state = 'reserved';
    -- A lost settlement reply may already have committed. Never erase that receipt.
    return base || '{"status":"held"}'::jsonb;
  elsif p_action = 'settle' then
    r := (p_payload->>'receiptJson')::jsonb;
    if a.job_id is null or a.request_key is distinct from p_payload->>'key' or a.state not in ('reserved','settled')
      or r->>'endpoint' is distinct from 'responses' or jsonb_typeof(r->'body') is distinct from 'object'
      or r#>>'{body,model}' is distinct from 'gpt-6-luna'
      or octet_length(r::text) > 280000
      or jsonb_typeof(r->'chargeNanoUsd') is distinct from 'number' then
      return base || '{"status":"refused"}'::jsonb;
    end if;
    if (r->>'chargeNanoUsd')::numeric <> trunc((r->>'chargeNanoUsd')::numeric) then return base || '{"status":"refused"}'::jsonb; end if;
    charge := (r->>'chargeNanoUsd')::bigint;
    if charge < 0 or charge > a.reserved_nano_usd or (a.state = 'settled' and a.receipt_json is distinct from p_payload->>'receiptJson') then
      return base || '{"status":"refused"}'::jsonb;
    end if;
    update luna_hosted.attempts set state = 'settled', receipt_json = p_payload->>'receiptJson', charge_nano_usd = charge where job_id = j.id;
    return base || '{"status":"settled"}'::jsonb;
  elsif p_action = 'finish' then
    r := (p_payload->>'resultJson')::jsonb;
    if jsonb_typeof(r) is distinct from 'object' or octet_length(r::text) > 1500000
      or coalesce(r#>>'{review,status}' not in ('review_only','held'),true)
      or r#>'{review,canPublish}' is distinct from 'false'::jsonb
      or r#>'{review,canChangeStatus}' is distinct from 'false'::jsonb
      or r#>'{review,canWriteAliases}' is distinct from 'false'::jsonb
      or r#>'{review,canExecuteReplacement}' is distinct from 'false'::jsonb
      or (r->'candidate' <> 'null'::jsonb and r#>'{candidate,content,canApply}' is distinct from 'false'::jsonb) then
      return base || '{"status":"refused"}'::jsonb;
    end if;
    target := case when r#>>'{review,status}' = 'held' then 'held' else 'completed' end;
    if j.state in ('completed','held') then
      if j.result_json = p_payload->>'resultJson' then return base || jsonb_build_object('status',j.state); end if;
      return base || '{"status":"refused"}'::jsonb;
    end if;
    if j.state <> 'running' or (target = 'completed' and a.state is distinct from 'settled') then
      return base || '{"status":"refused"}'::jsonb;
    end if;
    update luna_hosted.jobs set state = target, result_json = p_payload->>'resultJson' where id = j.id;
    if target = 'held' then update luna_hosted.policy set stopped = true where singleton; end if;
    return base || jsonb_build_object('status',target);
  elsif p_action not in ('claim','reserve') then
    return base || '{"status":"refused"}'::jsonb;
  end if;

  if p_action = 'claim' and j.state in ('completed','held') then
    return base || jsonb_build_object('status',j.state);
  end if;
  if not p.enabled or p.stopped or clock_timestamp() < p.starts_at or clock_timestamp() >= p.expires_at then
    return base || '{"status":"refused"}'::jsonb;
  end if;
  if p_action = 'claim' then
    if j.state <> 'pending' or exists (select 1 from luna_hosted.jobs where state = 'running')
      or exists (select 1 from luna_hosted.attempts where state <> 'settled') then
      return base || '{"status":"refused"}'::jsonb;
    end if;
    select * into s from luna_hosted.sources where receipt_id = j.receipt_id;
    if not found then return base || '{"status":"refused"}'::jsonb; end if;
    update luna_hosted.jobs set state = 'running' where id = j.id;
    return base || jsonb_build_object('status','claimed','job',jsonb_build_object(
      'id',j.id,'inputJson',j.input_json,'inputHash',j.input_hash,'referenceHash',j.reference_hash,
      'receiptJson',s.receipt_json,'receiptHash',s.receipt_hash,'provenanceRef',s.provenance_ref));
  end if;
  if j.state <> 'running' or (p_payload->>'amountNanoUsd') is distinct from '234000000'
    or not coalesce(p_payload->>'key' ~ '^[a-f0-9]{64}$', false) then return base || '{"status":"refused"}'::jsonb; end if;
  if a.state = 'settled' and a.request_key = p_payload->>'key' then
    return base || jsonb_build_object('status','replay','receiptJson',a.receipt_json);
  end if;
  if a.job_id is not null or exists (select 1 from luna_hosted.attempts where state <> 'settled') then
    return base || '{"status":"refused"}'::jsonb;
  end if;
  -- Every attempt consumes its full reservation for the entire pilot, including
  -- settled attempts. Malformed/understated usage cannot create new spending room.
  select count(*), coalesce(sum(reserved_nano_usd),0)
    into calls, exposure from luna_hosted.attempts;
  if calls >= p.max_calls or exposure + p.prior_exposure_nano_usd + 234000000 > p.cap_nano_usd then
    return base || '{"status":"refused"}'::jsonb;
  end if;
  insert into luna_hosted.attempts values (j.id,p_payload->>'key',234000000,'reserved',null,null,null);
  return base || '{"status":"reserved"}'::jsonb;
end $$;

do $$ declare definition text; begin
  select pg_get_functiondef('luna_hosted.review_rpc(text,uuid,jsonb)'::regprocedure) into definition;
  if position('234000000' in definition) = 0 or position('233000000' in definition) <> 0 then
    raise exception 'review_rpc postcondition failed';
  end if;
  if not has_function_privilege('service_role','luna_hosted.review_rpc(text,uuid,jsonb)','EXECUTE') then
    raise exception 'service_role review_rpc grant missing after replace';
  end if;
end $$;
commit;

