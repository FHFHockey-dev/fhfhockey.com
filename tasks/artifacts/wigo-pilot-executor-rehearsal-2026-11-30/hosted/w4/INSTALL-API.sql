-- Candidate only (W-4: Data API identity, per-slot limits, dispatch log). Install private controls and role-specific
-- privileges as the intended pg_cron principal. Then apply READER-API.sql; QUAL.sql only for a qualification run.
begin;

create role wigo_pilot_control nologin noinherit;
create role wigo_pilot_reader nologin noinherit;
-- No default_transaction_read_only: the reader's functions write their permit, then switch to read only.
alter role wigo_pilot_reader set default_transaction_isolation = 'read committed';
alter role wigo_pilot_reader set statement_timeout = '8s';
alter role wigo_pilot_reader set timezone = 'UTC';
alter role wigo_pilot_control set statement_timeout = '3s';
alter role wigo_pilot_control set lock_timeout = '1s';
alter role wigo_pilot_control set timezone = 'UTC';
grant wigo_pilot_reader, wigo_pilot_control to authenticator;
-- Source access moved to wigo_pilot_audit_owner in READER-API.sql (delta a).
create schema wigo_pilot;
revoke all on schema wigo_pilot from public;
grant usage on schema wigo_pilot to wigo_pilot_control;

create table wigo_pilot.run (
  singleton boolean primary key default true check (singleton),
  state text not null default 'held' check (state in ('held','active','finished','stopped')),
  job_id bigint not null unique,
  cron_user name not null,
  terminal_reason text,
  terminal_at timestamptz,
  scheduler_disable_failed boolean not null default false
);

create table wigo_pilot.slots (
  day_number integer primary key check (day_number between 1 and 7),
  scheduled_at timestamptz unique not null,
  state text not null default 'pending' check (state in ('pending','enqueued','started','ok','skipped','failed')),
  dispatch_id uuid unique,
  cron_run_id bigint unique,
  cron_pid integer,
  request_id bigint unique,
  dispatched_at timestamptz,
  claimed_at timestamptz,
  finished_at timestamptz,
  app_receipt jsonb,
  enroll_limit smallint not null default 0 check (enroll_limit between 0 and 2),
  witness boolean not null default false check (not witness or enroll_limit = 0)
);

-- f: the exact signed request each dispatch sent (owner-only). Lets a qualification replay be byte-identical.
create table wigo_pilot.dispatch_log (
  day_number integer primary key references wigo_pilot.slots (day_number),
  dispatch_id uuid unique not null,
  body jsonb not null,
  signature text not null check (signature ~ '^[0-9a-f]{64}$'),
  request_id bigint not null,
  sent_at timestamptz not null
);

revoke all on all tables in schema wigo_pilot from public, wigo_pilot_control;

create function wigo_pilot.utc(t timestamptz) returns text
language sql immutable strict set search_path = '' as $$
  select to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

create function wigo_pilot.end_run(p_reason text) returns void
language plpgsql set search_path = '' as $$
declare job bigint;
begin
  update wigo_pilot.run
  set state = case when p_reason is null then 'finished' else 'stopped' end,
      terminal_reason = p_reason, terminal_at = clock_timestamp()
  where state in ('held','active')
  returning job_id into job;
  if found then
    begin
      perform cron.alter_job(job, active := false);
    exception when others then
      update wigo_pilot.run set scheduler_disable_failed = true where job_id = job;
    end;
  end if;
end
$$;

create function wigo_pilot.tick() returns text
language plpgsql set search_path = '' set lock_timeout = '2s' as $$
declare
  pilot wigo_pilot.run%rowtype;
  slot wigo_pilot.slots%rowtype;
  entry_at timestamptz := clock_timestamp();
  search_until timestamptz;
  matches integer;
  run_id bigint;
  fence uuid;
  request bigint;
  secret text;
  signature text;
  scheduled text;
  body jsonb;
