CREATE TABLE public."PROJECTIONS_20262027_BLAKE_AG_SKATERS" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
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
  "Shooting_Percentage" numeric,
  "Game_Winning_Goals" numeric,
  "Hits" numeric,
  "Blocked_Shots" numeric,
  "Faceoffs_Won" numeric,
  "Faceoffs_Lost" numeric,
  "Faceoff_Percentage" numeric,
  "Time_on_Ice_Per_Game" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_BLAKE_AG_SKATERS" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_BLAKE_AG_SKATERS" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_BLAKE_AG_SKATERS" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_BLAKE_AG_SKATERS" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_BLAKE_AG_SKATERS" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_NATE_AG_SKATERS" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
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
  "Shooting_Percentage" numeric,
  "Game_Winning_Goals" numeric,
  "Hits" numeric,
  "Blocked_Shots" numeric,
  "Faceoffs_Won" numeric,
  "Faceoffs_Lost" numeric,
  "Faceoff_Percentage" numeric,
  "Time_on_Ice_Per_Game" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_NATE_AG_SKATERS" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_NATE_AG_SKATERS" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_NATE_AG_SKATERS" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_NATE_AG_SKATERS" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_NATE_AG_SKATERS" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_AG_SKATERS" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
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
  "Shooting_Percentage" numeric,
  "Game_Winning_Goals" numeric,
  "Hits" numeric,
  "Blocked_Shots" numeric,
  "Faceoffs_Won" numeric,
  "Faceoffs_Lost" numeric,
  "Faceoff_Percentage" numeric,
  "Time_on_Ice_Per_Game" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_AG_SKATERS" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_AG_SKATERS" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_AG_SKATERS" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_AG_SKATERS" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_AG_SKATERS" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_DOM_SKATERS" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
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
  "Shooting_Percentage" numeric,
  "Game_Winning_Goals" numeric,
  "Hits" numeric,
  "Blocked_Shots" numeric,
  "Faceoffs_Won" numeric,
  "Faceoffs_Lost" numeric,
  "Faceoff_Percentage" numeric,
  "Time_on_Ice_Per_Game" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_DOM_SKATERS" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_DOM_SKATERS" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_DOM_SKATERS" TO service_role;
CREATE TABLE public."PROJECTIONS_20262027_DOM_GOALIES" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
  "Games_Played" numeric,
  "Games_Started_Goalie" numeric,
  "Wins_Goalie" numeric,
  "Losses_Goalie" numeric,
  "Overtime_Losses_Goalie" numeric,
  "Shutouts_Goalie" numeric,
  "Saves_Goalie" numeric,
  "Goals_Against_Goalie" numeric,
  "Shots_Against" numeric,
  "Save_Percentage" numeric,
  "Goals_Against_Average" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_DOM_GOALIES" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_DOM_GOALIES" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_DOM_GOALIES" TO service_role;
