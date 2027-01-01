import Image from "next/image";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { fallbackTeamLogo, getLocalTeamLogoPath } from "lib/images";
import { canEligibilityOccupySlot, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import type { ActiveSlotInstance } from "lib/rosterScheduleOptimizer/types";
import type { GameForecastPoints, InjuredOutValue } from "lib/rosterScheduleOptimizer/planning";
import type { MissingValue } from "lib/rosterScheduleOptimizer/missingValues";
import type { GameForecast, PastLineup, PlanningAssignment, PlanningGame, PlanningPlayer, RosterEntry } from "lib/rosterScheduleOptimizer/planningTypes";
import { slateDay } from "lib/rosterScheduleOptimizer/planningDates";
import { providerStartNote } from "lib/rosterScheduleOptimizer/providerGoalieStarts";
import { injuryDisplay, notCountedText } from "lib/rosterScheduleOptimizer/retention";
import { availabilityWarning, gamesMissed, ruledOutText } from "lib/rosterScheduleOptimizer/ruledOut";
import { createPortal } from "react-dom";
import InfoTooltip from "./InfoTooltip";
import ForecastPoints from "./ForecastPoints";
import PlanFromSlider, { type PlanFrom } from "./PlanFromSlider";
import type { StartsNet } from "lib/rosterScheduleOptimizer/planFacts";
import { predictedStartChance, signedStarts, START_TOLERANCE } from "lib/rosterScheduleOptimizer/startCounts";
import { IF_MINIMUM_REACHED } from "lib/rosterScheduleOptimizer/pointsComparison";
import { moveNote, moveTime, planLanes, pointTiers, signed, signedPoints, spotLabel, startsNet, stripLabel, type PlanGrid, type PlanMove } from "./planGrid";
import styles from "./SlotWeekGrid.module.scss";

export type Props = {
  dates: string[];
  slots: readonly ActiveSlotInstance[];
  assignments: PlanningAssignment[];
  games: PlanningGame[];
  players: PlanningPlayer[];
  roster: RosterEntry[];
  forecasts?: GameForecast[];
  pointsFor?: (playerId: string, gameId: string) => GameForecastPoints;
  /** Display-only value of an Out player's game (null when he isn't Out); never part of `pointsFor` or the tiers. */
  injuredFor?: (playerId: string, gameId: string) => InjuredOutValue | null;
  /** Why a game's counted points are unknown (missingValues.ts, TJ #331); null when they are known. */
  missingFor?: (playerId: string, gameId: string) => MissingValue | null;
  focusedDate?: string | null;
  onSelectPlayer?: (playerId: string) => void;
  /** Each new value replays the optimize animation: every day from `today` moves from the current lineup to the optimized one. */
  animationToken?: number;
  today?: string;
  /** League bench (BN) spots; the bench block keeps at least this many rows. */
  benchCapacity?: number;
  /** The lineups the provider recorded on elapsed days; those columns show them, with each player's actual points. */
  pastLineups?: PastLineup[];
  /** The plan-from slider over the day columns; days before `planFrom.from` are greyed and left out of the plan. A plan laid over the week keeps the greyed days, without the slider. */
  planFrom?: PlanFrom;
  /** A streaming plan laid over this lineup: its moves, who fills each streaming spot, and each day's net against holding. */
  plan?: PlanGrid;
  /** Gives the lineup the room (TJ #497): less space between rows, and the bench on one line that unfolds. */
  fit?: boolean;
};

const SUFFIXES = new Set(["jr", "jr.", "sr", "sr.", "ii", "iii", "iv"]);
export function lastName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length > 1 && SUFFIXES.has(parts[parts.length - 1].toLowerCase())) return parts.slice(-2).join(" ");
  return parts[parts.length - 1] ?? name;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function dateParts(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return { weekday: DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()], label: `${MONTHS[m - 1]} ${d}` };
}
/** Shared RSO position palette keys (styles/vars draft-position-colors). */
const positionKey = (type: string) => type === "F" || type === "W" ? "FWD" : type;

function InjuryFlag({ player }: { player: PlanningPlayer }) {
  if (!player.injury) return null;
  const text = `${player.injury.label}${player.injury.note ? ` · ${player.injury.note}` : ""}`;
  return <Image className={styles.injuryIcon} src="/pictures/injured.png" alt={text} title={text} width={12} height={12} />;
}
/** An Out player contributes zero. The tooltip retains his underlying projection. */
function NotCountedPoints({ player, value }: { player: PlanningPlayer; value: InjuredOutValue }) {
  const text = notCountedText(player, value);
  return <span className={styles.forecastPoints}>
    <span className={styles.points} data-excluded="" title={text} aria-label={text}>0.0</span>
  </span>;
}

/** A game he is ruled out of: no points, with the reason and its source. */
const RuledOutPoints = ({ text }: { text: string }) => <span className={styles.forecastPoints}>
  <span className={styles.points} data-excluded="" title={text} aria-label={text}>0.0</span>
</span>;
/** A later game stays counted; the mark asks the manager to look again. */
const CheckStatus = ({ text }: { text: string | null }) => text && <span className={styles.warnIcon} role="img" title={text} aria-label={text}>⚠</span>;

