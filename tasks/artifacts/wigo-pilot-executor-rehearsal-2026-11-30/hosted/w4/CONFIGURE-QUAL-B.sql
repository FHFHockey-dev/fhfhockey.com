-- WiGO 10.4 qualification run B (W-4). NOT EXECUTED. Run between 17:05 and 17:25 UTC on the same day, after
-- run A's receipts are exported. psql -v qual_date=YYYY-MM-DD.
-- Run A's rows are archived but not deleted: its read permit is set-once and pins the day as spent.
-- Slot 2 at 17:30 is never dispatched on time. The late job sends a correctly signed dispatch at 17:31:30 (+90 s),
-- which the handler and begin_slot must refuse. Job B runs tick() at 17:33 and must send no HTTP.
begin;
select set_config('wigo.qual_date', :'qual_date', true);
do $$
declare job bigint; late bigint; d text := current_setting('wigo.qual_date');
begin
  if current_user <> session_user or (select state from wigo_pilot.run) <> 'stopped'
     or exists (select 1 from cron.job where jobname in ('wigo-pilot-qual-b', 'wigo-pilot-qual-late')) then
    raise exception 'run A not stopped, or job name collision';
  end if;
  insert into wigo_pilot.qual_archive (run, slots, dispatch_log, read_permit)
  select to_jsonb(r), (select jsonb_agg(to_jsonb(s) order by s.day_number) from wigo_pilot.slots s),
         coalesce((select jsonb_agg(to_jsonb(l)) from wigo_pilot.dispatch_log l), '[]'),
         coalesce((select jsonb_agg(to_jsonb(p) - 'token_sha256') from wigo_pilot.read_permit p), '[]')
  from wigo_pilot.run r;
  insert into wigo_pilot.slots (day_number, scheduled_at, enroll_limit, witness)
  values (2, (d || ' 17:30:00+00')::timestamptz, 0, false);
  job := cron.schedule('wigo-pilot-qual-b', format('33 17 %s %s *', extract(day from d::date)::int, extract(month from d::date)::int),
                       'SELECT wigo_pilot.tick();');
  late := cron.schedule('wigo-pilot-qual-late', format('31 17 %s %s *', extract(day from d::date)::int, extract(month from d::date)::int),
                        'SELECT wigo_pilot.qual_enqueue_late(2, 30);');
  -- Qualification only: reopen the singleton run for slot 2. Production never reopens a stopped run.
  update wigo_pilot.run set state = 'active', job_id = job, terminal_reason = null, terminal_at = null,
    scheduler_disable_failed = false;
end $$;
commit;
