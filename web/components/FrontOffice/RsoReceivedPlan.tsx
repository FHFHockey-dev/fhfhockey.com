import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { useAuth } from "contexts/AuthProviderContext";
import { parseSlotCounts } from "lib/rosterAutopsy/manual";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import { canEligibilityOccupySlot, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { compareRound, type ScheduleLock } from "lib/frontOffice/playoffs";
import { showFrontOffice } from "lib/frontOffice/visibility";
import { nativeRsoScenario, parseRsoHandoff, rsoHandoffKey, type ReceivedScenario } from "lib/frontOffice/rsoHandoff";
import { shortRange } from "./DateRange";
import styles from "./PlayoffPlanning.module.scss";

const NativePlanner = dynamic(() => import("components/RosterScheduleOptimizer"), { ssr: false });

export function DailyPlan({ packet }: { packet: ReceivedScenario }) {
  const { context: ctx } = packet;
  const [native, setNative] = useState<ReturnType<typeof nativeRsoScenario> | null>(null);
  const initial = ctx.periods.find(period => period.id === packet.periodId)!;
  const [periodId, setPeriodId] = useState(initial.id), [date, setDate] = useState(initial.start);
  const [proposed, setProposed] = useState(!!packet.move);
  const [locks, setLocks] = useState<{ baseline: ScheduleLock[]; proposed: ScheduleLock[] }>({ baseline: [], proposed: [] });
  const period = ctx.periods.find(p => p.id === periodId)!;
  const side = proposed ? "proposed" : "baseline";
  const selectedPlan = proposed ? packet : { ...packet, move: null, proposed: ctx.own.players };
  const { move } = selectedPlan;
  const roster = move && date >= move.effectiveDate ? selectedPlan.proposed : ctx.own.players;
  const configured = parseSlotCounts(ctx.slots);
  const slots = configured ? expandActiveSlots(configured).activeSlots : [];
  const planned = compareRound(ctx, period, move ?? undefined, locks[side]);
  const result = proposed ? planned.after : planned.before;
  const day = result.daily.find(row => row.date === date);
  const name = (id: string) => [...ctx.own.players, ...packet.proposed].find(p => p.id === id)?.name ?? id;
  const members = roster.filter(p => p.status === "active" || p.status === "bench");
  const datedLocks = locks[side].filter(lock => lock.date === date);
  const transaction = !move ? "Hold current roster." : move.source === "drop" && move.dropId ? `Drop ${name(move.dropId)} without adding a replacement.`
    : `Conditional ${move.source === "wire" ? "waiver addition" : "one-for-one trade"}: ${name(move.addId ?? "")} in${move.dropId ? ", " + name(move.dropId) + " out" : " using a vacancy"}.`;
  function editLock(id: string, value: string) {
    setLocks(previous => {
      const next = previous[side].filter(lock => lock.playerId !== id || lock.date !== date);
      if (value !== "auto") next.push({ date, playerId: id, slotId: value === "bench" ? null : value });
      return { ...previous, [side]: next };
    });
  }
  if (native && typeof native !== "string") return <>
    <div className={styles.nativeIntro}><button type="button" onClick={() => setNative(null)}>Back to round comparison</button>
      <p>Front Office pre-lock simulation · {period.name}. {transaction}</p>
      <details><summary>Timing and assumptions</summary><p>{move ? "The move takes effect just before the first available day. RSO protects your other rostered players. Review clearance time, drop permissions, acquisition budget and reserve limits." : "RSO starts with your current roster and the lineup locks you chose for it."} Game times, opponents, home/away and individual game forecasts are unknown.</p></details>
    </div>
    <div className={styles.nativePlanner}><NativePlanner manualScenario={native} /></div>
  </>;
  return <div className={`${styles.panel} ${styles.received}`}>
    <p>{ctx.league.name || "Manual league"} · {ctx.own.name} · {ctx.league.timeZone} · {ctx.league.lineupMode} lineup</p>
    <p>{transaction} {move && `Effective before locks on ${move.effectiveDate}.`}</p>
    <div className={styles.fields}><label>Roster plan<select value={side} onChange={e => setProposed(e.target.value === "proposed")}>
      <option value="baseline">Hold current roster</option>{packet.move && <option value="proposed">Proposed roster</option>}</select></label>
      <label>Round<select value={period.id} onChange={e => { const p = ctx.periods.find(p => p.id === e.target.value)!; setPeriodId(p.id); setDate(p.start); }}>
        {ctx.periods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Lineup date<input type="date" value={date} min={period.start} max={period.end} onChange={e => {
        const value = e.target.value;
        if (value >= period.start && value <= period.end) setDate(value);
      }} /></label></div>
    <p>{result.scheduled ?? "Unknown"} scheduled · {result.active ?? "Unknown"} active opportunities in {period.name} ({shortRange(period.start, period.end)}). Unused slot-days · {result.unused ?? "Unknown"}. {result.limitation}</p>
    {result.active !== null && <><h3>Daily lineup</h3><p>{day?.startableGames ?? 0} active opportunities on {date}. Set a player’s slot or hold them on the bench to recalculate this plan.</p></>}
    {ctx.league.lineupMode === "daily" && ctx.slotsReviewed && configured && <div className={styles.fields}>{members.map(p => {
      const lock = datedLocks.find(l => l.playerId === p.id);
      const automatic = day?.assignments.find(a => a.playerId === p.id)?.slotId ?? (day?.scheduledPlayerIds.includes(p.id) ? "bench" : "no game");
      return <label key={p.id}>{p.name} · {p.eligibility}<select aria-label={`Lineup for ${p.name}`} value={lock ? lock.slotId ?? "bench" : "auto"} onChange={e => editLock(p.id, e.target.value)}>
        <option value="auto">RSO · {result.active !== null ? automatic : "unknown"}</option><option value="bench">Lock to bench</option>
        {slots.filter(slot => canEligibilityOccupySlot(normalizeEligibility(p.eligibility), slot.type)).map(slot =>
          <option key={slot.id} value={slot.id} disabled={datedLocks.some(l => l.slotId === slot.id && l.playerId !== p.id)}>Lock to {slot.id}</option>)}</select></label>;
    })}</div>}
    {!!roster.filter(p => !members.includes(p)).length && <p>Reserves · {roster.filter(p => !members.includes(p)).map(p => p.name).join(", ")}</p>}
    <button type="button" onClick={() => setNative(nativeRsoScenario(selectedPlan, period.id, locks[side]))}>Open in full RSO</button>
    {typeof native === "string" && <p role="alert">{native}</p>}
    <p>Manager-entered schedule{ctx.schedule ? " as of " + ctx.schedule.asOf : " unavailable"}. This session models league-local dates and manually entered locks. Actual game times, provider locks, transaction clearance and goalie appearances are unverified.</p>
  </div>;
}

export default function RsoReceivedPlan() {
  const { user, isLoading } = useAuth();
  const principal = user?.id ?? null;
  const scope = rsoHandoffKey(principal);
  const [loaded, setLoaded] = useState<{ scope: string; packet: ReceivedScenario | null } | null>(null);
  useEffect(() => {
    if (isLoading) return;
    let packet: ReceivedScenario | null = null;
    try {
      const raw = window.sessionStorage.getItem(scope);
      if (raw) packet = parseRsoHandoff(raw, principal);
    } catch { /* A restricted browser session cannot receive this comparison. */ }
    setLoaded({ scope, packet });
  }, [isLoading, principal, scope]);
  return <section className={styles.receiver}><h1>RSO daily planner</h1>
    {isLoading || loaded?.scope !== scope ? <p>Loading the account’s scenario…</p> : loaded.packet ? <DailyPlan key={scope} packet={loaded.packet} /> :
      <p>No valid Front Office comparison is available for this account in this tab.</p>}
    <p>{showFrontOffice && <><Link href="/roster-autopsy">Back to Fantasy Front Office</Link> · </>}
      <Link href="/roster-schedule-optimizer">Open your regular RSO workspace</Link></p>
  </section>;
}
