import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import useScreenSize from "hooks/useScreenSize";
import { analyzeRoster, POSITIONS, type ManualWorkspace } from "lib/rosterAutopsy/manual";
import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { buildOfficeContext, emptyOfficeData } from "lib/frontOffice/workspace";
import { comparisonMetrics, depthInsights, productionValue, productionWindow } from "lib/frontOffice/production";
import { tradeInsights } from "lib/frontOffice/trades";
import { playoffInsights } from "lib/frontOffice/playoffs";
import { waiverInsights } from "lib/frontOffice/waivers";
import type { OfficeData, OfficeDepartment, OfficeFocus, OfficeInsight, OfficeObjective, OfficePlayer } from "lib/frontOffice/types";
import DepthChart, { PeerCards } from "./DepthChart";
import TradePlanning from "./TradePlanning";
import PlayoffPlanning from "./PlayoffPlanning";
import WaiverScouting from "./WaiverScouting";
import OfficeInputs, { type InputTab } from "./OfficeInputs";
import styles from "./FrontOffice.module.scss";

const departments: [OfficeDepartment, string][] = [["compass", "Compass"], ["depth", "Depth Chart"], ["trade", "Trade Planning"], ["waivers", "Waiver Scouting"], ["playoffs", "Playoff Planning"]];
const defaults: Record<OfficeDepartment, InputTab> = { compass: "league", depth: "stats", trade: "rosters", waivers: "rosters", playoffs: "periods" };
function priority(lead: OfficeInsight, objective: OfficeObjective) {
  if (objective === "playoffs" && lead.department === "playoffs") return 0;
  if (lead.priority === "now") return 1;
  if (objective === "winNow" && lead.department === "waivers") return 2;
  return lead.priority === "opportunity" ? 3 : 4;
}
function balanceByPosition(players: OfficePlayer[]) {
  const columns: Record<(typeof POSITIONS)[number], OfficePlayer[]> = { C: [], LW: [], RW: [], D: [], G: [] };
  const unassigned: OfficePlayer[] = [];
  const multi: { player: OfficePlayer; eligible: (typeof POSITIONS)[number][] }[] = [];
  for (const player of players) {
    const parsed = normalizeEligibility(player.eligibility);
    const eligible = POSITIONS.filter(pos => parsed.valid && parsed.positions.includes(pos));
    if (eligible.length === 1) columns[eligible[0]].push(player);
    else if (eligible.length > 1) multi.push({ player, eligible });
    else unassigned.push(player);
  }
  multi.sort((a, b) => a.eligible.length - b.eligible.length);
  for (const { player, eligible } of multi) {
    const target = eligible.reduce((best, pos) => (columns[pos].length < columns[best].length ? pos : best), eligible[0]);
    columns[target].push(player);
  }
  return { columns, unassigned };
}

