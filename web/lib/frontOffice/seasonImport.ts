import Papa from "papaparse";
import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { canonicalMetric, metricApplies, ratioMetric } from "./production";
import type { OfficeContext, OfficeData, OfficePlayer, OfficeSample } from "./types";
import { validDay } from "./workspace";

export const REPORT_BYTE_LIMIT = 1024 * 1024;
const MAX_ROWS = 2500;
export type SeasonReportBasis = { source: string; season: string; from: string; through: string };
type Match = { player: OfficePlayer; sample: OfficeSample; replaces: boolean };
export type SeasonReport = { matches: Match[]; skipped: string[]; ignoredColumns: string[]; rowCount: number };
const clean = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const heading = (s: string) => clean(s).replace(/[\s_-]+/g, "");
function seasonKey(value: string) {
  const groups = /^(\d{4})[-/ ]?(\d{4}|\d{2})$/.exec(value.trim().replace(/[–—]/g, "-"));
  if (!groups) return null;
  const year = Number(groups[1]);
  return Number(groups[2]) === (groups[2].length === 2 ? (year + 1) % 100 : year + 1) ? `${year}-${year + 1}` : null;
}

function reportMetric(header: string) {
  const extra: Record<string, string> = { p: "PTS", s: "SOG", svs: "SV", toi: "MIN", timeonice: "MIN", shotsongoal: "SOG", plusminus: "+/-",
    powerplaypoints: "PPP", blockedshots: "BLK", shotsagainst: "SA", goalsagainst: "GA", saves: "SV", gw: "GWG" };
  return canonicalMetric(header.replace(/\s+/g, "_")) ?? extra[heading(header)] ?? null;
}

function reportStat(raw: string, metric: string): number | null {
  if (["", "-", "—", "n/a", "na", "?"].includes(clean(raw))) return null;
  if (metric === "MIN" && /^\d+:[0-5]\d$/.test(raw)) {
    const [minutes, seconds] = raw.split(":").map(Number);
    return minutes + seconds / 60;
  }
  const pattern = metric === "+/-" ? /^[+-]?\d+$/ : metric === "MIN" ? /^\d+(\.\d+)?$/ : /^\d+$/;
  const n = Number(raw);
  if (!pattern.test(raw) || !Number.isFinite(n) || Math.abs(n) > 1_000_000) throw new Error(`Invalid ${metric} season total.`);
  return n;
}

