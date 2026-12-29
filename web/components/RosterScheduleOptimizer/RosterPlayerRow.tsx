import type { ReactNode } from "react";
import type { PlayerContribution } from "lib/rosterScheduleOptimizer/contributionLedger";
import type { PlanningPlayer, RosterEntry } from "lib/rosterScheduleOptimizer/planningTypes";
import { injuryDisplay, notCountedText, retentionCaution, retentionCautionText } from "lib/rosterScheduleOptimizer/retention";
import type { MissingValue } from "lib/rosterScheduleOptimizer/missingValues";
import type { InjuredOutWeek } from "lib/rosterScheduleOptimizer/planning";
import RosterContribution from "./RosterContribution";
import styles from "./RosterScheduleOptimizer.module.scss";
import Image from "next/image";
import { getLocalTeamLogoPath, fallbackTeamLogo } from "lib/images";

export default function RosterPlayerRow({ player, entry, contribution, nameOf, slot, dropMarked, manual,
  select, toggleDrop, kept = false, toggleKeep, position, remove, children, dropCandidate = false, weakestDrop = true, unprojected = false, unprojectedReason, missing, injuredWeek, dropFacts }: {
  player: PlanningPlayer; entry: RosterEntry; contribution?: PlayerContribution; nameOf: (id: string) => string;
  /** His Drop box (TJ 2026-12-06): ticked players are the only ones the planner may drop; with none ticked it picks. */
  slot?: string; dropMarked: boolean; manual: boolean; select: () => void; toggleDrop: () => void;
  /** His Keep box (TJ, December 28, 2026): never suggested as a drop. Keep and Drop exclude each other. */
  kept?: boolean; toggleKeep?: () => void;
  position: (value: RosterEntry["position"]) => void; remove: () => void; children?: ReactNode;
  /** The drop this page names: the suggested plan's, the manager's own, or else the weakest droppable player. */
  dropCandidate?: boolean;
  /** He is the weakest droppable player in the no-move lineup. */
  weakestDrop?: boolean;
  /** Droppable, but with no projection: ranked last and never the suggested drop. */
  unprojected?: boolean;
  /** Why his projection is unknown, when known. */
  unprojectedReason?: string;
  /** The plain cause (TJ #331): why his points are unknown. */
  missing?: MissingValue | null;
  /** An Out player's week, shown greyed and never counted (`injuredOutWeek` on the display snapshot). */
  injuredWeek?: InjuredOutWeek | null;
  /** Drop safety (TJ 2026-11-23): fresh ownership (null when unknown), and remaining points and AGP in the legal lineup. */
  dropFacts?: { ownership: string | null; detail: string } | null;
}) {
  const caution = dropCandidate ? retentionCaution(player) : null;
  const cautionText = caution && retentionCautionText(caution);
  const injury = player.injury ? `${player.injury.label}${player.injury.note ? ` · ${player.injury.note}` : ""}` : null;
  const kind = injuryDisplay(player);
  const injuredText = kind !== "out" ? null : injuredWeek ? notCountedText(player, injuredWeek, "week")
    : `Injured · not counted while he's listed ${player.injury!.label || player.injury!.status}.`;
  return <div className={styles.rosterRow} data-dense-roster="" {...(injury ? { "data-injured": "", "data-injury": kind! } : {})}>
    <button className={styles.playerButton} onClick={select} title={player.name}>
      <Image src={getLocalTeamLogoPath(player.teamAbbreviation)} alt="" width={24} height={24} onError={event => { event.currentTarget.src = fallbackTeamLogo; }} />
      {/* Name on the first line; team, positions and the DROP / projection / reserve chips on the second, so a
          truncated name never hides a chip. The ownership caution is a marker whose text is its tooltip. */}
      <span><span>{player.name}{injury && <Image className={styles.injuryIcon} src="/pictures/injured.png" alt={injury} title={injury} width={12} height={12} />}</span><small className={styles.playerMeta}><span><span className={styles.teamLetters}>{player.teamAbbreviation ?? "—"} · </span>{player.eligiblePositions.join("/") || "Positions unknown"}</span><span className={styles.playerChips}>{dropCandidate && <em className={styles.dropChip} title={[weakestDrop && "Weakest droppable player this week", dropFacts?.detail].filter(Boolean).join(" · ")}>DROP</em>}{dropFacts?.ownership && <span className={styles.ownershipNote} title={dropFacts.detail}>{dropFacts.ownership.replace(/ owned$/, "")}<span className={styles.ownedWord}> owned</span></span>}{cautionText && <span className={styles.dropCaution} data-caution={caution!.level} title={cautionText}><span aria-hidden="true">{caution!.level === "high_demand" ? "!" : "?"}</span><span className={styles.scheduleSrOnly}>{cautionText}</span></span>}{kind === "out" && <em className={styles.injuredChip} data-injury="out" title={injuredText!}>OUT<span className={styles.scheduleSrOnly}>. {injuredText}</span></em>}{kind === "caution" && <em className={styles.injuredChip} data-injury="caution" title={`${player.injury!.label}: still counted. Check his status before games.`}>{player.injury!.status}</em>}{unprojected && (() => { // Plain in production (TJ 2026-12-06); the planner's blocker detail is for development only.
          const why = process.env.NODE_ENV !== "production" && unprojectedReason ? `${unprojectedReason[0].toUpperCase()}${unprojectedReason.slice(1)}; not ranked as a drop`
            : missing && missing.cause !== "no_projection" ? `${missing.short}: points unknown this week, so not suggested as a drop` : "No projection this week, so he isn't suggested as a drop";
        // Short on screen so it fits beside team · position (TJ 2026-12-06); the tooltip and screen readers get the reason.
        return <em className={styles.unprojectedChip} title={why}><span aria-hidden="true">no proj.</span><span className={styles.scheduleSrOnly}>{why}</span></em>; })()}{entry.position !== "active" && entry.position !== "bench" && <em className={styles.reserveChip}>{entry.position}</em>}</span></small></span>
    </button>
    <RosterContribution name={player.name} contribution={contribution} nameOf={nameOf}
      excluded={kind === "out" && injuredWeek ? { points: injuredWeek.points, text: injuredText! } : undefined} />
    {toggleKeep && player.canDrop !== false ? <label className={styles.rosterProtection} title={kept ? "Kept: never suggested as a drop. Untick to let the planner choose him again." : "Tick to keep him: he is never suggested as a drop. This changes your plan."}>
      <input type="checkbox" checked={kept} onChange={toggleKeep} aria-label={`Keep ${player.name}`} />
      <span className={styles.scheduleSrOnly}>Keep {player.name}. This changes your plan.</span>
    </label> : <span className={styles.rosterProtection} />}
    <label className={styles.rosterProtection} title={player.canDrop === false ? "Can't be dropped in your league"
      : dropMarked ? "The planner may drop him" : "Tick to let the planner drop him. With none ticked, it picks."}>
      <input type="checkbox" checked={dropMarked} disabled={player.canDrop === false} onChange={toggleDrop} aria-label={`Drop ${player.name}`} />
      <span className={styles.scheduleSrOnly}>Drop {player.name}</span>
    </label>
    <details className={styles.rosterManagement}>
      <summary aria-label={`Manage ${player.name}`}>⋯</summary>
      <div>
        <strong>{player.name}</strong>
        <span className={styles.currentSlot}>Selected-day local slot: {slot ?? (entry.position === "active" ? "Slot unknown" : entry.position === "bench" ? "BN" : entry.position)}</span>
        {manual ? <label>Roster position<select aria-label={`${player.name} roster position`} value={entry.position}
          onChange={event => position(event.target.value as RosterEntry["position"])}>
          <option value="active">Active</option><option value="bench">Bench</option><option value="IR">IR</option><option value="IR+">IR+</option><option value="NA">NA</option>
        </select></label> : <span>Imported position: {entry.position}</span>}
        {children}
        {manual && <button className={styles.removeButton} aria-label={`Remove ${player.name}`} onClick={remove}>Remove from roster</button>}
      </div>
    </details>
  </div>;
}
