import Papa from "papaparse";

import { normalizeName } from "lib/integrations/fantrax/playerIdentity";

import type { PlanningPlayer, PlanningWorkspace, RosterEntry } from "./planningTypes";

/**
 * Native Fantrax roster CSV import for a Manual roster. UNQUALIFIED: Fantrax documents no roster export format, so
 * the header set below is FHFH's documented contract, not a verified copy of Fantrax's file. A file with any other
 * column fails visibly; widening the set needs one real header row (no player data) from a Fantrax export.
 *   Pos       required  the lineup slot this period: C, LW, RW, D, G, F, W, SKT, Util, or Res / BN / IR / IR+ / Min
 *   Player    required  "First Last" or "Last, First"
 *   Team      required  NHL team abbreviation; "(N/A)" or "FA" for none
 *   Eligible  required  league eligibility, e.g. "RW,D" or "C/LW" (C, LW, RW, D, G only)
 *   ID, Age, Opponent, Salary, Contract   optional, read for nothing (salary and contract are never kept)
 */
export const FANTRAX_ROSTER_CSV_REQUIRED = ["Pos", "Player", "Team", "Eligible"] as const;
export const FANTRAX_ROSTER_CSV_IGNORED = ["ID", "Age", "Opponent", "Salary", "Contract"] as const;
export const FANTRAX_ROSTER_CSV_MAX_BYTES = 256_000;
const MAX_ROWS = 80;
const POSITIONS = new Set(["C", "LW", "RW", "D", "G"]);
// Every slot code must be known: an unknown one (NA, INJ, TAXI…) fails the file instead of defaulting to active.
const SLOT_STATUS: Record<string, RosterEntry["position"]> = { C: "active", LW: "active", RW: "active", D: "active", G: "active",
  F: "active", W: "active", SKT: "active", UTIL: "active", RES: "bench", BN: "bench", BENCH: "bench", IR: "IR", "IR+": "IR+", MIN: "NA", MINORS: "NA" };

export type FantraxCsvMatch =
  | { kind: "matched"; player: PlanningPlayer }
  | { kind: "ambiguous"; reason: string }
  | { kind: "unmatched" };
export type FantraxCsvRow = {
  line: number;
  name: string;
  team: string | null;
  /** The lineup slot from the file (e.g. SKT). Kept apart from eligibility; never added to eligiblePositions. */
  slot: string;
  status: RosterEntry["position"];
  eligiblePositions: string[];
  match: FantraxCsvMatch;
};
export type FantraxCsvResult = { ok: true; rows: FantraxCsvRow[] } | { ok: false; error: string };

function displayName(raw: string) {
  const parts = raw.split(",");
  return parts.length === 2 && parts[0].trim() && parts[1].trim() ? `${parts[1].trim()} ${parts[0].trim()}` : raw.trim();
}

function match(name: string, team: string | null, eligible: string[], catalog: readonly PlanningPlayer[]): FantraxCsvMatch {
  const named = catalog.filter((player) => normalizeName(player.name) === normalizeName(name));
  if (!named.length) return { kind: "unmatched" };
  const onTeam = team ? named.filter((player) => player.teamAbbreviation === team) : [];
  const candidates = onTeam.length ? onTeam : named;
  if (candidates.length > 1) return { kind: "ambiguous", reason: `${candidates.length} players share this name` };
  const [player] = candidates;
  if (team && player.teamAbbreviation && player.teamAbbreviation !== team) return { kind: "ambiguous", reason: `FHFH lists him with ${player.teamAbbreviation}, the file says ${team}` };
  if ((player.playerClass === "goalie") !== eligible.includes("G")) return { kind: "ambiguous", reason: "goalie and skater positions disagree" };
  return { kind: "matched", player };
}

