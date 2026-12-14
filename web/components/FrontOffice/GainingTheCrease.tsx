import { useMemo, useState, type FormEvent, type PointerEvent } from "react";
import { CREASE_LOOKBACK, CREASE_WINDOW, type CreaseHistory } from "lib/frontOffice/creaseHistory";
import { goalieComparison, goalieScouting, isGoalie, parseGoalieLog, readCreaseLedger, type GoalieDate, type GoalieOrder } from "lib/frontOffice/goalieScouting";
import { leagueDay } from "lib/frontOffice/valuation/league";
import type { GoalieGame, GoalieLog, OfficeContext, OfficePeriod } from "lib/frontOffice/types";
import styles from "./GainingTheCrease.module.scss";

type Props = { context: OfficeContext; period?: OfficePeriod; saveLog: (log: GoalieLog) => void };
type Profile = ReturnType<typeof goalieScouting>["own"][number];
type Comparison = ReturnType<typeof goalieComparison>;
const pct = (n: number | null) => n === null ? "—" : n + "%";
const change = (n: number | null) => n === null ? "—" : (n > 0 ? "+" : "") + n + " pp";
const shortDate = (date: string) => new Date(date + "T12:00:00Z").toLocaleDateString("en-US", {
  month: "short", day: "numeric", timeZone: "UTC",
});
const lines = (games: GoalieGame[] = []) => games.map(g => [g.date, g.team, g.starter ?? "?"].join(" | ")).join("\n");

