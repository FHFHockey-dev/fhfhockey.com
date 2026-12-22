-- Restores the exact browser grants and policies that 20261222150000 removed.
-- Needs its own approval. It reopens browser writes to unprotected entitlement rows.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

grant select, insert, update, delete, truncate, references, trigger on table
  public.user_entitlements,
  public.user_provider_preferences
to anon, authenticated;

create policy user_entitlements_insert_own on public.user_entitlements
  for insert with check (((select auth.uid() as uid) = user_id));
create policy user_entitlements_update_own on public.user_entitlements
  for update using (((select auth.uid() as uid) = user_id)) with check (((select auth.uid() as uid) = user_id));
create policy user_entitlements_delete_own on public.user_entitlements
  for delete using (((select auth.uid() as uid) = user_id));
create policy user_provider_preferences_delete_own on public.user_provider_preferences
  for delete using (((select auth.uid() as uid) = user_id));

commit;
