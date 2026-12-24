-- One internal view is used only by the server, so the public and signed-in roles need no rights on it.
-- service_role and postgres are unchanged.
begin;
set local lock_timeout = '1s';
set local statement_timeout = '15s';

revoke all on table public.job_run_details
from public, anon, authenticated;

commit;
