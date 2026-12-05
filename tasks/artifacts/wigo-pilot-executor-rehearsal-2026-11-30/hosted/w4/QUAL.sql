-- WiGO 10.4 qualification only (W-4 delta f). Install after INSTALL-API.sql and READER-API.sql; DROP in cleanup.
-- Both functions run as the pg_cron job owner from their own cron jobs, so even the refusal cases reach Vercel
-- through the real scheduled path (pg_cron -> pg_net), never through a manual call.
create function wigo_pilot.qual_replay(p_day integer, p_delay_seconds integer) returns text
language plpgsql set search_path = '' as $$
declare
  logged wigo_pilot.dispatch_log%rowtype;
  request bigint;
begin
  if p_delay_seconds not between 0 and 50 then raise exception 'delay out of range'; end if;
  perform pg_sleep(p_delay_seconds);
  select * into logged from wigo_pilot.dispatch_log where day_number = p_day;
  if not found then return 'nothing_to_replay'; end if;
  -- Byte-identical body and signature: the handler must refuse it as a duplicate.
  request := net.http_post(
    url := 'https://fhfhockey.com/api/internal/wigo-accuracy-pilot',
    body := logged.body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-WiGO-Pilot-Signature', logged.signature),
    timeout_milliseconds := 55000);
  return 'replayed:' || request::text;
end $$;

create function wigo_pilot.qual_enqueue_late(p_day integer, p_delay_seconds integer) returns text
language plpgsql set search_path = '' as $$
declare
  slot wigo_pilot.slots%rowtype;
  fence uuid := gen_random_uuid();
  scheduled text;
  body jsonb;
  secret text;
  signature text;
  request bigint;
begin
  if p_delay_seconds not between 0 and 50 then raise exception 'delay out of range'; end if;
  perform pg_sleep(p_delay_seconds);
  select * into slot from wigo_pilot.slots where day_number = p_day for update;
  if not found or slot.state <> 'pending' then return 'slot_not_pending'; end if;
  if clock_timestamp() <= slot.scheduled_at + interval '60 seconds' then return 'not_late_yet'; end if;
  scheduled := wigo_pilot.utc(slot.scheduled_at);
  body := jsonb_build_object('dispatchId', fence, 'dayNumber', slot.day_number, 'scheduledAt', scheduled);
  select case when count(*) = 1 then min(v.decrypted_secret) end into secret
    from vault.decrypted_secrets v where v.name = 'wigo_pilot_dispatch_secret';
  if secret is null or secret !~ '^[!-~]{32,}$' then raise exception 'dispatch secret unavailable'; end if;
  signature := encode(extensions.hmac(convert_to(concat_ws(E'\n', 'wigo-pilot-v1',
    fence::text, slot.day_number::text, scheduled), 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'hex');
  request := net.http_post(
    url := 'https://fhfhockey.com/api/internal/wigo-accuracy-pilot',
    body := body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-WiGO-Pilot-Signature', signature),
    timeout_milliseconds := 55000);
  update wigo_pilot.slots set state = 'enqueued', dispatch_id = fence, request_id = request,
    dispatched_at = clock_timestamp() where day_number = p_day;
  insert into wigo_pilot.dispatch_log values (p_day, fence, body, signature, request, clock_timestamp());
  return 'late_enqueued:' || request::text;
end $$;

-- Between qualification runs only: keep run A's rows as evidence, then open run B on the same UTC day.
create table wigo_pilot.qual_archive (archived_at timestamptz not null default clock_timestamp(), run jsonb not null,
  slots jsonb not null, dispatch_log jsonb not null, read_permit jsonb not null);
revoke all on wigo_pilot.qual_archive from public;
revoke all on function wigo_pilot.qual_replay(integer, integer), wigo_pilot.qual_enqueue_late(integer, integer) from public;
