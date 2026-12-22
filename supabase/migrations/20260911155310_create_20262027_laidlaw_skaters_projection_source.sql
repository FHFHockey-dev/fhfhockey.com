-- Production ran the SQL below without the guard marked "fresh database". The guard only lets an empty database skip it.
do $fresh$
begin
  -- fresh database: the source table was made by hand and has no migration.
  if to_regclass('public."PROJECTIONS_20262027_CULLEN_SKATERS"') is null then
    raise notice 'Skipped: the source projection table does not exist here.';
    return;
  end if;
  execute $sql$
create table public."PROJECTIONS_20262027_LAIDLAW_SKATERS"
(like public."PROJECTIONS_20262027_CULLEN_SKATERS" including all);

alter table public."PROJECTIONS_20262027_LAIDLAW_SKATERS"
  add constraint "PROJECTIONS_20262027_LAIDLAW_SKATERS_player_id_fkey"
  foreign key (player_id) references public.players(id);

alter table public."PROJECTIONS_20262027_LAIDLAW_SKATERS" enable row level security;

create policy "Public projection read"
on public."PROJECTIONS_20262027_LAIDLAW_SKATERS"
for select
to anon, authenticated
using (true);
$sql$;
end
$fresh$;
