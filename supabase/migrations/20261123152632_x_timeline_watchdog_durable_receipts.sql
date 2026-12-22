-- Production ran the SQL below without the guard marked "fresh database". The guard only lets an empty database skip it.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='25s';
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.x_timeline_watchdog_label(text)') AND md5(p.prosrc)='823e0673b00a82437a9f46d3d8f55040' AND pg_get_userbyid(p.proowner)='postgres' AND p.prosecdef=false AND p.provolatile='i' AND p.proconfig=ARRAY['search_path=""'] AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) THEN RAISE EXCEPTION 'Watchdog preflight guard failed: public.x_timeline_watchdog_label(text)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.x_timeline_watchdog(text)') AND md5(p.prosrc)='4ded5d0af525d319561d035e92bc47bb' AND pg_get_userbyid(p.proowner)='postgres' AND p.prosecdef=true AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=""'] AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) THEN RAISE EXCEPTION 'Watchdog preflight guard failed: public.x_timeline_watchdog(text)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.x_timeline_capture_poll_runs()') AND md5(p.prosrc)='3b62975669b20c3840a135fdab1d8a15' AND pg_get_userbyid(p.proowner)='postgres' AND p.prosecdef=true AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=""'] AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) THEN RAISE EXCEPTION 'Watchdog preflight guard failed: public.x_timeline_capture_poll_runs()'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid=to_regclass('public.x_timeline_poll_runs_run_at_idx') AND indisvalid AND indisready) THEN RAISE EXCEPTION 'Watchdog durable receipt index unavailable'; END IF;
  -- fresh database: the jobs are created outside migrations.
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='x-timeline-watchdog') AND (SELECT count(*) FROM cron.job WHERE active AND ((jobid=400 AND jobname='x-timeline-poll' AND schedule='*/2 * * * *') OR (jobid=401 AND jobname='x-timeline-watchdog' AND schedule='*/5 * * * *') OR (jobid=402 AND jobname='x-timeline-poll-capture' AND schedule='*/5 * * * *'))) <> 3 THEN RAISE EXCEPTION 'Watchdog cron configuration differs'; END IF;
  -- fresh database: no live jobs means no production history to compare.\n  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='x-timeline-watchdog') AND (SELECT max(version) FROM supabase_migrations.schema_migrations) IS DISTINCT FROM '20261122145409' THEN RAISE EXCEPTION 'Watchdog migration ledger moved'; END IF;