export default function FrontOffice({ workspace, principalId, update, storage, notice, children }: {
  workspace: ManualWorkspace; principalId: string | null; update: (fn: (value: ManualWorkspace) => ManualWorkspace) => void;
  storage: string; notice: ReactNode; children: ReactNode;
}) {
  const [startInDesk] = useState<"manual" | "discover" | null>(() => {
    if (process.env.NODE_ENV !== "development" || typeof window === "undefined") return null;
    const entry = new URLSearchParams(window.location.search).get("tradeDesk");
    return entry === "manual" || entry === "discover" ? entry : null;
  });
  const [dept, setDept] = useState<OfficeDepartment>(startInDesk ? "trade" : "compass"), [focus, setFocus] = useState<OfficeFocus>();
  const [inputTab, setInputTab] = useState<InputTab>("league"), [inputsOpen, setInputsOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(() => !workspace.players.length);
  const { width, height } = useScreenSize();
  const compact = width <= 900;
  const navRef = useRef<HTMLElement>(null);
  const previousDept = useRef(dept);
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('button[aria-current="page"]');
    if (!nav || !active) return;
    if (previousDept.current !== dept) {
      previousDept.current = dept;
      active.focus({ preventScroll: true });
      nav.scrollIntoView?.({ block: "nearest" });
    }
    if (nav.scrollWidth > nav.clientWidth) active.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [dept]);
  const ctx = useMemo(() => buildOfficeContext(workspace, principalId), [workspace, principalId]);
  const coverage = useMemo(() => analyzeRoster(workspace), [workspace]);
  const ready = coverage && !coverage.incomplete;
  const needsSlots = ctx.own.players.length > 0 && ctx.own.reviewed && !coverage;
  const season = useMemo(() => ctx.own.reviewed ? comparisonMetrics(ctx.league).flatMap(({ key }) => {
    const span = productionWindow(ctx, ctx.own.players, "season", key);
    const total = productionValue(ctx, ctx.own.players, "season", key);
    if (!span || total === null) return [];
    return [{ key, total, span }];
  }) : [], [ctx]);
  const leads = useMemo(() => dept === "compass" && ready ? [...waiverInsights(ctx), ...depthInsights(ctx), ...tradeInsights(ctx), ...playoffInsights(ctx)]
    .sort((a, b) => priority(a, ctx.objective) - priority(b, ctx.objective)) : [], [dept, ctx, ready]);
  const rosterByPos = useMemo(() => balanceByPosition(ctx.own.players), [ctx.own.players]);
  function navigate(to: OfficeDepartment, selected?: OfficeFocus) {
    setDept(to); setFocus(selected); setInputsOpen(false); setInputTab(defaults[to]);
  }
  function editSetup(section: "roster" | "slots") {
    setSetupOpen(true);
    requestAnimationFrame(() => {
      const heading = document.getElementById(`autopsy-${section}-heading`);
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView?.({ block: "start" });
    });
  }
  function save(patch: Partial<OfficeData>, owned?: ManualWorkspace["players"]) {
    update(current => ({ ...current, frontOffice: { ...(current.frontOffice ?? emptyOfficeData(current)), ...patch },
      ...(owned ? { players: owned, rosterReviewed: false } : {}) }));
  }
  const props = { context: ctx, focus, navigate };
  const showInputs = (tab: InputTab) => { setInputTab(tab); setInputsOpen(true); };
  const seasonTotals = season.length > 0 && <ul className={styles.inventory} aria-label="Season production">{season.map(s => <li key={s.key}>
    <strong>{s.key === "FP" ? "Fantasy points" : s.key} {Number(s.total.toFixed(3))}</strong> · {s.span.from} – {s.span.through}</li>)}</ul>;
  return <>
    <header className={styles.masthead}>
      <div><p>{ctx.league.name || "Manual league"}</p><h1>Fantasy Front Office</h1><span>{ctx.own.name} · {ctx.league.scoring === "unknown" ? "Scoring unconfirmed" : ctx.league.scoring === "points" ? "Points league" : "Categories league"}</span></div>
      <div className={styles.controls}><label>Strategic objective<select value={ctx.objective} onChange={e => save({ objective: e.target.value as OfficeObjective })}>
        <option value="balanced">Balanced</option><option value="winNow">Win Now</option><option value="playoffs">Playoff Focus</option></select></label>
        <small>{storage === "available" ? "Saved on this device" : "Working in this session"}</small></div>
    </header>{notice}
    <nav ref={navRef} className={styles.nav} data-setup={setupOpen && dept === "compass"} aria-label="Front Office departments">{departments.map(([key, title]) =>
      <button type="button" key={key} aria-current={dept === key ? "page" : undefined} onClick={() => navigate(key)}>{title}</button>)}</nav>
    {dept === "compass" ? <>
      {/* First visit: the Compass prompt already asks for the roster, so the empty team panel is skipped. */}
      {ctx.own.players.length > 0 && <section className={styles.overview} aria-labelledby="overview-title"><div className={styles.sectionHead}>
        <h2 id="overview-title">{ctx.own.name}</h2>
        {ctx.own.players.length > 0 && <button type="button" aria-label="Edit my roster" onClick={() => editSetup("roster")}>{compact ? "Edit" : "Edit my roster"}</button>}</div>
        {ready && <div className={styles.positionStrip}>{coverage.positions.map(({ position, dedicatedSlots: slots, state: slotType }) => {
          const filled = coverage.assignments.filter(a => a.slotType === position).length;
          const state = !slots ? "neutral" : filled < slots ? "short" : "covered";
          const [label, brief] = slots ? [`${filled} / ${slots} filled`, `${filled} / ${slots}`]
            : slotType === "flex_only" ? ["Flex only", "Flex"] : ["No dedicated slot", "No slot"];
          return <button type="button" key={position} data-position={position} data-state={state} aria-label={position + " " + label} onClick={() => navigate("depth", { position })}>
            <strong>{position}</strong><span dir="ltr">{compact ? brief : label}</span></button>;
        })}</div>}
        <p>{ctx.own.players.length ? <>{ctx.own.players.length} rostered · {ctx.own.reviewed ? "Reviewed" : "Needs review"}{ctx.own.asOf && " · " + ctx.own.asOf}</> : "No players entered yet."}
          {ready && <span>{coverage.assignments.length} of {coverage.totalSlots} starting slots filled</span>}</p>
        {setupOpen || !ctx.own.players.length ? seasonTotals : <details open={!compact && height >= 840}>
          <summary>{seasonTotals ? "Roster, eligibility and season totals" : "Roster and eligibility"}</summary>
          {seasonTotals}
          <div className={styles.positionColumns}>{POSITIONS.map(position => <div key={position} className={styles.posCol} data-position={position}>
            <span className={styles.posColHead}>{position}</span>
            <ul className={styles.posColList}>{rosterByPos.columns[position].length > 0 ? rosterByPos.columns[position].map(p =>
              <li key={p.id}><strong>{p.name}</strong><span className={styles.playerMeta}>{p.eligibility}</span>{p.status !== "active" && <span className={styles.statusTag} data-status={p.status}>{p.status}</span>}</li>)
              : <li className={styles.posEmpty}>None</li>}</ul>
          </div>)}</div>
          {rosterByPos.unassigned.length > 0 && <ul className={styles.inventory}>{rosterByPos.unassigned.map(p =>
            <li key={p.id}><strong>{p.name}</strong><span className={styles.playerMeta}>{p.eligibility || "Positions unknown"}</span>{p.status !== "active" && <span className={styles.statusTag} data-status={p.status}>{p.status}</span>}</li>)}</ul>}
        </details>}
      </section>}
      <section className={styles.compass} aria-labelledby="compass-title"><div className={styles.sectionHead}><h2 id="compass-title">Compass</h2><span>{ctx.objective === "balanced" ? "Balanced" : ctx.objective === "winNow" ? "Win Now" : "Playoff Focus"}</span></div>
        {!ready ? <div className={styles.setupPrompt}>
          <p>{needsSlots ? "Confirm how many starters your league allows at each position. Each player can fill only one slot."
            : ctx.own.players.length ? "Check your players, their eligible positions and reserve status before comparing moves."
            : "Enter your players and their league positions, or review a manual RSO roster saved on this device."}</p>
          <button type="button" data-primary="true" onClick={() => editSetup(needsSlots ? "slots" : "roster")}>
            {needsSlots ? "Set starting slots" : ctx.own.players.length ? "Review my roster" : "Enter my roster"}
          </button>
        </div> : leads.length ? <ol className={styles.opportunities}>{leads.map((lead, i) => <li key={lead.department + lead.id}><div><h3 id={`compass-lead-${i}`}>{lead.title}</h3><p>{lead.detail}</p></div>
          <button type="button" data-primary={i === 0} aria-describedby={`compass-lead-${i}`} onClick={() => navigate(lead.department, lead.focus)}>Open {departments.find(([d]) => d === lead.department)?.[1]}</button></li>)}</ol>
          : <p>No clear upgrade yet. Compare a specific waiver pickup or trade against holding your roster.</p>}
      </section>
      {ctx.peers.length > 0 && <PeerCards {...props} headingLevel={2} onReviewRoster={() => editSetup("roster")} />}
    </> : dept === "depth" ? <DepthChart {...props} /> : dept === "trade" ? <TradePlanning {...props} startInDesk={startInDesk} />
      : dept === "waivers" ? <WaiverScouting key={focus?.playerId ?? "wire"} {...props} saveLog={goalieLog => save({ goalieLog })} /> : <PlayoffPlanning {...props} />}
    <section className={styles.tools} aria-label="Workspace setup">
      <span className={styles.toolsLabel}>Workspace setup</span>
      <div className={styles.toolsActions}>
        <button type="button" aria-expanded={inputsOpen} aria-controls={inputsOpen ? "front-office-inputs" : undefined} onClick={() => inputsOpen ? setInputsOpen(false) : showInputs(defaults[dept])}>
          {inputsOpen ? "Close league inputs" : "Edit league inputs"}</button>
        <button type="button" aria-expanded={setupOpen && dept === "compass"} aria-controls={dept === "compass" && setupOpen ? "front-office-setup" : undefined} onClick={() => { if (dept !== "compass") navigate("compass"); setSetupOpen(dept === "compass" ? !setupOpen : true); }}>{setupOpen && dept === "compass" ? "Hide roster & slots" : "Edit roster & slots"}</button>
      </div>
    </section>
    {inputsOpen && <OfficeInputs context={ctx} tab={inputTab} setTab={setInputTab} save={save} />}
    {dept === "compass" && setupOpen && <div id="front-office-setup" className={styles.setupGroup}>{children}</div>}
  </>;
}
