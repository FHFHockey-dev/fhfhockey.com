-- EMERGENCY: stop all rolling catch-up capture now. DRAFT, NOT RUN on a hosted database.
-- It replaces the ten trigger functions with "do nothing". That takes no lock on any import table, so it never waits for a
-- running import and never makes one wait. Imports behave as if the triggers were gone.
-- Changes made while it is off are not logged. The catch-up knows: capture_problems() lists ten functions as switched_off,
-- coverage reads unknown, and after rolling_catchup_emergency_on.sql the next tick reconciles every player.
begin;
set local lock_timeout = '2s';
do $$
declare target record;
begin
  for target in select p.proname from pg_catalog.pg_proc p
    where p.pronamespace = 'rolling_catchup'::regnamespace and p.prorettype = 'trigger'::regtype
  loop
    execute format('create or replace function rolling_catchup.%I() returns trigger language plpgsql security definer set search_path = %L as %L',
      target.proname, '', 'begin return null; end');
  end loop;
end $$;
commit;
