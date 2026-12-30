import React from "react";
import LastFiveActualGames from "components/blshTrade/LastFiveActualGames";
import type { ActualStat } from "lib/buyLowSellHigh/lastFiveActual";
import type { Change, Comparison, Shade, SkaterForm as Form } from "lib/skaterForm/skaterForm";
import styles from "./SkaterForm.module.scss";

const NAMES: Record<ActualStat, string> = { goals: "Goals", assists: "Assists", points: "Points", powerPlayPoints: "Power-play points", shots: "Shots on goal", hits: "Hits", blocks: "Blocked shots", seconds: "Ice time" };
const POSITIONS: Record<string, string> = { C: "Center", L: "Left wing", R: "Right wing", D: "Defense" };
const SHADES: Record<Shade, string> = { top: "much higher", above: "higher", below: "lower", bottom: "much lower" };
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const show = (stat: ActualStat, v: number) => stat === "seconds" ? clock(v) : v.toFixed(1);
const signed = (stat: ActualStat, v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + show(stat, Math.abs(v));
const Unknown = () => <span className={styles.unknown}><span>Unavailable</span></span>;

/** Only what stands out, in plain words: what went up, then what went down. */
function summary({ changes }: Comparison) {
  const say = (up: boolean) => {
    const parts = changes.filter(c => c.shade && c.change! > 0 === up).map(c => `${up ? "more" : c.stat === "seconds" ? "less" : "fewer"} ${NAMES[c.stat].toLowerCase()} (${signed(c.stat, c.change!)})`);
    const text = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
    return text ? text[0].toUpperCase() + text.slice(1) + "." : "";
  };
  return [say(true), say(false)].filter(Boolean).join(" ") || "Nothing stands out from this skater’s usual five-game swings.";
}

function ChangeRow({ row, earlierGames }: { row: Change; earlierGames: number }) {
  const { stat, earlier, recent, change, shade } = row;
  return <tr>
    <th scope="row">{NAMES[stat]}{earlier !== null && row.from < earlierGames && <small>from {row.from} games</small>}</th>
    <td>{earlier === null ? <Unknown /> : show(stat, earlier)}</td><td>{recent === null ? <Unknown /> : show(stat, recent)}</td>
    <td data-shade={shade ?? undefined}>{change === null ? <Unknown /> : <span>{signed(stat, change)}</span>}{shade && <span className={styles.srOnly}>{SHADES[shade]}</span>}</td>
  </tr>;
}

export default function SkaterForm({ form }: { form: Form }) {
  if (form.status === "goalie") return <p className={styles.notice}>Skater Form covers skaters only.</p>;
  if (form.status === "unavailable") return <p className={styles.notice}>Game data is unavailable right now.</p>;
  const { player, team, comparison } = form, about = [player.position && POSITIONS[player.position], team].filter(Boolean).join(" · ");
  return <article className={styles.card} aria-label={player.name}>
    <div className={styles.head}><h2>{player.name}</h2>{about && <p>{about}</p>}</div>
    <div className={styles.columns}>
      <section className={styles.changed} aria-label={`${player.name}: what changed`}>
        <h3>What changed</h3>
        {comparison ? <>
          <p>{summary(comparison)}</p>
          <table>
            <thead><tr><th scope="col">Per game</th><th scope="col">{comparison.earlierGames} earlier games</th><th scope="col">Last five</th><th scope="col">Change</th></tr></thead>
            <tbody>{comparison.changes.map(row => <ChangeRow key={row.stat} row={row} earlierGames={comparison.earlierGames} />)}</tbody>
          </table>
          <div className={styles.key} aria-hidden="true">{(Object.keys(SHADES) as Shade[]).map(shade => <span key={shade} data-shade={shade}>{SHADES[shade]}</span>)}</div>
          <p className={styles.small}>Shaded when a change is at least one and a half times this skater&rsquo;s usual five-game swing this season. About one number in eight is shaded just by chance.</p>
          <p className={styles.small}>This season only. The last five aren&rsquo;t in the earlier average.</p>
        </> : <p>Too early to compare. A comparison needs the last five games and ten earlier ones this season.</p>}
      </section>
      <LastFiveActualGames name={player.name} actual={form.lastFive} trackRecordNote={false} />
    </div>
  </article>;
}
