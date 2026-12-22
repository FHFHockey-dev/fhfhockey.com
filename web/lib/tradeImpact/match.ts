import { canEligibilityOccupySlot, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import type { ActiveSlotType } from "lib/rosterScheduleOptimizer/types";
import type { ImpactPlayer } from "./types";

export type CatalogPlayer = { id: string; name: string; team: string | null; positions: string[]; playerClass: "skater" | "goalie" };
export type EnteredPlayer = { key: string; name: string; positions: string; status: string };
/** The visitor's own answers. Nothing here is ever filled in for them. */
export type Picks = Record<string, { playerId?: string; positions?: string }>;
export type Unclear = { key: string; name: string; reason: "position_missing" | "position_invalid" | "status_unknown" | "not_found" | "several" | "position_differs" | "no_team" | "same_player";
  options: CatalogPlayer[] };

const plain = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
const statuses = new Map<string, ImpactPlayer["status"]>([["active", "active"], ["bench", "bench"], ["ir", "IR"], ["ir+", "IR+"], ["na", "NA"]]);
const POSITIONS: ActiveSlotType[] = ["C", "LW", "RW", "D", "G"];

/** Exact name plus an overlapping position. The entered positions are the league's and decide slots; the catalog's only confirm
 * who the player is. Anything else goes back to the visitor, with the possible players listed. */
export function matchPlayers(entered: EnteredPlayer[], catalog: CatalogPlayer[], picks: Picks = {}) {
  const byName = new Map<string, CatalogPlayer[]>(), byId = new Map(catalog.map(player => [player.id, player]));
  for (const player of catalog) byName.set(plain(player.name), [...byName.get(plain(player.name)) ?? [], player]);
  const matched = new Map<string, ImpactPlayer>(), unclear: Unclear[] = [], used = new Map<string, string>();
  for (const row of entered) {
    const pick = picks[row.key], named = byName.get(plain(row.name)) ?? [];
    const ask = (reason: Unclear["reason"], options = named) => unclear.push({ key: row.key, name: row.name, reason, options });
    const text = pick?.positions?.trim() || row.positions.trim(), eligibility = normalizeEligibility(text), status = statuses.get(row.status.trim().toLocaleLowerCase());
    if (!text) { ask("position_missing"); continue; }
    if (!eligibility.valid) { ask("position_invalid"); continue; }
    if (!status) { ask("status_unknown"); continue; }
    const fits = (player: CatalogPlayer) => {
      const known = normalizeEligibility(player.positions);
      return player.playerClass === eligibility.playerClass && known.valid && POSITIONS.some(slot => canEligibilityOccupySlot(known, slot) && canEligibilityOccupySlot(eligibility, slot));
    };
    const candidates = pick?.playerId ? [byId.get(pick.playerId)].filter((player): player is CatalogPlayer => !!player && player.playerClass === eligibility.playerClass) : named.filter(fits);
    if (candidates.length !== 1) { ask(candidates.length ? "several" : named.length ? "position_differs" : "not_found", candidates.length ? candidates : named); continue; }
    const [player] = candidates;
    if (!player.team) { ask("no_team"); continue; }
    if (used.has(player.id)) { ask("same_player"); continue; }
    used.set(player.id, row.key);
    matched.set(row.key, { id: player.id, name: player.name, team: player.team, eligibility: eligibility.positions.join("/"), status });
  }
  return { matched, unclear };
}