begin
  select * into pilot from wigo_pilot.run for update;
  if not found or pilot.state <> 'active' then return 'inactive'; end if;
  if session_user <> pilot.cron_user then return 'scheduler_principal_mismatch'; end if;

  select * into slot from wigo_pilot.slots d
  where statement_timestamp() between d.scheduled_at and d.scheduled_at + interval '60 seconds';
  if not found then
    if exists (select 1 from wigo_pilot.slots d
      where (d.state = 'pending' and d.scheduled_at + interval '60 seconds' < clock_timestamp())
        or (d.state in ('enqueued','started') and d.scheduled_at + interval '90 seconds' < clock_timestamp())) then
      perform wigo_pilot.end_run('missed_slot');
    end if;
    return 'outside_slot';
  end if;

  if slot.state <> 'pending' or exists (select 1 from wigo_pilot.slots d
    where d.day_number < slot.day_number and d.state not in ('ok','skipped')) then
    perform wigo_pilot.end_run('duplicate_or_incomplete_predecessor');
    return 'duplicate_or_incomplete_predecessor';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    perform wigo_pilot.end_run('scheduler_isolation_guard');
    return 'scheduler_isolation_guard';
  end if;

  -- A hosted libpq launcher may publish the running row after the command starts.
  search_until := least(entry_at + interval '500 ms', slot.scheduled_at + interval '60 seconds');
  for i in 1..21 loop
    select count(*)::integer, min(r.runid) into matches, run_id
    from cron.job_run_details r
    where r.jobid = pilot.job_id and r.job_pid = pg_backend_pid()
      and r.username = pilot.cron_user and r.status = 'running' and r.end_time is null
      and r.start_time between slot.scheduled_at and slot.scheduled_at + interval '60 seconds';
    exit when matches <> 0 or clock_timestamp() >= search_until;
    perform pg_sleep(least(0.025, greatest(0, extract(epoch from search_until - clock_timestamp()))));
  end loop;
  if matches <> 1 or run_id is null or clock_timestamp() > search_until then
    perform wigo_pilot.end_run('scheduler_run_unproven');
    return 'scheduler_run_unproven';
  end if;

  fence := gen_random_uuid();
  scheduled := wigo_pilot.utc(slot.scheduled_at);
  body := jsonb_build_object('dispatchId', fence, 'dayNumber', slot.day_number, 'scheduledAt', scheduled);
  begin
    select case when count(*) = 1 then min(v.decrypted_secret) end into secret
    from vault.decrypted_secrets v where v.name = 'wigo_pilot_dispatch_secret';
    if secret is null or secret !~ '^[!-~]{32,}$' then
      raise exception 'dispatch secret unavailable';
    end if;
    signature := encode(extensions.hmac(convert_to(concat_ws(E'\n', 'wigo-pilot-v1',
      fence::text, slot.day_number::text, scheduled), 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'hex');
    if clock_timestamp() > slot.scheduled_at + interval '60 seconds' then
      raise exception 'dispatch outside slot';
    end if;
    request := net.http_post(
      url := 'https://fhfhockey.com/api/internal/wigo-accuracy-pilot',
      body := body,
      headers := jsonb_build_object('Content-Type', 'application/json', 'X-WiGO-Pilot-Signature', signature),
      timeout_milliseconds := 55000
    );
    if request is null then raise exception 'request identity unavailable'; end if;
    insert into wigo_pilot.dispatch_log values (slot.day_number, fence, body, signature, request, clock_timestamp());
    update wigo_pilot.slots
    set state = 'enqueued', dispatch_id = fence, cron_run_id = run_id, cron_pid = pg_backend_pid(),
        request_id = request, dispatched_at = clock_timestamp()
    where day_number = slot.day_number;
    if slot.day_number = 7 then
      perform cron.alter_job(pilot.job_id, active := false);
    end if;
  exception when others then
    -- Failed queue/ledger writes roll back together. Never retry an ambiguous enqueue.
    perform wigo_pilot.end_run('dispatch_failed');
    return 'dispatch_failed';
  end;
  return 'enqueued';
end
$$;

create function wigo_pilot.begin_slot(p_dispatch uuid, p_day integer, p_slot timestamptz) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '2s' as $$
declare
  pilot wigo_pilot.run%rowtype;
  slot wigo_pilot.slots%rowtype;
  history jsonb;
  receipt jsonb;
begin
  select * into pilot from wigo_pilot.run for update;
  if not found or pilot.state <> 'active' then return jsonb_build_object('status','inactive'); end if;
  select * into slot from wigo_pilot.slots d where d.dispatch_id = p_dispatch;
  if not found or slot.day_number is distinct from p_day or slot.scheduled_at is distinct from p_slot then
    return jsonb_build_object('status','binding_mismatch');
  end if;
  if slot.state <> 'enqueued' then
    perform wigo_pilot.end_run('duplicate_delivery');
    return jsonb_build_object('status','duplicate');
  end if;
  if clock_timestamp() not between slot.scheduled_at and slot.scheduled_at + interval '60 seconds' then
    perform wigo_pilot.end_run('delivery_outside_slot');
    return jsonb_build_object('status','outside_slot');
  end if;
  if exists (select 1 from wigo_pilot.slots d
    where d.day_number < p_day and d.state not in ('ok','skipped')) then
    perform wigo_pilot.end_run('incomplete_predecessor');
    return jsonb_build_object('status','incomplete_predecessor');
  end if;
  if (select coalesce(sum(octet_length((d.app_receipt -> 'read')::text) + 2), 0)
    from wigo_pilot.slots d where d.day_number < p_day and d.state = 'ok') > 1048576 then
    perform wigo_pilot.end_run('history_cap');
    return jsonb_build_object('status','history_cap');
  end if;
  select coalesce(jsonb_agg(d.app_receipt -> 'read' order by d.day_number),'[]'::jsonb) into history
  from wigo_pilot.slots d where d.day_number < p_day and d.state = 'ok';
  receipt := jsonb_build_object('status','claimed','dispatchId',p_dispatch,'dayNumber',p_day,
    'scheduledAt',wigo_pilot.utc(p_slot),'jobId',pilot.job_id::text,'cronRunId',slot.cron_run_id::text,
    'requestId',slot.request_id::text,'history',history,'completedDays',p_day - 1,
    'enrollLimit',slot.enroll_limit,'witness',slot.witness,
    'schedule',(select jsonb_agg(wigo_pilot.utc(d.scheduled_at) order by d.day_number) from wigo_pilot.slots d),
    'limits',(select jsonb_agg(d.enroll_limit order by d.day_number) from wigo_pilot.slots d),
    'manifestSha256',(select encode(sha256(convert_to(string_agg(d.day_number::text || '|' ||
       wigo_pilot.utc(d.scheduled_at) || '|' || d.enroll_limit::text || '|' || d.witness::text, ',' order by d.day_number),
       'UTF8')), 'hex') from wigo_pilot.slots d));
  if octet_length(receipt::text) > 1048576 then
    perform wigo_pilot.end_run('history_cap');
    return jsonb_build_object('status','history_cap');
  end if;
  if clock_timestamp() not between slot.scheduled_at and slot.scheduled_at + interval '60 seconds' then
    perform wigo_pilot.end_run('delivery_outside_slot');
    return jsonb_build_object('status','outside_slot');
  end if;
  update wigo_pilot.slots set state = 'started', claimed_at = clock_timestamp() where day_number = p_day;
  return receipt;
end
$$;

create function wigo_pilot.uint(p_value jsonb, p_max integer) returns boolean
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_value) = 'number' then
    (p_value #>> '{}')::numeric between 0 and p_max
      and trunc((p_value #>> '{}')::numeric) = (p_value #>> '{}')::numeric
    else false end
$$;

create function wigo_pilot.valid_cost(p_cost jsonb, p_max_bytes integer) returns boolean
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_cost) = 'object' then
    p_cost - array['selectsAttempted','providerRequests','returnedBytes','latencyMs','outcome'] = '{}'::jsonb
    and wigo_pilot.uint(p_cost -> 'selectsAttempted', 1)
    and wigo_pilot.uint(p_cost -> 'providerRequests', 0)
    and wigo_pilot.uint(p_cost -> 'returnedBytes', p_max_bytes)
    and wigo_pilot.uint(p_cost -> 'latencyMs', 90000)
    and jsonb_typeof(p_cost -> 'outcome') = 'string'
    and (p_cost ->> 'outcome') ~ '^[A-Za-z0-9_-]{1,64}$'
  else false end
$$;

create function wigo_pilot.finish_slot(p_dispatch uuid, p_day integer, p_receipt jsonb) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '2s' as $$
declare
  pilot wigo_pilot.run%rowtype;
  slot wigo_pilot.slots%rowtype;
  outcome text := p_receipt ->> 'status';
  read_entry jsonb := p_receipt -> 'read';
  cost jsonb := coalesce(p_receipt -> 'cost', read_entry -> 'cost');
  counts jsonb := read_entry #> '{payload,counts}';
  enrollment_limit integer;
  valid boolean;
begin
  select * into pilot from wigo_pilot.run for update;
  if not found or pilot.state not in ('active','stopped') then return jsonb_build_object('status','inactive'); end if;
  select * into slot from wigo_pilot.slots d where d.dispatch_id = p_dispatch;
  enrollment_limit := slot.enroll_limit;
  if pilot.state = 'stopped' then
    if found and slot.day_number = p_day and slot.state = 'started' and slot.app_receipt is null
      and clock_timestamp() between slot.claimed_at and slot.scheduled_at + interval '90 seconds'
      and outcome in ('ok','skipped','failed') and octet_length(p_receipt::text) <= 1056768
      and wigo_pilot.valid_cost(cost, 2147483647) then
      update wigo_pilot.slots set state = 'failed', finished_at = clock_timestamp(),
        app_receipt = jsonb_build_object('status','failed','reason','run_stopped_in_flight',
          'cost',jsonb_set(cost,'{outcome}','"failed"'::jsonb),'transportOutcome',cost ->> 'outcome')
      where day_number = p_day;
      return jsonb_build_object('status','stopped_cost_recorded');
    end if;
    return jsonb_build_object('status','inactive');
  end if;
  if not found or slot.day_number is distinct from p_day then return jsonb_build_object('status','binding_mismatch'); end if;
  if slot.state <> 'started' then
    perform wigo_pilot.end_run('duplicate_or_unclaimed_finish');
    return jsonb_build_object('status','duplicate_or_unclaimed');
  end if;
  if clock_timestamp() not between slot.claimed_at and slot.scheduled_at + interval '90 seconds' then
    perform wigo_pilot.end_run('finish_outside_slot');
    return jsonb_build_object('status','outside_slot');
  end if;

  valid := jsonb_typeof(p_receipt) = 'object'
    and octet_length(p_receipt::text) <= 1056768
    and (p_receipt -> 'reason' is null or
      (jsonb_typeof(p_receipt -> 'reason') = 'string' and length(p_receipt ->> 'reason') <= 256))
    and (cost is null or wigo_pilot.valid_cost(cost, case when outcome = 'failed' then 2147483647 else 1048576 end));

  case outcome
    when 'ok' then
      valid := valid and jsonb_typeof(read_entry) = 'object'
        and read_entry -> 'dayNumber' = to_jsonb(p_day)
        and read_entry ->> 'scheduledAt' = wigo_pilot.utc(slot.scheduled_at)
        and read_entry -> 'newLimit' = to_jsonb(enrollment_limit)
        and read_entry -> 'cost' = cost
        and cost -> 'selectsAttempted' = '1'::jsonb
        and cost ->> 'outcome' = 'received'
        and case when jsonb_typeof(read_entry -> 'pending') = 'array' then
          jsonb_array_length(read_entry -> 'pending') + enrollment_limit <= 6 else false end
        and jsonb_typeof(read_entry -> 'payload') = 'object'
        and octet_length((read_entry -> 'payload')::text) <= 1048576
        and not ((read_entry -> 'payload') ? 'stop')
        and wigo_pilot.uint(counts -> 'games', 6)
        and wigo_pilot.uint(counts -> 'pins', 36)
        and wigo_pilot.uint(counts -> 'source_lines', 1200)
        and wigo_pilot.uint(counts -> 'stored_rows', 720);
    when 'skipped' then
      valid := valid and enrollment_limit = 0 and not slot.witness and read_entry is null
        and (cost is null or cost -> 'selectsAttempted' = '0'::jsonb);
    when 'failed' then
      valid := valid and read_entry is null;
    else valid := false;
  end case;

  if valid is not true then
    update wigo_pilot.slots set state = 'failed', finished_at = clock_timestamp(),
      app_receipt = jsonb_build_object('status','failed','reason','invalid_terminal_envelope')
    where day_number = p_day;
    perform wigo_pilot.end_run('invalid_terminal_envelope');
    return jsonb_build_object('status','invalid_terminal_envelope');
  end if;
  update wigo_pilot.slots set state = outcome, finished_at = clock_timestamp(), app_receipt = p_receipt
  where day_number = p_day;
  if outcome = 'failed' then
    perform wigo_pilot.end_run('application_failure');
  elsif p_day = 7 then
    perform wigo_pilot.end_run(null);
  end if;
  return jsonb_build_object('status','finished');
end
$$;

revoke all on all functions in schema wigo_pilot from public, wigo_pilot_control;
grant execute on function wigo_pilot.begin_slot(uuid, integer, timestamptz),
  wigo_pilot.finish_slot(uuid, integer, jsonb) to wigo_pilot_control;

commit;
