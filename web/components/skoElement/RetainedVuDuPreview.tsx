import React from "react";
import { observeRetainedGoalie, type RetainedGoalieGame } from "lib/sko/retainedGoalie";
import packet from "lib/sko/retainedGoalieGames.json";
import styles from "./SkoElement.module.scss";

export default function RetainedVuDuPreview({ games = packet.games }: { games?: RetainedGoalieGame[] }) {
  const observations = games.flatMap(game => game.goalies.map(line => observeRetainedGoalie(game, line)));
  return <section aria-labelledby="vudu-retained-title">
    <h2 id="vudu-retained-title">VuDu · retained goalie games</h2>
    <p>Shot distance describes the chances faced. The stopping gap requires a save probability for every guarded shot on target.</p>
    <div className={styles.tableWrap}>
      <table className={styles.table} aria-label="Retained goalie observations">
        <thead><tr><th>Goalie and game</th><th>Workload</th><th>Shot danger · distance and type</th><th>Observed stopping</th><th>Stopping gap · expected minus observed saves per 100</th></tr></thead>
        <tbody>{observations.map(o => <tr key={o.gameId + "-" + o.line.playerId}>
          <th scope="row">{o.line.name.default}<br />{o.date} · {o.gameId}</th>
          <td>{o.role} · {o.line.toi} ({o.toiSeconds} s)<br />{o.line.shotsAgainst} shots against</td>
          <td>{o.meanDistance === null ? `Unavailable. ${o.dangerReason}` : `${o.totalDistance!.toFixed(2)} ft ÷ ${o.shots.length} = ${o.meanDistance.toFixed(2)} ft`}
            <div>{Object.entries(o.shotTypes).map(([type, count]) => `${count} ${type}`).join(", ")}</div></td>
          <td>{o.line.saves}/{o.line.shotsAgainst} saves · {o.observedRate === null ? "SV% unavailable" : (100 * o.observedRate).toFixed(2) + "%"}<br />{o.line.goalsAgainst} goals against</td>
          <td>{o.gap === null ? `Unavailable. ${o.gapReason}` : `100 × (${o.expectedSaves!.toFixed(2)} − ${o.line.saves}) / ${o.shots.length} = ${o.gap.toFixed(2)}`}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <details><summary>Shot inputs and sources</summary>
      <p>Retained NHL box scores and play-by-play at <code>{packet.sourceCommit.slice(0, 8)}</code>. Distances run from the shot coordinates to the defended goal at (±89, 0) feet.</p>
      {observations.map(o => <div key={o.gameId + "-" + o.line.playerId}>
        <h3>{o.line.name.default} · game {o.gameId} · goalie {o.line.playerId}</h3>
        {o.gap !== null && <p>Expected saves from {o.line.shotExpectation?.modelVersion}: sum of matched event save probabilities.</p>}
        {o.shots.length > 0 && <ul>{o.shots.map(s => <li key={s.eventId}>Event {s.eventId} · {s.typeDescKey === "goal" ? "goal" : "save"} · {s.shotType ?? "unrecorded type"} · ({s.xCoord ?? "?"}, {s.yCoord ?? "?"}) · home defends {s.homeTeamDefendingSide ?? "unknown"} · {s.situationCode}</li>)}</ul>}
        {o.emptyNetIds.length > 0 && <p>Opponent shots into the empty net excluded by event ID: {o.emptyNetIds.join(", ")}.</p>}
        {o.dangerReason && <p>{o.dangerReason}</p>}
      </div>)}
    </details>
  </section>;
}
