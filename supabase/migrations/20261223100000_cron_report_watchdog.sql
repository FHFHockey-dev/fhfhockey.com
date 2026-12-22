-- Watchdog for the daily cron report email (TJ #357). It runs in Supabase, apart from the report route, Vercel's
-- scheduler and any Mac. pg_cron calls fhfh_internal.cron_report_watchdog_v1() every 5 minutes around the due time;
-- the schedule is a separate, separately approved step (supabase/tests/cron_report_watchdog_schedule.sql).
--
-- Proof that the report was SENT: its cron_job_audit receipt holds the email provider's message id. An id means the
-- provider accepted the message. Nothing here can see whether it was DELIVERED, so no text below says so.
--
-- One alert per missed report date: one row per date, one stored message, and the provider's idempotency key, so a
-- retry after a lost answer cannot send a second email.
--
-- Who watches the watchdog: the report and this alert use the same email provider, so one failure there could silence
-- both. When the date is settled (report sent, or alert accepted) it pings an outside heartbeat service, which alerts
-- through its own channel when no ping arrives. That also covers a stopped scheduler, a failing function, pg_net, a
-- missing key and Supabase itself. TJ adds the ping URL to Vault as 'cron_report_heartbeat_url'.
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table fhfh_internal.cron_report_watchdog_days (
  report_date date primary key,
  slot_at timestamptz not null,
  outcome text not null check (outcome in ('sent', 'missed')),
  evidence text not null check (evidence in ('provider_id', 'ran_without_id', 'no_receipt')),
  report_message_id text,
  report_receipt_at timestamptz,
  report_late boolean not null default false,
  alert_payload jsonb,
  alert_attempts integer not null default 0,
  alert_request_id bigint,
  alert_requested_at timestamptz,
  alert_message_id text,
  alert_error text,
  heartbeat_attempts integer not null default 0,
  heartbeat_request_id bigint,
  heartbeat_requested_at timestamptz,
  heartbeat_ok_at timestamptz,
  heartbeat_error text,
  updated_at timestamptz not null default now()
);
comment on table fhfh_internal.cron_report_watchdog_days is
  'One row per daily cron report date. Message ids prove the email provider accepted a message, never that it was delivered.';
alter table fhfh_internal.cron_report_watchdog_days enable row level security;
revoke all on table fhfh_internal.cron_report_watchdog_days from public, anon, authenticated, service_role;

-- The one place that knows when the report is due. web/vercel.json runs it at 13:00 UTC all year: 8:00 a.m. New York in
-- winter, 9:00 in summer. If the report moves to 8:00 a.m. New York all year, only this body changes, to:
--   select (p_date + time '08:00') at time zone 'America/New_York'
create function fhfh_internal.cron_report_slot_v1(p_date date)
returns timestamptz
language sql
stable
set search_path = ''
as $$ select (p_date + time '13:00') at time zone 'UTC' $$;

create function fhfh_internal.cron_report_watchdog_v1(p_mode text default 'run', p_now timestamptz default now())
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c_grace constant interval := '20 minutes';
  c_answer_wait constant interval := '4 minutes';
  c_max_alert_attempts constant integer := 5;
  v_date date := (p_now at time zone 'America/New_York')::date;
  v_slot timestamptz := fhfh_internal.cron_report_slot_v1(v_date);
  v_day fhfh_internal.cron_report_watchdog_days%rowtype;
  v_evidence text;
  v_message_id text;
  v_receipt_at timestamptz;
  v_response record;
  v_key text;
  v_recipient text;
  v_url text;
begin
  if p_mode not in ('run', 'dry_run') then
    raise exception 'cron_report_watchdog_v1: unknown mode %', p_mode;
  end if;
  if p_now < v_slot + c_grace then
    return jsonb_build_object('status', 'not_due', 'report_date', v_date, 'due_at', v_slot + c_grace);
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('fhfh_internal.cron_report_watchdog_v1', 0)) then
    return jsonb_build_object('status', 'busy', 'report_date', v_date);
  end if;

  -- A preview or dry run sends no email, so its receipt proves nothing. The id sits near the start of the stored
  -- response, ahead of the 4,000-character cut.
  select substring(a.details->>'response' from '"auditEmailResult":\{"success":true,"emailId":"([^"]+)"'), a.run_time
    into v_message_id, v_receipt_at
  from public.cron_job_audit a
  where a.run_time >= v_slot - interval '2 minutes' and a.run_time <= p_now
    and a.job_name = 'daily-cron-report'
    and coalesce(a.details->>'response', '') !~ '^\{"success":true,"dryRun":true'
  order by (substring(a.details->>'response' from '"auditEmailResult":\{"success":true,"emailId":"([^"]+)"') is not null) desc, a.run_time
  limit 1;
  v_evidence := case when v_message_id is not null then 'provider_id'
    when v_receipt_at is not null then 'ran_without_id' else 'no_receipt' end;

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'resend_api_key';
  select decrypted_secret into v_recipient from vault.decrypted_secrets where name = 'x_timeline_alert_recipient';
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'cron_report_heartbeat_url';

  if p_mode = 'dry_run' then
    return jsonb_build_object('status', 'dry_run', 'report_date', v_date, 'evidence', v_evidence,
      'would_alert', v_message_id is null, 'email_configured', v_key is not null and v_recipient is not null,
      'heartbeat_configured', v_url is not null);
  end if;

  insert into fhfh_internal.cron_report_watchdog_days as d (report_date, slot_at, outcome, evidence, report_message_id, report_receipt_at)
  values (v_date, v_slot, case when v_message_id is null then 'missed' else 'sent' end, v_evidence, v_message_id, v_receipt_at)
  on conflict (report_date) do update set
    outcome = case when d.outcome = 'sent' then d.outcome else excluded.outcome end,
    evidence = case when d.outcome = 'sent' then d.evidence else excluded.evidence end,
    report_message_id = coalesce(d.report_message_id, excluded.report_message_id),
    report_receipt_at = coalesce(d.report_receipt_at, excluded.report_receipt_at),
    report_late = d.report_late or (d.outcome = 'missed' and excluded.outcome = 'sent'),
    updated_at = p_now
  returning * into v_day;

  -- The answer to an earlier alert request.
  if v_day.alert_message_id is null and v_day.alert_request_id is not null then
    select status_code, content, error_msg, timed_out into v_response from net._http_response where id = v_day.alert_request_id;
    if found then
      if v_response.status_code between 200 and 299 then
        v_day.alert_message_id := substring(v_response.content from '"id"\s*:\s*"([^"]+)"');
      end if;
      v_day.alert_error := case when v_day.alert_message_id is null then
        left(coalesce('HTTP ' || v_response.status_code::text, v_response.error_msg, 'timed out'), 200) end;
      v_day.alert_request_id := null;
    elsif p_now - v_day.alert_requested_at >= c_answer_wait then
      v_day.alert_error := 'no answer recorded';
      v_day.alert_request_id := null;
    end if;
  end if;

  if v_day.outcome = 'missed' and v_day.alert_message_id is null and v_day.alert_request_id is null then
    if v_key is null or v_recipient is null then
      v_day.alert_error := 'email not configured';
    elsif v_day.alert_attempts < c_max_alert_attempts then
      -- Kept unchanged for every retry: the provider refuses the same idempotency key with a different message.
      v_day.alert_payload := coalesce(v_day.alert_payload, jsonb_build_object(
        'from', 'FHFH watchdog <watchdog@fhfhockey.com>',
        'subject', format('[FHFH] No proof the %s cron report was sent', to_char(v_date, 'FMMon FMDD')),
        'text', concat_ws(E'\n',
          case v_evidence when 'no_receipt'
            then format('The daily cron report was due at %s New York time. No run was recorded.', to_char(v_slot at time zone 'America/New_York', 'FMHH12:MI a.m.'))
            else 'The daily cron report ran, but the email provider gave no message id, so it was probably not sent.' end,
          '', 'This does not mean the nightly jobs failed. It means nobody has reported on them today.',
          '', 'If the report is in your inbox, ignore this. This check can see whether an email was sent, not whether it was delivered.',
          'If it is not, ask Chef to check the report. Its route is /api/v1/db/cron-report on Vercel.',
          '', 'You get one of these per missed report date.')));
      select net.http_post(
        url := 'https://api.resend.com/emails',
        body := v_day.alert_payload || jsonb_build_object('to', jsonb_build_array(v_recipient)),
        params := '{}'::jsonb,
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key,
          'Idempotency-Key', 'cron-report-missed/' || v_date::text),
        timeout_milliseconds := 10000
      ) into v_day.alert_request_id;
      v_day.alert_requested_at := p_now;
      v_day.alert_attempts := v_day.alert_attempts + 1;
    end if;
  end if;

  -- The outside heartbeat: only once this date is settled, and never when the alert could not be sent.
  if v_day.heartbeat_ok_at is null and v_day.heartbeat_request_id is not null then
    select status_code, error_msg into v_response from net._http_response where id = v_day.heartbeat_request_id;
    if found then
      if v_response.status_code between 200 and 299 then v_day.heartbeat_ok_at := p_now; v_day.heartbeat_error := null;
      else v_day.heartbeat_error := left(coalesce('HTTP ' || v_response.status_code::text, v_response.error_msg, 'timed out'), 200); end if;
      v_day.heartbeat_request_id := null;
    elsif p_now - v_day.heartbeat_requested_at >= c_answer_wait then
      v_day.heartbeat_error := 'no answer recorded';
      v_day.heartbeat_request_id := null;
    end if;
  end if;
  if v_day.heartbeat_ok_at is null and v_day.heartbeat_request_id is null
    and (v_day.outcome = 'sent' or v_day.alert_message_id is not null) then
    if v_url is null then
      v_day.heartbeat_error := 'heartbeat not configured';
    else
      select net.http_get(url := v_url, timeout_milliseconds := 10000) into v_day.heartbeat_request_id;
      v_day.heartbeat_requested_at := p_now;
      v_day.heartbeat_attempts := v_day.heartbeat_attempts + 1;
    end if;
  end if;

  update fhfh_internal.cron_report_watchdog_days set
    alert_payload = v_day.alert_payload, alert_attempts = v_day.alert_attempts, alert_request_id = v_day.alert_request_id,
    alert_requested_at = v_day.alert_requested_at, alert_message_id = v_day.alert_message_id, alert_error = v_day.alert_error,
    heartbeat_attempts = v_day.heartbeat_attempts, heartbeat_request_id = v_day.heartbeat_request_id,
    heartbeat_requested_at = v_day.heartbeat_requested_at, heartbeat_ok_at = v_day.heartbeat_ok_at,
    heartbeat_error = v_day.heartbeat_error, updated_at = p_now
  where report_date = v_date;

  return jsonb_build_object('status', case
      when v_day.outcome = 'sent' then 'report_sent'
      when v_day.alert_message_id is not null then 'alert_sent'
      when v_day.alert_request_id is not null then 'alert_requested'
      else 'alert_not_sent' end,
    'report_date', v_date, 'evidence', v_day.evidence, 'report_late', v_day.report_late,
    'alert_attempts', v_day.alert_attempts, 'alert_error', v_day.alert_error,
    'heartbeat_ok', v_day.heartbeat_ok_at is not null, 'heartbeat_error', v_day.heartbeat_error);
end;
$$;

revoke all on function fhfh_internal.cron_report_slot_v1(date) from public, anon, authenticated, service_role;
revoke all on function fhfh_internal.cron_report_watchdog_v1(text, timestamptz) from public, anon, authenticated, service_role;
