// Offline projection of the retained NHL fixtures. Print JSON, or compare it with the preview input.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const sourceCommit = "39bb4ee060c1569d67b57f47e8fe9be4e324db25";
const selections = [
  { gameId: 2026020399, goalies: [8478916, 8475831], hasPlayByPlay: true },
  { gameId: 2026020310, goalies: [8482447], hasPlayByPlay: false },
];
const webRoot = new URL("../", import.meta.url);
function retained(gameId, file) {
  const path = `web/lib/projections/ingest/__fixtures__/${gameId}/${file}`;
  return JSON.parse(execFileSync("git", ["show", `${sourceCommit}:${path}`], { cwd: webRoot, encoding: "utf8" }));
}

const games = selections.map(({ gameId, goalies: ids, hasPlayByPlay }) => {
  const box = retained(gameId, "box.json");
  assert.equal(box.id, gameId);
  assert.ok(["OFF", "FINAL"].includes(box.gameState));
  const roster = ["homeTeam", "awayTeam"].flatMap(side =>
    box.playerByGameStats[side].goalies.map(goalie => ({ side, ...goalie }))
  );
  const goalies = ids.map(id => {
    const matches = roster.filter(goalie => goalie.playerId === id);
    assert.equal(matches.length, 1);
    const { side, playerId, name, starter, toi, saves, shotsAgainst, goalsAgainst } = matches[0];
    return { side, playerId, name, starter, toi, saves, shotsAgainst, goalsAgainst };
  });
  let events = null;
  if (hasPlayByPlay) {
    const pbp = retained(gameId, "pbp.json");
    assert.deepEqual([pbp.id, pbp.gameDate, pbp.homeTeam.id, pbp.awayTeam.id],
      [box.id, box.gameDate, box.homeTeam.id, box.awayTeam.id]);
    events = pbp.plays.filter(p => ["shot-on-goal", "goal"].includes(p.typeDescKey)).map(p => {
      const { eventOwnerTeamId, goalieInNetId, xCoord, yCoord, shotType } = p.details;
      return { eventId: p.eventId, typeDescKey: p.typeDescKey, situationCode: p.situationCode,
        homeTeamDefendingSide: p.homeTeamDefendingSide, periodType: p.periodDescriptor.periodType,
        eventOwnerTeamId, goalieInNetId, xCoord, yCoord, shotType };
    });
  }
  return { gameId, gameDate: box.gameDate, homeTeamId: box.homeTeam.id, awayTeamId: box.awayTeam.id, goalies, events };
});
const json = JSON.stringify({ sourceCommit, games }, null, 2);
if (process.argv.includes("--check")) {
  const checkedIn = JSON.parse(readFileSync(new URL("../lib/sko/retainedGoalieGames.json", import.meta.url), "utf8"));
  assert.deepEqual(JSON.parse(json), checkedIn);
  console.log("Retained preview input matches both box scores and the 0399 on-target event records.");
} else {
  console.log(json);
}
