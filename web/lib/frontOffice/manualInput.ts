import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { canonicalMetric } from "./production";
import type { OfficeContext, OfficeEvidence, OfficeMetric, OfficePeriod, OfficePlayer, OfficeSample } from "./types";
import { validDay } from "./workspace";

function lines(text: string) {
  return text.split(/\r?\n/).filter(line => line.trim().length > 0);
}
function cells(line: string) {
  return line.split(line.includes("\t") ? "\t" : "|").map(value => value.trim());
}
function key(value: string) { return value.normalize("NFKC").trim().toLocaleLowerCase(); }
export function matchesEnteredPlayer(existing: OfficePlayer, candidate: { id?: string; name: string; team: string }) {
  return existing.id === candidate.id || (key(existing.name) === key(candidate.name)
    && (!existing.team || !candidate.team || key(existing.team) === key(candidate.team)));
}
export function officeId() {
  return typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
}

export function parseRules(text: string, mode: "points" | "categories" | "unknown"): OfficeMetric[] {
  if (mode === "unknown") return [];
  const used = new Set<string>();
  const metrics = text.split(/[,\n]+/).map(v => v.trim()).filter(Boolean).map(entry => {
    const pieces = entry.split("=").map(v => v.trim());
    const lower = mode === "categories" && pieces[0].startsWith("-");
    const name = lower ? pieces[0].slice(1) : pieces[0];
    const id = canonicalMetric(name) ?? name.toUpperCase();
    if (!id || used.has(id) || (mode === "points" && (pieces.length !== 2 || !pieces[1] || !Number.isFinite(Number(pieces[1]))))
      || (mode === "categories" && pieces.length !== 1)) throw new Error("Enter each scoring rule once, using the displayed format.");
    used.add(id);
    return { key: id, weight: mode === "points" ? Number(pieces[1]) : 1, direction: lower ? "lower" as const : "higher" as const };
  });
  if (!metrics.length) throw new Error("Enter the scoring rules or select Scoring unknown.");
  return metrics;
}

export function formatPlayers(players: OfficePlayer[]): string {
  return players.map(p => [p.name, p.eligibility, p.team, p.status].join(" | ")).join("\n");
}

/** Match only an unambiguous identity inside the edited roster; a different owner can never silently acquire that identity. */
export function parsePlayerLines(text: string, previous: OfficePlayer[], others: OfficePlayer[], limit: number): OfficePlayer[] {
  const output: OfficePlayer[] = [];
  const rows = lines(text);
  if (rows.length > limit) throw new Error("This list exceeds its player limit.");
  for (const line of rows) {
    const parts = cells(line);
    const [name, eligibility = "", rawTeam = "", rawStatus = "bench"] = parts;
    const team = rawTeam.toUpperCase();
    const status = (["active", "bench", "IR", "IR+", "NA"] as const).find(s => key(s) === key(rawStatus || "bench"));
    if (parts.length > 4 || !name || !status || !normalizeEligibility(eligibility).valid) throw new Error("Review the name, fantasy positions and status on this row: " + line);
    const plausible = (item: OfficePlayer) => matchesEnteredPlayer(item, { name, team });
    if (others.some(plausible) || output.some(plausible)) throw new Error(name + " is already entered. Resolve the player's identity or ownership first.");
    const matches = previous.filter(plausible);
    if (matches.length > 1) throw new Error("Multiple existing entries could match " + name + ". Clarify the NHL team.");
    output.push({ id: matches[0]?.id ?? officeId(), name, eligibility, team, status });
  }
  return output;
}

export function resolveEnteredPlayer(input: string, players: OfficePlayer[]) {
  const byId = players.find(p => p.id === input);
  if (byId) return byId;
  const matched = players.filter(p => key(p.name) === key(input) || key(p.name + " (" + p.team + ")") === key(input));
  if (matched.length !== 1) throw new Error("Resolve “" + input + "” to one entered player. Use Name (NHL team) for namesakes.");
  return matched[0];
}

export function importStatLines(context: OfficeContext, text: string, window: keyof OfficeEvidence,
  basis: Pick<OfficeSample, "from" | "through" | "source">): OfficeContext["evidence"] {
  if (!validDay(basis.from) || !validDay(basis.through) || basis.from > basis.through || !basis.source.trim()) {
    throw new Error("Supply a source and the exact start and end dates.");
  }
  const [header, ...rows] = lines(text);
  if (!header || !rows.length) throw new Error("Paste a header and at least one player row.");
  const [name, gp, ...columns] = cells(header);
  if (key(name) !== "player" || key(gp ?? "") !== "gp" || !columns.length) throw new Error("Begin the header with Player | GP, followed by stat columns.");
  const metricKeys = columns.map(c => canonicalMetric(c) ?? c.toUpperCase());
  if (new Set(metricKeys).size !== metricKeys.length) throw new Error("A stat column appears more than once.");
  const players = [...context.own.players, ...context.wire, ...context.peers.flatMap(p => p.players)];
  const next = { ...context.evidence }, seen = new Set<string>();
  for (const row of rows) {
    const [entered, gpText, ...values] = cells(row);
    const player = resolveEnteredPlayer(entered, players);
    if (seen.has(player.id) || !/^\d+$/.test(gpText ?? "") || values.length !== columns.length) throw new Error("Check the games, column count or duplicate row for " + entered + ".");
    const stats: OfficeSample["stats"] = {};
    values.forEach((raw, i) => {
      const n = raw === "" || raw === "?" ? null : Number(raw);
      if (n !== null && (!Number.isFinite(n) || (n < 0 && metricKeys[i] !== "+/-"))) throw new Error("Review " + columns[i] + " for " + entered + ".");
      stats[metricKeys[i]] = n;
    });
    seen.add(player.id);
    next[player.id] = { ...next[player.id], [window]: { ...basis, source: basis.source.trim(), games: Number(gpText), stats } };
  }
  return next;
}

export function parsePeriods(text: string, previous: OfficePeriod[]): OfficePeriod[] {
  return lines(text).map(row => {
    const [name, start, end, ...extra] = cells(row);
    if (!name || extra.length || !validDay(start ?? "") || !validDay(end ?? "") || end < start) throw new Error("Each round needs a name, start date and end date.");
    const prior = previous.find(p => p.name === name);
    return { id: prior?.id ?? officeId(), name, start, end };
  });
}

export function parseTeamGames(text: string) {
  return lines(text).flatMap(line => {
    const [date, list = "", ...extra] = cells(line);
    if (!validDay(date) || !list || extra.length) throw new Error("Enter a date and the NHL teams that play that day.");
    return list.split(/[,\s]+/).filter(Boolean).map(team => ({ date, team: team.toUpperCase() }));
  });
}
