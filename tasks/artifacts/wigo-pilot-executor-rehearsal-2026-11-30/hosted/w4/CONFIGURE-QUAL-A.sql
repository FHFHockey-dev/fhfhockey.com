-- WiGO 10.4 qualification run A (W-4). NOT EXECUTED. psql -v qual_date=YYYY-MM-DD (one UTC day, chosen at approval).
-- Slot 1 at 17:00:00 UTC: a zero-data witness read (enroll_limit 0, witness true).
-- Job A runs tick() at 17:00 and 17:03. At 17:03 the run is already stopped, so the expected result is
-- 'inactive' with no HTTP. The dup job replays slot 1's exact signed request 20 s after 17:00.
begin;
select set_config('wigo.qual_date', :'qual_date', true);
insert into wigo_pilot.slots (day_number, scheduled_at, enroll_limit, witness)
values (1, (:'qual_date' || ' 17:00:00+00')::timestamptz, 0, true);
do $$
declare job bigint; dup bigint; d text := current_setting('wigo.qual_date');
begin
  if current_user <> session_user or exists (select 1 from cron.job where jobname like 'wigo-pilot-qual-%') then
    raise exception 'WiGO qualification principal or job name collision';
  end if;
  job := cron.schedule('wigo-pilot-qual-a', format('0,3 17 %s %s *', extract(day from d::date)::int, extract(month from d::date)::int),
                       'SELECT wigo_pilot.tick();');
  dup := cron.schedule('wigo-pilot-qual-dup', format('0 17 %s %s *', extract(day from d::date)::int, extract(month from d::date)::int),
                       'SELECT wigo_pilot.qual_replay(1, 20);');
  insert into wigo_pilot.run (state, job_id, cron_user) values ('active', job, current_user);
end $$;
commit;
