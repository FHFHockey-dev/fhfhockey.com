import { z } from "zod";
import { SLOT_TYPES } from "lib/rosterAutopsy/manual";
import type { OfficeContext, OfficePeriod, OfficeTeam } from "./types";
import { officePeriodSchema, officeTeamSchema } from "./workspace";

const slotValue = z.string().max(3);
const schema = z.object({
  teams: z.tuple([officeTeamSchema, officeTeamSchema]),
  outgoing: z.tuple([z.string(), z.string()]),
  slots: z.object({ C: slotValue, LW: slotValue, RW: slotValue, D: slotValue, G: slotValue, F: slotValue, W: slotValue, UTIL: slotValue }).strict(),
  slotsReviewed: z.boolean(), capacity: z.number().int().min(1).max(100).nullable(),
  rules: z.string().max(6000), period: officePeriodSchema.nullable(), reasons: z.array(z.string().max(4000)).max(100),
}).strict().superRefine((value, ctx) => {
  const players = value.teams.flatMap(t => t.players);
  if (new Set(players.map(p => p.id)).size !== players.length ||
      new Set(players.map(p => p.name.trim().toLowerCase())).size !== players.length ||
      value.teams[0].id === value.teams[1].id ||
      value.teams.some((team, i) => !team.players.some(p => p.id === value.outgoing[i]))) {
    ctx.addIssue({ code: "custom", message: "Review ownership and distinguish duplicate names before opening this exchange." });
  }
  if (players.some(p => /[\r\n|]/.test(p.name) || /[\r\n]/.test(p.eligibility))) {
    ctx.addIssue({ code: "custom", message: "Trade Analyzer needs single-line names without a vertical bar and single-line positions." });
  }
});
export const tradeAnalyzerRoute = "/trade-analyzer?from=front-office";
export type TradeHandoff = z.infer<typeof schema>;
export function makeTradeHandoff(ctx: OfficeContext, peer: OfficeTeam, giveId: string, takeId: string, period: OfficePeriod | undefined, reasons: string[]) {
  const { league } = ctx;
  const rules = [league.name || "League unnamed", league.scoring + " scoring",
    league.metrics.map(m => league.scoring === "points" ? `${m.key} × ${m.weight}` : `${m.key} (${m.direction})`).join(", "),
    league.teamCount && `${league.teamCount} teams`, `${league.lineupMode} locks`, league.timeZone, `Manager objective: ${ctx.objective}`].filter(Boolean).join(" · ");
  const teams = [ctx.own, peer].map(team => ({ ...team, players: team.players.map(({ id, name, team, eligibility, status }) => ({ id, name, team, eligibility, status })) }));
  return schema.safeParse({ teams, outgoing: [giveId, takeId], slots: ctx.slots,
    slotsReviewed: ctx.slotsReviewed, capacity: league.capacity, rules, period: period ?? null, reasons });
}

// A same-tab Next navigation keeps this module alive. Reload, another tab, principal change or expiry cannot import the draft.
let pending: { principal: string | null; until: number; value: TradeHandoff } | null = null;
export function stageTradeHandoff(principal: string | null, value: TradeHandoff) {
  pending = { principal, until: Date.now() + 5 * 60_000, value };
}
export function consumeTradeHandoff(principal: string | null) {
  const entry = pending;
  pending = null;
  return entry && entry.principal === principal && Date.now() < entry.until ? schema.safeParse(entry.value).data ?? null : null;
}
export function analyzerTeamForms(value: TradeHandoff) {
  return value.teams.map((team, i) => {
    const id = i === 0 ? "a" as const : "b" as const;
    const row = team.players.findIndex(p => p.id === value.outgoing[i]) + 1;
    return { id, name: team.name, rosterText: team.players.map(p => `${p.name} | ${p.eligibility.replace(/\|/g, "/")} | ${p.status}`).join("\n"),
      rosterReviewed: team.reviewed, capacity: value.capacity?.toString() ?? "", capacityReviewed: value.capacity !== null,
      givePlayerIds: [`manual:${id}:${row}`], dropPlayerIds: [] as string[], assetText: "",
      slots: Object.fromEntries(SLOT_TYPES.map(key => [key, value.slots[key]])) as TradeHandoff["slots"], slotsReviewed: value.slotsReviewed };
  });
}