END $guard$;
create or replace function public.x_timeline_watchdog_label(p_key text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_key = 'poller_stalled' then 'No recent X poller response recorded'
    when p_key = 'fxtwitter_down' then 'FxTwitter is down for every account'
    when p_key = 'switch_table_unavailable' then 'The intake switch table cannot be read'
    when p_key like 'account_down:%' then split_part(p_key, ':', 2) || ' is not getting posts'
    when p_key like 'enqueue_failing:%' then split_part(p_key, ':', 2) || ' posts are failing to queue'
    when p_key = 'test' then 'Test'
    else p_key end;
$$;

create or replace function public.x_timeline_watchdog(p_mode text default 'run')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recent jsonb;
  v_last_run timestamptz;
  v_last_durable_run timestamptz;
  v_active jsonb := '{}'::jsonb;
  v_key text;
  v_detail jsonb;
  v_alerts text[];
  v_new text[];
  v_reminders text[];
  v_recovered text[];
  v_since timestamptz;
  v_notes jsonb := '{}'::jsonb;
  v_api_key text;
  v_recipient text;
  v_subject text;
  v_lines text[] := '{}';
  v_html text;
  v_items text := '';
  v_request_id bigint;
  r record;
begin
  if p_mode not in ('run', 'dry_run', 'test_email', 'test_alert') then
    raise exception 'x_timeline_watchdog: unknown mode %', p_mode;
  end if;

  -- The poller's responses start with {"ok":..,"providers":..}; other pg_net callers do not.
  select coalesce(jsonb_agg(jsonb_build_object('created', created, 'body', content::jsonb) order by created desc), '[]'::jsonb)
    into v_recent
  from (
    select created, content from net._http_response
    where created > now() - interval '30 minutes' and content like '{"ok":%"providers"%'
    order by created desc
    limit 15
  ) recent;
  select max(created) into v_last_run from net._http_response where content like '{"ok":%"providers"%';

  -- pg_net receipts can disappear on Postgres restart. The durable table is copied
  -- from completed poller response bodies, not the dispatch-only pg_cron ledger.
  -- Use response time (not capture time or response ID, which can recycle).
  -- A completed error response shows liveness, not success; only raw bodies feed
  -- the existing consecutive provider, queue and switch-table error checks.
  select run_at into v_last_durable_run
  from public.x_timeline_poll_runs
  where run_at <= now()
  order by run_at desc
  limit 1;
  v_last_run := greatest(v_last_run, v_last_durable_run);

  if v_last_run is null or v_last_run <= now() - interval '12 minutes' then
    v_active := v_active || jsonb_build_object('poller_stalled', jsonb_build_object(
      'note', 'No recorded poller response in the last 12 minutes (pg_cron dispatches every 2). Dispatch alone does not verify completion.',
      'last_result_at', v_last_run));
  end if;

  if (select count(*) from jsonb_array_elements(v_recent) with ordinality t(e, i)
      where i <= 3 and (e->>'created')::timestamptz > now() - interval '12 minutes'
        and jsonb_array_length(coalesce(e->'body'->'results', '[]'::jsonb)) > 0
        and not exists (select 1 from jsonb_array_elements(e->'body'->'results') x where (x->>'ok')::boolean)) = 3 then
    v_active := v_active || jsonb_build_object('fxtwitter_down', jsonb_build_object(
      'note', 'Every account failed in each of the last 3 runs (about 6 minutes): FxTwitter looks down.'));
  end if;

  for r in select source_key from public.tweet_intake_providers where provider = 'fxtwitter' order by source_key loop
    if (select count(*) from jsonb_array_elements(v_recent) with ordinality t(e, i)
        where i <= 8 and (e->>'created')::timestamptz > now() - interval '20 minutes'
          and exists (select 1 from jsonb_array_elements(e->'body'->'results') x
                      where x->>'sourceKey' = r.source_key and not (x->>'ok')::boolean)) = 8 then
      v_active := v_active || jsonb_build_object('account_down:' || r.source_key, jsonb_build_object(
        'note', format('%s is switched to the scraper and failed in each of the last 8 runs (about 16 minutes). '
          'Its posts are not reaching the queue; the poller queues the ones it missed once FxTwitter answers again '
          '(up to 20 per account).', r.source_key)));
    end if;
    if (select count(*) from jsonb_array_elements(v_recent) with ordinality t(e, i)
        where i <= 3 and (e->>'created')::timestamptz > now() - interval '12 minutes'
          and exists (select 1 from jsonb_array_elements(e->'body'->'results') x
                      where x->>'sourceKey' = r.source_key and x ? 'enqueueError')) = 3 then
      v_active := v_active || jsonb_build_object('enqueue_failing:' || r.source_key, jsonb_build_object(
        'note', format('Queue inserts for %s failed in each of the last 3 runs.', r.source_key)));
    end if;
  end loop;

  if exists (select 1 from jsonb_array_elements(v_recent) with ordinality t(e, i)
             where i <= 3 and e->'body'->>'providers' = 'unavailable') then
    v_active := v_active || jsonb_build_object('switch_table_unavailable', jsonb_build_object(
      'note', 'A recent poller run could not read tweet_intake_providers, so switched accounts were not queued.'));
  end if;

  if p_mode = 'dry_run' then
    return jsonb_build_object('mode', p_mode, 'active', v_active, 'last_result_at', v_last_run,
      'email_configured', exists (select 1 from vault.decrypted_secrets where name = 'resend_api_key')
        and exists (select 1 from vault.decrypted_secrets where name = 'x_timeline_alert_recipient'));
  end if;

  if p_mode = 'run' then
    for v_key, v_detail in select key, value from jsonb_each(v_active) loop
      insert into public.x_timeline_alert_state as s (alert_key, active, first_seen_at, detail, updated_at)
      values (v_key, true, now(), v_detail, now())
      on conflict (alert_key) do update set
        active = true,
        first_seen_at = case when s.active then s.first_seen_at else now() end,
        detail = excluded.detail,
        updated_at = now();
    end loop;
    select coalesce(array_agg(alert_key order by alert_key), '{}') into v_alerts from public.x_timeline_alert_state
    where active and (last_sent_at is null or last_sent_at < first_seen_at or last_sent_at < now() - interval '6 hours');
    select coalesce(array_agg(alert_key order by alert_key) filter (where last_sent_at is null or last_sent_at < first_seen_at), '{}'),
           coalesce(array_agg(alert_key order by alert_key) filter (where last_sent_at >= first_seen_at), '{}'),
           min(first_seen_at)
      into v_new, v_reminders, v_since
    from public.x_timeline_alert_state where alert_key = any(v_alerts);
    -- Recovery mail only for incidents that were actually emailed.
    select coalesce(array_agg(alert_key order by alert_key), '{}') into v_recovered from public.x_timeline_alert_state
    where active and not (v_active ? alert_key) and last_sent_at is not null and last_sent_at >= first_seen_at;
    update public.x_timeline_alert_state set active = false, cleared_at = now(), updated_at = now()
    where active and not (v_active ? alert_key);
    if cardinality(v_alerts) = 0 and cardinality(v_recovered) = 0 then
      return jsonb_build_object('mode', p_mode, 'active', v_active, 'sent', false);
    end if;
    select coalesce(jsonb_object_agg(alert_key, detail), '{}'::jsonb) into v_notes
    from public.x_timeline_alert_state where alert_key = any(v_alerts);
  elsif p_mode = 'test_alert' then
    v_alerts := array['account_down:nhl_rosters'];
    v_new := v_alerts;
    v_recovered := '{}';
    v_since := now();
    v_notes := jsonb_build_object('account_down:nhl_rosters', jsonb_build_object('note',
      'SAMPLE ONLY, nothing is wrong. A real alert would say: nhl_rosters is switched to the scraper and failed in each of the last 8 runs.'));
  end if;

  select decrypted_secret into v_api_key from vault.decrypted_secrets where name = 'resend_api_key';
  select decrypted_secret into v_recipient from vault.decrypted_secrets where name = 'x_timeline_alert_recipient';
  if v_api_key is null or v_recipient is null then
    return jsonb_build_object('mode', p_mode, 'active', v_active, 'sent', false, 'email', 'not_configured');
  end if;

  if p_mode = 'test_email' then
    v_subject := '🧪 TEST: FHFH X poller watchdog';
    v_lines := array['🧪 Test email from public.x_timeline_watchdog(). Nothing is wrong.',
      'Real problems arrive with a 🚨 ACTION NEEDED subject and a red banner.',
      '', 'Currently active conditions: ' || case when v_active = '{}'::jsonb then 'none' else v_active::text end];
    v_html := '<div style="font-family:Arial,sans-serif;max-width:640px">'
      || '<div style="background:#1f4e8c;color:#fff;padding:16px 20px;border-radius:6px;font-size:20px;font-weight:bold">'
      || '🧪 Test: FHFH X poller watchdog</div>'
      || '<p style="font-size:15px">Nothing is wrong. Real problems arrive with a <b>🚨 ACTION NEEDED</b> subject and a red banner like this:</p>'
      || '<div style="background:#c62828;color:#fff;padding:10px 16px;border-radius:6px;font-weight:bold">'
      || '🚨🚨 ACTION NEEDED: example 🚨🚨</div></div>';
  elsif cardinality(v_alerts) > 0 then
    v_subject := case when p_mode = 'test_alert' then '[SAMPLE] ' else '' end
      || case when cardinality(v_new) > 0 then '🚨 ACTION NEEDED: ' else '⏰🚨 STILL BROKEN: ' end
      || 'FHFH X poller: ' || (select string_agg(public.x_timeline_watchdog_label(a), '; ' order by a) from unnest(v_alerts) a);
    v_lines := array[case when cardinality(v_new) > 0 then '🚨🚨🚨 ACTION NEEDED 🚨🚨🚨'
      else '⏰🚨 STILL BROKEN (reminder, every 6 hours while it lasts) 🚨⏰' end, ''];
    foreach v_key in array v_alerts loop
      v_detail := coalesce(v_notes->v_key, '{}'::jsonb);
      v_lines := v_lines || format('⚠️ %s: %s', public.x_timeline_watchdog_label(v_key), v_detail->>'note');
      v_items := v_items || format('<li style="margin:8px 0"><b>⚠️ %s</b><br>%s</li>',
        public.x_timeline_watchdog_label(v_key), v_detail->>'note');
    end loop;
    foreach v_key in array v_recovered loop
      v_lines := v_lines || format('✅ Recovered: %s', public.x_timeline_watchdog_label(v_key));
      v_items := v_items || format('<li style="margin:8px 0;color:#2e7d32"><b>✅ Recovered:</b> %s</li>',
        public.x_timeline_watchdog_label(v_key));
    end loop;
    v_lines := v_lines || array['',
      '👉 WHAT TO DO',
      '1. Check FxTwitter: https://api.fxtwitter.com/2/profile/NHL_Rosters/statuses?count=1',
      '2. Missed posts are not lost yet: when FxTwitter answers again, the poller queues the posts it missed (up to 20 per account).',
      '3. If it stays down for hours, especially near game time, start the fallback scraper or ask Claude to.',
      '4. Latest poller runs: select created, left(content, 400) from net._http_response where content like ''{"ok":%"providers"%'' order by created desc limit 5;',
      '',
      'Problem since: ' || coalesce(to_char(v_since at time zone 'America/New_York', 'Mon DD HH12:MI AM') || ' ET', 'unknown')
        || '. Last poller result: ' || coalesce(to_char(v_last_run at time zone 'America/New_York', 'Mon DD HH12:MI AM') || ' ET', 'no stored response found') || '.'];
    v_html := '<div style="font-family:Arial,sans-serif;max-width:640px">'
      || '<div style="background:#c62828;color:#fff;padding:18px 20px;border-radius:6px;font-size:22px;font-weight:bold">'
      || case when cardinality(v_new) > 0 then '🚨🚨 ACTION NEEDED: FHFH X poller 🚨🚨'
           else '⏰🚨 STILL BROKEN: FHFH X poller' end || '</div>'
      || case when p_mode = 'test_alert' then '<p style="color:#555;font-size:13px">🧪 Sample of a real alert. Nothing is wrong.</p>' else '' end
      || '<ul style="font-size:15px;padding-left:20px">' || v_items || '</ul>'
      || '<div style="border-left:4px solid #c62828;border-radius:4px 6px 6px 4px;background:#fff4f4;padding:12px 16px;font-size:15px">'
      || '<b>👉 What to do</b><ol style="margin:8px 0 0 0;padding-left:20px">'
      || '<li>Check FxTwitter: <a href="https://api.fxtwitter.com/2/profile/NHL_Rosters/statuses?count=1">api.fxtwitter.com</a></li>'
      || '<li>Missed posts are not lost yet: when FxTwitter answers again, the poller queues the posts it missed (up to 20 per account).</li>'
      || '<li><b>If it stays down for hours</b>, especially near game time, start the fallback scraper or ask Claude to.</li>'
      || '<li>Look at the latest poller runs in <code>net._http_response</code>.</li></ol></div>'
      || '<p style="color:#555;font-size:13px">Problem since '
      || coalesce(to_char(v_since at time zone 'America/New_York', 'Mon DD HH12:MI AM') || ' ET', 'unknown')
      || '. Last poller result '
      || coalesce(to_char(v_last_run at time zone 'America/New_York', 'Mon DD HH12:MI AM') || ' ET', 'no stored response found')
      || '.</p></div>';
  else
    v_subject := '✅ Resolved: FHFH X poller: '
      || (select string_agg(public.x_timeline_watchdog_label(a), '; ' order by a) from unnest(v_recovered) a);
    v_lines := array[case when v_recovered = array['poller_stalled']
      then '✅ Resolved. A recent X poller response is available again.'
      else '✅ Resolved. The X poller is healthy again.' end, ''];
    foreach v_key in array v_recovered loop
      v_lines := v_lines || format('✅ %s: cleared', public.x_timeline_watchdog_label(v_key));
      v_items := v_items || format('<li>✅ %s: cleared</li>', public.x_timeline_watchdog_label(v_key));
    end loop;
    v_html := '<div style="font-family:Arial,sans-serif;max-width:640px">'
      || '<div style="background:#2e7d32;color:#fff;padding:14px 20px;border-radius:6px;font-size:18px;font-weight:bold">'
      || '✅ Resolved: FHFH X poller</div><ul style="font-size:15px">' || v_items || '</ul></div>';
  end if;

  select net.http_post(
    url := 'https://api.resend.com/emails',
    body := jsonb_build_object('from', 'FHFH X poller <x-poller@fhfhockey.com>', 'to', jsonb_build_array(v_recipient),
      'subject', v_subject, 'text', array_to_string(v_lines, E'\n'), 'html', v_html),
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_api_key),
    timeout_milliseconds := 10000
  ) into v_request_id;

  if p_mode = 'run' then
    update public.x_timeline_alert_state set last_sent_at = now(), updated_at = now() where alert_key = any(v_alerts);
  end if;
  return jsonb_build_object('mode', p_mode, 'active', v_active, 'sent', true, 'alerted', v_alerts,
    'recovered', coalesce(v_recovered, '{}'), 'request_id', v_request_id);
