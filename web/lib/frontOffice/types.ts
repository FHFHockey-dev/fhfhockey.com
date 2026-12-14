import type { ManualPlayer, ManualWorkspace } from "lib/rosterAutopsy/manual";

export type OfficePlayer = Pick<ManualPlayer, "id" | "name" | "team" | "eligibility" | "status">;
export type OfficeTeam = { id: string; name: string; players: OfficePlayer[]; reviewed: boolean; asOf: string };
export type OfficeMetric = { key: string; weight: number; direction: "higher" | "lower" };
export type OfficeSample = { from: string; through: string; games: number; stats: Record<string, number | null>; source: string };
export type OfficeEvidence = { season?: OfficeSample; recent?: OfficeSample; forecast?: OfficeSample };
export type OfficePeriod = { id: string; name: string; start: string; end: string };
export type OfficeSchedule = { from: string; through: string; asOf: string; teams: string[]; games: { date: string; team: string }[] };
export type GoalieGame = { date: string; team: string; starter: string | null };
export type GoalieLog = { asOf: string; completed: GoalieGame[]; confirmed: GoalieGame[] };
export type OfficeObjective = "balanced" | "winNow" | "playoffs";
export type OfficeLeague = {
  name: string; teamName: string; teamCount: number | null; capacity: number | null;
  scoring: "unknown" | "points" | "categories"; metrics: OfficeMetric[];
  lineupMode: "unknown" | "daily" | "weekly"; timeZone: string;
};
export type OfficeData = {
  league: OfficeLeague; objective: OfficeObjective; rosterAsOf: string;
  peers: OfficeTeam[]; wire: OfficePlayer[]; wireAsOf: string; wireComplete: boolean;
  evidence: Record<string, OfficeEvidence>; periods: OfficePeriod[]; schedule: OfficeSchedule | null;
  outlook?: OfficePeriod;
  goalieLog?: GoalieLog;
  market?: { source: string; asOf: string; scale: string; higherIsBetter: boolean; values: Record<string, number> };
};
export type OfficeContext = OfficeData & {
  own: OfficeTeam; slots: ManualWorkspace["slots"]; slotsReviewed: boolean; principalId: string | null;
};
export type OfficeDepartment = "compass" | "depth" | "trade" | "waivers" | "playoffs";
export type OfficeFocus = { playerId?: string; peerId?: string; giveId?: string; dropId?: string; periodId?: string; position?: string };
export type OfficeInsight = {
  id: string; department: OfficeDepartment; title: string; detail: string;
  priority: "now" | "opportunity" | "review"; focus?: OfficeFocus;
};
export type OfficeDepartmentProps = {
  context: OfficeContext; focus?: OfficeFocus;
  navigate: (department: OfficeDepartment, focus?: OfficeFocus) => void;
};
