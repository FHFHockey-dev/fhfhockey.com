import type { PlanOffer, PlanSearch } from "lib/rosterScheduleOptimizer/planSearch";
import { IF_MINIMUM_REACHED } from "lib/rosterScheduleOptimizer/pointsComparison";
import { startsNet } from "./planGrid";
import styles from "./PlanSearchStatus.module.scss";

const count = (value: number, one: string, less: boolean) => `${less ? Math.abs(value) : `+${value}`}${less ? " fewer" : ""} ${one}${Math.abs(value) === 1 ? "" : "s"}`;
/** The offered plan against the one on screen, gains and costs alike, the lineup goal's number first. */
export function offerText(offer: PlanOffer, goal: "points" | "games"): string {
  const whole = offer.starts ? offer.starts.skaterGames : offer.games;
  // Projected goalie starts keep their own label, never part of the active games (TJ #342).
  const goalies = offer.starts?.goalieStarts ? startsNet(0, { value: offer.starts.goalieStarts, skaterGames: 0, goalieStarts: offer.starts.goalieStarts, unknownPlayerIds: [] }, "long") : null;
  const unknown = offer.starts?.unknownPlayerIds.length ? "a goalie start chance not known" : null;
  const games = [whole ? count(whole, "active game", whole < 0) : null, goalies, unknown].filter(Boolean).join(", ") || null;
  const rounded = offer.points === null ? null : Number(offer.points.toFixed(1));
  const points = rounded ? `${rounded < 0 ? `${Math.abs(rounded)} fewer projected points` : `+${rounded} projected points`}${offer.conditional ? ` ${IF_MINIMUM_REACHED}` : ""}` : offer.points === null && offer.games ? "points unknown" : null;
  const adds = offer.adds ? offer.adds < 0 ? count(offer.adds, "add", true) : `${offer.adds} more add${offer.adds === 1 ? "" : "s"}` : null;
  return [...(goal === "points" ? [points, games] : [games, points]), adds].filter(Boolean).join(", ") || "ranks higher";
}

/** How far the plan search has got (blueprint B06, TJ #322). A better plan is offered here, never swapped in. */
export default function PlanSearchStatus({ search, goal, loaded, hasPlan, hasSelectedPlan, takeOffer, searchAgain }: {
  search: PlanSearch | null; goal: "points" | "games";
  /** The schedule and projections arrived, so there is at least a lineup to hold. */
  loaded: boolean;
  /** A suggested plan is on screen; without one the lineup holds. */
  hasPlan: boolean;
  hasSelectedPlan: boolean; takeOffer?: () => void; searchAgain?: () => void }) {
  const stopped = search?.state === "stopped", failed = search?.state === "failed", waiting = search?.state === "searching" && search.early && !search.offer;
  // The live region stays mounted, so its first message is announced.
  return <div className={styles.status} role="status" data-empty={!search || !waiting && !stopped && !failed && !search.offer || undefined}>
    {waiting && <p>{hasPlan ? "Still searching. The suggested plan already works, but a better one may turn up." : "Still searching. No plan beats holding your roster so far."}</p>}
    {search?.offer && <p><strong>Better plan found:</strong> {offerText(search.offer, goal)}.{hasSelectedPlan && " Your chosen plan won't change."} <button type="button" onClick={takeOffer}>Show better plan</button></p>}
    {stopped && <p>{!loaded ? "Still loading your schedule and projections, which is taking longer than 15 seconds. A first plan shows as soon as they arrive."
      : `Search stopped at 15 seconds, before every better plan was checked. ${search.offer ? "The better plan above is the best found." : hasPlan ? "The suggested plan is the best found so far." : "None of the plans checked beats holding your roster."}`} <button type="button" onClick={searchAgain}>Search again</button></p>}
    {failed && <p>{!loaded ? "No plan to show: the search ran into a problem. If it happens again, switch the goal or change a player."
      : `The search ran into a problem and stopped early. ${search.offer ? "The better plan above is the best found before that." : hasPlan ? "The suggested plan is the best found before that." : "None of the plans checked before that beats holding your roster."}`} <button type="button" onClick={searchAgain}>Search again</button></p>}
  </div>;
}