function LogForm({ log, today, teams, onSave }: {
  log?: GoalieLog; today: string; teams: string[]; onSave: Props["saveLog"];
}) {
  const [error, setError] = useState("");
  const [date, setDate] = useState(log?.asOf || today);
  const [history, setHistory] = useState(lines(log?.completed));
  const [reviewed, setReviewed] = useState(false);
  const [loading, setLoading] = useState(false);
  async function preview(file: File) {
    setLoading(true);
    setError("");
    try {
      if (file.size > 4_000_000) throw new Error("Choose a single season ledger under 4 MB.");
      const data = readCreaseLedger(await file.text(), teams, today);
      setHistory(lines(data.completed));
      setDate(data.asOf);
      setReviewed(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the saved ledger.");
    } finally {
      setLoading(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      onSave(parseGoalieLog(history, String(data.get("confirmed")), date, today));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the goalie log.");
    }
  }
  return <form onSubmit={submit} className={styles.editor}>
    <p>Enter one line per completed team game, using the starter’s name exactly as shown on your roster or wire. Enter <strong>?</strong> for an unknown starter. Omit relief appearances.</p>
    <details>
      <summary>Use a saved Crease Shift ledger</summary>
      <small>Optional. A local JSON file with through, scheduled, reported and appearances replaces the draft history and date for your roster and wire teams. Check names and confirmations before saving.</small>
      <label>Preview local ledger<input type="file" accept=".json" disabled={loading} onChange={event => {
        const file = event.target.files?.[0];
        if (file) void preview(file);
      }} /></label>
    </details>
    <label>Log checked on<input type="date" value={date} max={today} required disabled={loading}
      onChange={e => { setDate(e.target.value); setReviewed(false); }} /></label>
    <div className={styles.fields}>
      <label>Completed team games<textarea rows={6} maxLength={180000} value={history} disabled={loading}
        onChange={e => { setHistory(e.target.value); setReviewed(false); }}
        placeholder={"YYYY-MM-DD | BOS | Starter name\nYYYY-MM-DD | BOS | ?"} />
        <small>Include the last 15 games per team for a change reading. Use 10 for current share.</small></label>
      <label>Confirmed upcoming starts<textarea name="confirmed" rows={6} maxLength={60000} defaultValue={lines(log?.confirmed)}
        onChange={() => setReviewed(false)} placeholder="YYYY-MM-DD | BOS | Starter name" />
        <small>Optional. Enter confirmed assignments only. Leave projected starts out.</small></label>
    </div>
    <label className={styles.attest}><input type="checkbox" required checked={reviewed} onChange={e => setReviewed(e.target.checked)} />
      I checked all consecutive team games, including unknown starters, and any future confirmations as of this date.</label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={loading}>Save goalie log</button>
  </form>;
}

function Sparkline({ name, history }: { name: string; history: CreaseHistory }) {
  const points = history.points.slice(-10);
  const [active, setActive] = useState<number | null>(null);
  if (!points.length) return <p className={styles.missing}>{history.games} of {CREASE_WINDOW} completed team games entered.</p>;
  const last = points.length - 1;
  const index = Math.min(active ?? last, last);
  const current = points[index];
  const x = (i: number) => (last ? 5 + 90 * i / last : 50) + "%";
  const y = (percent: number) => (93 - 0.86 * percent) + "%";
  const readout = (p: typeof current) => p.percent === null ? "Unresolved starter" : p.starts + " of 10 · " + pct(p.percent);
  function inspect(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    setActive(Math.max(0, Math.min(last, Math.round(((e.clientX - box.left) / box.width - 0.05) * last / 0.9))));
  }
  return <>
    <div className={styles.chart}>
      <span aria-hidden="true">100%<span>50</span>0</span>
      <div role="slider" aria-label={name + " start share by team game"} aria-valuemin={1} aria-valuemax={points.length}
        aria-valuenow={index + 1} aria-valuetext={current.date + " · " + readout(current)} tabIndex={0}
        onPointerMove={inspect} onPointerDown={inspect} onPointerLeave={e => { if (e.pointerType === "mouse") setActive(null); }}
        onBlur={() => setActive(null)} onKeyDown={e => {
          const to = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowDown: index - 1, ArrowUp: index + 1,
            Home: 0, End: last, Escape: last }[e.key];
          if (to !== undefined) { e.preventDefault(); setActive(Math.max(0, Math.min(last, to))); }
        }}>
        <svg width="100%" height="100%" aria-hidden="true">
          {[0, 50, 100].map(n => <line key={n} x1="0" x2="100%" y1={y(n)} y2={y(n)} className={styles.guide} />)}
          {points.map((p, i) => {
            const prior = points[i - 1];
            return p.percent !== null && prior && prior.percent !== null
              ? <line key={p.date} x1={x(i - 1)} x2={x(i)} y1={y(prior.percent)} y2={y(p.percent)} stroke="currentColor" strokeWidth="2" />
              : null;
          })}
          <line x1={x(index)} x2={x(index)} y1="0" y2="100%" className={styles.cursor} />
          {points.map((p, i) => p.percent === null
            ? <text key={p.date} x={x(i)} y="55%" textAnchor="middle">?</text>
            : <circle key={p.date} cx={x(i)} cy={y(p.percent)} r={index === i ? 5 : 4} />)}
        </svg>
      </div>
    </div>
    <small className={styles.readout}>{shortDate(current.date)} · {readout(current)}</small>
  </>;
}

function ProfileChart({ profile, label }: { profile: Profile; label: string }) {
  const { player, history } = profile;
  return <section aria-label={label + " " + player.name}>
    <span className={styles.kicker}>{label} · {player.team || "Unknown team"}</span>
    <h4>{player.name}</h4>
    <div className={styles.numbers}><strong>{pct(history.current)}</strong>
      <span data-gain={history.changePp !== null && history.changePp > 0}>{change(history.changePp)}</span></div>
    <Sparkline key={player.id} name={player.name} history={history} />
    {history.current !== null && history.changePp === null && <small>{history.games < CREASE_WINDOW + CREASE_LOOKBACK
      ? "Need 15 team games for change." : "Earlier window unresolved."}</small>}
  </section>;
}

function GameCell({ game }: { game?: GoalieDate }) {
  if (!game) return <td className={styles.off}>No game</td>;
  return <td>
    <strong data-fit={game.fits}>{game.fits === null ? "Fit unknown" : game.fits ? "Open slot" : "Blocked"}</strong>
    {game.fits === false && <small>{game.reserved.length ? "Reserved · " + game.reserved.join(", ") : "No G slots"}</small>}
    <small>{game.confirmed === null ? "Unconfirmed" : game.confirmed ? "Confirmed start" : "Other starter"}</small>
  </td>;
}

function FitTable({ comparison, period }: { comparison: Comparison; period?: OfficePeriod }) {
  const { hold, pickup, issue } = comparison;
  if (!hold || !pickup) return <p>{issue}</p>;
  const dates = [...new Set([...hold.days, ...pickup.days].map(d => d.date))].sort();
  const delta = pickup.fit !== null && hold.fit !== null ? pickup.fit - hold.fit : null;
  const blocked = pickup.days.filter(d => d.confirmed && d.fits === false);
  const open = pickup.days.filter(d => d.fits);
  const confirmed = (side: typeof hold) => side.confirmed || (side.unknown ? "Unknown" : 0);
  return <section className={styles.fit} aria-label="Upcoming goalie games">
    <h4>{period?.name} · Games after today</h4>
    <p>{issue || (delta === 0 ? "Both options fit the same number of team games."
      : `The pickup fits ${Math.abs(delta!)} ${delta! > 0 ? "more" : "fewer"} team ${Math.abs(delta!) === 1 ? "game" : "games"}.`)}</p>
    {blocked.length > 0 && <p className={styles.caution}>
      Confirmed but blocked · {blocked.map(d => shortDate(d.date)).join(", ")}.
      {open.length > 0 && open.every(d => d.confirmed === null) && " All open pickup dates are unconfirmed."}
    </p>}
    <table aria-label="Hold versus pickup by date">
      <thead><tr><th scope="col">Team schedule</th><th scope="col">Hold</th><th scope="col">Pickup</th></tr></thead>
      <tbody>
        <tr><th scope="row">Team games</th><td>{hold.days.length}</td><td>{pickup.days.length}</td></tr>
        <tr><th scope="row">Fit open G slots</th><td>{hold.fit ?? "—"}</td><td>{pickup.fit ?? "—"}</td></tr>
        <tr><th scope="row">Confirmed starts</th><td>{confirmed(hold)}</td><td>{confirmed(pickup)}</td></tr>
      </tbody>
      <tbody>{dates.map(date => <tr key={date}><th scope="row">{shortDate(date)}</th>
        <GameCell game={hold.days.find(d => d.date === date)} /><GameCell game={pickup.days.find(d => d.date === date)} /></tr>)}</tbody>
    </table>
    <small>{issue ? "" : `${comparison.slots} G ${comparison.slots === 1 ? "slot" : "slots"}. Other rostered goalies’ team games get priority. `}
      An open slot gives you room to play a goalie. Only starts you confirmed in today’s log count as confirmed.</small>
  </section>;
}

export default function GainingTheCrease({ context, period, saveLog }: Props) {
  const today = leagueDay(new Date().toISOString(), context.league.timeZone) ?? "";
  const [editing, setEditing] = useState(false);
  const [order, setOrder] = useState<GoalieOrder>("gain");
  const [choice, setChoice] = useState("");
  const [rostered, setRostered] = useState("");
  const { own, options, unknown, unavailable } = useMemo(() => goalieScouting(context, today, order), [context, today, order]);
  const hold = own.find(p => p.player.id === rostered) ?? own[0];
  const pickup = options.find(p => p.player.id === choice) ?? options[0];
  const log = context.goalieLog;
  const comparison = hold && pickup ? goalieComparison(context, hold.player, pickup.player, period, today) : null;
  return <section className={styles.crease} aria-labelledby="crease-heading">
    <div className={styles.heading}>
      <div>
        <h3 id="crease-heading">Gaining the Crease</h3>
        <p>Each dot shows the share of starts in the 10 completed team games through that date. Change is in percentage points (pp) vs. five team games ago.</p>
      </div>
      <button type="button" aria-expanded={editing} onClick={() => setEditing(!editing)}>
        {editing ? "Cancel" : log ? "Edit goalie log" : "Enter goalie log"}</button>
    </div>
    {editing && <LogForm log={log} today={today}
      teams={[...context.own.players, ...context.wire].filter(isGoalie).map(p => p.team)} onSave={data => { saveLog(data); setEditing(false); }} />}
    {!today && <p>Review your league time zone to check availability.</p>}
    {!log && !editing && <p>Enter completed games to see who is gaining starts. You can compare schedules without a start history.</p>}
    <div className={styles.layout}>
      <section className={styles.pool} aria-label="Waiver goalies">
        <div className={styles.poolHead}><h4>Waiver goalies</h4>
          <select aria-label="Sort waiver goalies" value={order} onChange={e => setOrder(e.target.value as GoalieOrder)}>
            <option value="gain">Biggest gain</option><option value="share">Highest share</option><option value="name">Name A–Z</option>
          </select></div>
        <small>{context.wireComplete ? "Reviewed pool" : "Manual shortlist"} · {context.wireAsOf || "Undated"}</small>
        {options.length > 0 ? <>
          <div className={styles.columns} aria-hidden="true"><span>Goalie</span><span>Share</span><span>Change</span></div>
          <div className={styles.options}>{options.map(({ player, history }) => <button key={player.id} type="button"
            onClick={() => setChoice(player.id)} aria-pressed={pickup?.player.id === player.id}>
            <span>{player.name}<small>{player.team || "No NHL team"}{history.current === null &&
              (history.games < CREASE_WINDOW ? ` · ${history.games}/10 games` : " · Gap in log")}</small></span>
            <span>{pct(history.current)}</span><span data-gain={history.changePp !== null && history.changePp > 0}>{change(history.changePp)}</span>
          </button>)}</div>
        </> : <p>No verified pickup options. In Edit league inputs, open Rosters &amp; wire and save today’s available goalies.</p>}
        {unknown.length > 0 && <p>Availability unknown · {unknown.join(", ")}. Recheck the wire today before comparing.</p>}
        {unavailable.length > 0 && <p>Rostered or on reserve · {unavailable.join(", ")}</p>}
        <small>Only goalies listed on today’s wire can be selected. Unlisted players have unknown availability.</small>
      </section>
      <div className={styles.comparison}>
        {own.length ? <label>Rostered goalie<select value={hold.player.id} onChange={e => setRostered(e.target.value)}>
          {own.map(({ player }) => <option value={player.id} key={player.id}>{player.name} · {player.team}</option>)}</select></label>
          : <p>Add a goalie to your active roster or bench to compare a pickup.</p>}
        {(hold || pickup) && <div className={styles.profiles}>
          {hold && <ProfileChart profile={hold} label="Hold" />}
          {pickup && <ProfileChart profile={pickup} label="Pickup" />}
        </div>}
        {log && <details className={styles.history}>
          <summary>Start history · Checked {shortDate(log.asOf)}</summary>
          <small>Manual log checked {log.asOf}. Each dot includes that day’s game. A missing starter leaves a gap until that game leaves the window.</small>
          {[hold, pickup].filter(Boolean).map(({ player, history }) => history.points.length > 0 &&
            <table key={player.id}><caption>{player.name} · {player.team}</caption><thead>
              <tr><th scope="col">Through</th><th scope="col">Starts</th><th scope="col">Share</th></tr></thead>
              <tbody>{history.points.map(p => <tr key={p.date}><th scope="row">{p.date}</th>
                <td>{p.starts === null ? "Unknown" : p.starts + " / 10"}</td><td>{pct(p.percent)}</td></tr>)}</tbody>
            </table>)}
        </details>}
        {comparison && <FitTable comparison={comparison} period={period} />}
      </div>
    </div>
  </section>;
}
