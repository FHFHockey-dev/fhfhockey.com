-- The baseline gave anon and authenticated every privilege on two user tables.
-- user_entitlements: no browser code reads or writes it. Server code issues and
-- reads every grant through service_role and the owner-run checkout and
-- access-code functions. A restrictive policy already hides the rows that grant
-- paid access, but a signed-in browser could still write other rows, such as one
-- holding another person's Patreon member id, which the unique index then holds
-- against that person's real link.
-- user_provider_preferences: the account page reads and upserts the owner's row,
-- and the Roster Schedule Optimizer reads it. No browser code deletes it.
-- Account and connection deletion cascade as the table owner and need no grant.
-- service_role and the restrictive entitlement policy are unchanged.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

revoke all on table
  public.user_entitlements,
  public.user_provider_preferences
from public, anon, authenticated;

grant select, insert, update on table public.user_provider_preferences to authenticated;

drop policy if exists user_entitlements_insert_own on public.user_entitlements;
drop policy if exists user_entitlements_update_own on public.user_entitlements;
drop policy if exists user_entitlements_delete_own on public.user_entitlements;
drop policy if exists user_provider_preferences_delete_own on public.user_provider_preferences;

commit;
