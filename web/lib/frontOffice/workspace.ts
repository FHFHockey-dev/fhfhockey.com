import { z } from "zod";
import type { ManualWorkspace } from "lib/rosterAutopsy/manual";
import type { OfficeContext, OfficeData } from "./types";

export function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = new Date(value + "T12:00:00Z");
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value;
}

const day = z.string().refine(validDay, "Use a calendar date in YYYY-MM-DD format.");
const optionalDate = z.union([z.literal(""), day]);
const identity = z.string().trim().min(1).max(160).refine(value => !["__proto__", "constructor", "prototype"].includes(value));
const label = z.string().trim().min(1).max(160);
const statKey = z.string().trim().min(1).max(55).regex(/^[a-zA-Z0-9%+/_ -]+$/);
const finite = z.number().finite();
const stats = z.record(statKey, finite.nullable()).refine(values => Object.keys(values).length <= 65);
export const officePlayerSchema = z.object({
  id: identity, name: label, team: z.string().trim().max(80), eligibility: z.string().trim().max(100),
  status: z.enum(["active", "bench", "IR", "IR+", "NA"]),
}).strict();
export const officeTeamSchema = z.object({
  id: identity, name: label, players: z.array(officePlayerSchema).max(100), reviewed: z.boolean(), asOf: optionalDate,
}).strict();
export const officePeriodSchema = z.object({ id: identity, name: label, start: day, end: day }).strict()
  .refine(period => period.end >= period.start, "The round ends before it starts.");
const sample = z.object({
  from: day, through: day, source: label, games: z.number().int().min(0).max(365), stats,
}).strict().refine(value => value.through >= value.from, "The sample ends before it starts.");
const metric = z.object({ key: statKey, weight: finite, direction: z.enum(["higher", "lower"]) }).strict();
const schedule = z.object({
  from: day, through: day, asOf: day, teams: z.array(label).min(1).max(64),
  games: z.array(z.object({ date: day, team: label }).strict()).max(5000),
}).strict().superRefine((value, ctx) => {
  const teams = new Set(value.teams);
  const gameKeys = new Set<string>();
  if (value.through < value.from || teams.size !== value.teams.length) {
    ctx.addIssue({ code: "custom", message: "Review schedule dates and covered teams." });
  }
  for (const game of value.games) {
    const key = game.team + "|" + game.date;
    if (game.date < value.from || game.date > value.through || !teams.has(game.team) || gameKeys.has(key)) {
      ctx.addIssue({ code: "custom", message: "Each team game must be unique and inside the stated coverage." });
      break;
    }
    gameKeys.add(key);
  }
});
const goalieGame = z.object({ date: day, team: label, starter: label.nullable() }).strict();
export const goalieLogSchema = z.object({
  asOf: day, completed: z.array(goalieGame).max(3000), confirmed: z.array(goalieGame).max(500),
}).strict().superRefine((log, ctx) => {
  const seen = new Set<string>();
  for (const game of [...log.completed, ...log.confirmed]) {
    const key = game.team.toUpperCase() + game.date;
    if (seen.has(key)) ctx.addIssue({ code: "custom", message: `Check the duplicate ${game.team} game on ${game.date}.` });
    seen.add(key);
  }
  if (log.completed.some(g => g.date > log.asOf) || log.confirmed.some(g => !g.starter || g.date <= log.asOf)) {
    ctx.addIssue({ code: "custom", message: "Keep completed games through the review date and confirmed starts after it." });
  }
});

export const officeDataSchema = z.object({
  league: z.object({
    name: z.string().trim().max(160), teamName: z.string().trim().max(160),
    teamCount: z.number().int().min(2).max(100).nullable(), capacity: z.number().int().min(1).max(100).nullable(),
    scoring: z.enum(["unknown", "points", "categories"]), metrics: z.array(metric).max(45),
    lineupMode: z.enum(["unknown", "daily", "weekly"]),
    timeZone: z.string().max(80).refine(value => {
      try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
    }, "Use a valid league time zone."),
  }).strict(),
  objective: z.enum(["balanced", "winNow", "playoffs"]), rosterAsOf: optionalDate,
  peers: z.array(officeTeamSchema).max(99), wire: z.array(officePlayerSchema).max(1500), wireAsOf: optionalDate, wireComplete: z.boolean(),
  evidence: z.record(identity, z.object({ season: sample.optional(), recent: sample.optional(), forecast: sample.optional() }).strict()),
  periods: z.array(officePeriodSchema).max(16), schedule: schedule.nullable(), outlook: officePeriodSchema.optional(),
  goalieLog: goalieLogSchema.optional(),
  market: z.object({ source: label, asOf: day, scale: label, higherIsBetter: z.boolean(), values: z.record(identity, finite) }).strict().optional(),
}).strict().superRefine((data, ctx) => {
  const dup = (ids: string[]) => new Set(ids).size !== ids.length;
  if (dup(["own", ...data.peers.map(p => p.id)]) || dup(data.periods.map(p => p.id))
    || dup(data.league.metrics.map(m => m.key.toUpperCase())) || dup([...data.peers.flatMap(p => p.players), ...data.wire].map(p => p.id))) {
    ctx.addIssue({ code: "custom", message: "Check duplicate players, teams, metrics or periods." });
  }
  const periods = [...data.periods].sort((a, b) => a.start.localeCompare(b.start));
  if (periods.some((p, i) => i > 0 && p.start <= periods[i - 1].end)) {
    ctx.addIssue({ code: "custom", message: "Playoff rounds must not overlap." });
  }
  if (data.wireComplete && !data.wireAsOf) ctx.addIssue({ code: "custom", message: "Date the reviewed waiver pool." });
  if (data.league.teamCount !== null && data.peers.length + 1 > data.league.teamCount) {
    ctx.addIssue({ code: "custom", message: "The number of entered teams exceeds the league size." });
  }
});

export function emptyOfficeData(manual?: ManualWorkspace): OfficeData {
  const scoring = manual?.scoring;
  const usable = scoring?.mode === "points" && !scoring.unsupported.length && Object.keys(scoring.weights).length > 0;
  return {
    league: { name: "", teamName: "", teamCount: null, capacity: null, scoring: usable ? "points" : "unknown",
      metrics: usable ? Object.entries(scoring.weights).map(([key, weight]) => ({ key, weight, direction: "higher" })) : [],
      lineupMode: "unknown", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" },
    objective: "balanced", rosterAsOf: "", peers: [], wire: [], wireAsOf: "", wireComplete: false, evidence: {}, periods: [], schedule: null,
  };
}

export function parseOfficeData(raw: string): OfficeData | null {
  try {
    const result = officeDataSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch { return null; }
}

export function buildOfficeContext(manual: ManualWorkspace, principalId: string | null): OfficeContext {
  const data = manual.frontOffice ?? emptyOfficeData(manual);
  return { ...data, slots: manual.slots, slotsReviewed: manual.slotsReviewed, principalId,
    own: { id: "own", name: data.league.teamName || "Your team", players: manual.players,
      reviewed: manual.rosterReviewed && !manual.unresolved.length, asOf: data.rosterAsOf } };
}
