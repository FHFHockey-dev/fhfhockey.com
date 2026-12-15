import Papa from "papaparse";

import { normalizeName } from "lib/integrations/fantrax/playerIdentity";

import type { PlanningPlayer, PlanningWorkspace, RosterEntry } from "./planningTypes";

/**
 * Native Fantrax roster CSV import for a Manual roster, read against the structure of a real Fantrax roster export
 * (structure only, seen 2026-12-15 from one draft-only league; Chef #146):
 *   `"","Skaters"` section line, a header row, player rows, a blank line; then `"","Goalies"`, its own header row
 *   (different stat columns), player rows and a blank line. A row with blank Pos/Status/Eligible (totals) is also read.
 * Columns read (each header block must have all of them):
 *   Player    "First Last" (or "Last, First")
 *   Team      NHL team abbreviation; "(N/A)" or "FA" for none
 *   Eligible  league eligibility, a comma list such as "LW,RW" (C, LW, RW, D, G only)
 *   Status    Act / BN (seen); Res, IR, IR+, Min also read. Any other value fails the file.
 *   Pos       for an Act row, the lineup slot (C, LW, RW, D, G, F, W, Skt, Util; any case);
 *             for a reserve row, a position — so the slot comes from Status and Pos together.
 * Every other column (ID, Opponent and the league's stat columns, which vary with its scoring) is ignored and listed.
 */
export const FANTRAX_ROSTER_CSV_REQUIRED = ["Pos", "Player", "Team", "Eligible", "Status"] as const;
export const FANTRAX_ROSTER_CSV_MAX_BYTES = 256_000;
const MAX_ROWS = 80;
const POSITIONS = new Set(["C", "LW", "RW", "D", "G"]);
const ACTIVE_SLOTS = new Set(["C", "LW", "RW", "D", "G", "F", "W", "SKT", "UTIL"]);
const SECTIONS = new Set(["SKATERS", "GOALIES"]);
// Every status code must be known: an unknown one (NA, INJ, TAXI…) fails the file instead of defaulting to active.
const STATUS: Record<string, RosterEntry["position"]> = { ACT: "active", ACTIVE: "active", BN: "bench", BENCH: "bench",
  RES: "bench", RESERVE: "bench", IR: "IR", "IR+": "IR+", MIN: "NA", MINORS: "NA" };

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
export type FantraxCsvResult =
  | { ok: true; rows: FantraxCsvRow[]; ignoredColumns: string[]; skippedLines: number[] }
  | { ok: false; error: string };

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

/** Parses a Fantrax roster CSV export and matches each player row to the FHFH player list. Nothing partial: any
 * unreadable line fails the whole file. */
