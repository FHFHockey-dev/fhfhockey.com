
create table public."PROJECTIONS_20262027_ESPN_SKATERS" (
  upload_batch_id uuid default gen_random_uuid() not null,
  player_id bigint,
  "ESPN_Player_ID" bigint not null,
  "Player_Name" text not null,
  "Team_Abbreviation" text,
  "Position" text not null,
  "Games_Played" numeric,
  "Goals" numeric,
  "Assists" numeric,
  "Points" numeric,
  "Plus_Minus" numeric,
  "Penalty_Minutes" numeric,
  "PP_Goals" numeric,
  "PP_Assists" numeric,
  "PP_Points" numeric,
  "SH_Goals" numeric,
  "SH_Assists" numeric,
  "SH_Points" numeric,
  "Shots_on_Goal" numeric,
  "Time_on_Ice_Per_Game" numeric,
  "Total_Time_on_Ice" numeric,
  "Blocked_Shots" numeric,
  "Hits" numeric,
  "Fantasy_Points" numeric,
  "ESPN_Stats" jsonb not null default '{}'::jsonb,
  constraint "PROJECTIONS_20262027_ESPN_SKATERS_pkey" primary key (upload_batch_id),
  constraint "PROJECTIONS_20262027_ESPN_SKATERS_espn_player_key" unique ("ESPN_Player_ID"),
  constraint "PROJECTIONS_20262027_ESPN_SKATERS_fk_player"
    foreign key (player_id) references public.players(id)
);

create index "PROJECTIONS_20262027_ESPN_SKATERS_player_id_idx"
  on public."PROJECTIONS_20262027_ESPN_SKATERS" (player_id);

alter table public."PROJECTIONS_20262027_ESPN_SKATERS" enable row level security;

create policy "Enable read access for all users"
  on public."PROJECTIONS_20262027_ESPN_SKATERS"
  for select
  to anon, authenticated
  using (true);

grant select on table public."PROJECTIONS_20262027_ESPN_SKATERS"
  to anon, authenticated;
grant select, insert, update, delete, truncate, references, trigger
  on table public."PROJECTIONS_20262027_ESPN_SKATERS"
  to service_role;

comment on table public."PROJECTIONS_20262027_ESPN_SKATERS"
  is 'ESPN Fantasy Hockey 2026-27 full-season skater projections collected from the anonymous FHL v3 API.';

create table public."PROJECTIONS_20262027_ESPN_GOALIES" (
  upload_batch_id uuid default gen_random_uuid() not null,
  player_id bigint,
  "ESPN_Player_ID" bigint not null,
  "Player_Name" text not null,
  "Team_Abbreviation" text,
  "Position" text not null,
  "Games_Played" numeric,
  "Wins_Goalie" numeric,
  "Losses_Goalie" numeric,
  "OTL" numeric,
  "Shutouts_Goalie" numeric,
  "Saves_Goalie" numeric,
  "Save_Percentage" numeric,
  "Ga" numeric,
  "Goals_Against_Average" numeric,
  "Sa" numeric,
  "Time_on_Ice" numeric,
  "Win_Percentage" numeric,
  "Fantasy_Points" numeric,
  "ESPN_Stats" jsonb not null default '{}'::jsonb,
  constraint "PROJECTIONS_20262027_ESPN_GOALIES_pkey" primary key (upload_batch_id),
  constraint "PROJECTIONS_20262027_ESPN_GOALIES_espn_player_key" unique ("ESPN_Player_ID"),
  constraint "PROJECTIONS_20262027_ESPN_GOALIES_fk_player"
    foreign key (player_id) references public.players(id)
);

create index "PROJECTIONS_20262027_ESPN_GOALIES_player_id_idx"
  on public."PROJECTIONS_20262027_ESPN_GOALIES" (player_id);

alter table public."PROJECTIONS_20262027_ESPN_GOALIES" enable row level security;

create policy "Enable read access for all users"
  on public."PROJECTIONS_20262027_ESPN_GOALIES"
  for select
  to anon, authenticated
  using (true);

grant select on table public."PROJECTIONS_20262027_ESPN_GOALIES"
  to anon, authenticated;
grant select, insert, update, delete, truncate, references, trigger
  on table public."PROJECTIONS_20262027_ESPN_GOALIES"
  to service_role;

comment on table public."PROJECTIONS_20262027_ESPN_GOALIES"
  is 'ESPN Fantasy Hockey 2026-27 full-season goalie projections collected from the anonymous FHL v3 API.';
