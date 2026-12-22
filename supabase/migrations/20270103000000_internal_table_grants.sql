-- Internal tables are read and written only by the server.
begin;
set local lock_timeout = '1s';
set local statement_timeout = '15s';

revoke all on table
    public.cron_job_audit,
    public.forge_projection_accuracy_daily,
    public.forge_projection_accuracy_player,
    public.forge_projection_accuracy_stat_daily,
    public.forge_projection_calibration_daily,
    public.forge_projection_results,
    public.forge_runs
from public, anon, authenticated;

drop policy if exists "Enable read access for all users" on public.cron_job_audit;
drop policy if exists public_read on public.forge_projection_accuracy_daily;
drop policy if exists public_read on public.forge_projection_accuracy_player;
drop policy if exists public_read on public.forge_projection_accuracy_stat_daily;
drop policy if exists public_read on public.forge_projection_calibration_daily;
drop policy if exists public_read on public.forge_projection_results;
drop policy if exists public_read on public.forge_runs;

commit;