/** Parses a Fantrax roster CSV against the documented header set and matches each row to the FHFH player list. */
export function parseFantraxRosterCsv(content: string, catalog: readonly PlanningPlayer[]): FantraxCsvResult {
  if (content.length > FANTRAX_ROSTER_CSV_MAX_BYTES) return { ok: false, error: "This file is too large for one roster." };
  const parsed = Papa.parse<string[]>(content.replace(/^﻿/, ""), { delimiter: ",", skipEmptyLines: "greedy" });
  if (parsed.errors.length) return { ok: false, error: `This file isn't valid CSV (line ${(parsed.errors[0].row ?? 0) + 1}).` };
  const [header, ...body] = parsed.data;
  if (!header) return { ok: false, error: "This file is empty." };
  const columns = header.map((cell) => cell.trim());
  const known = new Set<string>([...FANTRAX_ROSTER_CSV_REQUIRED, ...FANTRAX_ROSTER_CSV_IGNORED]);
  const unknown = columns.filter((column) => !known.has(column));
  const missing = FANTRAX_ROSTER_CSV_REQUIRED.filter((column) => !columns.includes(column));
  if (unknown.length || missing.length || new Set(columns).size !== columns.length) {
    return { ok: false, error: `This isn't the Fantrax roster file FHFH reads yet.${missing.length ? ` Missing: ${missing.join(", ")}.` : ""}${unknown.length ? ` Unrecognized columns: ${unknown.join(", ")}.` : ""} Nothing was added.` };
  }
  const at = (row: string[], column: string) => (row[columns.indexOf(column)] ?? "").trim();
  const rows: FantraxCsvRow[] = [];
  const seen = new Set<string>();
  for (const [index, cells] of body.entries()) {
    const line = index + 2;
    if (cells.map((cell) => cell.trim()).join("\0") === columns.join("\0")) continue; // a repeated header row
    if (cells.length !== columns.length) return { ok: false, error: `Line ${line} has ${cells.length} cells; the header has ${columns.length}. Nothing was added.` };
    const name = displayName(at(cells, "Player"));
    const slot = at(cells, "Pos");
    const teamCell = at(cells, "Team").toUpperCase();
    const eligiblePositions = [...new Set(at(cells, "Eligible").toUpperCase().split(/[,/]/).map((value) => value.trim()).filter(Boolean))];
    if (!name) return { ok: false, error: `Line ${line} has no player name. Nothing was added.` };
    const status = SLOT_STATUS[slot.toUpperCase()];
    if (!status) return { ok: false, error: `Line ${line} (${name}) is in lineup slot "${slot}", which FHFH doesn't read yet. Nothing was added.` };
    if (!eligiblePositions.length || eligiblePositions.some((position) => !POSITIONS.has(position))) {
      return { ok: false, error: `Line ${line} (${name}) lists positions FHFH can't read: "${at(cells, "Eligible")}". Nothing was added.` };
    }
    if (teamCell && teamCell !== "(N/A)" && teamCell !== "FA" && !/^[A-Z]{2,3}$/.test(teamCell)) return { ok: false, error: `Line ${line} (${name}) has an unreadable team "${teamCell}". Nothing was added.` };
    const team = !teamCell || teamCell === "(N/A)" || teamCell === "FA" ? null : teamCell;
    const key = `${normalizeName(name)}\0${team ?? ""}`;
    if (seen.has(key)) return { ok: false, error: `${name} appears twice. Nothing was added.` };
    seen.add(key);
    rows.push({ line, name, team, slot, status, eligiblePositions, match: match(name, team, eligiblePositions, catalog) });
    if (rows.length > MAX_ROWS) return { ok: false, error: `This file has more than ${MAX_ROWS} players; export one team's roster. Nothing was added.` };
  }
  if (!rows.length) return { ok: false, error: "This file has no players. Nothing was added." };
  return { ok: true, rows };
}

/** Why the file can't go into this roster yet, or null. A Manual roster must be named and empty: a file never appends
 * to, or relabels, a roster that may belong to another league. */
export function fantraxCsvDestinationBlock(workspace: PlanningWorkspace): string | null {
  if (workspace.context.provider !== "manual") return "Switch Source to Manual first.";
  if (!workspace.context.leagueId.trim() || workspace.context.leagueId === "manual") return "Name this roster's league in setup first, so each league keeps its own roster.";
  if (workspace.roster.length) return `This roster already holds ${workspace.roster.length} ${workspace.roster.length === 1 ? "player" : "players"}. Remove them from My roster before importing a file; renaming the league keeps them.`;
  return null;
}

/** Adds the matched rows with their file status and league eligibility; unmatched and ambiguous names stay listed. */
export function applyFantraxRosterCsv(workspace: PlanningWorkspace, rows: readonly FantraxCsvRow[], options: { positionsConfirmed: boolean }): PlanningWorkspace {
  const block = fantraxCsvDestinationBlock(workspace);
  if (block) throw new Error(block);
  const matched = rows.filter((row): row is FantraxCsvRow & { match: { kind: "matched"; player: PlanningPlayer } } => row.match.kind === "matched");
  const players = matched.map(({ match: { player }, eligiblePositions, status }): PlanningPlayer => ({
    ...player, eligiblePositions, eligibilityVerified: options.positionsConfirmed,
    reserveEligibility: status === "IR" || status === "IR+" || status === "NA" ? [status] : player.reserveEligibility,
  }));
  return { ...workspace,
    roster: matched.map((row) => ({ playerId: row.match.player.id, position: row.status })),
    manualPlayers: [...workspace.manualPlayers.filter((player) => !players.some((row) => row.id === player.id)), ...players],
    unresolvedNames: [...new Set([...workspace.unresolvedNames, ...rows.filter((row) => row.match.kind !== "matched").map((row) => row.name)])] };
}
