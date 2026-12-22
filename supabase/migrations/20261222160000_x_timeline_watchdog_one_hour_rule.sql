-- X poller email watchdog: one intake alert per outage episode, after 60 minutes without a successful read (TJ, Dec. 22). Replaces only public.x_timeline_watchdog.
-- An episode opens when a monitored account has had no successful read for 60 minutes, sends one email naming the accounts, and closes with
-- one email once every monitored account has been read in the last 30 minutes. Too few receipts means unknown: no alert, and not fresh.
-- The stalled-poller, failed-queue and switch-table alerts are unchanged. No table, schedule, grant or alert row is changed here.
-- Applied only through the guarded form (it checks the live definition first); never db push. No transaction statements.
-- Rollback: supabase/tests/x_timeline_watchdog_one_hour_rule_rollback.sql

CREATE OR REPLACE FUNCTION public.x_timeline_watchdog(p_mode text DEFAULT 'run'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_open_detail jsonb;
  c_open constant interval := '60 minutes';   -- an account unread this long opens an episode
  c_close constant interval := '30 minutes';  -- an episode closes once every account was read this recently
  c_misses constant integer := 20;            -- failed polls that must be on record in that hour; fewer means unknown, not an outage
  v_was_open boolean;
  v_legacy boolean := false;                  -- the alert that was open under the old rule
  v_polling boolean;
  v_reads jsonb;
  v_acc jsonb := '{}'::jsonb;
  v_one jsonb;
  v_stale boolean := false;
  v_all_fresh boolean := true;
  v_from timestamptz;
  v_until timestamptz;
  v_dur text;
  v_close text[] := '{}';
  v_line text;
  v_rule_note constant text := 'The rule for this alert has changed. It opens when an account goes 60 minutes without a successful read, sends one email, and closes once every account has been read again. Shorter misses no longer send an email.';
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

  -- Intake episodes (TJ, Dec. 22). A good read is a page with posts that was stored; a queue fault is not a read fault and has
  -- its own alert. Per account: fresh (good read on record inside the hour), stale (an hour without one AND enough failed polls on
  -- record to show it), or unknown (too few receipts to say). Unknown never opens an episode and never counts as fresh.
  -- Receipts: the durable table for 7 days, plus the raw bodies it has not copied yet.
  v_polling := coalesce(v_last_run > now() - interval '12 minutes', false);
  with receipts as (
    select p.source_key as k, p.run_at as at, coalesce(p.seen, 0) as seen, p.error as err, p.gap_state as gap
    from public.x_timeline_poll_runs p where p.run_at > now() - interval '7 days' and p.run_at <= now()
    union all
    select x->>'sourceKey', (e->>'created')::timestamptz, coalesce((x->>'seen')::integer, 0), x->>'error', x->>'gap'
    from jsonb_array_elements(v_recent) e, jsonb_array_elements(e->'body'->'results') x
    where not exists (select 1 from public.x_timeline_poll_runs p where p.run_at = (e->>'created')::timestamptz and p.source_key = x->>'sourceKey')
  ), last_good as (
    select k, max(at) filter (where seen > 0 and err is null) as good, min(at) as first from receipts group by k
  )
  select coalesce(jsonb_object_agg(m.source_key, jsonb_build_object('last', g.good,
      'fresh', coalesce(g.good > now() - c_open, false), 'very_fresh', coalesce(g.good > now() - c_close, false),
      'stale', v_polling and coalesce(g.good, g.first) <= now() - c_open and c_misses <= (select count(distinct r2.at) from receipts r2
        where r2.k = m.source_key and r2.at > now() - c_open and not (r2.seen > 0 and r2.err is null)))), '{}'::jsonb)
    into v_reads
  from public.tweet_intake_providers m left join last_good g on g.k = m.source_key where m.provider = 'fxtwitter';

  for r in select source_key from public.tweet_intake_providers where provider = 'fxtwitter' order by source_key loop
    if (select count(*) from jsonb_array_elements(v_recent) with ordinality t(e, i)
        where i <= 3 and (e->>'created')::timestamptz > now() - interval '12 minutes'
          and exists (select 1 from jsonb_array_elements(e->'body'->'results') x
                      where x->>'sourceKey' = r.source_key and x ?| array['enqueueError','socialError'])) = 3 then
      v_active := v_active || jsonb_build_object('enqueue_failing:' || r.source_key, jsonb_build_object(
        'note', format('Queue inserts for %s failed in each of the last 3 runs.', r.source_key)));
    end if;
  end loop;

  if exists (select 1 from jsonb_array_elements(v_recent) with ordinality t(e, i)
             where i <= 3 and e->'body'->>'providers' = 'unavailable') then
    v_active := v_active || jsonb_build_object('switch_table_unavailable', jsonb_build_object(
      'note', 'A recent poller run could not read tweet_intake_providers, so switched accounts were not queued.'));
  end if;

  select detail into v_open_detail from public.x_timeline_alert_state where alert_key = 'fxtwitter_down' and active;
  v_was_open := found;
  if v_was_open then
    v_legacy := v_open_detail->>'rule' is distinct from 'episode60' or coalesce((v_open_detail->>'legacy')::boolean, false);
    v_acc := coalesce(v_open_detail->'accounts', '{}'::jsonb);
  end if;
  v_all_fresh := v_reads <> '{}'::jsonb;
  for r in select key as k, value as s from jsonb_each(v_reads) order by key loop
    v_one := v_acc->r.k;
    -- An account already in this episode is back at its first good read after the miss. Keep what that page showed.
    if v_one is not null and v_one->>'back' is null and (r.s->>'last')::timestamptz > coalesce((v_one->>'miss_from')::timestamptz, (v_one->>'joined')::timestamptz) then
      select v_one || jsonb_build_object('back', x.at, 'reached', case when x.gap = 'recovered' then 'yes' when x.gap in ('abandoned', 'unrecovered') then 'no' when x.gap is not null then 'unknown' when x.seen >= 2 then 'yes' else 'unknown' end) into v_one
      from (select p.run_at as at, p.gap_state as gap, coalesce(p.seen, 0) as seen from public.x_timeline_poll_runs p
              where p.source_key = r.k and coalesce(p.seen, 0) > 0 and p.error is null and p.run_at > now() - interval '7 days' and p.run_at <= now()
                and p.run_at > coalesce((v_one->>'miss_from')::timestamptz, (v_one->>'joined')::timestamptz)
            union all
            select (e->>'created')::timestamptz, x->>'gap', (x->>'seen')::integer from jsonb_array_elements(v_recent) e, jsonb_array_elements(e->'body'->'results') x
              where x->>'sourceKey' = r.k and coalesce((x->>'seen')::integer, 0) > 0 and x->>'error' is null
                and (e->>'created')::timestamptz > coalesce((v_one->>'miss_from')::timestamptz, (v_one->>'joined')::timestamptz)
            order by 1 limit 1) x;
      v_acc := v_acc || jsonb_build_object(r.k, v_one);
    end if;
    if (r.s->>'stale')::boolean then
      v_stale := true;
      if v_one is null then
        v_acc := v_acc || jsonb_build_object(r.k, jsonb_build_object('last', r.s->'last', 'miss_from', r.s->'last', 'joined', now(), 'back', null, 'times', 1));
      elsif v_one->>'back' is not null then -- stale again inside the same episode: keep the first miss, reopen the account
        v_acc := v_acc || jsonb_build_object(r.k, v_one || jsonb_build_object('miss_from', r.s->'last', 'back', null, 'times', (v_one->>'times')::integer + 1));
      end if;
    end if;
    v_all_fresh := v_all_fresh and (r.s->>'very_fresh')::boolean;
  end loop;
  -- An account no longer monitored cannot hold an episode open.
  if v_stale or (v_was_open and not (v_all_fresh and v_polling)) then
    v_active := v_active || jsonb_build_object('fxtwitter_down', jsonb_build_object('rule', 'episode60', 'legacy', v_legacy, 'accounts', v_acc,
      'note', case when v_legacy then 'Open since before the rule changed. It closes, with one email, once every account has been read again.'
        else coalesce('No successful read for at least 60 minutes:' || (select string_agg(E'\n• ' || c.name || ': ' || case when c.last is null then 'no successful read on record in the last 7 days'
            else 'last successful read ' || to_char(c.last at time zone 'America/New_York', 'Mon DD FMHH12:MI AM') || ' ET, '
              || floor(extract(epoch from now() - c.last) / 3600)::integer || ' h ' || (floor(extract(epoch from now() - c.last) / 60)::integer % 60) || ' min ago' end, '' order by c.last nulls first, c.name)
          from (select (case a.key when 'dfofantasy' then '@DFOFantasy' when 'nhl_rosters' then '@NHL_Rosters' when 'ccc' then '@CcCMiddleton' when 'gamedaylines' then '@GameDayLines' when 'gamedaynewsnhl' then '@GameDayNewsNHL' when 'gamedaygoalies' then '@GameDayGoalies' when 'fhfhockey' then '@FHFHockey' else a.key end) as name, (a.value->>'last')::timestamptz as last from jsonb_each(v_acc) a where a.value->>'back' is null) c) || E'\nThe next email about this comes when every account is being read again.', 'Waiting for every account to be read again.') end));
  elsif v_was_open then
    select min((a.value->>'last')::timestamptz), max((a.value->>'back')::timestamptz) into v_from, v_until from jsonb_each(v_acc) a;
    if v_legacy then select first_seen_at into v_from from public.x_timeline_alert_state where alert_key = 'fxtwitter_down'; v_until := now(); end if;
    v_from := coalesce(v_from, (select first_seen_at from public.x_timeline_alert_state where alert_key = 'fxtwitter_down')); v_until := coalesce(v_until, now());
    v_dur := case when v_until - v_from >= interval '1 day' then floor(extract(epoch from v_until - v_from) / 86400)::integer || ' d ' else '' end
      || floor(extract(epoch from v_until - v_from) / 3600)::integer % 24 || ' h ' || (floor(extract(epoch from v_until - v_from) / 60)::integer % 60) || ' min';
    v_close := array[case when v_legacy then format('This alert was open for %s, since %s ET. The old rule rarely let it close, so that is not the length of one outage. It did not record which accounts were affected.', v_dur, to_char(v_from at time zone 'America/New_York', 'Mon DD FMHH12:MI AM'))
      else format('The outage lasted %s: from the first missed account''s last successful read (%s ET) until every affected account was read again (%s ET).', v_dur,
        to_char(v_from at time zone 'America/New_York', 'Mon DD FMHH12:MI AM'), to_char(v_until at time zone 'America/New_York', 'Mon DD FMHH12:MI AM')) end];
    for r in select (case a.key when 'dfofantasy' then '@DFOFantasy' when 'nhl_rosters' then '@NHL_Rosters' when 'ccc' then '@CcCMiddleton' when 'gamedaylines' then '@GameDayLines' when 'gamedaynewsnhl' then '@GameDayNewsNHL' when 'gamedaygoalies' then '@GameDayGoalies' when 'fhfhockey' then '@FHFHockey' else a.key end) as name, a.value as s from jsonb_each(v_acc) a order by (a.value->>'last')::timestamptz nulls first, a.key loop
      v_line := format('%s: last read before the outage %s, read again %s.', r.name, coalesce(to_char((r.s->>'last')::timestamptz at time zone 'America/New_York', 'Mon DD FMHH12:MI AM') || ' ET', 'not on record'),
        coalesce(to_char((r.s->>'back')::timestamptz at time zone 'America/New_York', 'Mon DD FMHH12:MI AM') || ' ET', 'not on record (no longer monitored)'))
        || case when (r.s->>'times')::integer > 1 then format(' It stopped %s times.', r.s->>'times') else '' end
        || case r.s->>'reached' when 'yes' then ' Its first recorded page back reached a post we already had.' when 'no' then ' Its first recorded page back did not reach a post we already had, so older posts are likely missing.'
             else ' Whether its first page back reached a post we already had is not known.' end;
      v_close := v_close || v_line;
    end loop;
    v_close := v_close || 'Reads are back. This does not mean posts were recovered: posts made during the outage may still be missing.'::text;
    if v_legacy then v_close := v_close || v_rule_note; end if;
  end if;

  -- A failed fetch bypasses the destination entirely. Keep a previously reported queue fault
  -- until a fresh receipt for that switched account reports a successful destination check.
  for r in
    select s.alert_key, s.detail, p.source_key from public.x_timeline_alert_state s
    join public.tweet_intake_providers p on s.alert_key = 'enqueue_failing:' || p.source_key
    where s.active and p.provider = 'fxtwitter' and not (v_active ? s.alert_key)
  loop
    if not exists (
      select 1 from jsonb_array_elements(v_recent->0->'body'->'results') x
      where (v_recent->0->>'created')::timestamptz = v_last_run
        and v_last_run between now() - interval '4 minutes' and now()
        and v_recent->0->'body'->>'providers' = 'ok' and x->>'sourceKey' = r.source_key
        and x->'ok' = 'true'::jsonb and (x ? 'enqueued' or x ? 'socialWritten')
    ) then
      v_active := v_active || jsonb_build_object(r.alert_key, r.detail);
    end if;
  end loop;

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
    where active and v_active ? alert_key and (last_sent_at is null or last_sent_at < first_seen_at
      or (alert_key <> 'fxtwitter_down' and last_sent_at < now() - interval '6 hours')); -- one email per intake episode
    select coalesce(array_agg(alert_key order by alert_key) filter (where last_sent_at is null or last_sent_at < first_seen_at), '{}'),
           coalesce(array_agg(alert_key order by alert_key) filter (where last_sent_at >= first_seen_at), '{}'),
           min(first_seen_at)
      into v_new, v_reminders, v_since
    from public.x_timeline_alert_state where alert_key = any(v_alerts);
    if 'fxtwitter_down' = any(v_alerts) then -- the outage began at the last good read, not when the alert opened
      v_since := least(v_since, (select min((a.value->>'last')::timestamptz) from jsonb_each(v_acc) a));
    end if;
    -- Recovery mail only for incidents that were actually emailed.
    select coalesce(array_agg(alert_key order by alert_key), '{}') into v_recovered from public.x_timeline_alert_state
    where active and not (v_active ? alert_key) and last_sent_at is not null and last_sent_at >= first_seen_at;
    update public.x_timeline_alert_state set active = false, cleared_at = now(), updated_at = now(),
      detail = case when alert_key = 'fxtwitter_down' then detail || jsonb_build_object('rule', 'episode60', 'accounts', v_acc, 'closing', to_jsonb(v_close)) else detail end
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
      'SAMPLE ONLY, nothing is wrong. A real alert would say: nhl_rosters is switched to the scraper and has had no successful read for at least 60 minutes.'));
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
        public.x_timeline_watchdog_label(v_key), replace(v_detail->>'note', E'\n', '<br>'));
    end loop;
    foreach v_key in array v_recovered loop
      v_lines := v_lines || format('✅ Recovered: %s', public.x_timeline_watchdog_label(v_key));
      v_items := v_items || format('<li style="margin:8px 0;color:#2e7d32"><b>✅ Recovered:</b> %s</li>',
        public.x_timeline_watchdog_label(v_key));
      if v_key = 'fxtwitter_down' then
        v_lines := v_lines || v_close;
        v_items := v_items || (select string_agg('<li style="margin:8px 0">' || c || '</li>', '' order by i) from unnest(v_close) with ordinality u(c, i));
      end if;
    end loop;
    v_lines := v_lines || array['',
      '👉 WHAT TO DO',
      '1. Check FxTwitter: https://api.fxtwitter.com/2/profile/id:2606458386/statuses?count=20',
      '2. Verify a fresh post ID in shadow storage and its expected destination. A successful poll can repeat older posts.',
      '3. Check recent gap and enqueue errors before considering recovery.',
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
      || '<li>Check FxTwitter: <a href="https://api.fxtwitter.com/2/profile/id:2606458386/statuses?count=20">api.fxtwitter.com</a></li>'
      || '<li>Verify a fresh post ID in shadow storage and its expected destination. A successful poll can repeat older posts.</li>'
      || '<li>Check recent gap and enqueue errors before considering recovery.</li>'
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
      else '✅ The listed alert conditions have cleared. Check fresh post delivery separately.' end, ''];
    foreach v_key in array v_recovered loop
      v_lines := v_lines || format('✅ %s: cleared', public.x_timeline_watchdog_label(v_key));
      v_items := v_items || format('<li>✅ %s: cleared</li>', public.x_timeline_watchdog_label(v_key));
    end loop;
    if v_recovered = array['fxtwitter_down'] then
      v_subject := '✅ FHFH X poller: every account is being read again'; v_items := '';
      v_lines := array['✅ Every tracked X account is being read again.', ''];
    end if;
    if 'fxtwitter_down' = any(v_recovered) then
      v_lines := v_lines || v_close;
      v_items := v_items || (select string_agg('<li style="margin:8px 0">' || c || '</li>', '' order by i) from unnest(v_close) with ordinality u(c, i));
    end if;
    v_html := '<div style="font-family:Arial,sans-serif;max-width:640px">'
      || '<div style="background:#2e7d32;color:#fff;padding:14px 20px;border-radius:6px;font-size:18px;font-weight:bold">'
      || case when v_recovered = array['fxtwitter_down'] then '✅ Every tracked X account is being read again' else '✅ Resolved: FHFH X poller' end || '</div><ul style="font-size:15px">' || v_items || '</ul></div>';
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
$function$;