/** Parse a user-selected regular-season totals export locally. Headers for ratios/rates never become counting totals. */
export function previewSeasonReport(ctx: OfficeContext, input: string, basis: SeasonReportBasis): SeasonReport {
  const season = seasonKey(basis.season);
  if (!season || !basis.source.trim() || basis.source.trim().length > 120 || !validDay(basis.from) || !validDay(basis.through)
    || basis.through < basis.from || basis.from.slice(0,4) < season.slice(0,4) || basis.through.slice(0,4) > season.slice(5)
    || basis.through > new Date().toISOString().slice(0,10))
    throw new Error("Enter the report source, NHL season and documented coverage dates through a completed day.");
  if (new TextEncoder().encode(input).length > REPORT_BYTE_LIMIT) throw new Error("Choose a report of 1 MB or less.");
  const parsed = Papa.parse<string[]>(input.replace(/^\uFEFF/, ""), { skipEmptyLines: "greedy", delimitersToGuess: [",", "\t"], preview: MAX_ROWS + 2 });
  if (parsed.errors.length) throw new Error("Use a comma- or tab-separated report with valid quoted fields.");
  const [columns, ...rows] = parsed.data;
  if (!columns || !rows.length || rows.length > MAX_ROWS || columns.length > 128) throw new Error("Choose a report with a header and 1–2,500 player rows.");
  const headers = columns.map(heading);
  const find = (...keys: string[]) => headers.findIndex(h => keys.includes(h));
  const nameIndex = find("player", "playername", "name", "skater", "goalie");
  const idIndex = find("officeid", "workspaceid");
  const teamIndex = find("team", "teams", "team(s)", "teamabbrev", "tm");
  const gpIndex = find("gp", "gamesplayed"), seasonIndex = find("season", "seasonid");
  const fromIndex = find("from", "coveragefrom", "startdate"), throughIndex = find("through", "coveragethrough", "enddate");
  const typeIndex = find("gametype", "gametypeid", "seasontype"), basisIndex = find("statbasis", "statunit");
  if ((idIndex < 0 && nameIndex < 0) || gpIndex < 0) throw new Error("Include a Player or Office ID column, GP, and at least one counting-stat total.");
  const statCols = columns.flatMap((h, i) => {
    const key = reportMetric(h);
    return key && !ratioMetric(key) ? [{ key, i }] : [];
  });
  if (!statCols.length || new Set(statCols.map(c => c.key)).size !== statCols.length
    || new Set(headers).size !== headers.length) throw new Error("Use unique headers and include at least one supported counting-stat column.");
  const mapped = new Set([nameIndex, idIndex, teamIndex, gpIndex, seasonIndex, fromIndex, throughIndex, typeIndex, basisIndex, ...statCols.map(c => c.i)]);
  const report: SeasonReport = { matches: [], skipped: [], ignoredColumns: columns.filter((_, i) => !mapped.has(i)), rowCount: rows.length };
  const entered = [...ctx.own.players, ...ctx.peers.flatMap(t => t.players), ...ctx.wire];
  const names = new Map<string, OfficePlayer[]>(), ids = new Map<string, OfficePlayer>();
  for (const player of entered) {
    const name = clean(player.name);
    names.set(name, [...(names.get(name) ?? []), player]);
    ids.set(player.id, player);
  }
  // Split-team reports can contain a matching club stint plus other unmatched stints. Exclude all such duplicates.
  const occurrences = new Map<string, number>();
  const identifier = (row: string[]) => (row[idIndex]?.trim() || clean(row[nameIndex] ?? ""));
  for (const row of rows) occurrences.set(identifier(row), (occurrences.get(identifier(row)) ?? 0) + 1);
  const staged = new Map<string, Match>();
  const duplicated = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const name = row[nameIndex]?.trim() ?? "", officeId = row[idIndex]?.trim() ?? "";
    const who = name || officeId || "Missing identity";
    try {
      if (row.length !== columns.length || !identifier(row)) throw new Error("Check the column count and identity.");
      if (seasonIndex >= 0 && seasonKey(row[seasonIndex]) !== season) throw new Error("Report row has a different or unknown season.");
      if ((fromIndex >= 0 && row[fromIndex].trim() !== basis.from) || (throughIndex >= 0 && row[throughIndex].trim() !== basis.through))
        throw new Error("Row coverage differs from the reviewed dates.");
      if (typeIndex >= 0 && !["2", "regular", "regularseason", "reg", "r"].includes(heading(row[typeIndex])))
        throw new Error("Row is outside the NHL regular-season scope.");
      if (basisIndex >= 0 && !["totals", "total", "seasontotals"].includes(heading(row[basisIndex])))
        throw new Error("Row does not contain season totals.");
      if (occurrences.get(identifier(row)) !== 1) throw new Error("Multiple rows share this identity. Use one whole-season total.");
      const team = row[teamIndex]?.trim().toUpperCase() || "";
      const matches = officeId ? [ids.get(officeId)].filter((p): p is OfficePlayer => !!p) : (names.get(clean(name)) ?? []);
      const candidates = matches.filter(p => (!name || clean(p.name) === clean(name)) && (!team || !p.team || team.split(/[,/;]\s*/).includes(p.team.toUpperCase())));
      if (candidates.length !== 1) throw new Error(candidates.length ? "Ambiguous player. Add an Office ID or NHL team." : "No matching workspace identity.");
      const player = candidates[0];
      if (staged.has(player.id) || duplicated.has(player.id)) {
        duplicated.add(player.id);
        staged.delete(player.id);
        throw new Error("Multiple records resolve to this player.");
      }
      if (!normalizeEligibility(player.eligibility).valid) throw new Error("Review player eligibility first.");
      const gp = row[gpIndex].trim();
      if (!/^\d+$/.test(gp) || Number(gp) > 365) throw new Error("GP must be a whole appearance count.");
      const games = Number(gp), stats: OfficeSample["stats"] = {};
      for (const { key, i } of statCols) {
        if (metricApplies(ctx.league, player, key)) stats[key] = reportStat(row[i].trim(), key);
      }
      if (!Object.values(stats).some(v => v !== null)) throw new Error("No applicable counting totals.");
      if (games === 0 && Object.values(stats).some(v => v !== null && v !== 0)) throw new Error("Totals conflict with zero appearances.");
      if (stats.SV != null && stats.SA != null && stats.SV > stats.SA) throw new Error("Saves exceed shots against.");
      staged.set(player.id, { player, replaces: !!ctx.evidence[player.id]?.season,
        sample: { source: `${basis.source.trim()} · ${season} NHL regular season`, from: basis.from, through: basis.through, games, stats } });
    } catch (e) { report.skipped.push(`Row ${index + 2} · ${who} · ${e instanceof Error ? e.message : "Review this row."}`); }
  }
  report.matches = [...staged.values()];
  return report;
}

export function applySeasonReport(evidence: OfficeData["evidence"], report: SeasonReport): OfficeData["evidence"] {
  const next = { ...evidence };
  for (const { player, sample } of report.matches) next[player.id] = { ...next[player.id], season: sample };
  return next;
}