export function parseFantraxRosterCsv(content: string, catalog: readonly PlanningPlayer[]): FantraxCsvResult {
  if (content.length > FANTRAX_ROSTER_CSV_MAX_BYTES) return { ok: false, error: "This file is too large for one roster." };
  const parsed = Papa.parse<string[]>(content.replace(/^\uFEFF/, ""), { delimiter: ",", skipEmptyLines: false });
  if (parsed.errors.length) return { ok: false, error: `This file isn't valid CSV (line ${(parsed.errors[0].row ?? 0) + 1}).` };
  const fail = (error: string): FantraxCsvResult => ({ ok: false, error: `${error} Nothing was added.` });
  const rows: FantraxCsvRow[] = [];
  const ignored = new Set<string>();
  const skippedLines: number[] = [];
  const seen = new Set<string>();
  let columns: string[] | null = null;
  let section: string | null = null;
  let expectHeader = true;
  let lastContentLine = 0;
  for (const [index, raw] of parsed.data.entries()) {
    const line = index + 1;
    const cells = raw.map((cell) => cell.trim());
    // Blank lines (between sections in the real export) are skipped and listed; trailing ones are dropped below.
    if (cells.every((cell) => !cell)) { skippedLines.push(line); continue; }
    lastContentLine = line;
    // A section line: an empty first cell and one label, e.g. "","Skaters". A header row must follow it.
    if (!cells[0] && cells.slice(2).every((cell) => !cell) && cells[1] && !cells.includes("Player")) {
      if (!SECTIONS.has(cells[1].toUpperCase())) return fail(`Line ${line} starts a section "${cells[1]}" that FHFH doesn't read yet.`);
      section = cells[1]; expectHeader = true; continue;
    }
    if (expectHeader || cells.includes("Player")) {
      const missing = FANTRAX_ROSTER_CSV_REQUIRED.filter((column) => !cells.includes(column));
      if (missing.length) return fail(`This isn't the Fantrax roster file FHFH reads: line ${line} is missing ${missing.join(", ")}.`);
      if (new Set(cells).size !== cells.length) return fail(`Line ${line} repeats a column name.`);
      columns = cells; expectHeader = false;
      cells.filter((column) => !(FANTRAX_ROSTER_CSV_REQUIRED as readonly string[]).includes(column) && column).forEach((column) => ignored.add(column));
      continue;
    }
    const header = columns!;
    const at = (column: string) => cells[header.indexOf(column)] ?? "";
    const statusCell = at("Status"), posCell = at("Pos"), eligibleCell = at("Eligible");
    // A totals (or empty) row: no status, slot or eligibility. Skipped, and listed in the review.
    if (!statusCell && !posCell && !eligibleCell) { skippedLines.push(line); continue; }
    if (cells.length !== header.length) return fail(`Line ${line} has ${cells.length} cells; its header has ${header.length}.`);
    const name = displayName(at("Player"));
    if (!name) return fail(`Line ${line} has no player name.`);
    const status = STATUS[statusCell.toUpperCase()];
    if (!status) return fail(`Line ${line} (${name}) has status "${statusCell}", which FHFH doesn't read yet.`);
    const pos = posCell.toUpperCase();
    if (status === "active" ? !ACTIVE_SLOTS.has(pos) : !POSITIONS.has(pos) && !ACTIVE_SLOTS.has(pos) && STATUS[pos] === undefined) {
      return fail(`Line ${line} (${name}) is in lineup slot "${posCell}", which FHFH doesn't read yet.`);
    }
    const eligiblePositions = [...new Set(eligibleCell.toUpperCase().split(/[,/]/).map((value) => value.trim()).filter(Boolean))];
    if (!eligiblePositions.length || eligiblePositions.some((position) => !POSITIONS.has(position))) {
      return fail(`Line ${line} (${name}) lists positions FHFH can't read: "${eligibleCell}".`);
    }
    if (section && (section.toUpperCase() === "GOALIES") !== eligiblePositions.includes("G")) return fail(`Line ${line} (${name}) is listed under ${section} with positions ${eligibleCell}.`);
    const teamCell = at("Team").toUpperCase();
    if (teamCell && teamCell !== "(N/A)" && teamCell !== "FA" && !/^[A-Z]{2,3}$/.test(teamCell)) return fail(`Line ${line} (${name}) has an unreadable team "${teamCell}".`);
    const team = !teamCell || teamCell === "(N/A)" || teamCell === "FA" ? null : teamCell;
    const key = `${normalizeName(name)}\0${team ?? ""}`;
    if (seen.has(key)) return fail(`${name} appears twice.`);
    seen.add(key);
    // An active row's Pos is its lineup slot; a reserve row's slot is its status (its Pos is only a position).
    const slot = status === "active" ? pos : statusCell.toUpperCase();
    rows.push({ line, name, team, slot, status, eligiblePositions, match: match(name, team, eligiblePositions, catalog) });
    if (rows.length > MAX_ROWS) return fail(`This file has more than ${MAX_ROWS} players; export one team's roster.`);
  }
  if (!columns) return fail("This isn't the Fantrax roster file FHFH reads: no header row with Pos, Player, Team, Eligible and Status.");
  if (!rows.length) return fail("This file has no players.");
  return { ok: true, rows, ignoredColumns: [...ignored], skippedLines: skippedLines.filter((line) => line <= lastContentLine) };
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
