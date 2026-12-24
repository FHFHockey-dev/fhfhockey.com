import type { FixtureRow } from "./postgrestFixture";

/** MADE-UP DATA for the FORGE accountability tests and screenshots. Players, projections and results are invented by a
 * seeded generator; nothing here was read from a database. It has rows of both kinds.
 * Rows use the database's column names and string numerics. */
export type FixtureTables = Record<"forge_served_forecast_ledger" | "forge_served_forecast_universe" | "games" | "players", FixtureRow[]>;
export const FIXTURE_NOW = "2026-12-22T17:00:00.000Z";
const TEAMS = [10, 8, 6, 3, 2, 1, 5, 4];
const STAT_COLUMNS = ["goals", "assists", "pp_points", "shots", "hits", "blocks", "saves", "goals_against", "shots_against"];
const day = (date: string, offset: number) => new Date(Date.parse(`${date}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
const text = (value: number | null) => value === null ? null : value.toFixed(4);
const skaterPoints = (s: number[]) => 3 * s[0] + 2 * s[1] + s[2] + 0.2 * s[3] + 0.2 * s[4] + 0.25 * s[5];
const goaliePoints = (s: number[]) => 0.2 * s[0] - s[1] + 4 * s[2] + 3 * s[3];

/** One ledger row; every value can be overridden so a test states exactly what it checks. */
export function ledgerRow(over: FixtureRow = {}): FixtureRow {
  const servedDate = over.served_date ?? "2026-12-10";
  return { served_date: servedDate, season_id: 20262027, player_id: 9000001, game_id: 2026020001, source: "bridge_exact", player_class: "skater", team_id: 10, opponent_team_id: 8,
    is_home: true, scheduled_at: `${day(servedDate, 1)}T00:00:00+00:00`, dressed: true, started: null, settled_at: "2026-12-11T11:00:00+00:00", run_id: "00000000-0000-4000-8000-000000000001",
    source_watermark: "fixture", market_lines: null, forecast_basis: null, issued_at: `${servedDate}T10:05:00+00:00`, participation_probability: null,  exp_win_prob: null, exp_shutout_prob: null, act_win: null, act_shutout: null,
    ...Object.fromEntries(STAT_COLUMNS.flatMap(stat => [[`exp_${stat}`, null], [`act_${stat}`, null]])), exp_fantasy_points: "2.0000", act_fantasy_points: "1.0000", ...over };
}

/** The moved game of these tables, on its new date. */
export const movedGame = (tables: FixtureTables) => tables.games.find(row => row.date !== MOVED_FROM && tables.forge_served_forecast_ledger.some(item => item.game_id === row.id && item.served_date === MOVED_FROM))!;

function random(seed: number) {
  let state = seed;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
}
const poisson = (next: () => number, mean: number) => { let k = 0, p = Math.exp(-mean), s = p; const u = next(); while (u > s && k < 40) { k++; p *= mean / k; s += p; } return k; };

/** Real saves are not tidy, so these aren't either. Two skaters a team are awkward: number 18 often has a row without a FORGE number, and
 * sometimes dresses anyway; number 17 is sometimes reported out at 0, and once in a while plays. One game moves after its save, so both
 * mornings hold rows for it with the one result; one result is still due, and one never came. */
export const MOVED_FROM = "2026-12-03", LATE = "2026-12-19", NEVER_SETTLED = "2026-12-08";
export function fixtureTables({ start = "2026-10-22", end = "2026-12-21", missing = "2026-12-09" } = {}): FixtureTables {
  const next = random(20261222), tables: FixtureTables = { forge_served_forecast_ledger: [], forge_served_forecast_universe: [], games: [], players: [] };
  const rosters = TEAMS.map((team, t) => Array.from({ length: 21 }, (_, i) => {
    const goalie = i >= 19, id = 9000001 + t * 100 + i, number = String(t * 21 + i + 1).padStart(3, "0");
    tables.players.push({ id, fullName: `${goalie ? "Sample Goalie" : "Sample Skater"} ${number}`, position: goalie ? "G" : ["C", "L", "R", "C", "D", "D"][i % 6] });
    return { id, team, goalie, talent: 0.55 + next() * 0.95, backup: i === 20 };
  }));
  let gameId = 2026020001;
  for (let date = start, d = 0; date <= end; date = day(date, 1), d++) {
    const count = d % 7 === 3 ? 0 : 2 + (d % 3 === 0 ? 2 : 0);
    for (let g = 0; g < count; g++, gameId++) {
      const home = (g * 2 + d) % 8, away = (home + 1 + d % 3 * 2) % 8;
      tables.games.push({ id: gameId, date, type: 2, game_schedule_state: "OK", homeTeamId: TEAMS[home], awayTeamId: TEAMS[away] });
      if (date === missing) continue;
      const settled = date < "2026-12-21" && !(g === 0 && (date === LATE || date === NEVER_SETTLED));
      for (const [own, other] of [[home, away], [away, home]]) for (const player of rosters[own]) {
        const roll = next(), seat = player.id % 100, noNumber = seat === 18 && d % 2 === 0 && date >= "2026-11-13", reportedOut = seat === 17 && d % 6 === 0;
        const dressed = player.goalie || (noNumber ? d % 4 !== 0 : reportedOut ? d % 12 === 0 : roll > 0.07), base = { served_date: date, player_id: player.id, game_id: gameId, player_class: player.goalie ? "goalie" : "skater",
          team_id: TEAMS[own], opponent_team_id: TEAMS[other], is_home: own === home, scheduled_at: `${day(date, 1)}T00:00:00+00:00`, settled_at: settled ? `${day(date, 1)}T11:00:00+00:00` : null };
        // Before mid-November a sit-out could not be proven: the row never settled.
        const proven = dressed || date >= "2026-11-11", closed = settled && proven;
        const state = { ...base, settled_at: closed ? base.settled_at : null, dressed: closed ? dressed : null };
        if (date >= "2026-11-13") tables.forge_served_forecast_universe.push({ served_date: date, season_id: 20262027, player_id: player.id, game_id: gameId, player_class: base.player_class,
          team_id: TEAMS[own], dressed: closed && !(player.goalie && date >= "2026-12-15") ? dressed : null, receipt: { fixture: "receipt" } });
        if (next() < 0.03) continue;
        if (player.goalie && date >= "2026-12-15") {
          for (const source of ["bridge_exact", "naive_last5"]) tables.forge_served_forecast_ledger.push(ledgerRow({ ...state, source, settled_at: null, dressed: null, exp_fantasy_points: null, act_fantasy_points: null }));
          continue;
        }
        if (player.goalie) {
          const starts = player.backup ? d % 4 === 0 : d % 4 !== 0, share = player.backup ? 0.25 : 0.75, saves = starts ? 20 + poisson(next, 7) : 0, against = starts ? poisson(next, 2.8) : 0;
          const win = starts && next() < 0.5 ? 1 : 0, shutout = starts && !against ? 1 : 0, act = [saves, against, win, shutout];
          for (const [source, scale] of [["bridge_exact", 1], ["naive_last5", 0.9 + next() * 0.4]] as const) {
            const exp = [26.5 * share * scale, 2.7 * share * scale, 0.5 * share * scale, 0.06 * share * scale];
            tables.forge_served_forecast_ledger.push(ledgerRow({ ...state, source, started: closed ? starts : null, exp_saves: text(exp[0]), exp_goals_against: text(exp[1]), exp_win_prob: text(exp[2]), exp_shutout_prob: text(exp[3]),
              exp_fantasy_points: text(goaliePoints(exp)), act_saves: closed ? text(act[0]) : null, act_goals_against: closed ? text(act[1]) : null, act_win: closed ? act[2] : null, act_shutout: closed ? act[3] : null,
              act_fantasy_points: closed ? text(goaliePoints(act)) : null }));
          }
          continue;
        }
        const means = [0.24, 0.38, 0.17, 2.2, 1.3, 0.9].map(value => value * player.talent), act = means.map(value => poisson(next, value));
        act[2] = Math.min(act[2], act[0] + act[1]);
        for (const source of [roll > 0.985 ? "bridge_reaimed" : "bridge_exact", "naive_last5"]) {
          const naive = source === "naive_last5", line = means.map(value => value * (naive ? 0.45 + next() * 1.15 : 0.9 + next() * 0.16));
          const exp: Array<number | null> = naive ? line : line.map(value => noNumber ? null : reportedOut ? 0 : value);
          // A FORGE row keeps 0 points on a proven sit-out; a conditional baseline row is voided.
          const actual = !closed ? null : dressed ? act : naive ? null : [0, 0, 0, 0, 0, 0];
          tables.forge_served_forecast_ledger.push(ledgerRow({ ...state, source, ...Object.fromEntries(STAT_COLUMNS.slice(0, 6).flatMap((stat, i) => [[`exp_${stat}`, text(exp[i])], [`act_${stat}`, actual ? text(actual[i]) : null]])),
            participation_probability: !naive && reportedOut ? "0.0000" : null,
            issued_at: naive ? `${date}T12:40:30+00:00` : `${date}T10:05:00+00:00`, exp_fantasy_points: exp.includes(null) ? null : text(skaterPoints(exp as number[])), act_fantasy_points: actual ? text(skaterPoints(actual)) : null }));
        }
      }
    }
  }
  const moved = tables.games.find(row => row.date === MOVED_FROM), idle = (date: string) => !tables.games.some(row => row.date === date && [row.homeTeamId, row.awayTeamId].some(id => id === moved!.homeTeamId || id === moved!.awayTeamId));
  const to = moved && [1, 2, 3, 4, 5, 6].map(offset => day(MOVED_FROM, offset)).find(date => date <= end && date !== missing && idle(date));
  if (moved && to) {
    moved.date = to;
    for (const name of ["forge_served_forecast_ledger", "forge_served_forecast_universe"] as const) tables[name].push(...tables[name].filter(row => row.game_id === moved.id).map(row => ({ ...row, served_date: to,
      ...(name === "forge_served_forecast_ledger" ? { scheduled_at: `${day(to, 1)}T00:00:00+00:00`, issued_at: row.issued_at && row.issued_at.replace(MOVED_FROM, to), exp_fantasy_points: row.exp_fantasy_points && row.source !== "naive_last5" ? text(Number(row.exp_fantasy_points) + 0.5) : row.exp_fantasy_points } : {}) })));
  }
  return tables;
}