CREATE TABLE public."PROJECTIONS_20262027_DTZ_SKATERS" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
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
  "Shooting_Percentage" numeric,
  "Game_Winning_Goals" numeric,
  "Hits" numeric,
  "Blocked_Shots" numeric,
  "Faceoffs_Won" numeric,
  "Faceoffs_Lost" numeric,
  "Faceoff_Percentage" numeric,
  "Time_on_Ice_Per_Game" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_DTZ_SKATERS" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_DTZ_SKATERS" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_DTZ_SKATERS" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_DTZ_SKATERS" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_DTZ_SKATERS" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_DTZ_GOALIES" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
  "Games_Played" numeric,
  "Games_Started_Goalie" numeric,
  "Wins_Goalie" numeric,
  "Losses_Goalie" numeric,
  "Overtime_Losses_Goalie" numeric,
  "Shutouts_Goalie" numeric,
  "Saves_Goalie" numeric,
  "Goals_Against_Goalie" numeric,
  "Shots_Against" numeric,
  "Save_Percentage" numeric,
  "Goals_Against_Average" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_DTZ_GOALIES" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_DTZ_GOALIES" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_DTZ_GOALIES" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_DTZ_GOALIES" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_DTZ_GOALIES" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_LINEUPEXPERTS_SKATERS" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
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
  "Shooting_Percentage" numeric,
  "Game_Winning_Goals" numeric,
  "Hits" numeric,
  "Blocked_Shots" numeric,
  "Faceoffs_Won" numeric,
  "Faceoffs_Lost" numeric,
  "Faceoff_Percentage" numeric,
  "Time_on_Ice_Per_Game" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_LINEUPEXPERTS_SKATERS" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_LINEUPEXPERTS_SKATERS" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_LINEUPEXPERTS_SKATERS" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_LINEUPEXPERTS_SKATERS" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_LINEUPEXPERTS_SKATERS" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_LINEUPEXPERTS_GOALIES" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
  "Games_Played" numeric,
  "Games_Started_Goalie" numeric,
  "Wins_Goalie" numeric,
  "Losses_Goalie" numeric,
  "Overtime_Losses_Goalie" numeric,
  "Shutouts_Goalie" numeric,
  "Saves_Goalie" numeric,
  "Goals_Against_Goalie" numeric,
  "Shots_Against" numeric,
  "Save_Percentage" numeric,
  "Goals_Against_Average" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_LINEUPEXPERTS_GOALIES" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_LINEUPEXPERTS_GOALIES" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_LINEUPEXPERTS_GOALIES" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_LINEUPEXPERTS_GOALIES" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_LINEUPEXPERTS_GOALIES" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_5V5_SKATERS" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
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
  "Shooting_Percentage" numeric,
  "Game_Winning_Goals" numeric,
  "Hits" numeric,
  "Blocked_Shots" numeric,
  "Faceoffs_Won" numeric,
  "Faceoffs_Lost" numeric,
  "Faceoff_Percentage" numeric,
  "Time_on_Ice_Per_Game" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_5V5_SKATERS" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_5V5_SKATERS" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_5V5_SKATERS" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_5V5_SKATERS" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_5V5_SKATERS" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_5V5_GOALIES" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
  "Games_Played" numeric,
  "Games_Started_Goalie" numeric,
  "Wins_Goalie" numeric,
  "Losses_Goalie" numeric,
  "Overtime_Losses_Goalie" numeric,
  "Shutouts_Goalie" numeric,
  "Saves_Goalie" numeric,
  "Goals_Against_Goalie" numeric,
  "Shots_Against" numeric,
  "Save_Percentage" numeric,
  "Goals_Against_Average" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_5V5_GOALIES" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_5V5_GOALIES" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_5V5_GOALIES" TO service_role;
GRANT SELECT ON public."PROJECTIONS_20262027_5V5_GOALIES" TO anon, authenticated;
CREATE POLICY "Public projection read" ON public."PROJECTIONS_20262027_5V5_GOALIES" FOR SELECT TO anon, authenticated USING (true);
CREATE TABLE public."PROJECTIONS_20262027_DOBBER_SKATERS" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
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
  "Shooting_Percentage" numeric,
  "Game_Winning_Goals" numeric,
  "Hits" numeric,
  "Blocked_Shots" numeric,
  "Faceoffs_Won" numeric,
  "Faceoffs_Lost" numeric,
  "Faceoff_Percentage" numeric,
  "Time_on_Ice_Per_Game" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_DOBBER_SKATERS" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_DOBBER_SKATERS" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_DOBBER_SKATERS" TO service_role;
CREATE TABLE public."PROJECTIONS_20262027_DOBBER_GOALIES" (
  upload_batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id bigint NOT NULL UNIQUE REFERENCES public.players(id),
  "Player_Name" text,
  "Team_Abbreviation" text,
  "Position" text,
  "Games_Played" numeric,
  "Games_Started_Goalie" numeric,
  "Wins_Goalie" numeric,
  "Losses_Goalie" numeric,
  "Overtime_Losses_Goalie" numeric,
  "Shutouts_Goalie" numeric,
  "Saves_Goalie" numeric,
  "Goals_Against_Goalie" numeric,
  "Shots_Against" numeric,
  "Save_Percentage" numeric,
  "Goals_Against_Average" numeric
);
ALTER TABLE public."PROJECTIONS_20262027_DOBBER_GOALIES" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PROJECTIONS_20262027_DOBBER_GOALIES" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."PROJECTIONS_20262027_DOBBER_GOALIES" TO service_role;
