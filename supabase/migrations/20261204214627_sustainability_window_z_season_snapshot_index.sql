-- The ordinary rebuild-score prerequisite checks that Window Z exists for the
-- season and snapshot date with one limit-1 read:
--   select=player_id & season_id=eq.S & snapshot_date=eq.D & limit=1
-- sustainability_window_z had no index on snapshot_date, so that read walked
-- idx_suswinz_season through every earlier day of the season (about 15.5k rows
-- are added per day) and hit the API statement timeout (57014) on the offset-0
-- score page on 2026-11-29, 2026-11-30 and 2026-12-03.
--
-- Production: built by hand on 2026-12-04 between 21:30 and 21:46 UTC with TJ's
-- approval, as one bounded transaction (lock_timeout 5 s, statement_timeout
-- 300 s, create index if not exists). Post-check 21:46:27Z: valid and ready,
-- 17 MB; the exact Window Z read plans an Index Scan using this index. No
-- migration-ledger row was written.
--
-- When the index already exists this file is a no-op and takes no table lock.
-- A bare `create index if not exists` would still queue for a SHARE lock behind
-- in-flight Window Z writers before noticing the index (checked on PG 15).
-- To build it by hand without blocking writers, run this alone, outside a
-- transaction:
--   create index concurrently if not exists idx_suswinz_season_snapshot
--     on public.sustainability_window_z using btree (season_id, snapshot_date);
-- Rollback: drop index concurrently if exists public.idx_suswinz_season_snapshot;

do $$
begin
  if to_regclass('public.idx_suswinz_season_snapshot') is null then
    create index idx_suswinz_season_snapshot
      on public.sustainability_window_z using btree (season_id, snapshot_date);
  end if;
end
$$;