end;
$$;

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.x_timeline_watchdog_label(text)') AND md5(p.prosrc)='19dd35cbcdb165a4c29cca0b06bc3070' AND pg_get_userbyid(p.proowner)='postgres' AND p.prosecdef=false AND p.provolatile='i' AND p.proconfig=ARRAY['search_path=""'] AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) THEN RAISE EXCEPTION 'Watchdog readback guard failed: public.x_timeline_watchdog_label(text)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.x_timeline_watchdog(text)') AND md5(p.prosrc)='a52210c9d9614ab3525845d70b09a5bb' AND pg_get_userbyid(p.proowner)='postgres' AND p.prosecdef=true AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=""'] AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) THEN RAISE EXCEPTION 'Watchdog readback guard failed: public.x_timeline_watchdog(text)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.x_timeline_capture_poll_runs()') AND md5(p.prosrc)='3b62975669b20c3840a135fdab1d8a15' AND pg_get_userbyid(p.proowner)='postgres' AND p.prosecdef=true AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=""'] AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) THEN RAISE EXCEPTION 'Watchdog readback guard failed: public.x_timeline_capture_poll_runs()'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid=to_regclass('public.x_timeline_poll_runs_run_at_idx') AND indisvalid AND indisready) THEN RAISE EXCEPTION 'Watchdog durable receipt index unavailable'; END IF;
  -- fresh database: the jobs are created outside migrations.
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='x-timeline-watchdog') AND (SELECT count(*) FROM cron.job WHERE active AND ((jobid=400 AND jobname='x-timeline-poll' AND schedule='*/2 * * * *') OR (jobid=401 AND jobname='x-timeline-watchdog' AND schedule='*/5 * * * *') OR (jobid=402 AND jobname='x-timeline-poll-capture' AND schedule='*/5 * * * *'))) <> 3 THEN RAISE EXCEPTION 'Watchdog cron configuration differs'; END IF;
  
END $guard$;
