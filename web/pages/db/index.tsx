// /Users/tim/Desktop/FHFH/fhfhockey.com/web/pages/db/index.tsx

import { useEffect, useRef, useState } from "react";
import {
  Button,
  Card,
  CardActions,
  CardContent,
  Typography,
  TextField, Checkbox, FormControlLabel, FormGroup
} from "@mui/material";
import Link from "next/link";
import { useAuth } from "contexts/AuthProviderContext";

import Grid from "@mui/material/Unstable_Grid2"; // Grid version 2

import Container from "components/Layout/Container";
import { type GameFinalityInput, resolveGameFinality } from "lib/games/gameFinality";
import supabase, { doPOST } from "lib/supabase";
import { useSnackbar } from "notistack";
import useCurrentSeason from "hooks/useCurrentSeason";
import AdminPageGate from "components/Admin/AdminPageGate";
import styles from "./db-index.module.scss";
import { formatSeason } from "utils/stats/formatters";
import CronRouteRunner from "components/Admin/CronRouteRunner";

const NST_TEAM_TABLES = ["nst_team_all", "nst_team_5v5", "nst_team_pp", "nst_team_pk"] as const;
type NstTeamTable = (typeof NST_TEAM_TABLES)[number];

function DatabasePage() {
  const { enqueueSnackbar } = useSnackbar();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";

  const [numPlayers, setNumPlayers] = useState(0);
  const [numSeasons, setNumSeasons] = useState(0);
  const [numTeams, setNumTeams] = useState(0);
  const [numGames, setNumGames] = useState(0);
  const [games, setGames] = useState<{ id: number; date: string }[]>([]);
  const [powerPlayInput, setPowerPlayInput] = useState<string>("all"); // State for gameId input
  const [shiftChartsInput, setShiftChartsInput] = useState<string>("all"); // State for Shift Charts input
  const [nstTeamTables, setNstTeamTables] = useState<NstTeamTable[]>([]);
  const [nstTeamFrom, setNstTeamFrom] = useState("");
  const [nstTeamTo, setNstTeamTo] = useState("");
  const [nstTeamResult, setNstTeamResult] = useState<string | null>(null);
  const [standingsDetailsInput, setStandingsDetailsInput] =
    useState<string>("all");
  const [teamsSeasonIdInput, setTeamsSeasonIdInput] = useState<string>("");
  const [gamesSeasonIdInput, setGamesSeasonIdInput] = useState<string>("");
  const [skoAsOfInput, setSkoAsOfInput] = useState<string>("");
  const [skoLoading, setSkoLoading] = useState(false);
  const [nstTeamStatsLoading, setNstTeamStatsLoading] = useState(false);
  const nstTeamRequestInFlight = useRef(false);
  const season = useCurrentSeason();
  console.log(season);

  const nstManualReady = nstTeamTables.length > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(nstTeamFrom) && /^\d{4}-\d{2}-\d{2}$/.test(nstTeamTo) &&
    nstTeamFrom <= nstTeamTo;

  function toggleNstTeamTable(table: NstTeamTable, checked: boolean) {
    setNstTeamResult(null);
    setNstTeamTables(previous => !checked ? previous.filter(value => value !== table)
      : table === "nst_team_all" ? [table]
      : previous.includes("nst_team_all") ? previous
      : NST_TEAM_TABLES.filter(value => value === table || previous.includes(value)));
  }

  async function updatePlayers() {
    try {
      const { message, success } = await doPOST("/api/v1/db/update-players");
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  async function updateSeasons() {
    try {
      const { message, success } = await doPOST("/api/v1/db/update-seasons");
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  async function updateTeams() {
    try {
      const seasonId = teamsSeasonIdInput.trim();
      const endpoint = seasonId
        ? `/api/v1/db/update-teams?seasonId=${encodeURIComponent(seasonId)}`
        : "/api/v1/db/update-teams";
      const { message, success } = await doPOST(endpoint);
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  async function updateGames() {
    try {
      const seasonId = gamesSeasonIdInput.trim();
      const endpoint = seasonId
        ? `/api/v1/db/update-games?seasonId=${encodeURIComponent(seasonId)}`
        : "/api/v1/db/update-games";
      const { message, success } = await doPOST(endpoint);
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  async function updateStats() {
    try {
      if (games.length) {
        for (const game of games) {
          const { message, success } = await doPOST(
            `/api/v1/db/update-stats/${game.id}`
          );
          enqueueSnackbar(message, {
            variant: success ? "success" : "error"
          });
        }
      }
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  async function updateLineCombinations() {
    try {
      const { message, success } = await doPOST(
        "/api/v1/db/update-line-combinations"
      );
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  async function updatePowerPlayTimeframes() {
    try {
      // Validate input
      const trimmedInput = powerPlayInput.trim().toLowerCase();
      if (trimmedInput !== "all" && isNaN(Number(trimmedInput))) {
        enqueueSnackbar("Please enter a valid game ID or 'all'.", {
          variant: "error"
        });
        return;
      }

      // Construct the endpoint URL
      const endpoint =
        trimmedInput === "all"
          ? "/api/v1/db/powerPlayTimeFrame?gameId=all"
          : `/api/v1/db/powerPlayTimeFrame?gameId=${trimmedInput}`;

      const { message, success } = await doPOST(endpoint);
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  async function updateShiftCharts() {
    try {
      // Validate input
      const trimmedInput = shiftChartsInput.trim().toLowerCase();
      if (trimmedInput !== "all" && isNaN(Number(trimmedInput))) {
        enqueueSnackbar("Please enter a valid game ID or 'all'.", {
          variant: "error"
        });
        return;
      }

      // Construct the endpoint URL
      const endpoint =
        trimmedInput === "all"
          ? "/api/v1/db/shift-charts?gameId=all"
          : `/api/v1/db/shift-charts?gameId=${trimmedInput}`;

      const { message, success } = await doPOST(endpoint);
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  // One explicit request; any remaining pairs require another deliberate click.
  async function updateNstTeamStats(mode: "nightly" | "manual") {
    if (nstTeamRequestInFlight.current || (mode === "manual" && !nstManualReady)) return;
    nstTeamRequestInFlight.current = true;
    setNstTeamStatsLoading(true);
    setNstTeamResult(null);
    try {
      const query = mode === "nightly" ? "date=all" : new URLSearchParams({
        tables: nstTeamTables.join(","), from: nstTeamFrom, to: nstTeamTo,
      }).toString();
      const response = await doPOST(`/api/Teams/nst-team-stats?${query}`);
      enqueueSnackbar(response.message, {
        variant: response.success === false ? "error" : response.complete === false ? "warning" : "success",
      });
      if (mode === "manual" && Number.isInteger(response.remainingDatesCount) && response.remainingDatesCount >= 0 &&
          Number.isInteger(response.remainingPairsCount) && response.remainingPairsCount >= 0) {
        const dates = Array.isArray(response.remainingDates) ? response.remainingDates.filter((date: unknown) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) : [];
        setNstTeamResult(`${response.remainingDatesCount} dates and ${response.remainingPairsCount} table-date pairs remain.${dates.length ? ` Next dates: ${dates.join(", ")}.` : ""}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "NST team stats request failed.";
      enqueueSnackbar(message, { variant: "error" });
    } finally {
      nstTeamRequestInFlight.current = false;
      setNstTeamStatsLoading(false);
    }
  }

  async function updateGameGoalProjections() {
    try {
      const { message, success } = await doPOST(
        "/api/v1/db/update-game-goal-projections?date=all"
      );
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  async function runSkoPredictions() {
    try {
      setSkoLoading(true);
      const trimmed = skoAsOfInput.trim();
      const endpoint = trimmed
        ? `/api/v1/ml/update-predictions-sko?asOfDate=${encodeURIComponent(
            trimmed
          )}`
        : "/api/v1/ml/update-predictions-sko";

      const { message, success } = await doPOST(endpoint);
      enqueueSnackbar(message ?? "sKO predictions updated", {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    } finally {
      setSkoLoading(false);
    }
  }

  async function updateStandingsDetails() {
    try {
      // Convert input to lowercase, trim whitespace
      const trimmedInput = standingsDetailsInput.trim().toLowerCase();

      // Validate: allow 'all' or a YYYY-MM-DD date
      if (trimmedInput !== "all" && !/^\d{4}-\d{2}-\d{2}$/.test(trimmedInput)) {
        enqueueSnackbar(
          "Please enter a valid date in YYYY-MM-DD format or 'all'.",
          {
            variant: "error"
          }
        );
        return;
      }

      // Construct the endpoint URL with the date query parameter
      const endpoint = `/api/v1/db/update-standings-details?date=${encodeURIComponent(
        trimmedInput
      )}`;

      // POST to the endpoint (adminOnly-protected)
      const { message, success } = await doPOST(endpoint);
      enqueueSnackbar(message, {
        variant: success ? "success" : "error"
      });
    } catch (e: any) {
      console.error(e.message);
      enqueueSnackbar(e.message, {
        variant: "error"
      });
    }
  }

  useEffect(() => {
    if (!isAdmin) return;

    (async () => {
      const { count: numPlayers } = await supabase
        .from("players")
        .select("id", { count: "exact", head: true });
      setNumPlayers(numPlayers ?? 0);

      const { count: numSeasons } = await supabase
        .from("seasons")
        .select("id", { count: "exact", head: true });
      setNumSeasons(numSeasons ?? 0);

      const { count: numTeams } = await supabase
        .from("teams")
        .select("id", { count: "exact", head: true });
      setNumTeams(numTeams ?? 0);
    })();
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin || !season?.seasonId) return;
    (async () => {
      const { count: numGames } = await supabase
        .from("games")
        .select("id", { count: "exact", head: true })
        .eq("seasonId", season.seasonId);
      setNumGames(numGames ?? 0);

      // Rule 19: started games are candidates; the stored game state decides
      // which are finished (contract nhl-game-state-v1, start + 8 h fallback).
      const now = new Date();
      const { data: startedGames } = await supabase
        .from("games")
        .select("id,date,startTime,game_state,game_schedule_state,game_state_observed_at")
        .eq("seasonId", season.seasonId)
        .lte("startTime", now.toISOString())
        .order("date", { ascending: false })
        // The generated types predate the game-state columns (migration 146).
        .returns<Array<GameFinalityInput & { id: number; date: string }>>();
      const finishedGames = (startedGames ?? []).filter(
        (game) => resolveGameFinality(game, now).isFinal
      );
      setGames(
        finishedGames.slice(0, 20).map((game) => ({ id: game.id, date: game.date }))
      );
    })();
  }, [isAdmin, season?.seasonId]);

  return (
    <Container className={styles.page}>
      <div className={styles.topbar}>
        <div>
          <span className={styles.eyebrow}>Admin · Database</span>
          <h1>Supabase Database</h1>
        </div>
        <Link href="/db/runner" className={styles.topLink}>
          Open the route runner
        </Link>
      </div>

      <Grid container spacing={2} alignItems="stretch">
        {/* Players / Rosters Table Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%", // Ensures the card fills the Grid item's height
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                PLAYERS / ROSTERS
              </Typography>
              <p className={styles.cardFigure}>
                <strong>{numPlayers.toLocaleString()}</strong> players
              </p>
              <Typography variant="body2">
                Updates the <code>players</code> and <code>rosters</code> tables together.
              </Typography>
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updatePlayers}>
                Update
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Seasons Table Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                SEASONS
              </Typography>
              <p className={styles.cardFigure}>
                <strong>{numSeasons.toLocaleString()}</strong> seasons
              </p>
              <Typography variant="body2">
                Updates the <code>seasons</code> table.
              </Typography>
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updateSeasons}>
                Update
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Teams Table Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                TEAMS
              </Typography>
              <p className={styles.cardFigure}>
                <strong>{numTeams.toLocaleString()}</strong> teams
              </p>
              <Typography variant="body2">
                Updates the <code>teams</code> and <code>team_season</code> tables.
              </Typography>
              <TextField
                label="Season ID (optional)"
                variant="outlined"
                size="small"
                fullWidth
                margin="normal"
                value={teamsSeasonIdInput}
                onChange={(e) => setTeamsSeasonIdInput(e.target.value)}
                placeholder="e.g. 20252026"
              />
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updateTeams}>
                Update
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Games Table Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                GAMES
              </Typography>
              <p className={styles.cardFigure}>
                <strong>{numGames.toLocaleString()}</strong> games in {season ? `the ${formatSeason(season.seasonId)}` : "this"} season
              </p>
              <Typography variant="body2">
                Updates the <code>games</code> table.
              </Typography>
              <TextField
                label="Season ID (optional)"
                variant="outlined"
                size="small"
                fullWidth
                margin="normal"
                value={gamesSeasonIdInput}
                onChange={(e) => setGamesSeasonIdInput(e.target.value)}
                placeholder="e.g. 20252026"
              />
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updateGames}>
                Update
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Stats Table Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                STATS
              </Typography>
              <Typography variant="body2">
                Update stats for {games.length} games between{" "}
                {games.at(0)?.date} ~ {games.at(-1)?.date}
              </Typography>
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updateStats}>
                Update
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Power Play Timeframes Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                PP TIMEFRAMES
              </Typography>
              <Typography variant="body2">
                Update the power play timeframes data for a specific game or all
                games.
              </Typography>
              {/* Optional Input Field for gameId */}
              <TextField
                label="Game ID or 'all'"
                variant="outlined"
                size="small"
                fullWidth
                margin="normal"
                value={powerPlayInput}
                onChange={(e) => setPowerPlayInput(e.target.value)}
                placeholder="Enter game ID or 'all'"
              />
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updatePowerPlayTimeframes}>
                Update Power Play Timeframes
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Line Combinations Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                LINE COMBOS
              </Typography>
              <Typography variant="body2">
                Update the line combinations data for unprocessed games.
              </Typography>
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updateLineCombinations}>
                Update
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Shift Charts Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                SHIFT CHARTS
              </Typography>
              <Typography variant="body2">
                Update shift charts data for a specific game or all games.
              </Typography>
              {/* Input Field for gameId */}
              <TextField
                label="Game ID or 'all'"
                variant="outlined"
                size="small"
                fullWidth
                margin="normal"
                value={shiftChartsInput}
                onChange={(e) => setShiftChartsInput(e.target.value)}
                placeholder="Enter game ID or 'all'"
              />
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updateShiftCharts}>
                Update Shift Charts
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* NST Team Stats Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent>
              <Typography gutterBottom variant="h5" component="div">
                NST Team Stats
              </Typography>
              <Typography variant="body2">
                Choose the nightly equivalent, or fill only the selected tables in a date range with one bounded request.
              </Typography>
              <FormGroup>
                {NST_TEAM_TABLES.map(table => <FormControlLabel key={table}
                  control={<Checkbox checked={nstTeamTables.includes(table)}
                    disabled={nstTeamStatsLoading || (table !== "nst_team_all" && nstTeamTables.includes("nst_team_all"))}
                    onChange={(_, checked) => toggleNstTeamTable(table, checked)} />}
                  label={table} />)}
              </FormGroup>
              <Typography variant="body2">nst_team_all can only be filled alone.</Typography>
              <Typography variant="caption" display="block">FORGE reads this table</Typography>
              <TextField label="From" type="date" InputLabelProps={{ shrink: true }} size="small" fullWidth margin="normal"
                disabled={nstTeamStatsLoading} value={nstTeamFrom}
                onChange={event => { setNstTeamFrom(event.target.value); setNstTeamResult(null); }} />
              <TextField label="To" type="date" InputLabelProps={{ shrink: true }} size="small" fullWidth margin="normal"
                disabled={nstTeamStatsLoading} value={nstTeamTo}
                onChange={event => { setNstTeamTo(event.target.value); setNstTeamResult(null); }} />
              {nstTeamResult ? <Typography variant="body2" role="status" className={styles.pendingNote}>{nstTeamResult}</Typography> : null}
            </CardContent>
            <CardActions>
              <Button size="small" onClick={() => updateNstTeamStats("nightly")} disabled={nstTeamStatsLoading}>
                Run nightly equivalent
              </Button>
              <Button size="small" onClick={() => updateNstTeamStats("manual")} disabled={nstTeamStatsLoading || !nstManualReady}>
                Fill selected tables once
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Game Goal Projections Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                GAME GOAL PROJECTIONS
              </Typography>
              <Typography variant="body2">
                Update the legacy game-level projected goals and win odds for
                all current games. This updates the <code>expected_goals</code> table.
              </Typography>
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updateGameGoalProjections}>
                Update Goal Projections
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {/* Standings Details Card */}
        <Grid xs={12} sm={6} md={4}>
          <Card
            sx={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <CardContent sx={{ flexGrow: 1 }}>
              <Typography gutterBottom variant="h5" component="div">
                STANDINGS DETAILS
              </Typography>
              <Typography variant="body2">
                Update NHL standings data for a single date (YYYY-MM-DD) or all
                dates (<strong>all</strong>) in the current season.
              </Typography>

              <TextField
                label="Date (YYYY-MM-DD) or 'all'"
                variant="outlined"
                size="small"
                fullWidth
                margin="normal"
                value={standingsDetailsInput}
                onChange={(e) => setStandingsDetailsInput(e.target.value)}
                placeholder="e.g. 2025-02-10 or 'all'"
              />
            </CardContent>
            <CardActions>
              <Button size="small" onClick={updateStandingsDetails}>
                Update Standings Details
              </Button>
            </CardActions>
          </Card>
        </Grid>

        {isAdmin && (
          <Grid xs={12} sm={6} md={4}>
            <Card
              sx={{
                height: "100%",
                display: "flex",
                flexDirection: "column",
              }}
            >
              <CardContent sx={{ flexGrow: 1 }}>
                <Typography gutterBottom variant="h5" component="div">
                  sKO PREDICTIONS
                </Typography>
                <Typography variant="body2">
                  Run the Supabase upsert for Sustainability K-Value Outlook
                  predictions using the latest modeling artifacts. Leave the
                  date blank to use the most recent run or enter YYYY-MM-DD to
                  override the as-of date.
                </Typography>
                <TextField
                  label="As-of date (optional)"
                  variant="outlined"
                  size="small"
                  fullWidth
                  margin="normal"
                  value={skoAsOfInput}
                  onChange={(e) => setSkoAsOfInput(e.target.value)}
                  placeholder="2025-01-05"
                />
              </CardContent>
              <CardActions>
                <Button
                  size="small"
                  onClick={runSkoPredictions}
                  disabled={skoLoading}
                >
                  {skoLoading ? "Running…" : "Run sKO Upsert"}
                </Button>
              </CardActions>
            </Card>
          </Grid>
        )}

        {/* New Card/Button to link to the CSV Upsert Page */}
        {isAdmin && ( // Only show this card/link if user is admin
          <Grid xs={12} sm={6} md={4}>
            {" "}
            {/* Adjust grid size as needed */}
            <Card
              sx={{
                height: "100%",
                display: "flex",
                flexDirection: "column",
              }}
            >
              <CardContent sx={{ flexGrow: 1 }}>
                <Typography gutterBottom variant="h5" component="div">
                  CSV PROJECTION IMPORTER
                </Typography>
                <Typography variant="body2">
                  Upload CSV files, standardize player names and column metrics,
                  and upsert projections to new Supabase tables.
                </Typography>
              </CardContent>
              <CardActions>
                <Link href="/db/upsert-projections" passHref legacyBehavior>
                  <Button
                    component="a"
                    size="small"
                    variant="contained"
                    color="success"
                  >
                    Go to Importer
                  </Button>
                </Link>
              </CardActions>
            </Card>
          </Grid>
        )}

        {isAdmin && (
          <Grid xs={12}>
            <CronRouteRunner />
          </Grid>
        )}
      </Grid>

    </Container>
  );
}

export default function Page() {
  return (
    <AdminPageGate>
      <DatabasePage />
    </AdminPageGate>
  );
}