/** Yahoo's goalie mark for this slate date, and whether it set that game's start chance. */
function yahooStartMark(player: PlanningPlayer, date: string, forecast: GameForecast | undefined) {
  const status = player.playerClass === "goalie" && player.startingStatus?.date === date ? player.startingStatus : null;
  if (!status) return null;
  const read = new Date(status.observedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const effect = forecast?.limitations.includes(providerStartNote(player.name, status))
    ? `; start chance ${status.isStarting ? "100%" : "0%"} for this game` : forecast ? "; FORGE's start chance unchanged" : "";
  return { glyph: status.isStarting ? "✓" : "✗", text: `${status.isStarting ? "Starting" : "Not starting"} (Yahoo, read ${read})${effect}`, out: !status.isStarting };
}

function Logo({ abbr }: { abbr: string | null }) {
  if (!abbr) return null;
  return <Image className={styles.logo} src={getLocalTeamLogoPath(abbr)} alt="" width={18} height={18} onError={event => { event.currentTarget.src = fallbackTeamLogo; }} />;
}

// Five stream rows need 4px of clearance. Below 1483px the points comparison uses one extra line.
const narrowWindow = "(min-width: 1101px) and (max-width: 1279px)";
const shortWindow = "(max-height: 840px), (max-width: 1482px) and (max-height: 856px)";
function watchWindowSize(update: () => void) {
  const queries = [narrowWindow, shortWindow].map(query => window.matchMedia?.(query));
  queries.forEach(query => query?.addEventListener?.("change", update));
  return () => queries.forEach(query => query?.removeEventListener?.("change", update));
}
const gridWindow = () => window.matchMedia?.(narrowWindow).matches ? "narrow" : window.matchMedia?.(shortWindow).matches ? "short" : "full";

function roundedFigure(value: number, digits: 0 | 1, exact: string) {
  const scale = digits ? 10 : 1;
  // Summed chances can fall just below a decimal tie, e.g. 0.6 + 0.95.
  const magnitude = Math.abs(value) + (digits ? START_TOLERANCE : 0);
  const rounded = Math.sign(value) * Math.round(magnitude * scale) / scale;
  return <><span aria-hidden="true">{signed(rounded, digits).replace(/^([+−])0\./, "$1.")}</span><span className={styles.srOnly}>{exact}</span></>;
}

function shortStrip(spot: number, spots: number, move?: PlanMove) {
  if (!move) return spots > 1 ? `S${spot + 1}` : "S";
  if (move.claim) return "CLM";
  return move.limit === null ? `A${move.number}` : `${move.number}/${move.limit}`;
}

export default function SlotWeekGrid({ dates, slots, assignments, games, players, roster, forecasts, pointsFor, injuredFor, missingFor, focusedDate, onSelectPlayer, animationToken, today, benchCapacity = 0, pastLineups, planFrom, plan, fit = false }: Props) {
  const playerById = new Map(players.map(player => [player.id, player]));
  // An elapsed day shows the lineup the provider recorded, not the planner's assignments (which start today).
  const pastByDate = new Map((pastLineups ?? []).filter(day => today && day.date < today).map(day => [day.date, day]));
  // Each game has one row per team (same id), so a player's game is keyed by id and his own team.
  const gameBySide = new Map(games.map(game => [`${game.id}|${game.teamAbbreviation}`, game]));
  const gameCount = new Map(dates.map(date => [date, new Set(games.filter(game => game.date === date).map(game => game.id)).size]));
  const laid = plan && planLanes(slots, dates, assignments, plan.streamers);
  const assignmentAt = laid?.at ?? new Map(assignments.map(a => [`${a.date}|${a.slotId}`, a]));
  const [benchOpen, setBenchOpen] = useState(false);
  const hasStreams = Boolean(plan && [...plan.streamers.values()].some(spots => spots.size));
  const windowSize = useSyncExternalStore(watchWindowSize, gridWindow, () => "full");
  const shortLabels = windowSize !== "full" && hasStreams;
  const [hint, setHint] = useState<{ word: string; left: number; top: number } | null>(null);
  useEffect(() => {
    if (!hint) return;
    const close = () => setHint(null);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [hint]);
  const forecastAt = new Map((forecasts ?? []).map(f => [`${f.playerId}|${f.gameId}`, f]));
  const gameFor = (player: PlanningPlayer | undefined, date: string, gameId?: string) =>
    (gameId && player?.teamAbbreviation ? gameBySide.get(`${gameId}|${player.teamAbbreviation}`) : undefined)
    ?? games.find(game => game.date === date && player?.teamAbbreviation != null && game.teamAbbreviation === player.teamAbbreviation);
  const missedCache = new Map<string, ReturnType<typeof gamesMissed>>();
  /** The games he is ruled out of, and what that means for one date. */
  const missedOn = (player: PlanningPlayer, date: string, game: PlanningGame | undefined) => {
    if (!missedCache.has(player.id)) missedCache.set(player.id, forecasts ? gamesMissed({ forecasts, players, games }, player) : []);
    const missed = missedCache.get(player.id)!, here = game && game.status === "scheduled" && missed.find(row => row.game.id === game.id);
    return { out: here ? ruledOutText(here.forecast) : null, warning: game && !pastByDate.has(date) ? availabilityWarning(missed, date) : null };
  };
  // The "before" picture for the animation: today's active players fill slots in roster order, as the provider lineup
  // carries forward day to day, and everyone else sits. It is display only; the plan comes from `assignments`.
  const rostered = roster.filter(entry => entry.position === "active" || entry.position === "bench");
  const beforeSlots = new Map<string, string>(), beforeActive = new Set<string>();
  for (const entry of rostered.filter(item => item.position === "active")) {
    const player = playerById.get(entry.playerId);
    if (!player) continue;
    const eligibility = normalizeEligibility(player.eligiblePositions);
    const slot = slots.find(item => !beforeSlots.has(item.id) && canEligibilityOccupySlot(eligibility, item.type));
    if (slot) { beforeSlots.set(slot.id, player.id); beforeActive.add(player.id); }
  }
  // Left of the slider: elapsed days keep their recorded lineup and skipped days stay empty, both greyed (as are week days past the range).
  const greyed = (date: string) => Boolean(planFrom && (date < planFrom.from || date > planFrom.max));
  const skipped = (date: string) => greyed(date) && !pastByDate.has(date);
  const sequence = dates.filter(date => date >= (today ?? dates[0] ?? "") && !greyed(date) && gameCount.get(date));
  const [run, setRun] = useState<{ index: number; stage: "before" | "after" } | null>(null);
  const current = run ? sequence[run.index] ?? null : null;
  const gridRef = useRef<HTMLDivElement>(null);
  // The ordinary position schedule (not streaming-plan grids) owns its scroll.
  // Count rendered roster rows, including vacancies and expanded bench/reserves.
  useLayoutEffect(() => {
    const scroll = gridRef.current;
    if (!scroll || plan) return;
    const measure = () => {
      const rows = [...scroll.querySelectorAll("tbody tr:not([data-folded-summary])")];
      const heights = rows.map(row => row.getBoundingClientRect().height);
      const min = Math.min(...heights);
      if (rows.length <= 20 || !Number.isFinite(min) || min <= 0) { scroll.style.removeProperty("max-height"); return; }
      const header = scroll.querySelector("thead")?.getBoundingClientRect().height ?? 0;
      const cap = Math.floor(min * 20 + header);
      // Group gaps and the footer are not included: even the densest part stays at most 20 full rows.
      const maxHeight = window.innerWidth <= 1100 ? "min(65dvh, " + cap + "px)" : cap + "px";
      if (scroll.style.maxHeight !== maxHeight) scroll.style.maxHeight = maxHeight;
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(scroll);
    const table = scroll.querySelector("table");
    if (table) observer?.observe(table);
    return () => { observer?.disconnect(); scroll.style.removeProperty("max-height"); };
  }, [plan, slots, roster, benchOpen, dates, fit, pastLineups]);
  const firstRects = useRef(new Map<string, DOMRect>());
  useEffect(() => {
    if (!animationToken || !sequence.length) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    setRun({ index: 0, stage: "before" });
    // Only a new Optimize click restarts the sequence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animationToken]);
  useEffect(() => {
    if (!run) return;
    const timer = setTimeout(() => setRun(run.stage === "before" ? { ...run, stage: "after" }
      : run.index + 1 < sequence.length ? { index: run.index + 1, stage: "before" } : null), run.stage === "before" ? 280 : 620);
    return () => clearTimeout(timer);
  }, [run, sequence.length]);
  // FLIP: remember where each chip sat in the current lineup, then glide it from there to its optimized cell.
  useLayoutEffect(() => {
    if (!run || !current || !gridRef.current) return;
    const chips = [...gridRef.current.querySelectorAll<HTMLElement>(`td[data-date="${current}"] [data-chip]`)];
    if (run.stage === "before") { firstRects.current = new Map(chips.map(chip => [chip.dataset.chip!, chip.getBoundingClientRect()])); return; }
    for (const chip of chips) {
      if (typeof chip.animate !== "function") continue;
      const first = firstRects.current.get(chip.dataset.chip!), last = chip.getBoundingClientRect();
      if (!first) chip.animate([{ opacity: 0, transform: "scale(0.92)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: "ease-out" });
      else if (Math.abs(first.top - last.top) > 1 || Math.abs(first.left - last.left) > 1) chip.animate(
        [{ transform: `translate(${first.left - last.left}px, ${first.top - last.top}px)` }, { transform: "none" }],
        { duration: 480, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    }
  }, [run, current]);
  const before = (date: string) => {
    if (!run) return false;
    const position = sequence.indexOf(date);
    return position > run.index || position === run.index && run.stage === "before";
  };
  const columnAttrs = (date: string) => ({ "data-date": date, ...focus(date), ...(greyed(date) ? { "data-greyed": "" } : {}),
    ...(run && sequence.indexOf(date) > run.index ? { "data-pending": "" } : {}),
    ...(current === date && run?.stage === "after" ? { "data-pulse": "" } : {}) });
  // Bench: everyone rostered (not IR/NA) who is out of the lineup that day. Players with a game come first and are
  // highlighted (a game left on the bench); players without one are greyed out, and extras fold into one "+N off" chip.
  const sittingOn = (date: string) => {
    const past = pastByDate.get(date);
    if (past) {
      const sitting = past.entries.filter(entry => entry.slotId === null && entry.position.toUpperCase() === "BN" && entry.playerId)
        .map(entry => playerById.get(entry.playerId!)).filter((player): player is PlanningPlayer => !!player);
      return [...sitting.filter(player => gameFor(player, date)).map(player => ({ player, playing: true })),
        ...sitting.filter(player => !gameFor(player, date)).map(player => ({ player, playing: false }))];
    }
    const lineup = before(date) ? beforeActive : new Set(assignments.filter(row => row.date === date).map(row => row.playerId));
    // With a plan, the bench is that day's roster, streaming spots first so they are never folded away.
    const held = plan?.days.get(date)?.roster, spots = plan?.streamers.get(date);
    const listed = (id: string) => { const index = rostered.findIndex(entry => entry.playerId === id); return index < 0 ? rostered.length : index; };
    const present = held ? [...held].sort((left, right) => listed(left) - listed(right)).sort((left, right) => Number(spots?.has(right) ?? false) - Number(spots?.has(left) ?? false)) : rostered.map(entry => entry.playerId);
    const sitting = present.filter(id => !lineup.has(id)).map(id => playerById.get(id))
      .filter((player): player is PlanningPlayer => !!player);
    return [...sitting.filter(player => gameFor(player, date)).map(player => ({ player, playing: true })),
      ...sitting.filter(player => !gameFor(player, date)).map(player => ({ player, playing: false }))];
  };
  const benchLists = new Map(dates.map(date => [date, sittingOn(date)]));
  const benchRows = Math.max(benchCapacity, ...[...benchLists.values()].map(list => {
    const playing = list.filter(item => item.playing).length;
    return playing + (list.length > playing ? 1 : 0);
  }));
  const reserve = roster.filter(entry => entry.position === "IR" || entry.position === "IR+" || entry.position === "NA");
  const groupSize = (start: number) => { let n = 1; while (slots[start + n]?.type === slots[start].type) n++; return n; };
  const focus = (date: string) => date === focusedDate ? { "data-focused": "" } : {};
  const groups: Array<{ type: string; slots: ActiveSlotInstance[] }> = [];
  for (const slot of slots) { const last = groups.at(-1); if (last?.type === slot.type) last.slots.push(slot); else groups.push({ type: slot.type, slots: [slot] }); }

  /** The streaming spot a player fills on a date, and the move that put him there that day. */
  const stream = (playerId: string, date: string) => ({ spot: plan?.streamers.get(date)?.get(playerId), move: plan?.moves.get(date)?.find(move => move.playerId === playerId) });
  /** A move day as two lines of a diff, in a normal cell's height: who comes in and the opponent, who goes out and the added
   * player's points. The time is in the label, the tooltip and the move details; a game the add comes too late for says so. */
  /** The added player's own projection on a move day; the pill sits on the line of the player dropped, so it says whose it is. */
  function movePoints(playerId: string, date: string) {
    const start = assignments.find(row => row.date === date && row.playerId === playerId), player = playerById.get(playerId);
    if (!start || !player || !plan?.pointsLeague || !pointsFor) return null;
    const value = pointsFor(playerId, start.gameId).expected;
    return typeof value === "number" ? { value: value.toFixed(1), tier: tier(player.playerClass, value), text: `${player.name}'s projected points: ${value.toFixed(1)}` }
      : { value: "—", tier: undefined, text: `${player.name}'s projected points: unknown. ${missingFor?.(playerId, start.gameId)?.text ?? "No projection for this game."}` };
  }
  function diffLines(playerId: string, date: string, move: PlanMove) {
    const player = playerById.get(playerId), dropped = move.dropPlayerId ? playerById.get(move.dropPlayerId) : undefined, game = gameFor(player, date);
    const start = assignments.find(row => row.date === date && row.playerId === playerId), points = movePoints(playerId, date);
    const late = !start && game?.startsAt && Date.parse(game.startsAt) < Date.parse(move.effectiveAt);
    return <>
      <span className={styles.added} data-long={lastName(player?.name ?? playerId).length > 6 ? "" : undefined}><b aria-hidden="true">+</b><Logo abbr={player?.teamAbbreviation ?? null} /><span className={styles.diffName}>{lastName(player?.name ?? playerId)}</span>
        {!game ? <small>no game</small> : late ? <small className={styles.late}>too late</small> : !start ? <small>sits</small>
          : <span className={styles.against}><span>{game.home ? "vs" : "@"}{game.opponent}</span><Logo abbr={game.opponent} /></span>}</span>
      <span className={styles.dropped} data-none={move.dropPlayerId ? undefined : ""} data-long={lastName(dropped?.name ?? "").length > 5 ? "" : undefined}>{move.dropPlayerId ? <><b aria-hidden="true">−</b><Logo abbr={dropped?.teamAbbreviation ?? null} /><span className={styles.diffName}>{lastName(dropped?.name ?? move.dropPlayerId)}</span></> : <span className={styles.diffName}>no drop</span>}
        {move.widelyRostered !== null && <span className={styles.warnIcon}>⚠</span>}
        {points && <span className={styles.diffPoints} data-diff-points="" title={points.text}><span className={styles.points} data-tier={points.tier}>{points.value}</span></span>}</span>
    </>;
  }
  function wrap(playerId: string, label: string, content: ReactNode, idle = false, bench?: "playing" | "idle", date?: string) {
    const injury = playerById.get(playerId), { spot, move } = date ? stream(playerId, date) : { spot: undefined, move: undefined };
    const strip = spot !== undefined && plan ? stripLabel(spot, plan.spots, move) : undefined;
    if (spot !== undefined && plan && strip) {
      const dropped = move?.dropPlayerId ? playerById.get(move.dropPlayerId) : undefined, points = move ? movePoints(playerId, date!) : null;
      const when = move ? moveTime(move.effectiveAt, plan.timeZone) : null, note = move && moveNote(move);
      label = `${label}. ${spotLabel(spot, plan.spots, move)}${!move ? "" : `, add ${playerById.get(playerId)?.name ?? playerId}${dropped ? `, drop ${dropped.name}` : ", no drop needed"}, effective ${when}${move.widelyRostered !== null ? `, who is rostered in ${move.widelyRostered}% of Yahoo leagues` : ""}${note ? `; ${note}` : ""}${points ? `. ${points.text}` : ""}. Opens this move`}`;
      content = <><span className={styles.strip} data-strip={strip.length > 7 ? "long" : ""}>
        <span>{shortLabels ? shortStrip(spot, plan.spots, move) : strip}</span>
      </span>{move ? diffLines(playerId, date!, move) : content}</>;
    }
    const onSelect = move && plan?.onMove ? () => plan.onMove!(move.stepId) : onSelectPlayer && (() => onSelectPlayer(playerId));
    const chip = { ...(spot !== undefined ? { "data-stream": spot + 1 } : {}), ...(move ? { "data-move": "" } : {}), "data-chip": playerId, ...(idle ? { "data-idle": "" } : {}), ...(bench ? { "data-bench": bench } : {}),
      ...(injury?.injury ? { "data-injured": "", "data-injury": injuryDisplay(injury)! } : {}) };
    const against = plan && date ? playerById.get(playerId) && gameFor(playerById.get(playerId), date) : undefined;
    const facing = against ? `${against.home ? "vs" : "@"} ${against.opponent}` : undefined, name = playerById.get(playerId)?.name ?? playerId;
    const title = move && plan ? [`Add ${name}${facing ? ` ${facing}` : ""}`, move.dropPlayerId ? `drop ${playerById.get(move.dropPlayerId)?.name ?? move.dropPlayerId}` : "no drop needed", `effective ${moveTime(move.effectiveAt, plan.timeZone)}`,
      move.widelyRostered !== null && `${move.widelyRostered}% rostered on Yahoo`, moveNote(move)].filter(Boolean).join(", ") + `. ${spotLabel(spot!, plan.spots, move)}. ${movePoints(playerId, date!)?.text ?? ""}`.trimEnd()
      : spot !== undefined && plan ? `${name}${facing ? ` ${facing}` : ""}. ${spotLabel(spot, plan.spots)}` : facing && `${name} ${facing}`;
    const showHint = ({ currentTarget }: { currentTarget: HTMLElement }) => {
      if (!strip) return;
      const rect = currentTarget.getBoundingClientRect();
      setHint({ word: strip, left: Math.max(64, Math.min(innerWidth - 64, rect.left + rect.width / 2)), top: rect.top >= 34 ? rect.top - 32 : rect.bottom + 4 });
    };
    const hideHint = () => setHint(null);
    const description = strip ? {
      "aria-description": strip, onFocus: showHint, onBlur: hideHint,
      onPointerEnter: (event: React.PointerEvent<HTMLElement>) => { if (event.pointerType !== "touch") showHint(event); },
      onPointerLeave: (event: React.PointerEvent<HTMLElement>) => { if (event.pointerType !== "touch") hideHint(); },
    } : {};
    return onSelect
      ? <button type="button" title={title} className={styles.cellButton} aria-label={facing ? `${label}, ${facing}` : label} {...description}
          onClick={event => {
            // Tapping just the badge explains it. The name and keyboard activation still open the player or move.
            if (strip && (event.nativeEvent as PointerEvent).pointerType === "touch" && event.target instanceof Element && event.target.closest("[data-strip]")) {
              showHint(event);
              return;
            }
            if (strip) hideHint();
            onSelect();
          }} {...chip}>{content}</button>
      : <div title={title} className={styles.cellBody} {...(strip ? { role: "group", tabIndex: 0, "aria-label": label } : {})} {...description} {...chip}>{content}</div>;
  }

  function pastCell(slot: ActiveSlotInstance, date: string, past: PastLineup) {
    const entry = past.entries.find(row => row.slotId === slot.id);
    if (!entry) return <td key={date} role="cell" {...columnAttrs(date)} data-past=""><span className={styles.empty}>Empty</span></td>;
    const player = entry.playerId ? playerById.get(entry.playerId) : undefined;
    const game = player ? gameFor(player, date) : undefined;
    const content = <>
      <span className={styles.nameLine}>
        <Logo abbr={player?.teamAbbreviation ?? null} />
        <span className={styles.name}>{lastName(player?.name ?? entry.name)}</span>
        {player && <InjuryFlag player={player} />}
      </span>
      {game ? <span className={styles.opp}>{game.home ? `vs${game.opponent}` : `@${game.opponent}`}</span> : <span className={styles.noGameTag}>{player ? "No game" : "Unmatched"}</span>}
      {typeof entry.points === "number" && <span className={styles.points} data-actual="" title="Actual fantasy points that night, from NHL game stats and your league's scoring (Yahoo's own total can differ after stat corrections)">{entry.points.toFixed(1)}</span>}
    </>;
    return <td key={date} role="cell" {...columnAttrs(date)} data-past="">
      {player ? wrap(player.id, `${player.name}, ${slot.type}, ${date}, recorded lineup${typeof entry.points === "number" ? `, ${entry.points.toFixed(1)} actual points` : ""}`, content, !game)
        : <div className={styles.cellBody} data-idle="">{content}</div>}
    </td>;
  }

  function slotCell(slot: ActiveSlotInstance, date: string) {
    if (!gameCount.get(date) || skipped(date)) return <td key={date} role="cell" {...columnAttrs(date)}><span className={styles.noGames}>—</span></td>;
    const past = pastByDate.get(date);
    if (past) return pastCell(slot, date, past);
    const showBefore = before(date);
    const assignment = showBefore ? undefined : assignmentAt.get(`${date}|${slot.id}`);
    const player = playerById.get((showBefore ? beforeSlots.get(slot.id) : assignment?.playerId) ?? "");
    const resting = player ? undefined : playerById.get(laid?.resting.get(`${date}|${slot.id}`) ?? "");
    if (resting) return inactiveCell(resting, date, "bench");
    if (!player) return <td key={date} role="cell" {...columnAttrs(date)}><span className={styles.empty}>Empty</span></td>;
    const game = gameFor(player, date, assignment?.gameId);
    const forecast = game ? forecastAt.get(`${player.id}|${game.id}`) : undefined;
    let mark: { glyph: string; text: string; out?: boolean } | null = yahooStartMark(player, game ? slateDay(game) : date, forecast);
    if (!mark && slot.type === "G" && forecast) {
      if (forecast.confirmedStart) mark = { glyph: "✓", text: "Confirmed starter" };
      else if ((predictedStartChance(forecast) ?? 0) >= 0.5) mark = { glyph: "~", text: `Likely starter (${Math.round(predictedStartChance(forecast)! * 100)}%)` };
    }
    // A provider-locked Out player holds his slot without value; his projection shows greyed, not counted.
    const held = game && injuredFor ? injuredFor(player.id, game.id) : null;
    const missed = held ? { out: null, warning: null } : missedOn(player, date, game);
    const points = game && pointsFor && !held && !missed.out ? pointsFor(player.id, game.id) : null;
    const name = lastName(player.name);
    return (
      <td key={date} role="cell" {...columnAttrs(date)}>
        {wrap(player.id, `${player.name}, ${slot.type}, ${date}${held ? `, ${notCountedText(player, held)}` : missed.out ? `, ${missed.out}` : missed.warning ? `, ${missed.warning}` : ""}`, <>
          <span className={styles.nameLine}>
            <Logo abbr={player.teamAbbreviation} />
            <span className={styles.name}>{name}</span>
            <InjuryFlag player={player} />
            <CheckStatus text={missed.warning} />
            {assignment?.locked && <span className={styles.lock} title="Locked" aria-label="Locked">🔒</span>}
          </span>
          {/* The start mark sits on the opponent line so a goalie's name gets the whole top line (TJ 2026-11-23). */}
          {game ? <span className={styles.opp}>{game.home ? `vs${game.opponent}` : `@${game.opponent}`}{mark && <span className={styles.start} data-out={mark.out ? "" : undefined} title={mark.text} aria-label={mark.text}>{mark.glyph}</span>}</span> : <span className={styles.noGameTag}>No game</span>}
          {held && <NotCountedPoints player={player} value={held} />}
          {missed.out && <RuledOutPoints text={missed.out} />}
          {points && <ForecastPoints points={points} missing={game && missingFor?.(player.id, game.id)} goalie={player.playerClass === "goalie"}
            tier={typeof points.expected === "number" ? tier(player.playerClass, points.expected) : undefined} />}
        </>, !game, undefined, date)}
      </td>
    );
  }

  function inactiveCell(player: PlanningPlayer | undefined, date: string, position: string) {
    if (!player || skipped(date) || (position !== "bench" && pastByDate.has(date))) return <td key={date} role="cell" {...columnAttrs(date)} />;
    const game = gameFor(player, date);
    const out = injuryDisplay(player) === "out";
    const futureGame = game?.status === "scheduled" && !pastByDate.has(date);
    const value = futureGame && out ? injuredFor?.(player.id, game.id) : null;
    const missed = futureGame && !out ? missedOn(player, date, game) : { out: null, warning: null };
    const points = futureGame && !out && !missed.out ? pointsFor?.(player.id, game.id) : null;
    const mark = game && yahooStartMark(player, slateDay(game), forecastAt.get(`${player.id}|${game.id}`));
    const label = `${player.name}, ${position}, ${game ? "has a game" : "no game"}, ${date}${value ? `, ${notCountedText(player, value)}` : missed.out ? `, ${missed.out}` : missed.warning ? `, ${missed.warning}` : ""}`;
    return <td key={date} role="cell" {...columnAttrs(date)}>
      {wrap(player.id, label, <>
        <span className={styles.nameLine}>
          <Logo abbr={player.teamAbbreviation} />
          <span className={styles.name}>{lastName(player.name)}</span>
          <InjuryFlag player={player} />
          <CheckStatus text={missed.warning} />
          {game && !out && !missed.out && position === "bench" && <span className={styles.dust} title="Game on the bench" aria-label="Bench game" />}
          {mark && <span className={styles.start} data-out={mark.out ? "" : undefined} title={mark.text} aria-label={mark.text}>{mark.glyph}</span>}
        </span>
        {missed.out ? <span className={styles.noGameTag} title={missed.out}>Ruled out</span>
          : game ? <span className={styles.opp}>{game.home ? `vs${game.opponent}` : `@${game.opponent}`}</span>
          : <span className={styles.noGameTag} data-quiet="">{plan && position === "bench" ? "BN, no game" : "No game"}</span>}
        {value && <NotCountedPoints player={player} value={value} />}
        {missed.out && <RuledOutPoints text={missed.out} />}
        {points && <ForecastPoints points={points} missing={game && missingFor?.(player.id, game.id)} goalie={player.playerClass === "goalie"} />}
      </>, !game, position === "bench" ? game && !missed.out ? "playing" : "idle" : undefined, date)}
    </td>;
  }

  // High / mid / low thirds of this week's lineup values.
  const tier = pointTiers(!pointsFor ? [] : assignments.flatMap(assignment => {
    const player = playerById.get(assignment.playerId), game = player ? gameFor(player, assignment.date, assignment.gameId) : undefined;
    return player && game ? [{ playerClass: player.playerClass, value: pointsFor(player.id, game.id).expected }] : [];
  }));
  const row = (key: string, children: ReactNode) => <tr key={key} role="row" className={styles.row} data-lane={laid?.lanes.has(key) || undefined} data-folded-summary={key === "bench-count" || key === "reserve-count" ? "" : undefined}>{children}</tr>;
  const planView = plan && !planFrom;
  const planNet = planView && hasStreams;
  const netPoints = (value: number) => planNet ? signedPoints(value).replace(/\.0$/, "") : signedPoints(value);
  const roundLine = (points: number | null, starts?: StartsNet) => windowSize === "narrow" && planNet && plan?.pointsLeague &&
    points !== null && !!starts?.skaterGames && starts.goalieStarts !== 0;
  const rounds = plan?.facts.days.some(day => roundLine(day.netPoints, day.starts) || roundLine(day.totalPoints, day.totalStarts));
  const netLegend = plan && <>Change that day, then total so far ({plan.facts.days.some(day => day.totalStarts || day.starts) ? "starts, G: projected goalie starts" : "starts"}{plan.pointsLeague && " · pts"}){(plan.pointsLeague && plan.facts.partial.length > 0 || plan.facts.days.some(day => day.totalStarts?.unknownPlayerIds.length)) && <> · <b className={styles.partial}>*</b> partial</>}{plan.pointsLeague && plan.facts.conditional && <> · † {IF_MINIMUM_REACHED}</>}{plan.pointsLeague && <>{plan.partialText([]) && <> · <span className={styles.partial}>{plan.partialText([])}</span></>}</>}</>;
  const compact = Boolean(plan) || fit, folded = compact && !benchOpen;
  const foldButton = (label: string) => compact ? <button type="button" className={styles.fold} aria-expanded={benchOpen} aria-label={`${benchOpen ? "Fold" : "Show"} bench and reserves`} onClick={() => setBenchOpen(!benchOpen)}>{label}</button> : <span>{label}</span>;
  const nameList = (list: Array<{ player: PlanningPlayer }>) => list.map(item => item.player.name).join(", ");
  return (
    <div className={styles.frame} data-fit={fit && !plan ? "" : undefined}>
    <div className={styles.scroller} ref={gridRef} role={!plan ? "region" : undefined} aria-label={!plan ? "Position schedule scroll area" : undefined} tabIndex={!plan ? 0 : undefined}>
      <table className={styles.grid} data-short-labels={shortLabels ? "" : undefined} data-plan={plan ? "" : undefined} data-fit={compact ? "" : undefined} data-size={compact ? slots.length + (reserve.length ? 1 : 0) <= 10 ? "small" : slots.length + (reserve.length ? 1 : 0) <= 14 ? "medium" : "large" : undefined} aria-label="Lineup by position" style={{ "--day-count": dates.length, ...(fit && !plan ? { "--fit-rows": slots.length + (reserve.length ? 1 : 0), "--fit-groups": groups.length + (reserve.length ? 1 : 0) } : {}) } as CSSProperties}>
        <thead role="rowgroup">
          {planFrom && !plan && <tr role="row" className={`${styles.row} ${styles.headRow} ${styles.sliderRow}`}>
            <td role="cell" className={styles.sliderCell}><PlanFromSlider days={dates} {...planFrom} /></td>
          </tr>}
          <tr role="row" className={`${styles.row} ${styles.headRow}`}>
            <th scope="col" role="columnheader" className={styles.corner}><InfoTooltip label="About the lineup grid"><span className={styles.legend}>
              {shortLabels && <span className={styles.shortLegend}>2/4 means add 2 of 4. A2 means add 2 with no known limit. S marks a streaming spot and S2 means spot 2. CLM means waiver claim. Tap a label for the full wording.</span>}
              {planView && <>{netLegend}. </>}{rounds && <>In narrow windows, lines with three numbers round projected goalie starts to one decimal and points to the nearest whole number. </>}Numbers are each player&apos;s projected fantasy points for that game, using your league&apos;s scoring: <span className={styles.points} data-tier="high">high</span> <span className={styles.points} data-tier="mid">mid</span> <span className={styles.points} data-tier="low">low</span> for your lineup this week. Goalie expected FP includes participation probability; if-starts FP assumes a start. These are alternative views of the same game, not values to add. — means complete approved scoring inputs are unavailable. <b>✓</b> confirmed starter · <b>✗</b> not starting (Yahoo) · <b>~</b> likely starter · <span className={styles.dust} aria-hidden="true" /> game on the bench · grey: no game that night. Injured and listed out (IR, O): <span className={styles.points} data-excluded="">0.0</span> counted while out. The tooltip shows his underlying projection. “If dressed” gives projected points when participation is unconfirmed. Day-to-day players still count. Past days show the lineup Yahoo recorded and each player&apos;s <span className={styles.points} data-actual="">actual</span> points.</span></InfoTooltip></th>
            {dates.map(date => {
              const { weekday, label } = dateParts(date);
              if (planView) {
                const full = `${weekday} ${label}`, day = Number(date.slice(8));
                const showMonth = day === 1 && dates[0].slice(0, 7) !== date.slice(0, 7);
                return <th key={date} scope="col" role="columnheader" {...columnAttrs(date)} className={styles.planDate} title={full} aria-label={full}>
                  <span className={styles.weekday}>{weekday}</span> <span className={styles.date}>{day}{showMonth && ` ${MONTHS[Number(date.slice(5, 7)) - 1]}`}</span>
                </th>;
              }
              return <th key={date} scope="col" role="columnheader" {...columnAttrs(date)}>
                <span className={styles.weekday}>{weekday}</span> <span className={styles.date}>{label}</span>
                <span className={styles.count}>{gameCount.get(date)} NHL</span>
              </th>;
            })}
          </tr>
          {/* Kept with the dates while the rows scroll: what each day gains over holding, and the total so far. */}
          {plan && <tr role="row" className={`${styles.row} ${styles.netRow}`}>
            <th scope="row" role="rowheader" className={planView ? styles.lineNames : styles.netTitle}>{planView ? <>
              <span className={styles.srOnly}>{netLegend}</span><span aria-hidden="true">Day</span><span aria-hidden="true">All</span>
            </> : netLegend}</th>
            {dates.map(date => {
              const day = plan.days.get(date), sign = (value: number | null) => !value ? undefined : value > 0 ? "up" : "down", nameOf = (id: string) => playerById.get(id)?.name ?? id;
              const missing = (points: number | null, partial: string[], starts?: StartsNet) => (plan.pointsLeague && points !== null && partial.length > 0 || starts?.unknownPlayerIds.length) ? plan.partialText(plan.pointsLeague && points !== null ? partial : null, starts?.unknownPlayerIds) : null;
              const line = (label: string, games: number, points: number | null, partial: string[], starts?: StartsNet, conditional?: true) => {
                const round = roundLine(points, starts);
                return <span className={styles.net} data-plan-net={planNet ? "" : undefined} data-goalies={starts ? "" : undefined}>
                  <span className={styles.srOnly}>{label} </span>
                  {(!starts || starts.skaterGames !== 0 || starts.goalieStarts === 0 && !starts.unknownPlayerIds.length) && <b data-sign={sign(starts ? starts.skaterGames : games)}>{signed(starts ? starts.skaterGames : games)}<span className={styles.srOnly}> AGP</span></b>}
                  {starts && starts.goalieStarts !== 0 && <> <b data-sign={sign(starts.goalieStarts)}>{round ? roundedFigure(starts.goalieStarts, 1, signedStarts(starts.goalieStarts)) : signedStarts(starts.goalieStarts).replace("0.", ".")}<span aria-hidden="true">G</span><span className={styles.srOnly}> projected goalie starts</span></b></>}
                  {starts && starts.goalieStarts === 0 && starts.unknownPlayerIds.length > 0 && <> <b><span aria-hidden="true">G?</span><span className={styles.srOnly}>projected goalie starts unknown</span></b></>}
                  {plan.pointsLeague && <>{starts ? " " : " · "}<span data-sign={sign(points)}>{points === null ? "—" : round ? roundedFigure(points, 0, netPoints(points)) : netPoints(points)}{conditional && points !== null && <span aria-hidden="true">†</span>}<span className={styles.srOnly}>{points === null ? "points unknown" : ` FPts${conditional ? ` ${IF_MINIMUM_REACHED}` : ""}`}</span></span></>}
                  {missing(points, partial, starts) && <b className={styles.partial}><span aria-hidden="true">*</span><span className={styles.srOnly}> {missing(points, partial, starts)}</span></b>}
                </span>;
              };
              const exact = (label: string, points: number | null, starts?: StartsNet, conditional?: true) =>
                starts && roundLine(points, starts) && `${label} ${startsNet(starts.skaterGames, starts, "long")}, ${signedPoints(points)} FPts${conditional ? ` ${IF_MINIMUM_REACHED}` : ""}`;
              const title = [
                day?.displaced.length && `Without ${day.displaced.map(row => nameOf(row.playerId)).join(", ")}, who would start if you hold`,
                day?.totalStarts && startsNet(day.totalGames, day.totalStarts, "long") + " through this day",
                day && missing(day.totalPoints, day.totalPartial, day.totalStarts),
                day && exact("Change that day", day.netPoints, day.starts, day.conditional),
                day && exact("Total so far", day.totalPoints, day.totalStarts, day.totalConditional),
              ].filter(Boolean).join(". ");
              return <td key={date} role="cell" {...columnAttrs(date)} title={title || undefined}>{day && <>
                {line("Change that day", day.netGames, day.netPoints, day.partial, day.starts, day.conditional)}
                {line("Total so far", day.totalGames, day.totalPoints, day.totalPartial, day.totalStarts, day.totalConditional)}
              </>}</td>;
            })}
          </tr>}
        </thead>
        {groups.map(group => (
          <tbody key={group.slots[0].id} role="rowgroup" className={styles.group} data-position={positionKey(group.type)}>
            {group.slots.map((slot, index) => row(slot.id, <>
              {index === 0 && <th scope="rowgroup" role="rowheader" rowSpan={group.slots.length} className={styles.band}><span>{slot.type}</span></th>}
              {dates.map(date => slotCell(slot, date))}
            </>))}
          </tbody>
        ))}
        {folded && benchRows > 0 && <tbody role="rowgroup" className={`${styles.group} ${styles.bench}`} data-position="BENCH">
          {row("bench-count", <>
            <th scope="row" role="rowheader" className={styles.band}>{foldButton("BN")}</th>
            {dates.map(date => { const list = benchLists.get(date)!, sits = list.filter(item => item.playing), off = list.length - sits.length, hidden = [...plan?.streamers.get(date)?.keys() ?? []].filter(id => list.some(item => item.player.id === id) && ![...laid!.resting].some(([key, held]) => key.startsWith(date) && held === id));
              // A pickup who sits on the day of the move, with every slot taken, still shows the move itself.
              const moved = plan?.moves.get(date)?.find(move => hidden.includes(move.playerId));
              if (moved && !skipped(date)) return <td key={date} role="cell" {...columnAttrs(date)}>{wrap(moved.playerId, `${playerById.get(moved.playerId)?.name ?? moved.playerId}, bench, ${date}`, null, false, undefined, date)}</td>;
              return <td key={date} role="cell" {...columnAttrs(date)}>{!skipped(date) && <span className={styles.benchCount} data-sits={sits.length ? "" : undefined} data-spot={hidden.length ? "" : undefined} title={[sits.length && `On the bench with a game: ${nameList(sits)}`, off && `No game: ${nameList(list.filter(item => !item.playing))}`].filter(Boolean).join(". ")}>
                {hidden.length > 0 ? <b>{hidden.map(id => `${lastName(playerById.get(id)?.name ?? id)} ${sits.some(item => item.player.id === id) ? "sits" : "off"}`).join(", ")}</b> : <>{sits.length > 0 && `${sits.length} sits · `}{off} off</>}</span>}</td>; })}
          </>)}
        </tbody>}
        {folded && reserve.length > 0 && <tbody role="rowgroup" className={styles.group} data-position="BENCH">{row("reserve-count", <>
          <th scope="row" role="rowheader" className={styles.band}><span>IR</span></th>
          <td role="cell" colSpan={dates.length} className={styles.reserveCount}>{reserve.length} in reserve: {reserve.map(entry => lastName(playerById.get(entry.playerId)?.name ?? entry.playerId)).join(", ")}</td></>)}</tbody>}
        {!folded && benchRows > 0 && (
          <tbody role="rowgroup" className={`${styles.group} ${styles.bench}`} data-position="BENCH">
            {Array.from({ length: benchRows }, (_, index) => row(`bn${index}`, <>
              {index === 0 && <th scope="rowgroup" role="rowheader" rowSpan={benchRows} className={styles.band}>{foldButton("BN")}</th>}
              {dates.map(date => {
                if (skipped(date)) return <td key={date} role="cell" {...columnAttrs(date)} />;
                const list = benchLists.get(date)!, folded = list.length > benchRows ? list.length - benchRows + 1 : 0;
                if (folded && index === benchRows - 1) return <td key={date} role="cell" {...columnAttrs(date)}>
                  <span className={styles.offChip} title={list.slice(index).map(item => item.player.name).join(", ")}>+{folded} off</span></td>;
                return inactiveCell(list[index]?.player, date, "bench");
              })}
            </>))}
          </tbody>
        )}
        {!folded && reserve.length > 0 && (
          <tbody role="rowgroup" className={styles.group} aria-label="Reserve slots" data-position="BENCH">
            {reserve.map(entry => row(`reserve-${entry.playerId}`, <>
              <th scope="row" role="rowheader" className={styles.band}><span>{entry.position}</span></th>
              {dates.map(date => inactiveCell(playerById.get(entry.playerId), date, entry.position))}
            </>))}
          </tbody>
        )}
        <tfoot role="rowgroup">
          <tr role="row" className={`${styles.row} ${styles.footRow}`}>
            <th scope="row" role="rowheader" className={styles.corner}>Filled</th>
            {dates.map(date => {
              const past = pastByDate.get(date);
              const filled = past ? slots.filter(slot => past.entries.some(entry => entry.slotId === slot.id)).length
                : slots.filter(slot => assignmentAt.has(`${date}|${slot.id}`)).length;
              return <td key={date} role="cell" className={styles.footer} {...columnAttrs(date)}>{gameCount.get(date) && !skipped(date) ? `${filled}/${slots.length}` : ""}</td>;
            })}
          </tr>
        </tfoot>
      </table>
    </div>
      {hint && createPortal(<span role="tooltip" className={styles.stripHint} style={{ left: hint.left, top: hint.top }}>{hint.word}</span>, document.body)}
      <span className={styles.srOnly} aria-live="polite">{current ? `Optimizing ${dateParts(current).weekday} ${dateParts(current).label}…` : ""}</span>
    </div>
  );
}
