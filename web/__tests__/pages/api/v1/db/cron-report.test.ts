import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const {
  cronJobReportSelectMock,
  cronJobAuditSelectMock,
  cronJobAuditHistorySelectMock,
  adminAdmissionMock,
  cronJobAuditInsertMock,
  resendSendMock,
  readFileMock,
  cronAuditEmailMock,
  loadNhlSeasonWindowMock,
  readGoalieFreshnessMock,
  readPollerHealthMock,
  readTweetBacklogMock,
  gamesLookupMock,
  normalizationLookupMock,
} = vi.hoisted(() => ({
  // Recovery-proof lookups: fixtures only; an unmocked call fails closed.
  gamesLookupMock: vi.fn(async (_query: any): Promise<any> => ({ data: null, error: { message: "not mocked" } })),
  normalizationLookupMock: vi.fn(async (_query: any): Promise<any> => ({ data: null, error: { message: "not mocked" } })),
  readGoalieFreshnessMock: vi.fn(),
  readPollerHealthMock: vi.fn(),
  readTweetBacklogMock: vi.fn(),
  cronJobReportSelectMock: vi.fn(),
  cronJobAuditSelectMock: vi.fn(),
  cronJobAuditHistorySelectMock: vi.fn(),
  adminAdmissionMock: vi.fn(() => true),
  cronJobAuditInsertMock: vi.fn(),
  resendSendMock: vi.fn(),
  readFileMock: vi.fn(),
  cronAuditEmailMock: vi.fn((_props: any): any => null),
  loadNhlSeasonWindowMock: vi.fn(async (): Promise<any> => ({ state: "unknown", today: "2026-03-20", reason: "test default" })),
}));

// Model PostgREST's bounded range and exact total without making live requests.
function reportQuery(mock: ReturnType<typeof vi.fn>, args: unknown[], cron = false) {
  let from = 0;
  let to = 499;
  const bounds: Record<string, string> = {};
  let statuses: string[] | null = null;
  let jobNames: string[] | null = null;
  const query = {
    gte: (field: string, value: string) => { bounds.since = value; bounds.field = field; return query; },
    lte: (_field: string, value: string) => { bounds.until = value; return query; },
    in: (field: string, values: string[]) => { if (field === "job_name") jobNames = values; else statuses = values; return query; },
    order: vi.fn(() => query),
    range: (start: number, end: number) => { from = start; to = end; return query; },
    abortSignal: async () => {
      const response = statuses
        ? await cronJobAuditHistorySelectMock(...args, { ...bounds, statuses, jobNames, from, to })
        : await mock(...args);
      const rows = (response.data ?? []).map((row: any, index: number) => cron ? { runid: index + 1, ...row } : row)
        .filter((row: any) => row[bounds.field] >= bounds.since && row[bounds.field] <= bounds.until &&
          (!statuses || statuses.includes(row.status)) && (!jobNames || jobNames.includes(row.job_name)));
      return { ...response, data: rows.slice(from, to + 1), count: response.count === undefined ? rows.length : response.count };
    },
  };
  return query;
}

const { readTeamRepairCoverageMock } = vi.hoisted(() => ({ readTeamRepairCoverageMock: vi.fn(async (): Promise<any> => { throw new Error("no synthetic team coverage configured"); }) }));
vi.mock("lib/nst/teamRepairCoverage.server", async importOriginal => ({
  ...await importOriginal<typeof import("lib/nst/teamRepairCoverage.server")>(),
  readTeamRepairCoverage: readTeamRepairCoverageMock,
}));
import { classifyTeamRepairDay } from "lib/nst/teamRepairCoverage.server";
import { calendarDigest } from "lib/cron/dailySourceCoverage";
import type { TeamRepairCoverage } from "lib/nst/teamRepairCoverage.server";
vi.mock("lib/nst/goalieFreshness.server", () => ({ readGoalieFreshness: readGoalieFreshnessMock }));
vi.mock("lib/cron/xPollerHealth.server", () => ({ readPollerHealth: readPollerHealthMock }));
vi.mock("lib/cron/tweetReviewBacklog.server", () => ({ readTweetBacklog: readTweetBacklogMock }));
const { readForgeServingHealthMock } = vi.hoisted(() => ({ readForgeServingHealthMock: vi.fn() }));
vi.mock("lib/cron/forgeServingHealth.server", () => ({ readForgeServingHealth: readForgeServingHealthMock }));
const { readSkaterReportAlarmsMock } = vi.hoisted(() => ({
  readSkaterReportAlarmsMock: vi.fn(async (): Promise<any> => ({ gaps: "NST skater source gaps: couldn't be checked.",
    totals: "NHL skater season totals: couldn't be checked.", gapsRecentAlarm: false }))
}));
vi.mock("lib/cron/skaterReportAlarms.server", () => ({ readSkaterReportAlarms: readSkaterReportAlarmsMock }));

// The two sections as their readers return them before migration 20261106201221 is applied.
const POLLER_NOT_INSTALLED = { status: "unknown", windowStart: "2026-03-19T12:10:00.000Z", windowEnd: "2026-03-20T12:10:00.000Z", runs: null,
  incidents: [], warnings: ["Poller run history is not installed yet (migration 20261106201221 not applied); read success is unknown."],
  accounts: [{ sourceKey: "dfofantasy", handle: "DFOFantasy", status: "unknown", provider: "ifttt", switchedAt: null, reads: null,
    coverage: { from: "2026-03-19T12:10:00.000Z", iftttRows: 31, matched: 31, rate: 1, missed: 0, samples: [] },
    lastSightingAt: null, lastSightingAgeMinutes: null, staleness: null, enqueue: null, incidents: [], notes: [] }] };
const backlogItem = (key: string, label: string, count: number) => ({ key, label, count, previous: null, delta: null });
const BACKLOG_NOT_INSTALLED = { status: "ok", snapshotDate: "2026-03-20", previousDate: null,
  queue: [backlogItem("line_combination", "Line combos", 1400), backlogItem("goalie", "Goalies", 1830)],
  answerKeyLabels: backlogItem("answer_key_labels", "Answer-key labels", 0),
  unresolvedRows: backlogItem("unresolved_rows", "Unresolved names (rows)", 1211),
  unresolvedNames: backlogItem("unresolved_names", "Unresolved names (distinct)", 655),
  warnings: ["Day-over-day changes are not installed yet (migration 20261106201221 not applied)."] };

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    from: vi.fn((table: string) => {
      if (table === "cron_job_report") {
        return {
          select: (...args: unknown[]) => reportQuery(cronJobReportSelectMock, args, true),
        };
      }
      if (table === "cron_job_audit") {
        return {
          select: (...args: unknown[]) => reportQuery(cronJobAuditSelectMock, args),
        };
      }
      if (table === "games" || table === "nhl_api_game_normalization_status") {
        const lookup = table === "games" ? gamesLookupMock : normalizationLookupMock;
        return { select: (select: string) => ({ in: (key: string, ids: number[]) => ({
          abortSignal: (signal: AbortSignal) => lookup({ select, key, ids, signal }) }) }) };
      }
      throw new Error(`Unexpected table ${table}`);
    }),
  })),
}));

vi.mock("lib/supabase/server", () => ({
  default: {
    from: vi.fn(() => ({
      insert: cronJobAuditInsertMock,
    })),
  },
}));

vi.mock("resend", () => ({
  Resend: vi.fn(() => ({
    emails: {
      send: resendSendMock,
    },
  })),
}));

vi.mock("components/CronReportEmail/CronAuditEmail", () => ({
  CronAuditEmail: cronAuditEmailMock,
}));

vi.mock("fs/promises", () => ({
  default: {
    readFile: readFileMock,
  },
}));

vi.mock("lib/cron/nhlOffSeason", () => ({
  loadNhlSeasonWindow: loadNhlSeasonWindowMock,
  NHL_SEASONAL_GAME_DATA: "nhl_seasonal_game_data",
}));

vi.mock("lib/rollingCatchup/tick", () => ({ runCatchupTick: vi.fn() }));
vi.mock("lib/supabase/Upserts/fetchRollingPlayerAverages", () => ({ main: vi.fn() }));
vi.mock("utils/adminOnlyMiddleware", () => ({
  invokedByCron: () => true,
  default: (handler: any) => (req: any, res: any) => adminAdmissionMock()
    ? handler(req, res) : res.status(401).json({ success: false, message: "Unauthorized." }),
}));

import { CRON_AUDIT_EXEMPTIONS } from "lib/cron/cronAuditCoverage";
import { OWN_RECEIPT_ROUTES } from "lib/cron/receiptEvidence";
import handler from "../../../../../pages/api/v1/db/cron-report";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headersSent: false,
    body: null as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
  };

  return res;
}

describe("/api/v1/db/cron-report", () => {
  function teamCoverageFixture(allMissing: number, specialHoles = true) {
    const recent = Array.from({ length: 11 }, (_, i) => `2026-03-${String(19 - i).padStart(2, "0")}`);
    const days = [...recent, "2026-03-06", "2026-03-05", "2026-02-18", "2026-02-17"];
    return { days: days.map((date, i) => classifyTeamRepairDay(date, ["AAA", "BBB"], { AAA: "BBB", BBB: "AAA" }, {
      nst_team_all: i < allMissing ? ["BBB"] : [], nst_team_5v5: i < 2 ? ["BBB"] : [],
      // Day 4: both PP/PK absent with complete 5v5 => still open. Day 3 and old holes have one extra PK miss.
      nst_team_pp: i === 3 && specialHoles ? ["AAA", "BBB"] : [],
      nst_team_pk: i === 3 && specialHoles ? ["AAA", "BBB"] : specialHoles && [2, 11, 12, 13, 14].includes(i) ? ["BBB"] : [],
    })), newestStoredDate: { nst_team_all: "2026-03-19", nst_team_5v5: "2026-03-19", nst_team_pp: "2026-03-19", nst_team_pk: "2026-03-19" } };
  }
  function stageTeamFixture(fixture:TeamRepairCoverage, calendarOverride?:Record<string,string|null>){
    readTeamRepairCoverageMock.mockResolvedValueOnce(fixture);
    readSkaterReportAlarmsMock.mockResolvedValueOnce({gaps:"gaps",totals:"totals",gapsRecentAlarm:false,
      teamCalendar:calendarOverride??Object.fromEntries(fixture.days.map(day=>[day.date,calendarDigest(day.expected,day.opponents)])),
      coverage:{warning:false,lines:["synthetic daily coverage"]}});
  }
  const teamSeason = { state: "in_season", seasonId: 20252026, today: "2026-03-20", activeFrom: "2025-09-01", activeUntil: "2026-06-30" };
  it.each([10, 11])("reports actual team coverage independently, freeze iff >10 (%s)", async allMissing => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    stageTeamFixture(teamCoverageFixture(allMissing));
    // No NST writer audit, including no authoritative freeze receipt.
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(readTeamRepairCoverageMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), 20252026, "2025-09-01", "2026-03-19", ["nst_team_all", "nst_team_5v5", "nst_team_pp", "nst_team_pk"], expect.any(Number));
    const result = cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(result.warning).toBe(true);
    const text = result.lines.join("\n");
    expect(text).toContain(`nst_team_all: newest complete played day ${allMissing === 11 ? "2026-03-06" : "2026-03-09"}; ${allMissing} played days behind.`);
    expect(text.includes("nst_team_all frozen")).toBe(allMissing === 11);
    if (allMissing === 11) expect(text).toContain("newest stored day 2026-03-19");
    expect(text).toContain("nst_team_5v5: newest complete played day 2026-03-17; 2 played days behind.");
    expect(text).toContain("nst_team_pk: newest complete played day 2026-03-15; 4 played days behind.");
    expect(text).toContain("nst_team_pp: manual fill needed for 2026-03-05, 2026-02-18, 2026-02-17.");
    expect(text).toContain("nst_team_pp: newest complete played day 2026-03-15; 4 played days behind.");
    expect(text).not.toContain("2026-03-06, 2026-03-05");

    expect(res.statusCode).toBe(200);
    expect(res.body.counts.auditFailures).toBe(0);
  });
  it("names every manual-fill day age 15 and older including beyond 30, never the age-14 day", async () => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    // All dates and row statuses invented. March 6 is age 14, March 5 is 15, Feb 18 is 30, Feb 17 is 31.
    const missing=["2026-03-06","2026-03-05","2026-02-18","2026-02-17","2025-10-02"];
    const fixture={days:["2026-03-19",...missing].map(date=>classifyTeamRepairDay(date,["AAA","BBB"],{AAA:"BBB",BBB:"AAA"},{
      nst_team_all:[],nst_team_5v5:missing.includes(date)?["BBB"]:[],nst_team_pp:[],nst_team_pk:[]
    })),newestStoredDate:{}};
    stageTeamFixture(fixture);
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const report=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(report.lines.find((line:string)=>line.startsWith("nst_team_5v5: manual fill"))).toBe("nst_team_5v5: manual fill needed for 2026-03-05, 2026-02-18, 2026-02-17, 2025-10-02.");
    expect(report.warning).toBe(true);
    expect(readTeamRepairCoverageMock).toHaveBeenCalledTimes(1);
  });
  it("compacts a long missing played-day list with exact counts and ranges, leaving free or complete days out", async () => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const missing=["2025-11-21","2025-11-22","2025-11-23","2025-11-24","2025-11-25","2025-11-27","2025-11-28","2025-11-29","2025-11-30","2025-12-01"];
    // Nov 26 is a legitimate free day (not present); Dec 2 played and complete; no invented date in ranges.
    const fixture={days:["2026-03-19","2025-12-02",...missing.slice().reverse()].map(date=>classifyTeamRepairDay(date,["AAA","BBB"],{AAA:"BBB",BBB:"AAA"},{
      nst_team_all:[],nst_team_5v5:missing.includes(date)?["BBB"]:[],nst_team_pp:[],nst_team_pk:[]
    })),newestStoredDate:{}};
    stageTeamFixture(fixture);
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const report=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(report.lines.find((line:string)=>line.startsWith("nst_team_5v5: manual fill"))).toBe("nst_team_5v5: manual fill needed for 10 days: 2025-11-21 to 2025-11-25, 2025-11-27 to 2025-12-01.");
    expect(report.warning).toBe(true);
  });
  it("all complete or only a legitimate free day absent: no manual-fill line or warning", async () => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture={days:["2026-03-19","2025-11-27","2025-11-25"].map(date=>classifyTeamRepairDay(date,["AAA","BBB"],{AAA:"BBB",BBB:"AAA"},{
      nst_team_all:[],nst_team_5v5:[],nst_team_pp:[],nst_team_pk:[]
    })),newestStoredDate:{}};
    stageTeamFixture(fixture);
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const report=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(report.lines.some((line:string)=>line.includes("manual fill"))).toBe(false);expect(report.warning).toBe(false);
  });
  it("older ALL-only holes require owner and TJ approval, not manual fill; recent freeze count still unchanged", async () => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture={days:["2026-03-19","2026-02-17"].map(date=>classifyTeamRepairDay(date,["AAA","BBB"],{AAA:"BBB",BBB:"AAA"},{
      nst_team_all:date==="2026-02-17"?["BBB"]:[],nst_team_5v5:[],nst_team_pp:[],nst_team_pk:[]
    })),newestStoredDate:{}};
    stageTeamFixture(fixture);
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const report=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(report.lines).toContain("nst_team_all: older repair frozen on purpose, fill only with the study owner's conditions and TJ's yes; missing dates: 2026-02-17.");
    expect(report.lines.some((line:string)=>line.startsWith("nst_team_all: manual fill"))).toBe(false);
    expect(report.lines.some((line:string)=>line.startsWith("nst_team_all frozen;"))).toBe(false);
    expect(report.warning).toBe(true);
  });
  it("ALL uses protected fill wording and exact range/count while other three retain manual-fill wording", async () => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const missing=["2025-11-21","2025-11-22","2025-11-23","2025-11-24","2025-11-25","2025-11-27"];
    const fixture={days:["2026-03-19",...missing.slice().reverse()].map(date=>{
      const missingTeams=missing.includes(date)?["BBB"]:[];
      return classifyTeamRepairDay(date,["AAA","BBB"],{AAA:"BBB",BBB:"AAA"},{
        nst_team_all:missingTeams,nst_team_5v5:missingTeams,nst_team_pp:missingTeams,nst_team_pk:missingTeams
      });
    }),newestStoredDate:{}};
    stageTeamFixture(fixture);
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const report=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    const dates="6 days: 2025-11-21 to 2025-11-25, 2025-11-27.";
    expect(report.lines).toContain("nst_team_all: older repair frozen on purpose, fill only with the study owner's conditions and TJ's yes; missing dates: "+dates);
    for(const table of ["nst_team_5v5","nst_team_pp","nst_team_pk"])expect(report.lines).toContain(table+": manual fill needed for "+dates);
    expect(report.lines.some((line:string)=>line.startsWith("nst_team_all: manual fill"))).toBe(false);
  });
  it("names a contradictory stored ALL day unknown and counts it toward freeze, other coverage remains visible", async () => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture=teamCoverageFixture(10,false);
    const d=fixture.days[10]!;
    d.complete.nst_team_all=false;
    Object.assign(d,{unknown:{nst_team_all:true}});
    stageTeamFixture(fixture);
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const result=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(result.warning).toBe(true);
    expect(result.lines.join("\n")).toContain("nst_team_all: unknown stored coverage for 2026-03-09.");
    expect(result.lines.join("\n")).toContain("nst_team_all frozen; 10 missing played days and 1 unknown played days");
    expect(result.lines.join("\n")).toContain("nst_team_5v5: newest complete played day 2026-03-17");
  });
  it("says coverage unknown rather than no games if the independent team read fails", async () => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    readTeamRepairCoverageMock.mockRejectedValueOnce(new Error("unsafe raw synthetic details"));
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    const result = cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(result).toEqual({ warning: true, lines: ["NST team coverage could not be checked."] });
    expect(JSON.stringify(result)).not.toContain("unsafe raw");
    expect(res.statusCode).toBe(200);
    expect(res.body.counts.auditFailures).toBe(0);
  });
  it.each([1, 2, 3])("retains the freshness count and immediately warns on a known played-date hole (%s played dates)", async count => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture = { days: Array.from({ length: count }, (_, i) => classifyTeamRepairDay(
      `2026-03-${19 - i}`, ["AAA", "BBB"], { AAA: "BBB", BBB: "AAA" }, {
        nst_team_all: ["BBB"], nst_team_5v5: [], nst_team_pp: [], nst_team_pk: [],
      })), newestStoredDate: { nst_team_all: "2026-03-19", nst_team_5v5: "2026-03-19", nst_team_pp: "2026-03-19", nst_team_pk: "2026-03-19" } };
    stageTeamFixture(fixture);
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    const report = cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(report.warning).toBe(true);
    expect(report.lines.join("\n")).toContain("known incomplete recent played dates");
    expect(report.lines).toContain(`nst_team_all: newest complete played day none; ${count} played days behind.`);
    expect(res.body.counts.auditFailures).toBe(0);
    expect(res.statusCode).toBe(200);
  });
  it("shows known incomplete recent dates even below the separate day-3 freshness threshold", async () => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture = teamCoverageFixture(2, false);
    stageTeamFixture(fixture);
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning.warning).toBe(true);
    expect(res.statusCode).toBe(200);
  });
  it.each(["new count","older gap","older totals"] as const)("%s failure preserves the four existing team lines and freeze, with one honest scope note",async failed=>{
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture=teamCoverageFixture(11);
    // T63 older ALL hole must retain its distinct owner/TJ freeze wording.
    fixture.days.at(-1)!.complete.nst_team_all=false;
    readTeamRepairCoverageMock.mockResolvedValueOnce(fixture);
    const available=Object.fromEntries(fixture.days.map(day=>[day.date,calendarDigest(day.expected,day.opponents)]));
    readSkaterReportAlarmsMock.mockResolvedValueOnce({
      gaps:failed==="older gap"?"NST skater source gaps: couldn't be checked.":"gaps",
      totals:failed==="older totals"?"NHL skater season totals: couldn't be checked.":"totals",
      gapsRecentAlarm:false,teamCalendar:failed==="new count"?null:available,
      coverage:{warning:failed==="new count",lines:["synthetic coverage"]}
    });
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const result=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    for(const table of ["nst_team_all","nst_team_5v5","nst_team_pp","nst_team_pk"])
      expect(result.lines.some((line:string)=>line.startsWith(table+": newest complete played day"))).toBe(true);
    expect(result.lines.join(" ")).toContain("nst_team_all frozen; 11 missing played days");
    expect(result.lines.join(" ")).toContain("older repair frozen on purpose, fill only with the study owner's conditions and TJ's yes");
    expect(result.lines.filter((line:string)=>line.includes("not cross-checked today"))).toHaveLength(1);
    expect(result.lines.join(" ")).not.toContain("Unverified played team cohort");
    expect(readTeamRepairCoverageMock).toHaveBeenCalledTimes(1);
    expect(res.body.counts.auditFailures).toBe(0);
  });
  it.each([true,false])("keeps T55 reciprocal PP/PK eligibility tied to complete 5v5 on the same expected cohort (%s)",async complete5v5=>{
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture={days:[classifyTeamRepairDay("2026-03-19",["AAA","BBB","CCC","DDD"],{AAA:"BBB",BBB:"AAA",CCC:"DDD",DDD:"CCC"},{
      nst_team_all:[],nst_team_5v5:complete5v5?[]:["AAA"],nst_team_pp:["AAA"],nst_team_pk:["BBB"]
    })],newestStoredDate:{}};
    stageTeamFixture(fixture);
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const result=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(result.lines).toContain("nst_team_pp: newest complete played day "+(complete5v5?"2026-03-19; 0":"none; 1")+" played days behind.");
    expect(result.lines).toContain("nst_team_pk: newest complete played day "+(complete5v5?"2026-03-19; 0":"none; 1")+" played days behind.");
    expect(result.warning).toBe(!complete5v5);
    expect(readTeamRepairCoverageMock).toHaveBeenCalledTimes(1);
  });
  it("unverified team schedule is unknown, never a false manual repair; private digest is not returned",async()=>{
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture=teamCoverageFixture(11);
    const digest="f".repeat(64);
    stageTeamFixture(fixture,Object.fromEntries(fixture.days.map(day=>[day.date,digest])));
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const props=cronAuditEmailMock.mock.calls.at(-1)?.[0];
    expect(props.teamStatsWarning.warning).toBe(true);
    expect(props.teamStatsWarning.lines.join(" ")).toContain("Unverified played team cohort");
    expect(props.teamStatsWarning.lines.join(" ")).not.toContain("manual fill");
    expect(res.body.skaterAlarms.coverage.lines).toContain("synthetic daily coverage");
    expect(JSON.stringify(res.body)).not.toContain(digest);
    expect(props.skaterAlarms.teamCalendar).toBeUndefined();
    expect(readTeamRepairCoverageMock).toHaveBeenCalledTimes(1);
  });
  it.each([0,4,11,15])("freeze uses all job-owned played days even if %s second-calendar dates disagree", async excluded=> {
    loadNhlSeasonWindowMock.mockResolvedValueOnce(teamSeason);
    const fixture=teamCoverageFixture(11,false);
    const calendar=Object.fromEntries(fixture.days.map((day,i)=>[day.date,i<excluded?"f".repeat(64):calendarDigest(day.expected,day.opponents)]));
    stageTeamFixture(fixture,calendar);
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const result=cronAuditEmailMock.mock.calls.at(-1)?.[0].teamStatsWarning;
    expect(result.warning).toBe(true);
    expect(result.lines).toContain("nst_team_all frozen; 11 missing played days in the last 30 days; newest stored day 2026-03-19.");
    expect(result.lines.some((line:string)=>line.includes("Unverified played team cohort"))).toBe(excluded>0);
    expect(readTeamRepairCoverageMock).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])("reports two independent skater alarm lines while retaining existing report outcome (recent=%s)", async recent => {
    loadNhlSeasonWindowMock.mockResolvedValueOnce({ state: "in_season", seasonId: 20252026,
      today: "2026-03-20", activeFrom: "2025-09-01", activeUntil: "2026-06-30" });
    const alarms = { gaps: recent ? "NST skater source gaps: 2026-03-19 missing." : "NST skater source gaps: couldn't be checked.",
      totals: "NHL skater season totals: couldn't be checked.", gapsRecentAlarm: recent };
    readSkaterReportAlarmsMock.mockResolvedValueOnce(alarms);
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(readSkaterReportAlarmsMock).toHaveBeenCalledWith(expect.objectContaining({
      seasonId: 20252026, today: "2026-03-20", firstDate: "2025-09-01"
    }), expect.any(Number));
    expect(res.body.skaterAlarms).toEqual(alarms);
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].skaterAlarms).toEqual(alarms);
    expect(res.statusCode).toBe(200);
  });
  it("carries a truncated no-model skip from writer through report and rendered email", async () => {
    const route = "/api/v1/game-predictions/forecast";
    readFileMock.mockResolvedValue(`SELECT cron.schedule('forecast','0 12 * * *',$$select net.http_post(url:='https://fhfhockey.com${route}');$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const receipt = { success: true, padding: "x".repeat(5000), skipped: true,
      outcome: "skipped", reason: "no_production_model", status: "no_production_model" };
    const response = createMockRes();
    await withCronJobAudit(async (_req, res) => res.status(200).json(receipt))(
      { method: "POST", url: route } as any, response);
    const persisted = cronJobAuditInsertMock.mock.calls.at(-1)![0];
    expect(persisted.status).toBe("skipped");
    expect(persisted.details.responseTruncated).toBe(true);
    expect(persisted.details.response).not.toContain("no_production_model");
    expect(persisted.details.responseOutcome.reason).toBe("no_production_model");
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual(receipt);
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ ...persisted, run_time: "2026-03-20T12:05:00.000Z" }], error: null });
    const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
    cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ auditSkipped: 1, jobsSkippedLast: 1,
      auditSuccesses: 0, auditFailures: 0, auditUnknown: 0, jobsMissingLast: 0 });
    const props = cronAuditEmailMock.mock.calls.at(-1)![0];
    expect(props.summary).toMatchObject({ scheduledJobs: 1, jobsSkippedLast: 1, jobsOkLast: 0, jobsUnknownLast: 0 });
    expect(props.audits[0]).toMatchObject({ status: "skipped", rowsUpserted: null,
      lastKnownSuccessDisplay: null, reason: expect.stringContaining("no_production_model") });
    const html = renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react);
    expect(html).toContain(">SKIPPED</strong>");
    expect(html).toContain("no_production_model");
    expect(html).toContain("1 skipped");
    expect(html).toContain("Due pg_cron jobs at the required slot — 0 of 1 failed");
    expect(html).toContain("0 missing · 0 unknown · 1 skipped · 0 succeeded");
    const document = new DOMParser().parseFromString(html, "text/html");
    const skippedLabel = Array.from(document.querySelectorAll("strong")).find((node) => node.textContent === "SKIPPED");
    expect(skippedLabel?.parentElement?.textContent).toContain("no_production_model");
    expect(props.audits.filter((row: any) => row.status === "unknown")).toHaveLength(0);
  });

  it.each([
    ["success", { success: true, skipped: true, reason: "no_production_model" }, "skipped"],
    ["success", { success: true, outcome: "skipped", reason: "no_production_model" }, "skipped"],
    ["failure", { success: true, skipped: true }, "failure"],
    ["success", { success: false, skipped: true }, "failure"],
    ["skipped", { success: true, skipped: true, errors: ["failed"] }, "failure"],
    ["success", { success: true, rowsUpserted: 0 }, "success"],
    ["success", { success: true, skipped: true, reason: "nhl_off_season" }, "success"],
  ])("classifies retained %s receipt %j as %s", async (status, response, expected) => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    readFileMock.mockResolvedValue(`SELECT cron.schedule('forecast','0 12 * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/game-predictions/forecast');$$);`);
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "forecast", run_time: "2026-03-20T12:05:00.000Z", status,
      details: { method: "POST", url: "/api/v1/game-predictions/forecast", statusCode: 200, response } }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect(cronAuditEmailMock.mock.calls.at(-1)![0].audits[0].status).toBe(expected);
    expect(res.body.counts.auditSkipped).toBe(expected === "skipped" ? 1 : 0);
  });

  it("reports a lineCombinations-triggered per-game skip as skipped, never as a failure", async () => {
    // Unscheduled trigger call (migration 20261205120000): the game was already current.
    const url = "/api/v1/db/update-player-underlying-stats?gameId=2026020456&warmLandingCache=true&skipIfComplete=true";
    readFileMock.mockResolvedValue(`SELECT cron.schedule('forecast','0 12 * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/game-predictions/forecast');$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const receipt = { success: true, skipped: true, reason: "underlying_stats_current", gameIds: [2026020456],
      rowsUpserted: 0, ingestGate: { check: "current" } };
    await withCronJobAudit(async (_req, res) => res.status(200).json(receipt), {
      jobName: "/api/v1/db/update-player-underlying-stats" })({ method: "POST", url } as any, createMockRes());
    const persisted = cronJobAuditInsertMock.mock.calls.at(-1)![0];
    expect(persisted.status).toBe("skipped");
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ ...persisted, run_time: "2026-03-20T10:06:20.000Z" }], error: null });
    const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
    cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ auditFailures: 0, auditSkipped: 1 });
    const rows = cronAuditEmailMock.mock.calls.at(-1)![0].audits
      .filter((row: any) => row.jobName === "/api/v1/db/update-player-underlying-stats");
    expect(rows.map((row: any) => row.status)).toEqual(["skipped"]);
    const html = renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react);
    expect(html).not.toContain(">FAIL</strong>");
    expect(html).toContain("underlying_stats_current");
  });

  it.each(["success", "skipped"])("excludes a later %s skip from durable success history", async (status) => {
    const route = "/api/v1/game-predictions/forecast";
    readFileMock.mockResolvedValue(`SELECT cron.schedule('forecast','0 12 * * *',$$select net.http_post(url:='https://fhfhockey.com${route}');$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const details = { method: "POST", url: route, statusCode: 200 };
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      { job_name: "forecast", run_time: "2026-03-20T12:01:00.000Z", status: "success",
        details: { ...details, response: { success: true, rowsUpserted: 4 } } },
      { job_name: "forecast", run_time: "2026-03-20T12:02:00.000Z", status: "failure",
        details: { ...details, statusCode: 500, response: { success: false, error: "write failed" } } },
      { job_name: "forecast", run_time: "2026-03-20T12:03:00.000Z", status,
        details: { ...details, response: { success: true, skipped: true, reason: "no_production_model" } } },
    ], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    const rows = cronAuditEmailMock.mock.calls.at(-1)![0].audits;
    expect(rows.find((row: any) => row.status === "failure").lastKnownSuccessDisplay).toContain("2026-03-20T12:01:00.000Z");
    expect(res.body.counts).toMatchObject({ auditSuccesses: 1, auditFailures: 1, auditSkipped: 1, auditUnknown: 0 });
  });

  it.each(["success", "failure"])("uses structured explicit skip evidence for a truncated legacy %s row", async (status) => {
    readFileMock.mockResolvedValue(`SELECT cron.schedule('forecast','0 12 * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/game-predictions/forecast');$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "forecast", run_time: "2026-03-20T12:05:00.000Z", status,
      details: { method: "POST", url: "/api/v1/game-predictions/forecast", statusCode: 200,
        response: '{"padding":"…', responseTruncated: true,
        responseOutcome: { success: true, skipped: true, outcome: "skipped", reason: "no_production_model" } } }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect(cronAuditEmailMock.mock.calls.at(-1)![0].audits[0]).toMatchObject({
      status: status === "failure" ? "failure" : "skipped", reason: expect.stringContaining("no_production_model") });
    expect(res.body.counts.auditUnknown).toBe(0);
  });

  it.each(["success", "skipped"])("keeps a %s skip non-successful in Yahoo health without inventing consecutive failures", async (status) => {
    const route = "/api/v1/db/update-yahoo-players";
    readFileMock.mockResolvedValue(`SELECT cron.schedule('yahoo','0 12 * * *',$$select net.http_get(url:='https://fhfhockey.com${route}');$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const audit = (time: string, state: string, response: Record<string, unknown>) => ({
      job_name: "update-yahoo-players", run_time: `2026-03-20T${time}:00.000Z`, status: state,
      details: { method: "GET", url: route, statusCode: state === "failure" ? 500 : 200, response },
    });
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      audit("12:01", "failure", { success: false }), audit("12:02", "failure", { success: false }),
      audit("12:03", status, { success: true, skipped: true, reason: "no_work" }),
    ], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ auditSkipped: 1, auditSuccesses: 0, auditFailures: 2 });
    const warnings = res.body.warnings.yahooLifecycle.map((warning: any) => warning.code);
    expect(warnings).toContain("stale_last_success");
    expect(warnings).not.toContain("repeated_ownership_failure");
  });

  it("flags a day with no servable FORGE run in the subject, the email and the JSON", async () => {
    const forgeServing = { status: "critical", date: "2026-03-20", checkedAt: "2026-03-20T12:10:00.000Z", servedRun: null, todayRuns: [],
      pipeline: { scopeKey: "daily_incremental:2026-03-20", state: "stuck", stage: "projection_execution", detail: "stuck" },
      problems: ["No full-slate FORGE run for 2026-03-20 was created today."], notes: [] };
    readForgeServingHealthMock.mockResolvedValueOnce(forgeServing);
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(readForgeServingHealthMock).toHaveBeenCalledWith(expect.objectContaining({ seasonState: "unknown",
      now: new Date("2026-03-20T12:10:00.000Z") }));
    expect(resendSendMock.mock.calls[0][0].subject).toMatch(/^❌ .* · FORGE not served for 2026-03-20$/u);
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].forgeServing).toBe(forgeServing);
    expect(res.body.forgeServing).toEqual(forgeServing);
  });

  it("reads the poller and backlog sections, storing the backlog snapshot only on a real run", async () => {
    const preview = createMockRes();
    await handler({ method: "GET", query: { preview: "json" } } as any, preview);
    expect(readTweetBacklogMock).toHaveBeenLastCalledWith(expect.objectContaining({ writeSnapshot: false }));
    expect(readPollerHealthMock).toHaveBeenLastCalledWith(expect.objectContaining({ windowMs: 24 * 60 * 60 * 1000 }));
    expect(preview.body).toMatchObject({ pollerHealth: POLLER_NOT_INSTALLED, tweetBacklog: BACKLOG_NOT_INSTALLED });

    const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
    cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(readTweetBacklogMock).toHaveBeenLastCalledWith(expect.objectContaining({ writeSnapshot: true }));
    const html = renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react);
    expect(html).toContain("X poller (FxTwitter)");
    expect(html).toContain("@DFOFantasy");
    expect(html).toContain("Poller run history is not installed yet");
    expect(html).toContain("Tweet-review backlog");
    expect(html).toContain("Line combos: <strong>1,400</strong>");
    expect(html).toContain("Day-over-day changes are not installed yet");
  });
  it("reports unknown late insert even when stored coverage is now healthy and the ordinary audit preview is cut",async()=>{
    const coverage={status:"healthy",checkedAt:"2026-03-20T12:10:00Z",cutoffDate:"2026-03-19",expected:2,matched:2,missing:[],warnings:[]};
    readGoalieFreshnessMock.mockResolvedValueOnce(coverage);
    const prefix=JSON.stringify({lateGoaliePairs:[{date:"2026-03-16",table:"nst_gamelog_goalie_5v5_counts",result:"write_unknown",rows:null,at:"2026-03-20T08:31:00Z"}],lateGoalieStatus:"write_unknown",lateGoalieReason:"late_write_unknown"});
    cronJobAuditSelectMock.mockResolvedValue({data:[{job_name:"/api/v1/db/update-nst-goalies",run_time:"2026-03-20T08:31:00Z",status:"success",
      details:{url:"/api/v1/db/update-nst-goalies",method:"GET",statusCode:200,responseTruncated:true,response:prefix.slice(0,-1)+',"success":true,"ordinary":"cut'}}],error:null});
    const res=createMockRes();await handler({method:"GET"} as any,res);
    expect(res.body.goalieFreshness.status).toBe("warning");
    expect(res.body.goalieFreshness.warnings.join("\n")).toContain("2026-03-16 nst_gamelog_goalie_5v5_counts: write outcome unknown");
    expect(cronAuditEmailMock.mock.calls.at(-1)![0].goalieFreshness.warnings).toEqual(res.body.goalieFreshness.warnings);
  });
  it("reports goalie coverage independently when writer audit receipts are missing", async () => {
    const coverage = { status: "critical", checkedAt: "2026-03-20T13:00:00Z", cutoffDate: "2026-03-19", expected: 60, matched: 0,
      missing: [{ season: "20252026", goalieId: 1, date: "2026-03-17", reason: "missing_row" }], oldestGap: "2026-03-17", warnings: ["Writer audit is missing."] };
    readGoalieFreshnessMock.mockResolvedValue(coverage);
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(readGoalieFreshnessMock).toHaveBeenCalledWith(expect.objectContaining({ writerAuditPresent: false }));
    expect(res.body.goalieFreshness).toEqual(coverage);
    expect(cronAuditEmailMock).toHaveBeenCalledWith(expect.objectContaining({ goalieFreshness: coverage }));
  });
  it.each([
    { name: "update-player-underlying-stats-yesterday", auditName: "/api/v1/db/update-player-underlying-stats", route: "/api/v1/db/update-player-underlying-stats", schedule: "35 9 * * *", at: "09:35:14.167768", endOffset: "(CURRENT_DATE - INTERVAL '1 day')", endDate: "2026-11-06", suffix: "&warmLandingCache=true", rowsUpserted: 3762 },
    { name: "game-predictions-score-recent", auditName: "game-predictions-score", route: "/api/v1/game-predictions/score", schedule: "40 11 * * *", at: "11:40:02.727214", endOffset: "CURRENT_DATE", endDate: "2026-11-07", suffix: "", rowsUpserted: null },
  ])("matches the captured dated receipt under its wrapper alias: $name", async (job) => {
    vi.setSystemTime(new Date("2026-11-07T13:00:48.194Z"));
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify([
      { jobname: job.name, active: true, schedule: job.schedule, method: "GET", route: `${job.route}?startDate=` },
    ]) + '\n```\n' + `SELECT cron.schedule('${job.name}', '${job.schedule}', $$
      SELECT net.http_get(url := 'https://fhfhockey.com${job.route}?startDate=' ||
        to_char((CURRENT_DATE - INTERVAL '1 day')::date, 'YYYY-MM-DD') ||
        '&endDate=' || to_char(${job.endOffset}::date, 'YYYY-MM-DD') || '${job.suffix}');$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const url = `${job.route}?startDate=2026-11-06&endDate=${job.endDate}${job.suffix}`;
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: job.auditName, run_time: `2026-11-07T${job.at}Z`, status: "success", rows_affected: job.rowsUpserted,
      details: { method: "GET", url, statusCode: 200, response: { success: true, rowsUpserted: job.rowsUpserted } } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ scheduledJobs: 1, jobsOkLast: 1, jobsUnknownLast: 0, jobsMissingLast: 0 });
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].audits).toEqual([
      expect.objectContaining({ jobName: job.name, route: url, status: "success", observationKind: "scheduled" }),
    ]);
  });


  it("excludes weekly and calendar jobs that are not due without inventing missing runs", async () => {
    readFileMock.mockResolvedValue(`SELECT cron.schedule('weekly','15 8 * * 0',$$SELECT 1;$$);
SELECT cron.schedule('daily','0 8 * * *',$$SELECT 1;$$);`);
    const res = createMockRes();
    await handler({ method: "GET", query: { preview: "json" } } as any, res);
    expect(res.body.counts.scheduledJobs).toBe(1);
    expect(res.body.scheduleInventory.notDueJobs).toEqual([{ name: "weekly", schedule: "15 8 * * 0" }]);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("shows configured Vercel callers without claiming activation or duplicating the pg denominator", async () => {
    const res = createMockRes();
    await handler({ method: "GET", query: { preview: "json" } } as any, res);
    expect(res.body.scheduleInventory.vercelActivationVerified).toBe(false);
    expect(res.body.scheduleInventory.configuredVercelSchedules).toContainEqual(expect.objectContaining({
      route: "/api/v1/db/cron-report", schedule: "0 13 * * *", activation: "unverified",
    }));
    const entries = res.body.scheduleInventory.configuredVercelSchedules;
    expect(new Set(entries.map((entry: any) => `${entry.route}::${entry.schedule}`)).size).toBe(entries.length);
  });

  describe("evidence that each due Vercel job ran", () => {
    const row = (url: string, run_time: string, response: object = { success: true }, status = "success") => ({
      job_name: url.split("?")[0], run_time, status, details: { method: "GET", url, statusCode: 200, response } });
    async function report(data: object[], complete = true) {
      vi.setSystemTime(new Date("2026-12-22T13:00:48.000Z"));
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue(complete ? { data, error: null } : { data: null, error: { message: "timeout" } });
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      const text = new DOMParser().parseFromString(renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react), "text/html").body.textContent!;
      const find = (route: string) => res.body.scheduleInventory.configuredVercelSchedules.find((entry: any) => entry.route.startsWith(route));
      return { text, find, body: res.body, subject: resendSendMock.mock.calls.at(-1)![0].subject };
    }

    it("warns about a silent job, names its due time, and counts no failure", async () => {
      const { text, find, body } = await report([row("/api/v1/db/forge-served-forecast-settle", "2026-12-22T11:00:09.000Z"),
        row("/api/v1/db/update-drafted-prospects?scheduled=true", "2026-12-22T12:17:03.000Z", { success: true, skipped: true, reason: "Prospect writes are disabled." }),
        row("/api/v1/db/replay-player-aliases", "2026-12-22T12:50:02.000Z", { skipped: true, reason: "nothing_waiting" })]);
      expect(find("/api/v1/db/forge-served-forecast-settle").evidence).toMatchObject({ state: "ran", dueRuns: 1, recordedRuns: 1 });
      expect(find("/api/v1/db/update-drafted-prospects").evidence.state).toBe("disabled");
      expect(find("/api/v1/db/replay-player-aliases").evidence.state).toBe("skipped");
      expect(find("/api/v1/db/cron-report").evidence.state).toBe("not_due");
      expect(find("/api/v1/db/forge-served-forecast-snapshot").evidence).toMatchObject({ state: "no_evidence", lastDueAt: "2026-12-22T12:40:00.000Z" });
      expect(text).toContain("NO EVIDENCE");
      expect(text).toContain("/api/v1/db/forge-served-forecast-snapshot · due 12/22/2026, 7:40:00 AM EST");
      expect(text).toContain("This is a warning, not a failure");
      // The one missing job is the fixture's own pg_cron entry; silent Vercel jobs add nothing to any count.
      expect(body.counts).toMatchObject({ scheduledJobs: 1, auditFailures: 0, jobsFailingLast: 0, jobsMissingLast: 1 });
    });

    it("reports a Fantrax access pause once, as a skip not a successful refresh", async () => {
      const fantrax = "/api/internal/fantrax-sync";
      const paused = row(fantrax, "2026-12-22T12:17:03.000Z", {
        processed: 0, changed: 0, failed: 0, success: true, skipped: true, disabled: true,
        reason: "regular_league_access_unavailable",
      }, "skipped");
      const { text, find, body } = await report([paused]);
      expect(find(fantrax)).toMatchObject({ latestReceiptStatus: "skipped", evidence: {
        state: "disabled", reason: "regular_league_access_unavailable", recordedRuns: 1,
      } });
      const line = "Fantrax scheduled refresh paused: regular-league API access unavailable. Saved settings unchanged.";
      expect(text.split(line)).toHaveLength(2);
      expect(text).not.toMatch(/SKIPPED\s*\/api\/internal\/fantrax-sync/);
      expect(text).not.toContain("regular_league_access_unavailable");
      expect(body.counts).toMatchObject({ auditRuns: 1, auditSuccesses: 0, auditFailures: 0, auditSkipped: 1 });
      const oldFailure = row(fantrax, "2026-12-22T11:17:03.000Z", {
        processed: 0, changed: 0, failed: 1, success: false, error: "synthetic earlier refusal",
      }, "failure");
      const history = await report([oldFailure, paused]);
      expect(history.text.split(line)).toHaveLength(2);
      expect(history.text).toContain("synthetic earlier refusal");
      expect(history.body.counts).toMatchObject({ auditRuns: 2, auditSuccesses: 0, auditFailures: 1, auditSkipped: 1 });
      const actualFailure = row(fantrax, "2026-12-22T12:18:03.000Z", {
        processed: 0, changed: 0, failed: 1, success: false, error: "synthetic newer refusal",
      }, "failure");
      const resumed = await report([paused, actualFailure]);
      expect(resumed.text).not.toContain(line);
      expect(resumed.text).toContain("synthetic newer refusal");
      expect(resumed.body.counts).toMatchObject({ auditFailures: 1, auditSkipped: 1 });
      const missing = await report([]);
      expect(missing.text).not.toContain(line);
      expect(missing.find(fantrax).evidence.state).toBe("no_evidence");
    });

    it("does not infer a current access pause from a prior due slot and a later unrelated skip", async () => {
      const fantrax = "/api/internal/fantrax-sync";
      const pause = row(fantrax, "2026-12-22T12:17:03.000Z", {
        success: true, skipped: true, disabled: true, reason: "regular_league_access_unavailable",
      }, "skipped");
      const cooldown = row(fantrax, "2026-12-22T12:30:03.000Z", {
        success: true, skipped: true, reason: "synthetic_cooldown",
      }, "skipped");
      const { text, find, body } = await report([pause, cooldown]);
      expect(find(fantrax)).toMatchObject({ latestReceiptStatus: "skipped", evidence: {
        state: "disabled", reason: "regular_league_access_unavailable",
      } });
      expect(text).not.toContain("Fantrax scheduled refresh paused:");
      expect(text).toContain("synthetic_cooldown");
      expect(body.counts).toMatchObject({ auditSkipped: 2, auditSuccesses: 0 });
    });

    it("keeps a distinct nonaccess Fantrax skip visible even when the latest exact access pause is confirmed", async () => {
      const fantrax = "/api/internal/fantrax-sync";
      const pause = row(fantrax, "2026-12-22T12:17:03.000Z", {
        success: true, skipped: true, disabled: true, reason: "regular_league_access_unavailable",
      }, "skipped");
      const cooldown = row(fantrax, "2026-12-22T11:30:03.000Z", {
        success: true, skipped: true, reason: "synthetic_cooldown",
      }, "skipped");
      const { text, body } = await report([pause, cooldown]);
      expect(text.split("Fantrax scheduled refresh paused:")).toHaveLength(2);
      expect(text).toContain("synthetic_cooldown");
      expect(body.counts).toMatchObject({ auditSkipped: 2, auditSuccesses: 0 });
    });

    it("points at Vercel's own switch when every due job is silent", async () => {
      const { text } = await report([]);
      expect(text).toContain("No receipt for the latest due run of any Vercel job. Check whether cron jobs are switched off for the whole project in Vercel.");
    });

    it("keeps each job's count when only the latest runs are silent", async () => {
      const route = "/api/v1/db/auto-news-feed-items?limit=300&daysBack=14&perSourceLimit=500";
      const { text, find } = await report([row(route, "2026-12-22T11:00:09.000Z")]);
      const { dueRuns } = find("/api/v1/db/auto-news-feed-items").evidence;
      expect(find("/api/v1/db/auto-news-feed-items").evidence).toMatchObject({ state: "no_evidence", recordedRuns: 1 });
      expect(text).toContain("No receipt for the latest due run of any Vercel job.");
      expect(text).toContain(`1 of ${dueRuns} runs recorded in 24 h`);
      expect(text).toContain("/api/v1/db/forge-served-forecast-snapshot · due 12/22/2026, 7:40:00 AM EST");
    });

    it("says it could not check when the receipts could not be read", async () => {
      const { text, find } = await report([], false);
      expect(find("/api/v1/db/forge-served-forecast-snapshot").evidence.state).toBe("not_checked");
      expect(text).not.toContain("NO EVIDENCE");
    });
  });

  it("keeps disabled and suspended configured callers unknown rather than asserting output", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "/api/internal/yahoo-live-draft",
      run_time: "2026-03-20T12:00:00.000Z", status: "success", details: { method: "GET", url: "/api/internal/yahoo-live-draft",
      response: { suspended: true, resumesAt: "2027-01-01T00:00:00Z" } } }], error: null });
    const res = createMockRes(); await handler({ method: "GET", query: { preview: "json" } } as any, res);
    expect(res.body.scheduleInventory.configuredVercelSchedules.find((entry: any) => entry.route === "/api/internal/yahoo-live-draft"))
      .toMatchObject({ activation: "unverified", receiptCount: 1, latestReceiptStatus: "unknown", invocationSource: "manual-or-scheduled-unverified" });
  });

  it.each(["success", "failure"])("keeps a truncated %s receipt truthful and preserves known failure", async (status) => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "run-forge-projection-v2",
      run_time: "2026-03-20T12:00:00.000Z", status, details: { method: "POST", url: "/api/v1/db/run-projection-v2",
      response: '{"success":true,"skipped":true,"data":…', responseTruncated: true } }], error: null });
    const res = createMockRes(); await handler({ method: "GET", query: { preview: "json" } } as any, res);
    expect(res.body.counts.jobsOkLast).toBe(0);
    expect(res.body.counts.jobsFailingLast).toBe(status === "failure" ? 1 : 0);
    expect(res.body.counts.jobsUnknownLast).toBe(status === "success" ? 1 : 0);
    expect(res.body.totals.rowsUpserted).toBeNull();
  });

  it("renders and mock-delivers the 3000-observation timeout as incomplete coverage end to end", async () => {
    const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
    cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
    const rows = Array.from({ length: 3001 }, (_, index) => ({ job_name: `fixture-${index}`,
      run_time: "2026-03-20T01:00:00.000Z", status: index < 2977 ? "success" : "continued", details: null }));
    cronJobAuditSelectMock.mockResolvedValueOnce({ data: rows, error: null })
      .mockResolvedValueOnce({ data: rows, error: null }).mockResolvedValueOnce({ data: rows, error: null })
      .mockResolvedValue({ data: null, error: { message: "canceling statement due to statement timeout" }, count: null });
    const res = createMockRes();await handler({ method: "GET" } as any, res);
    expect(res.body).toMatchObject({ totalsComplete: false, counts: { auditRuns: 3000, auditSuccesses: 2977, auditFailures: 0, jobsMissingLast: 0 }, totals: { auditRuns: null, auditFailures: null, rowsUpserted: null } });
    expect(resendSendMock).toHaveBeenCalledTimes(1);
    const sent = resendSendMock.mock.calls[0][0];expect(sent.subject).toContain("incomplete telemetry");
    const html = renderToStaticMarkup(sent.react);
    expect(html).toContain("Read stopped after 3,000 rows; totals unknown");
    expect(html).toContain("the database cancelled the read (statement timeout)");
    expect(html).toContain("configured Vercel schedules; activation unverified");
    expect(html).toContain("Past 24 hours (observed counts only, totals unknown) — 0 failed audit receipts");
    expect(html).not.toContain("Runs look healthy");
  });

  it.each(['{bad', '[{"success":true}', '[1,2', '[true,false', '"unterminated'])
    ("never accepts malformed JSON-shaped preview %s as health or last-known success", async (response) => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "run-forge-projection-v2",
      run_time: "2026-03-20T12:00:00.000Z", status: "success", details: { method: "POST", url: "/api/v1/db/run-projection-v2", response } }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsOkLast: 0, jobsUnknownLast: 1, auditSuccesses: 0 });
    const row = cronAuditEmailMock.mock.calls.at(-1)![0].audits.find((row: any) => row.jobName === "run-forge-projection-v2");
    expect(row.lastKnownSuccessDisplay).toBeNull(); expect(row.status).toBe("unknown");
  });

  it.each(['{bad', '[{"invalid":true}', 17, []])("keeps corrupt details %j out of health and last-known-success", async (details) => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:00.000Z", status: "success", details }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect(res.body.counts.auditSuccesses).toBe(0); expect(res.body.counts.jobsOkLast).toBe(0);
    expect(cronAuditEmailMock.mock.calls.at(-1)![0].audits.every((row: any) => row.lastKnownSuccessDisplay == null)).toBe(true);
  });

  it("accepts a plain-text legacy execution receipt without inferring durable writes", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:00.000Z", status: "success",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", response: "Completed legacy operation" } }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect(res.body.counts.auditSuccesses).toBe(1); expect(res.body.totals.rowsUpserted).toBeNull();
  });

  it("does not revive an inactive canonical JSON job from old SQL snippets", async () => {
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify([{ jobname: "inactive", active: false, schedule: "0 8 * * *" }]) + '\n```\n' +
      "SELECT cron.schedule('inactive','0 8 * * *',$$SELECT 1;$$);");
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBe("CRON_SCHEDULE_INVENTORY_EMPTY");
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("summarizes queued Edge Function requests and matches a pg_cron jobid despite query drift", async () => {
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify([{ jobid: 391, jobname: "update-lineup-deployment-tallies",
      schedule: "55 9 * * *", active: true, method: "GET", route: "/api/v1/db/update-lineup-deployment-tallies" }]) + '\n```');
    const edgeRun = (minute: string) => ({ jobid: 400, jobname: "x-timeline-poll", scheduled_time: `2026-03-20T11:${minute}:00.000Z`,
      end_time: `2026-03-20T11:${minute}:00.100Z`, status: "succeeded", return_message: "1 row",
      sql_text: "select net.http_post(url := 'https://example.supabase.co/functions/v1/x-timeline-poll');" });
    cronJobReportSelectMock.mockResolvedValue({ data: [
      { jobid: 391, jobname: "update-lineup-deployment-tallies", scheduled_time: "2026-03-20T09:55:00.000Z",
        end_time: "2026-03-20T09:55:00.100Z", status: "succeeded", return_message: "1 row",
        sql_text: "select net.http_get(url := 'https://fhfhockey.com/api/v1/db/update-lineup-deployment-tallies?action=current');" },
      edgeRun("00"), edgeRun("02"),
      { jobid: 999, jobname: "unlisted-route", scheduled_time: "2026-03-20T11:30:00.000Z", end_time: "2026-03-20T11:30:00.100Z",
        status: "succeeded", return_message: "1 row", sql_text: "select net.http_get(url := 'https://fhfhockey.com/api/v1/db/unlisted');" },
    ], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const props = cronAuditEmailMock.mock.calls.at(-1)?.[0];
    expect(props.edgeFunctionDispatches).toEqual([expect.objectContaining({ jobName: "x-timeline-poll", queued: 2, failed: 0,
      latestAt: "2026-03-20T11:02:00.000Z" })]);
    expect(props.audits.some((entry: any) => entry.jobName === "x-timeline-poll")).toBe(false);
    const tallies = props.audits.filter((entry: any) => entry.jobName === "update-lineup-deployment-tallies");
    expect(tallies).toEqual([expect.objectContaining({ observationKind: "scheduled" })]);
    expect(tallies[0].runTimeDisplay).toContain("2026-03-20T09:55:00.000Z");
    const unlisted = props.audits.find((entry: any) => entry.jobName === "unlisted-route");
    expect(unlisted.reason).toContain("pg_cron queued the HTTP request, but no cron_job_audit row");
    expect(unlisted.reason).not.toBe("1 row");
    const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
    const html = renderToStaticMarkup(createElement(CronAuditEmail, props));
    expect(html).toContain("Supabase Edge Functions queued by pg_cron");
    expect(html).toContain("x-timeline-poll · 2 queued");
  });

  it.each(["2026-11-07T13:00:00Z", "2026-11-08T07:00:00Z"])("classifies the 08:05 power-play and 09:55 tally receipts at %s using their scheduled date", async (now) => {
    vi.setSystemTime(new Date(now));
    const route = "/api/v1/db/update-power-play-combinations";
    const command = `SELECT net.http_get(url := 'https://fhfhockey.com${route}?startDate=' ||
      to_char((CURRENT_DATE - INTERVAL '2 days')::date, 'YYYY-MM-DD') ||
      '&endDate=' || to_char(CURRENT_DATE::date, 'YYYY-MM-DD'));`;
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify([
      { jobid: 388, jobname: "update-power-play-combinations", schedule: "05 8 * * *", active: true, method: "GET", route: `${route}?startDate=` },
      { jobid: 391, jobname: "update-lineup-deployment-tallies", schedule: "55 9 * * *", active: true, method: "GET", route: "/api/v1/db/update-lineup-deployment-tallies?action=current" },
      { jobid: 278, jobname: "update-rolling-player-averages", schedule: "15 8 * * 0", active: true, method: "GET", route: "/api/v1/db/update-rolling-player-averages" },
    ]) + '\n```\n' + `SELECT cron.schedule('update-power-play-combinations', '05 8 * * *', $$${command}$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [
      { jobid: 388, jobname: "update-power-play-combinations", scheduled_time: "2026-11-07T08:05:00Z", status: "succeeded", return_message: "1 row", sql_text: command },
      { jobid: 391, jobname: "update-lineup-deployment-tallies", scheduled_time: "2026-11-07T09:55:00Z", status: "succeeded", return_message: "1 row",
        sql_text: "SELECT net.http_get(url := 'https://fhfhockey.com/api/v1/db/update-lineup-deployment-tallies?action=current');" },
    ], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      { job_name: route, run_time: "2026-11-07T08:05:04.204711Z", status: "success", rows_affected: 14,
        details: { method: "GET", url: `${route}?startDate=2026-11-05&endDate=2026-11-07`, statusCode: 200, durationMs: 2372,
          response: { success: true, processed: 14, skipped: 12 } } },
      { job_name: "update-lineup-deployment-tallies", run_time: "2026-11-07T09:55:02.618459Z", status: "success", rows_affected: 2982,
        details: { method: "GET", url: "/api/v1/db/update-lineup-deployment-tallies?action=current", statusCode: 200, durationMs: 1129,
          response: { success: true, rowsUpserted: 2982 } } },
    ], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ scheduledJobs: 2, jobsOkLast: 2, jobsUnknownLast: 0, jobsMissingLast: 0 });
    expect(res.body.scheduleInventory.notDueJobs).toEqual([{ name: "update-rolling-player-averages", schedule: "15 8 * * 0" }]);
    const rows = cronAuditEmailMock.mock.calls.at(-1)?.[0].audits;
    expect(rows).toHaveLength(2);
    expect(rows.find((row: any) => row.jobName === "update-power-play-combinations"))
      .toMatchObject({ status: "success", observationKind: "scheduled", route: `${route}?startDate=2026-11-05&endDate=2026-11-07` });
    expect(rows.find((row: any) => row.jobName === "update-lineup-deployment-tallies"))
      .toMatchObject({ status: "success", observationKind: "scheduled", rowsAffected: 2982 });
  });

  it.each([
    "startDate=2026-03-17&endDate=2026-03-20",
    "startDate=2026-03-18&endDate=2026-03-20&dryRun=true",
  ])("does not use a different date window or probe query as the scheduled receipt: %s", async (query) => {
    const route = "/api/v1/db/update-power-play-combinations";
    readFileMock.mockResolvedValue(`SELECT cron.schedule('update-power-play-combinations', '05 8 * * *', $$
      SELECT net.http_get(url := 'https://fhfhockey.com${route}?startDate=' ||
        to_char((CURRENT_DATE - INTERVAL '2 days')::date, 'YYYY-MM-DD') ||
        '&endDate=' || to_char(CURRENT_DATE::date, 'YYYY-MM-DD'));$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "update-power-play-combinations", run_time: "2026-03-20T08:05:01Z", status: "success",
      details: { method: "GET", url: `${route}?${query}`, statusCode: 200 } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsOkLast: 0, jobsMissingLast: 1, unscheduledRuns: 1 });
  });

  it("retains complete audit observations even when cron history consumes the entire source deadline", async () => {
    const cron = Array.from({ length: 8000 }, (_, id) => ({ runid: id + 1, jobname: "child-sql",
      scheduled_time: "2026-03-20T12:00:00.000Z", status: "success", sql_text: "SELECT 1;" }));
    cronJobReportSelectMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 12_000)); return { data: cron, error: null };
    });
    const res = createMockRes();
    const pending = handler({ method: "GET" } as any, res);
    await vi.advanceTimersByTimeAsync(0);
    // The old serial reader never attempted this source until its budget was gone.
    expect(cronJobAuditSelectMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(180_000);
    await pending;
    expect(res.body.executionBudget.sourceElapsedMs).toBe(180_000);
    expect(res.body.sources.cron).toMatchObject({ complete: false, enumerationComplete: true });
    expect(res.body.sources.audit).toMatchObject({ complete: true, pages: 1, verificationPages: 1 });
    expect(res.body.counts.auditRuns).toBe(1);
    expect(res.body.totalsComplete).toBe(false);
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].audits[0])
      .toMatchObject({ status: "unknown", observedExecutionStatus: "success" });
    expect(resendSendMock.mock.calls[0][0].subject).toContain("incomplete telemetry");
  });


  it("rejects admission before audit, telemetry, or email work", async () => {
    adminAdmissionMock.mockReturnValue(false);
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.statusCode).toBe(401);
    expect(cronJobAuditInsertMock).not.toHaveBeenCalled();
    expect(cronJobReportSelectMock).not.toHaveBeenCalled();
    expect(cronJobAuditSelectMock).not.toHaveBeenCalled();
    expect(cronJobAuditHistorySelectMock).not.toHaveBeenCalled();
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("finds older producer receipts for each scheduled forecast GET without changing current failure health", async () => {
    const routePath = "/api/v1/game-predictions/forecast";
    const producer = "game-predictions-forecast";
    const jobs = [7, 3, 1, 0].map((horizon, index) => ({
      jobid: 383 + index, jobname: `${producer}-h${horizon}`, active: true, method: "GET",
      schedule: `${35 + index} 11 * * *`,
      route: `${routePath}?fromOffsetDays=${horizon}&toOffsetDays=${horizon}&limit=16&maxRuntimeMs=240000`,
    }));
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify(jobs) + '\n```');
    cronJobReportSelectMock.mockResolvedValue({ data: jobs.map((job, index) => ({
      jobid: job.jobid, jobname: job.jobname, scheduled_time: `2026-03-20T11:${35 + index}:00.000Z`,
      status: "failed", return_message: "synthetic scheduler failure",
      sql_text: `SELECT net.http_get(url := 'https://example.invalid${job.route}');`,
    })), error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });

    const receipt = (job_name: string, run_time: string, method: string, url: string) => ({
      job_name, status: "success", run_time, rows_affected: 42,
      details: { method, url, statusCode: 200, response: { success: true, rowsUpserted: 42 } },
    });
    const matchingTimes = jobs.map((_, index) => `2026-03-16T11:${35 + index}:00.000Z`);
    const matches = jobs.map((job, index) => {
      const url = new URL(job.route, "https://example.invalid");
      url.searchParams.sort();
      return receipt(producer, matchingTimes[index], "GET", url.pathname + url.search);
    });
    const decoys = [
      ...jobs.map(job => receipt(producer, "2026-03-18T11:40:00.000Z", "POST", job.route)),
      receipt(producer, "2026-03-18T11:41:00.000Z", "GET", jobs[0].route.replace("limit=16", "limit=17")),
      receipt("unrelated-job", "2026-03-18T11:42:00.000Z", "GET", jobs[0].route),
    ];
    cronJobAuditHistorySelectMock.mockResolvedValue({ data: [...decoys, ...matches], error: null });

    const res = createMockRes();
    await handler({ method: "GET" } as any, res);

    expect(res.statusCode).toBe(200);
    const historyQuery = cronJobAuditHistorySelectMock.mock.calls[0]?.[2];
    expect(historyQuery).toMatchObject({
      since: "2026-02-18T12:10:00.000Z", until: "2026-03-19T12:10:00.000Z",
      statuses: ["success", "succeeded", "ok", "passed"],
    });
    expect(new Set(historyQuery.jobNames)).toEqual(new Set([...jobs.map(job => job.jobname), routePath, producer]));
    expect(res.body.sources.successHistory).toMatchObject({ complete: true, expectedCount: 9 });
    expect(res.body.counts).toMatchObject({
      cronFailures: 4, jobsFailingLast: 4, jobsOkLast: 0, jobsMissingLast: 0,
      auditRuns: 0, auditSuccesses: 0, auditFailures: 0,
    });
    expect(res.body.totals).toMatchObject({ rowsUpserted: null });
    const reports = cronAuditEmailMock.mock.calls.at(-1)?.[0].audits;
    jobs.forEach((job, index) => {
      expect(reports.find((row: any) => row.jobName === job.jobname)).toMatchObject({
        status: "failure", method: "GET", rowsUpserted: null,
        lastKnownSuccessDisplay: expect.stringContaining(matchingTimes[index]),
      });
    });
  });

  describe("last normal skip on a failure card", () => {
    const route = "/api/v1/game-predictions/forecast?fromOffsetDays=0&toOffsetDays=0&limit=16&maxRuntimeMs=240000";
    const receipt = (status: string, run_time: string, response: object, url = route) => ({
      job_name: "game-predictions-forecast", status, run_time, details: { method: "GET", url, statusCode: 200, response } });
    const skip = (run_time: string, url = route) => receipt("skipped", run_time, { success: true, skipped: true, reason: "no_production_model" }, url);
    const failed = receipt("failure", "2026-03-20T11:38:20.000Z", { success: false, error: "1 of 9 games failed. First, game 2: canceling statement due to statement timeout" });
    async function failureCard(history: object[]) {
      const job = { jobid: 386, jobname: "game-predictions-forecast-h0", active: true, method: "GET", schedule: "38 11 * * *", route };
      readFileMock.mockResolvedValue('```json\n' + JSON.stringify([job]) + '\n```');
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: [failed], error: null });
      cronJobAuditHistorySelectMock.mockResolvedValue({ data: history, error: null });
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      const row = cronAuditEmailMock.mock.calls.at(-1)![0].audits.find((entry: any) => entry.jobName === job.jobname);
      return { row, body: res.body, html: renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react) };
    }

    it("shows the newest skip of the same method and route, with its reason and the failure's error", async () => {
      const { row, body, html } = await failureCard([
        skip("2026-03-17T11:38:20.000Z"), skip("2026-03-18T11:38:20.000Z"),
        skip("2026-03-19T11:45:20.000Z", route.replace("limit=16", "limit=17")),
      ]);
      expect(row).toMatchObject({ status: "failure", lastKnownSuccessDisplay: null,
        lastNormalSkip: { display: expect.stringContaining("2026-03-18T11:38:20.000Z"), reason: "no_production_model" } });
      expect(html).toContain("Last normal skip: 3/18/2026, 7:38:20 AM EDT (no_production_model)");
      expect(html).toContain("1 of 9 games failed. First, game 2: canceling statement due to statement timeout");
      expect(html).toContain("Last recorded success: Unknown");
      expect(body.counts).toMatchObject({ jobsFailingLast: 1, jobsSkippedLast: 0 });
    });

    it("stays silent when a success is known or no skip is found", async () => {
      const known = await failureCard([receipt("success", "2026-03-17T11:38:20.000Z", { success: true }), skip("2026-03-18T11:38:20.000Z")]);
      expect(known.row.lastNormalSkip).toBeUndefined();
      expect(known.html).not.toContain("Last normal skip");
      expect((await failureCard([])).html).not.toContain("Last normal skip");
    });

    it("keeps the report complete when the skip lookup fails", async () => {
      cronJobAuditHistorySelectMock.mockReset();
      const { row, body } = await failureCard([]);
      const complete = body.sources.successHistory.complete;
      cronJobAuditHistorySelectMock.mockImplementation(async (...args: any[]) =>
        args.at(-1).statuses.includes("skipped") ? { data: null, error: { message: "timeout" } } : { data: [], error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.sources.successHistory.complete).toBe(complete);
      expect(res.body.counts).toEqual(body.counts);
      expect(row.lastNormalSkip).toBeUndefined();
    });
  });

  it.each([
    { name: "game-predictions-forecast-h7", routePath: "/api/v1/game-predictions/forecast",
      route: "/api/v1/game-predictions/forecast?fromOffsetDays=7&toOffsetDays=7&limit=16&maxRuntimeMs=240000",
      isForecast: true },
    { name: "line-refresh", routePath: "/api/v1/db/update-line-combinations",
      route: "/api/v1/db/update-line-combinations?count=10", isForecast: false },
  ])("retains route-labeled scheduler history for $name", async ({ name, routePath, route, isForecast }) => {
    const at = "2026-03-16T11:37:00.000Z";
    const job = { jobid: 383, jobname: name, active: true, schedule: "35 11 * * *", method: "GET", route };
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify([job]) + '\n```');
    cronJobReportSelectMock.mockResolvedValue({ data: [{
      jobid: job.jobid, jobname: name, scheduled_time: "2026-03-20T11:35:00.000Z",
      status: "failed", return_message: "synthetic scheduler failure",
      sql_text: `SELECT net.http_get(url := 'https://example.invalid${route}');`,
    }], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditHistorySelectMock.mockResolvedValue({ data: [{
      job_name: routePath, status: "success", run_time: at, details: { method: "GET", url: route },
    }], error: null });

    const res = createMockRes();
    await handler({ method: "GET" } as any, res);

    expect(res.statusCode).toBe(200);
    const historyQuery = cronJobAuditHistorySelectMock.mock.calls[0]?.[2];
    expect(historyQuery?.jobNames).toEqual(expect.arrayContaining([name, routePath]));
    if (!isForecast) expect(historyQuery.jobNames).not.toContain("game-predictions-forecast");
    const row = cronAuditEmailMock.mock.calls.at(-1)?.[0].audits.find((entry: any) => entry.jobName === name);
    expect(row).toMatchObject({ status: "failure", lastKnownSuccessDisplay: expect.stringContaining(at) });
  });

  it("reads paginated success history beyond 24h without borrowing another query or method", async () => {
    readFileMock.mockResolvedValue(`SELECT cron.schedule('h3','0 12 * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/game-predictions/forecast?horizonDays=3&mode=daily');$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "h3", run_time: "2026-03-20T12:01:00.000Z", status: "failure",
      details: { method: "POST", url: "/api/v1/game-predictions/forecast?horizonDays=3&mode=daily", error: "failed" },
    }], error: null });
    const otherSuccesses = Array.from({ length: 1000 }, (_, index) => ({
      job_name: "h3", run_time: `2026-03-18T12:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`, status: "success",
      details: { method: index % 2 ? "POST" : "GET", url: index % 2
        ? "/api/v1/game-predictions/forecast?horizonDays=1&mode=daily"
        : "/api/v1/game-predictions/forecast?horizonDays=3&mode=daily" },
    }));
    cronJobAuditHistorySelectMock.mockResolvedValue({ data: [...otherSuccesses, {
      job_name: "/api/v1/game-predictions/forecast", run_time: "2026-03-17T12:00:00.000Z", status: "success",
      details: { method: "POST", url: "/api/v1/game-predictions/forecast?mode=daily&horizonDays=3" },
    }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const row = cronAuditEmailMock.mock.calls.at(-1)?.[0].audits.find((entry: any) => entry.jobName === "h3");
    expect(row.lastKnownSuccessDisplay).toContain("2026-03-17T12:00:00.000Z");
    expect(res.body.sources.successHistory).toMatchObject({ complete: true, pages: 2, verificationPages: 2, expectedCount: 1001 });
    expect(cronJobAuditHistorySelectMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
      since: "2026-02-18T12:10:00.000Z", until: "2026-03-19T12:10:00.000Z", from: 1000, to: 1999,
      jobNames: ["h3", "/api/v1/game-predictions/forecast"],
    }));
    expect(res.body.counts).toMatchObject({ auditRuns: 1, auditFailures: 1, auditSuccesses: 0 });
  });

  it("retains observed successes with incomplete labels and never claims complete global history", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:00.000Z", status: "failure",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", error: "failed" },
    }], error: null });
    const rows = Array.from({ length: 9000 }, (_, index) => ({
      job_name: "run-forge-projection-v2", run_time: `2026-03-18T12:${String(Math.floor(index / 60) % 60).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.${String(Math.floor(index / 3600)).padStart(3, "0")}Z`, status: "success",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2" },
    }));
    cronJobAuditHistorySelectMock.mockResolvedValue({ data: rows, error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.sources.successHistory).toMatchObject({ complete: false, pages: 8, expectedCount: 9000 });
    expect(res.body.successHistory.complete).toBe(false);
    const props = cronAuditEmailMock.mock.calls.at(-1)?.[0];
    expect(props.audits[0].lastKnownSuccessDisplay).toContain("latest unverified; success-history lookup incomplete");
    expect(props.totalsComplete).toBe(true);
    expect(res.body.counts.auditRuns).toBe(1);
  });

  it("keeps missing historical evidence unknown when the lookup is unavailable", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:00.000Z", status: "failure",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", error: "failed" },
    }], error: null });
    cronJobAuditHistorySelectMock.mockResolvedValue({ data: null, error: { message: "statement timeout" } });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.successHistory).toMatchObject({ complete: false, error: "statement timeout" });
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].audits[0].lastKnownSuccessDisplay).toBeNull();
    expect(res.body.totalsComplete).toBe(true);
  });

  it("keeps historical static bottleneck context out of a fresh successful execution explanation", async () => {
    readFileMock.mockResolvedValue("SELECT cron.schedule('update-season-stats-current-season','0 12 * * *',$$select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-season-stats');$$);");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "update-season-stats-current-season", run_time: "2026-03-20T12:00:02.000Z", status: "success",
      details: { method: "GET", url: "/api/v1/db/update-season-stats", durationMs: 2000,
        response: { success: true, failedRows: 0 } },
    }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const row = cronAuditEmailMock.mock.calls.at(-1)?.[0].audits[0];
    expect(row).toMatchObject({ status: "success", durationMs: 2000, failedRows: 0 });
    expect(row.reason ?? "").not.toContain("hangs past");
    expect(row.benchmarkAnnotations[0].note).toContain("180s validation probe");
    expect(res.body.benchmark.scope).toContain("Historical static");
    expect(res.body.benchmark.bottleneckJobs[0].notes[0]).toContain("180s validation probe");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    readGoalieFreshnessMock.mockResolvedValue({ status: "not_due", warnings: [], missing: [], cutoffDate: "2026-03-19", expected: null, matched: null });
    readPollerHealthMock.mockResolvedValue(POLLER_NOT_INSTALLED);
    readTweetBacklogMock.mockResolvedValue(BACKLOG_NOT_INSTALLED);
    adminAdmissionMock.mockReturnValue(true);
    cronJobAuditHistorySelectMock.mockResolvedValue({ data: [], error: null });
    vi.stubGlobal("AbortSignal", { timeout: vi.fn(() => new AbortController().signal) });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-20T12:10:00.000Z"));

    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    process.env.RESEND_API_KEY = "resend-key";
    process.env.CRON_REPORT_EMAIL_RECIPIENT = "ops@example.com";

    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "run-forge-projection-v2",
          scheduled_time: "2026-03-20T12:00:00.000Z",
          end_time: "2026-03-20T12:05:01.000Z",
          status: "success",
          return_message: "UPDATE 42",
          sql_text:
            "select net.http_post(url:='https://fhfhockey.com/api/v1/db/run-projection-v2');",
        },
      ],
      error: null,
    });

    cronJobAuditSelectMock.mockResolvedValue({
      data: [
        {
          job_name: "run-forge-projection-v2",
          run_time: "2026-03-20T12:05:01.000Z",
          rows_affected: 42,
          status: "success",
          details: {
            method: "POST",
            url: "https://fhfhockey.com/api/v1/db/run-projection-v2",
            statusCode: 200,
            response: JSON.stringify({
              success: true,
              failedRows: 3,
              timing: {
                startedAt: "2026-03-20T12:00:00.000Z",
                endedAt: "2026-03-20T12:05:01.000Z",
                durationMs: 301_000,
                timer: "05:01",
              },
            }),
          },
        },
      ],
      error: null,
    });

    readFileMock.mockResolvedValue(`
SELECT cron.schedule(
  'run-forge-projection-v2',
  '0 12 * * *',
  $$select net.http_post(url:='https://fhfhockey.com/api/v1/db/run-projection-v2');$$
);
`);

    cronJobAuditInsertMock.mockResolvedValue({ error: null });
    resendSendMock.mockResolvedValue({
      data: { id: "email_123" },
      error: null,
    });
  });

  it("never substitutes HTTP SQL submission elapsed or affected counts for execution metrics", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const row = cronAuditEmailMock.mock.calls.at(-1)?.[0].audits[0];
    expect(row).toMatchObject({ status: "unknown", durationMs: null, rowsUpserted: null });
    expect(row.timingProvenance).toBe("HTTP submission only; route completion unverified");
    expect(res.body.totals).toMatchObject({ rowsUpserted: null, errorRows: null });
  });

  it("retains verified partial PBP writes without counting game errors as error rows", async () => {
    readFileMock.mockResolvedValue("SELECT cron.schedule('update-pbp','0 12 * * *',$$select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-PbP?gameId=recent');$$);");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "update-PbP", run_time: "2026-03-20T12:00:04.000Z", status: "failure", rows_affected: 741,
      details: { method: "GET", url: "/api/v1/db/update-PbP?gameId=recent", durationMs: 3162, failedRows: 1,
        response: { success: false, rowsUpserted: 741, rowsVerified: 741, failedRows: 1, errors: [{ gameId: 2026020019, stage: "precheck_shifts", message: "Shift clock/duration mismatch" }] } } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].audits[0]).toMatchObject({ status: "failure", durationMs: 3162, rowsUpserted: 741, failedRows: null, failedOperations: 1, reason: "Shift clock/duration mismatch" });
    expect(res.body.counts).toMatchObject({ totalRowsUpserted: 741, totalFailedRows: 0 });
    expect(res.body.totals.errorRows).toBeNull();
  });

  it("flags measured execution before the repository limit and retires the generic slow threshold", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:04.000Z", status: "success",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", durationMs: 218000, rowsUpserted: 999, failedRows: 2, response: { success: true, count: 999, errors: ["operation error"] } } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.warnings).toMatchObject({ slowMsThreshold: null, nearLimitFraction: 0.9, slowJobs: [{ thresholdMs: 216000, repositoryLimitMs: 240000 }] });
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].audits[0]).toMatchObject({ rowsUpserted: null, failedRows: null });
  });

  it("returns enriched warning and benchmark payloads for slow jobs with audit timing", async () => {
    const req: any = { method: "GET" };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(resendSendMock).toHaveBeenCalledTimes(1);
    expect(resendSendMock.mock.calls[0]?.[0]).toMatchObject({
      from: "audit-report@fhfhockey.com",
      subject: expect.stringContaining("Daily Cron Report"),
    });
    expect(cronJobAuditInsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        job_name: "daily-cron-report",
        rows_affected: null,
        details: expect.objectContaining({
          rowsUpserted: null,
          failedRows: null,
        }),
      })
    );
    expect(res.body).toMatchObject({
      success: true,
      jobRunDetailsEmailResult: expect.objectContaining({
        suppressed: true,
      }),
      counts: expect.objectContaining({
        warnSlow: 1,
        jobsOkLast: 1,
        totalFailedRows: 3,
        warnPartialFailure: 1,
      }),
      warnings: {
        slowMsThreshold: null,
        slowJobDenotation: "OPTIMIZE",
        slowJobs: [
          expect.objectContaining({
            displayName: "run-forge-projection-v2",
            timer: "05:01",
            denotation: "OPTIMIZE",
          }),
        ],
        partialFailureJobs: [
          {
            displayName: "run-forge-projection-v2",
            failedRows: 3,
          },
        ],
        missingObservationJobs: [],
      },
      benchmark: {
        annotatedJobCount: 1,
        bottleneckJobs: [
          expect.objectContaining({
            displayName: "run-forge-projection-v2",
          }),
        ],
        missingObservationJobs: [],
      },
    });
  });

  it("does not let a same-name method-mismatched probe replace the scheduled result", async () => {
    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "update-player-trend-metrics",
          scheduled_time: "2026-03-20T12:00:00.000Z",
          end_time: "2026-03-20T12:00:01.000Z",
          status: "succeeded",
          return_message: "200 OK",
          sql_text:
            "select net.http_post(url:='https://example.test/api/v1/db/update-player-trend-metrics');",
        },
      ],
      error: null,
    });
    cronJobAuditSelectMock.mockResolvedValue({
      data: [
        {
          job_name: "update-player-trend-metrics",
          run_time: "2026-03-20T12:00:01.000Z",
          rows_affected: 10,
          status: "success",
          details: {
            method: "POST",
            url: "https://example.test/api/v1/db/update-player-trend-metrics",
            statusCode: 200,
            response: JSON.stringify({ success: true, rowsUpserted: 10 }),
          },
        },
        {
          job_name: "update-player-trend-metrics",
          run_time: "2026-03-20T12:01:00.000Z",
          rows_affected: null,
          status: "failure",
          details: {
            method: "GET",
            url: "https://example.test/api/v1/db/update-player-trend-metrics",
            statusCode: 405,
            response: JSON.stringify({ success: false }),
          },
        },
      ],
      error: null,
    });
    readFileMock.mockResolvedValue(`
\`\`\`json
[
  {
    "jobid": 392,
    "jobname": "update-player-trend-metrics",
    "schedule": "0 12 * * *",
    "run_time_utc": "12:00 UTC",
    "active": true,
    "method": "POST",
    "route": "/api/v1/db/update-player-trend-metrics"
  }
]
\`\`\`
`);

    const res = createMockRes();
    await handler({ method: "GET", query: {} } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      counts: expect.objectContaining({
        jobsOkLast: 1,
        jobsFailingLast: 0,
        // The mismatched probe remains visible as an unmatched audit run;
        // it must not change the scheduled job's status.
        auditFailures: 1,
      }),
    });
    expect(cronAuditEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        audits: expect.arrayContaining([
          expect.objectContaining({
            jobName: "update-player-trend-metrics",
            status: "success",
            statusCode: 200,
          }),
        ]),
      })
    );
  });

  it("does not count bounded external-feed skips as partial failures", async () => {
    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "update-line-combinations-job",
          scheduled_time: "2026-03-20T12:00:00.000Z",
          end_time: "2026-03-20T12:00:01.000Z",
          status: "success",
          return_message: "200 OK",
          sql_text:
            "select net.http_get(url:='https://example.test/api/v1/db/update-line-combinations?count=10');",
        },
      ],
      error: null,
    });
    cronJobAuditSelectMock.mockResolvedValue({
      data: [
        {
          job_name: "update-line-combinations-job",
          run_time: "2026-03-20T12:00:01.000Z",
          rows_affected: 10,
          status: "success",
          details: {
            method: "GET",
            url: "https://example.test/api/v1/db/update-line-combinations?count=10",
            statusCode: 200,
            response: JSON.stringify({
              success: true,
              repairMode: "recent_gap",
              status: "skipped_external_feed_unavailable",
              processed: 0,
              skipped: 10,
              skippedGameIds: [2025030417],
            }),
          },
        },
      ],
      error: null,
    });
    readFileMock.mockResolvedValue(`
\`\`\`json
[
  {
    "jobid": 328,
    "jobname": "update-line-combinations-job",
    "schedule": "0 12 * * *",
    "run_time_utc": "12:00 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-line-combinations?count=10"
  }
]
\`\`\`
`);

    const res = createMockRes();
    await handler({ method: "GET", query: {} } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      counts: expect.objectContaining({
        auditFailures: 0,
        totalFailedRows: 0,
        totalRowsUpserted: 0,
        warnPartialFailure: 0,
        jobsFailingLast: 0,
      }),
      warnings: expect.objectContaining({
        partialFailureJobs: [],
      }),
    });
  });

  it("summarizes queued Edge Function requests and matches a pg_cron jobid despite query drift", async () => {
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify([{ jobid: 391, jobname: "update-lineup-deployment-tallies",
      schedule: "55 9 * * *", active: true, method: "GET", route: "/api/v1/db/update-lineup-deployment-tallies" }]) + '\n```');
    const edgeRun = (minute: string) => ({ jobid: 400, jobname: "x-timeline-poll", scheduled_time: `2026-03-20T11:${minute}:00.000Z`,
      end_time: `2026-03-20T11:${minute}:00.100Z`, status: "succeeded", return_message: "1 row",
      sql_text: "select net.http_post(url := 'https://example.supabase.co/functions/v1/x-timeline-poll');" });
    cronJobReportSelectMock.mockResolvedValue({ data: [
      { jobid: 391, jobname: "update-lineup-deployment-tallies", scheduled_time: "2026-03-20T09:55:00.000Z",
        end_time: "2026-03-20T09:55:00.100Z", status: "succeeded", return_message: "1 row",
        sql_text: "select net.http_get(url := 'https://fhfhockey.com/api/v1/db/update-lineup-deployment-tallies?action=current');" },
      edgeRun("00"), edgeRun("02"),
      { jobid: 999, jobname: "unlisted-route", scheduled_time: "2026-03-20T11:30:00.000Z", end_time: "2026-03-20T11:30:00.100Z",
        status: "succeeded", return_message: "1 row", sql_text: "select net.http_get(url := 'https://fhfhockey.com/api/v1/db/unlisted');" },
    ], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const props = cronAuditEmailMock.mock.calls.at(-1)?.[0];
    expect(props.edgeFunctionDispatches).toEqual([expect.objectContaining({ jobName: "x-timeline-poll", queued: 2, failed: 0,
      latestAt: "2026-03-20T11:02:00.000Z" })]);
    expect(props.audits.some((entry: any) => entry.jobName === "x-timeline-poll")).toBe(false);
    const tallies = props.audits.filter((entry: any) => entry.jobName === "update-lineup-deployment-tallies");
    expect(tallies).toEqual([expect.objectContaining({ observationKind: "scheduled" })]);
    expect(tallies[0].runTimeDisplay).toContain("2026-03-20T09:55:00.000Z");
    const unlisted = props.audits.find((entry: any) => entry.jobName === "unlisted-route");
    expect(unlisted.reason).toContain("pg_cron queued the HTTP request, but no cron_job_audit row");
    expect(unlisted.reason).not.toBe("1 row");
    const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
    const html = renderToStaticMarkup(createElement(CronAuditEmail, props));
    expect(html).toContain("Supabase Edge Functions queued by pg_cron");
    expect(html).toContain("x-timeline-poll · 2 queued");
  });

  it.each(["2026-11-07T13:00:00Z", "2026-11-08T07:00:00Z"])("classifies the 08:05 power-play and 09:55 tally receipts at %s using their scheduled date", async (now) => {
    vi.setSystemTime(new Date(now));
    const route = "/api/v1/db/update-power-play-combinations";
    const command = `SELECT net.http_get(url := 'https://fhfhockey.com${route}?startDate=' ||
      to_char((CURRENT_DATE - INTERVAL '2 days')::date, 'YYYY-MM-DD') ||
      '&endDate=' || to_char(CURRENT_DATE::date, 'YYYY-MM-DD'));`;
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify([
      { jobid: 388, jobname: "update-power-play-combinations", schedule: "05 8 * * *", active: true, method: "GET", route: `${route}?startDate=` },
      { jobid: 391, jobname: "update-lineup-deployment-tallies", schedule: "55 9 * * *", active: true, method: "GET", route: "/api/v1/db/update-lineup-deployment-tallies?action=current" },
      { jobid: 278, jobname: "update-rolling-player-averages", schedule: "15 8 * * 0", active: true, method: "GET", route: "/api/v1/db/update-rolling-player-averages" },
    ]) + '\n```\n' + `SELECT cron.schedule('update-power-play-combinations', '05 8 * * *', $$${command}$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [
      { jobid: 388, jobname: "update-power-play-combinations", scheduled_time: "2026-11-07T08:05:00Z", status: "succeeded", return_message: "1 row", sql_text: command },
      { jobid: 391, jobname: "update-lineup-deployment-tallies", scheduled_time: "2026-11-07T09:55:00Z", status: "succeeded", return_message: "1 row",
        sql_text: "SELECT net.http_get(url := 'https://fhfhockey.com/api/v1/db/update-lineup-deployment-tallies?action=current');" },
    ], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      { job_name: route, run_time: "2026-11-07T08:05:04.204711Z", status: "success", rows_affected: 14,
        details: { method: "GET", url: `${route}?startDate=2026-11-05&endDate=2026-11-07`, statusCode: 200, durationMs: 2372,
          response: { success: true, processed: 14, skipped: 12 } } },
      { job_name: "update-lineup-deployment-tallies", run_time: "2026-11-07T09:55:02.618459Z", status: "success", rows_affected: 2982,
        details: { method: "GET", url: "/api/v1/db/update-lineup-deployment-tallies?action=current", statusCode: 200, durationMs: 1129,
          response: { success: true, rowsUpserted: 2982 } } },
    ], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ scheduledJobs: 2, jobsOkLast: 2, jobsUnknownLast: 0, jobsMissingLast: 0 });
    expect(res.body.scheduleInventory.notDueJobs).toEqual([{ name: "update-rolling-player-averages", schedule: "15 8 * * 0" }]);
    const rows = cronAuditEmailMock.mock.calls.at(-1)?.[0].audits;
    expect(rows).toHaveLength(2);
    expect(rows.find((row: any) => row.jobName === "update-power-play-combinations"))
      .toMatchObject({ status: "success", observationKind: "scheduled", route: `${route}?startDate=2026-11-05&endDate=2026-11-07` });
    expect(rows.find((row: any) => row.jobName === "update-lineup-deployment-tallies"))
      .toMatchObject({ status: "success", observationKind: "scheduled", rowsAffected: 2982 });
  });

  it.each([
    "startDate=2026-03-17&endDate=2026-03-20",
    "startDate=2026-03-18&endDate=2026-03-20&dryRun=true",
  ])("does not use a different date window or probe query as the scheduled receipt: %s", async (query) => {
    const route = "/api/v1/db/update-power-play-combinations";
    readFileMock.mockResolvedValue(`SELECT cron.schedule('update-power-play-combinations', '05 8 * * *', $$
      SELECT net.http_get(url := 'https://fhfhockey.com${route}?startDate=' ||
        to_char((CURRENT_DATE - INTERVAL '2 days')::date, 'YYYY-MM-DD') ||
        '&endDate=' || to_char(CURRENT_DATE::date, 'YYYY-MM-DD'));$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "update-power-play-combinations", run_time: "2026-03-20T08:05:01Z", status: "success",
      details: { method: "GET", url: `${route}?${query}`, statusCode: 200 } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsOkLast: 0, jobsMissingLast: 1, unscheduledRuns: 1 });
  });

  it("includes SKO low-row warnings in the daily operator email", async () => {
    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "update-predictions-sko",
          scheduled_time: "2026-03-20T10:45:00.000Z",
          end_time: "2026-03-20T10:45:02.000Z",
          status: "success",
          return_message: "1 row",
          sql_text:
            "select net.http_get(url:='https://fhfhockey.com/api/v1/ml/update-predictions-sko');",
        },
      ],
      error: null,
    });
    cronJobAuditSelectMock.mockResolvedValue({
      data: [
        {
          job_name: "update-predictions-sko",
          run_time: "2026-03-20T10:45:02.000Z",
          rows_affected: 0,
          status: "success",
          details: {
            method: "GET",
            url: "/api/v1/ml/update-predictions-sko",
            statusCode: 200,
            response: JSON.stringify({
              success: true,
              warnings: [
                {
                  code: "low_rows_written",
                  message:
                    "Only 0 rows were written for 2 selected players.",
                },
              ],
            }),
          },
        },
      ],
      error: null,
    });
    readFileMock.mockResolvedValue(`
\`\`\`json
[
  {
    "jobid": 327,
    "jobname": "update-predictions-sko",
    "schedule": "45 10 * * *",
    "run_time_utc": "10:45 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/ml/update-predictions-sko"
  }
]
\`\`\`
`);
    const req: any = { method: "GET", query: {} };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(cronAuditEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        audits: [
          expect.objectContaining({
            jobName: "update-predictions-sko",
            reason: "Returned 1 warning(s).",
          }),
        ],
      })
    );
  });

  it.each([
    { receiptRoute: "/api/v1/db/update-yahoo-players", partial: true, expectedStatus: "unknown", extras: 0 },
    { receiptRoute: "/api/v1/db/update-yahoo-players", partial: false, expectedStatus: "success", extras: 0 },
    { receiptRoute: "/api/v1/db/update-yahoo-players?gameId=465", partial: false, expectedStatus: "unknown", extras: 1 },
  ])("uses the current Yahoo inventory over historical SQL and preserves receipt coverage: $receiptRoute / $partial", async ({ receiptRoute, partial, expectedStatus, extras }) => {
    vi.setSystemTime(new Date("2026-10-04T15:55:52.509Z"));
    readFileMock.mockResolvedValue(`\`\`\`json
${JSON.stringify([{ jobid: 106, jobname: "update-yahoo-players", schedule: "40 8 * * *", active: true, method: "GET", route: "/api/v1/db/update-yahoo-players" }])}
\`\`\`
-- SELECT cron.schedule('update-yahoo-players','17 8 * * *',$$select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-yahoo-players?gameId=465');$$);`);
    cronJobReportSelectMock.mockResolvedValue({ data: [{
      jobid: 106, runid: 177006, jobname: "update-yahoo-players", scheduled_time: "2026-10-04T08:40:00.146347Z",
      end_time: "2026-10-04T08:40:00.155255Z", status: "succeeded", return_message: "1 row",
      sql_text: "select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-yahoo-players');",
    }], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "/api/v1/db/update-yahoo-players", run_time: "2026-10-04T08:40:50.190850Z", status: "success",
      details: { method: "GET", url: receiptRoute, statusCode: 200, response: JSON.stringify({
        success: true, status: partial ? "partial" : "success", gameId: 477, season: 2026,
        sourceRows: 1597, succeeded: 1597, rowsUpserted: 1597, failedRows: 0,
        ownershipOmitted: partial ? 1041 : 0, ownershipHistoryUpserted: partial ? 556 : 1597,
        completeSnapshot: !partial, sheetExport: { attempted: !partial, succeeded: !partial, reason: partial ? "incomplete_player_receipt" : null },
      }) },
    }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const row = cronAuditEmailMock.mock.calls.at(-1)?.[0].audits.find((job: any) => job.jobName === "update-yahoo-players");
    expect(row).toMatchObject({ status: expectedStatus, route: "/api/v1/db/update-yahoo-players" });
    expect(res.body.counts).toMatchObject({ jobsMissingLast: 0, unscheduledRuns: extras });
    if (partial) {
      expect(row.reason).toContain("1041 ownership rows omitted");
      expect(row.reason).toContain("556 ownership history rows written");
      expect(row.reason).toContain("Sheet export was not attempted (incomplete_player_receipt)");
      expect(row.reason).toContain("1597/1597 player rows succeeded");
      expect(row).toMatchObject({ rowsUpserted: null, failedRows: 0 });
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      const html = renderToStaticMarkup(createElement(CronAuditEmail, cronAuditEmailMock.mock.calls.at(-1)![0]));
      expect(html).toContain("1041 ownership rows omitted");
      expect(html).toContain("556 ownership history rows written");
      expect(html).toContain("Sheet export was not attempted (incomplete_player_receipt)");
      expect(html).not.toContain("scheduled health remains unknown while telemetry is incomplete");
    } else if (extras > 0) {
      expect(row.timingProvenance).toContain("HTTP submission only");
    }
  });

  it.each([
    { fault: "none", patch: {}, status: "unknown", http: 207 },
    { fault: "write failure", patch: { failedRows: 1 }, status: "failure", http: 207 },
    { fault: "provider omitted a profile", patch: { providerOmitted: 1 }, status: "failure", http: 207 },
    { fault: "provider deferred", patch: { deferredRows: 25 }, status: "failure", http: 207 },
    { fault: "provider unavailable", patch: { errorCategory: "provider_unavailable" }, status: "failure", http: 207 },
    { fault: "server error", patch: {}, status: "failure", http: 502 },
    { fault: "truncated audit", patch: {}, status: "failure", http: 207 },
    { fault: "contradictory totals", patch: { ownershipHistoryUpserted: 586 }, status: "failure", http: 207 },
  ])("describes an ownership-only Yahoo receipt without masking $fault", async ({ fault, patch, status, http }) => {
    const route = "/api/v1/db/update-yahoo-players";
    vi.setSystemTime(new Date("2026-10-04T15:55:52.509Z"));
    readFileMock.mockResolvedValue("```json\n" + JSON.stringify([
      { jobid: 106, jobname: "update-yahoo-players", schedule: "40 8 * * *", active: true, method: "GET", route },
    ]) + "\n```");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const response = {
      success: false, status: "partial", completeSnapshot: false, gameId: 477,
      sourceRows: 1619, succeeded: 1619, rowsUpserted: 1619,
      failedRows: 0, providerOmitted: 0, deferredRows: 0, errorCategory: null,
      omitted: 1032, ownershipOmitted: 1032, ownershipHistoryUpserted: 587,
      ownershipDiagnostics: { observed: 587, unavailable: 1032,
        shapeCounts: { absent: 1032, invalid: 0, unrecognized: 0 } },
      sheetExport: { attempted: false, succeeded: false, reason: "incomplete_player_receipt" },
      ...patch,
    };
    cronJobAuditSelectMock.mockResolvedValue({
      data: ["08:40:48", "08:41:48"].map(time => ({
        job_name: route, run_time: `2026-10-04T${time}Z`, rows_affected: 1619, status: "failure",
        details: { method: "GET", url: route, statusCode: http,
          responseTruncated: fault === "truncated audit", response },
      })), error: null,
    });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const report = cronAuditEmailMock.mock.calls.at(-1)![0];
    const row = report.audits.find((job: any) => job.jobName === "update-yahoo-players");
    expect(row.status).toBe(status);
    const warnings = res.body.warnings.yahooLifecycle.map((warning: any) => warning.code);
    expect(warnings.includes("repeated_ownership_failure")).toBe(status === "failure");
    if (status === "unknown") {
      expect(row.reason).toContain("Player profiles refreshed (1,619/1,619).");
      expect(row.reason).toContain("Yahoo ownership: 587/1,619 (36.3%).");
      expect(row.reason).toContain("Sheet not exported");
      expect(res.body.counts).toMatchObject({ auditSuccesses: 0, auditFailures: 0, auditUnknown: 2 });
    }
  });

  it.each([
    { cause: "CANONICAL_SYNC_FORGE_HOLD_LIMIT", status: "unknown", says: "Rosters saved; player sync skipped" },
    { cause: "CANONICAL_SYNC_FORGE_HOLD_LIMIT", http: 500, status: "failure" },
    { cause: "CANONICAL_SYNC_FORGE_HOLD_LIMIT", truncated: true, status: "failure" },
    { cause: "CANONICAL_SYNC_FORGE_HOLD_LIMIT", route: "/api/v1/db/update-teams", status: "failure" },
    { cause: "partial membership failure CANONICAL_SYNC_FORGE_HOLD_LIMIT", status: "failure" },
    { cause: "CANONICAL_SYNC_TEAMS_INCOMPLETE", status: "failure", says: "does not prove the rosters were saved" },
    { cause: "CANONICAL_SYNC_MEMBERSHIP_MISMATCH", status: "failure", says: "does not prove the rosters were saved" },
    { cause: "canceling statement due to lock timeout", status: "failure", says: "does not say which step stopped" },
    { cause: "canceling statement due to statement timeout", status: "failure", says: "statement timeout" },
    { cause: "Roster fetch failed for BOS/20262027: 503", status: "failure", says: "Roster fetch failed" },
  ])("calls update-players $status after: $cause", async ({ cause, status, says, http = 400, truncated = false, route = "/api/v1/db/update-players" }) => {
    const jobname = route.endsWith("update-teams") ? "update-teams-job" : "update-players-job";
    vi.setSystemTime(new Date("2026-12-24T13:00:48Z"));
    readFileMock.mockResolvedValue("```json\n" + JSON.stringify([
      { jobid: 6, jobname, schedule: "0 2 * * *", active: true, method: "GET", route: `${route}?dryRun=false` },
    ]) + "\n```");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ error: null, data: [{ job_name: route, run_time: "2026-12-24T02:00:08Z", rows_affected: null, status: "failure",
      details: { method: "GET", url: `${route}?dryRun=false`, statusCode: http, responseTruncated: truncated, response: { message: `Failed to update ${cause}`, success: false } } }] });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const row = cronAuditEmailMock.mock.calls.at(-1)![0].audits.find((job: any) => job.jobName === jobname);
    expect(row.status).toBe(status);
    if (says) expect(row.reason).toContain(says);
    if (status === "failure") expect(row.reason ?? "").not.toContain("Rosters saved");
    expect(res.body.counts).toMatchObject(status === "failure" ? { auditFailures: 1, auditUnknown: 0 } : { auditFailures: 0, auditUnknown: 1 });
  });

  it("excludes paused sKO predictions while still reporting a missing active sKO stats receipt", async () => {
    vi.setSystemTime(new Date("2026-11-27T13:00:48Z"));
    const markdown = readFileSync("../tasks/TASKS/cron-operations/cron-schedule.md", "utf8");
    const entries = JSON.parse(markdown.match(/```json\s*([\s\S]*?)```/)![1]);
    const skoJobs = entries.filter(({ jobid }: { jobid: number }) => jobid === 321 || jobid === 327);
    expect(skoJobs).toHaveLength(2);
    readFileMock.mockResolvedValue("```json\n" + JSON.stringify(skoJobs) + "\n```");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });

    const res = createMockRes();
    await handler({ method: "GET" } as any, res);

    expect(res.body).toMatchObject({
      counts: { scheduledJobs: 1, jobsMissingLast: 1 },
      warnings: { missingObservationJobs: [expect.objectContaining({ displayName: "update-sko-stats-full-season" })] },
    });
  });

  it("prefers the active JSON schedule inventory over legacy SQL snippets", async () => {
    vi.setSystemTime(new Date("2026-03-20T14:00:00.000Z"));

    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "daily-cron-report",
          scheduled_time: "2026-03-20T13:00:00.000Z",
          end_time: "2026-03-20T13:00:01.000Z",
          status: "success",
          return_message: "1 row",
          sql_text:
            "select net.http_get(url:='https://fhfhockey.com/api/v1/db/cron-report');",
        },
      ],
      error: null,
    });

    cronJobAuditSelectMock.mockResolvedValue({
      data: [],
      error: null,
    });

    readFileMock.mockResolvedValue(`
\`\`\`json
[
  {
    "jobid": 234,
    "jobname": "daily-cron-report",
    "schedule": "00 13 * * *",
    "run_time_utc": "13:00 UTC",
    "active": true
  },
  {
    "jobid": 277,
    "jobname": "refresh-team-power-ratings-daily",
    "schedule": "15 10 * * *",
    "run_time_utc": "10:15 UTC",
    "active": false
  }
]
\`\`\`

-- SELECT cron.schedule(
--   'daily-cron-report',
--   '00 13 * * *',
--   $$select net.http_get(url:='https://fhfhockey.com/api/v1/db/cron-report');$$
-- );

-- SELECT cron.schedule(
--   'refresh-team-power-ratings-daily',
--   '15 10 * * *',
--   $$select public.refresh_team_power_ratings('2025-10-01', '2026-03-20');$$
-- );
`);

    const req: any = { method: "GET" };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      counts: expect.objectContaining({
        scheduledJobs: 1,
        jobsMissingLast: 0,
        scheduledJobsWithActivity: 1,
        warnMissingAudit: 1,
      }),
    });
    expect(res.body.warnings.missingObservationJobs[0].warnings).toContain(
      "Cron submission was recorded, but no route audit payload was recorded; route execution is unverified."
    );
  });

  it("suppresses only the current report's self-audit gap while the wrapper is still writing it", async () => {
    vi.setSystemTime(new Date("2026-03-20T12:00:30.000Z"));

    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "daily-cron-report",
          scheduled_time: "2026-03-20T12:00:00.000Z",
          end_time: "2026-03-20T12:00:01.000Z",
          status: "success",
          return_message: "1 row",
          sql_text:
            "select net.http_get(url:='https://fhfhockey.com/api/v1/db/cron-report');",
        },
      ],
      error: null,
    });

    cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });

    readFileMock.mockResolvedValue(`
\`\`\`json
[
  {
    "jobid": 234,
    "jobname": "daily-cron-report",
    "schedule": "0 12 * * *",
    "run_time_utc": "12:00 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/cron-report"
  }
]
\`\`\`
`);

    const req: any = { method: "GET", query: { preview: "json" } };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      counts: expect.objectContaining({
  scheduledJobs: 1,
  scheduledJobsWithActivity: 1,
  warnMissingAudit: 0,
      }),
      warnings: expect.objectContaining({
  missingObservationJobs: [],
      }),
    });
  });

  it("distinguishes the four scheduler submissions from unverified route execution", async () => {
    vi.setSystemTime(new Date("2026-03-20T14:00:00.000Z"));

    const jobs = [
      {
        jobid: 43,
        jobname: "update-standings-details",
        schedule: "15 8 * * *",
        route: "/api/v1/db/update-standings-details?date=all",
      },
      {
        jobid: 99,
        jobname: "update-nst-goalies",
        schedule: "30 8 * * *",
        route: "/api/v1/db/update-nst-goalies",
      },
      {
        jobid: 275,
        jobname: "update-nst-team-daily",
        schedule: "55 9 * * *",
        route: "/api/v1/db/update-nst-team-daily",
      },
      {
        jobid: 328,
        jobname: "update-nst-team-daily-incremental",
        schedule: "50 10 * * *",
        route: "/api/v1/db/update-nst-team-daily",
      },
    ];

    cronJobReportSelectMock.mockResolvedValue({
      data: jobs.map((job) => {
        const [minute, hour] = job.schedule.split(" ");
        const scheduledTime = `2026-03-20T${hour.padStart(2, "0")}:${minute.padStart(2, "0")}:00.000Z`;
        return {
          jobname: job.jobname,
          scheduled_time: scheduledTime,
          end_time: scheduledTime,
          status: "success",
          return_message: "OK",
          sql_text: `select net.http_get(url:='https://fhfhockey.com${job.route}');`,
        };
      }),
      error: null,
    });
    cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });
    readFileMock.mockResolvedValue(`
\`\`\`json
${JSON.stringify(
  jobs.map((job) => ({
    ...job,
    active: true,
    method: "GET",
  }))
)}
\`\`\`
`);

    const req: any = { method: "GET", query: { preview: "json" } };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      counts: expect.objectContaining({
  scheduledJobs: 4,
  scheduledJobsWithActivity: 4,
  warnMissingAudit: 4,
      }),
    });
    expect(res.body.warnings.missingObservationJobs).toHaveLength(4);
    for (const warning of res.body.warnings.missingObservationJobs) {
      expect(warning.warnings).toContain(
        "Cron submission was recorded, but no route audit payload was recorded; route execution is unverified."
      );
    }
  });

  it("supports preview=json without sending Resend emails", async () => {
    const req: any = { method: "GET", query: { preview: "json" } };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      dryRun: true,
      preview: "json",
      auditEmailResult: expect.objectContaining({
        dryRun: true,
      }),
      jobRunDetailsEmailResult: expect.objectContaining({
        suppressed: true,
        dryRun: true,
      }),
    });
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("stores the provider's message id where the Supabase watchdog looks for it", async () => {
    // fhfh_internal.cron_report_watchdog_v1 reads this receipt with its own patterns; both must keep matching.
    const sql = readFileSync("../supabase/migrations/20261223100000_cron_report_watchdog.sql", "utf8");
    const id = new RegExp(sql.match(/substring\(a\.details->>'response' from '([^']+)'\)/)![1]!);
    const preview = new RegExp(sql.match(/!~ '([^']+)'/)![1]!);
    const stored = async (query: object) => {
      cronJobAuditInsertMock.mockClear();
      await handler({ method: "GET", url: "/api/v1/db/cron-report", query } as any, createMockRes());
      const row = cronJobAuditInsertMock.mock.calls.at(-1)![0];
      expect(row.job_name).toBe("daily-cron-report");
      return row.details.response as string;
    };
    resendSendMock.mockResolvedValue({ data: { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" }, error: null });
    const sent = await stored({});
    expect(sent.match(id)?.[1]).toBe("49a3999c-0ce1-4ea6-ab68-afcd6dc2e794");
    expect(sent.indexOf("emailId")).toBeLessThan(300);
    expect(preview.test(sent)).toBe(false);
    resendSendMock.mockResolvedValue({ data: null, error: { message: "refused" } });
    expect(id.test(await stored({}))).toBe(false);
    expect(preview.test(await stored({ preview: "json" }))).toBe(true);
  });

  it("fails closed when the packaged cron schedule inventory is unavailable", async () => {
    readFileMock.mockRejectedValue(new Error("ENOENT"));

    const req: any = { method: "GET", query: { preview: "json" } };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      success: false,
      code: "CRON_SCHEDULE_INVENTORY_UNAVAILABLE",
      message:
        "Cron schedule inventory is unavailable; report generation failed closed.",
    });
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("fails closed when the packaged cron schedule inventory has no active jobs", async () => {
    readFileMock.mockResolvedValue("# No active jobs");

    const req: any = { method: "GET", query: { preview: "json" } };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      success: false,
      code: "CRON_SCHEDULE_INVENTORY_EMPTY",
      message:
        "Cron schedule inventory contains zero active jobs; report generation failed closed.",
    });
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("matches audit rows when a route wrapper converts the cron GET to POST", async () => {
    vi.setSystemTime(new Date("2026-03-20T12:00:00.000Z"));

    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "update-shift-charts",
          scheduled_time: "2026-03-20T07:45:00.000Z",
          end_time: "2026-03-20T07:50:01.000Z",
          status: "success",
          return_message: "1 row",
          sql_text:
            "select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-shifts?action=all');",
        },
      ],
      error: null,
    });

    cronJobAuditSelectMock.mockResolvedValue({
      data: [
        {
          job_name: "update-shift-charts",
          run_time: "2026-03-20T07:50:01.000Z",
          rows_affected: 10,
          status: "success",
          details: {
            method: "POST",
            url: "/api/v1/db/update-shifts?action=all",
            statusCode: 200,
            durationMs: 301000,
            response: JSON.stringify({ success: true, rowsUpserted: 10 }),
          },
        },
      ],
      error: null,
    });

    readFileMock.mockResolvedValue(`
\`\`\`json
[
  {
    "jobid": 16,
    "jobname": "update-shift-charts",
    "schedule": "45 7 * * *",
    "run_time_utc": "07:45 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-shifts?action=all"
  }
]
\`\`\`
`);

    const req: any = { method: "GET", query: { preview: "json" } };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      counts: expect.objectContaining({
        jobsOkLast: 1,
        warnMissingAudit: 0,
      }),
      warnings: expect.objectContaining({
        missingObservationJobs: [],
      }),
    });
  });

  it("does not report pre-checkpoint cron runs as live audit gaps", async () => {
    vi.setSystemTime(new Date("2026-03-20T12:00:00.000Z"));

    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "update-nst-current-season",
          scheduled_time: "2026-03-20T08:45:00.000Z",
          end_time: "2026-03-20T08:46:00.000Z",
          status: "success",
          return_message: "1 row",
          sql_text:
            "select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-nst-current-season');",
        },
      ],
      error: null,
    });

    cronJobAuditSelectMock.mockResolvedValue({
      data: [
        {
          job_name: "daily-cron-report",
          run_time: "2026-03-20T10:00:00.000Z",
          rows_affected: 0,
          status: "success",
          details: {
            method: "GET",
            url: "/api/v1/db/cron-report?preview=json",
            statusCode: 200,
            durationMs: 100,
            response: JSON.stringify({ success: true, dryRun: true }),
          },
        },
      ],
      error: null,
    });

    readFileMock.mockResolvedValue(`
\`\`\`json
[
  {
    "jobid": 220,
    "jobname": "update-nst-current-season",
    "schedule": "45 8 * * *",
    "run_time_utc": "08:45 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-nst-current-season"
  }
]
\`\`\`
`);

    const req: any = { method: "GET", query: { preview: "json" } };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      counts: expect.objectContaining({
        jobsOkLast: 0,
        jobsUnknownLast: 1,
        warnMissingAudit: 0,
      }),
      warnings: expect.objectContaining({
        missingObservationJobs: [],
      }),
    });
  });

  it("classifies a scheduled 410 legacy route as disabled rather than failed", async () => {
    cronJobReportSelectMock.mockResolvedValue({
      data: [
        {
          jobname: "update-rolling-games-recent",
          scheduled_time: "2026-03-20T12:00:00.000Z",
          end_time: "2026-03-20T12:00:01.000Z",
          status: "failed",
          return_message:
            "HTTP 410 Legacy rolling-games loader has been disabled.",
          sql_text:
            "select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-rolling-games?date=recent');",
        },
      ],
      error: null,
    });

    cronJobAuditSelectMock.mockResolvedValue({
      data: [
        {
          job_name: "update-rolling-games-recent",
          run_time: "2026-03-20T12:00:01.000Z",
          rows_affected: 0,
          status: "failure",
          details: {
            method: "GET",
            url: "https://fhfhockey.com/api/v1/db/update-rolling-games?date=recent",
            statusCode: 410,
            durationMs: 1000,
            response: JSON.stringify({
              success: false,
              error: "Legacy rolling-games loader has been disabled.",
            }),
          },
        },
      ],
      error: null,
    });

    readFileMock.mockResolvedValue(`
\`\`\`json
[
  {
    "jobid": 319,
    "jobname": "update-rolling-games-recent",
    "schedule": "0 12 * * *",
    "run_time_utc": "12:00 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-rolling-games?date=recent"
  }
]
\`\`\`
`);

    const req: any = { method: "GET", query: {} };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      counts: expect.objectContaining({
        auditFailures: 0,
        auditDisabled: 1,
        jobsFailingLast: 0,
        jobsDisabledLast: 1,
      }),
    });
    expect(cronAuditEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        audits: [expect.objectContaining({ status: "disabled" })],
        summary: expect.objectContaining({ auditDisabled: 1 }),
      })
    );
  });
  it("reads the full 6184-observation window rather than the first 1000", async () => {
    const audits = Array.from({ length: 6184 }, (_, index) => ({
      job_name: `child-${index}`,
      run_time: "2026-03-20T01:06:10.162024Z",
      status: index < 32 || (index >= 1000 && index < 1051) ? "failure" : "success",
      rows_affected: 0, details: null,
    }));
    cronJobAuditSelectMock.mockResolvedValue({ data: audits, error: null });
    const res = createMockRes();
    await handler({ method: "GET", query: { preview: "json" } } as any, res);
    expect(res.body.counts).toMatchObject({ auditRuns: 6184, auditFailures: 83 });
    expect(res.body.sources.audit).toMatchObject({ complete: true, pages: 7, expectedCount: 6184 });
    expect(cronJobAuditSelectMock).toHaveBeenCalledWith(expect.any(String), { count: "exact" });
  });

  it("assigns all four horizons by full query identity independent of inventory and arrival order", async () => {
    const jobs = [7, 3, 1, 0].map((horizon, index) => ({
      jobid: 383 + index, jobname: `game-predictions-forecast-h${horizon}`,
      schedule: `${35 + index} 11 * * *`, active: true, method: "GET",
      route: `/api/v1/game-predictions/forecast?fromOffsetDays=${horizon}&toOffsetDays=${horizon}`,
    }));
    const audits = jobs.map((job, index) => ({
      job_name: "game-predictions-forecast", run_time: `2026-03-20T11:${39 + index}:00.000Z`,
      status: index === 1 ? "failure" : "success",
      details: { method: "GET", url: job.route.split("?")[0] + `?toOffsetDays=${[7, 3, 1, 0][index]}&fromOffsetDays=${[7, 3, 1, 0][index]}`, statusCode: index === 1 ? 500 : 200 },
    }));
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: audits.reverse(), error: null });
    readFileMock.mockResolvedValue(`\`\`\`json
${JSON.stringify(jobs.reverse())}
\`\`\``);
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsOkLast: 3, jobsFailingLast: 1, jobsMissingLast: 0, unscheduledRuns: 0 });
    const briefings = cronAuditEmailMock.mock.calls.at(-1)?.[0] as any;
    expect(briefings.audits.find((job: any) => job.jobName === "game-predictions-forecast-h3").status).toBe("failure");
  });

  it("keeps recurring line updates from consuming the daily all operation", async () => {
    const jobs = [
      { jobid: 1, jobname: "update-line-combinations-job", schedule: "*/25 * * * *", route: "/api/v1/db/update-line-combinations?count=10" },
      { jobid: 2, jobname: "update-line-combinations-all", schedule: "0 8 * * *", route: "/api/v1/db/update-line-combinations" },
    ].map((job) => ({ ...job, active: true, method: "GET" }));
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [...jobs.map((job, index) => ({
      job_name: "/api/v1/db/update-line-combinations", run_time: `2026-03-20T08:0${index}:00.000Z`,
      status: "success", details: { method: "GET", url: job.route, statusCode: 200 },
    })), { job_name: "/api/v1/db/update-line-combinations", run_time: "2026-03-20T12:00:01.000Z",
      status: "success", details: { method: "GET", url: jobs[0].route, statusCode: 200 } }], error: null });
    readFileMock.mockResolvedValue(`\`\`\`json
${JSON.stringify(jobs)}
\`\`\``);
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsOkLast: 2, jobsMissingLast: 0, unscheduledRuns: 0 });
  });

  it("assigns path-only legacy observations to the closest slot and respects exact scheduler ownership", async () => {
    const jobs = [
      { jobname: "early", schedule: "0 11 * * *" },
      { jobname: "late", schedule: "10 11 * * *" },
    ].map((job) => ({ ...job, active: true, method: "GET", route: "/api/shared" }));
    cronJobReportSelectMock.mockResolvedValue({ data: [
      { runid: 17, jobname: "late", scheduled_time: "2026-03-20T11:01:00.000Z", status: "failed", sql_text: "select net.http_get(url:='https://fhfhockey.com/api/shared');" },
    ], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      { job_name: "/api/shared", run_time: "2026-03-20T11:09:00.000Z", status: "failure", details: { method: "GET", url: "/api/shared", statusCode: 500 } },
      { job_name: "early", run_time: "2026-03-20T11:01:00.000Z", status: "success", details: { method: "GET", url: "/api/shared", statusCode: 200 } },
    ], error: null });
    readFileMock.mockResolvedValue(`\`\`\`json
${JSON.stringify(jobs)}
\`\`\``);
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsOkLast: 1, jobsFailingLast: 1, jobsMissingLast: 0 });
    const briefings = cronAuditEmailMock.mock.calls.at(-1)?.[0] as any;
    expect(briefings.audits.find((job: any) => job.jobName === "late")).toMatchObject({ status: "failure" });
  });

  describe("forecast SQL submissions", () => {
    const ids = [394, 396, 397];
    const inventory = JSON.parse(readFileSync("../tasks/TASKS/cron-operations/cron-schedule.md", "utf8")
      .match(/\x60\x60\x60json\s*([\s\S]*?)\x60\x60\x60/)![1]);
    const jobs = ids.map((id) => inventory.find((entry: any) => entry.jobid === id));
    function run(id: number, offset: number, failed = false, runid = id + 1000) {
      const i = ids.indexOf(id);
      const start = Date.parse("2026-12-19T" + ["10:00", "12:20", "12:55"][i] + ":00Z") + offset;
      return { jobid: id, runid, jobname: jobs[i].jobname, sql_text: jobs[i].command,
        status: failed ? "failed" : "succeeded", return_message: failed ? "ERROR: dispatch failed" : "1 row",
        scheduled_time: new Date(start).toISOString(), end_time: new Date(start + 50).toISOString() };
    }
    async function report(runs: ReturnType<typeof run>[], audits: unknown[] = []) {
      vi.setSystemTime(new Date("2026-12-19T13:01:00Z"));
      readFileMock.mockResolvedValue("\x60\x60\x60json\n" + JSON.stringify(jobs) + "\n\x60\x60\x60");
      cronJobReportSelectMock.mockResolvedValue({ data: runs, error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: audits, error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.statusCode).toBe(200);
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      const rows = ids.map((_, i) => props.audits.find((r: any) =>
        r.jobName === jobs[i].jobname && r.observationKind === "scheduled"));
      return { rows, counts: res.body.counts, dispatches: res.body.scheduleInventory.forecastDispatches,
        props, subject: resendSendMock.mock.calls.at(-1)![0].subject };
    }

    it.each([150, 59_999, 60_000, 120_000])("reports queued POSTs and no execution credit at +%i ms", async (delay) => {
      const result = await report(ids.map((id) => run(id, delay)));
      expect(result.counts).toMatchObject({ jobsOkLast: 0, jobsUnknownLast: 3, jobsMissingLast: 0 });
      expect(result.subject).toContain("3 unknown");
      expect(result.dispatches).toEqual(jobs.map((job) => ({
        jobName: job.jobname, dispatchStatus: "queued", executionStatus: "unknown", dryRun: job.jobid === 397,
      })));
      for (const row of result.rows) {
        expect(row).toMatchObject({ method: "POST", status: "unknown", dispatchStatus: "queued",
          rowsAffected: null, rowsUpserted: null, durationMs: null, lastKnownSuccessDisplay: null });
        expect(row.reason).toMatch(/queued.*unknown/i);
        expect(row.reason).not.toMatch(/killed|1 row/i);
      }
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      const html = renderToStaticMarkup(createElement(CronAuditEmail, result.props));
      expect(html).toContain("3 unknown");
      expect(html).toContain("dryRun=true");
    });

    it.each([150, 59_999, 60_000, 120_000])("fails the scheduled dispatch and leaves application execution unknown at +%i ms", async (delay) => {
      const { counts, rows, subject, dispatches, props } = await report(ids.map((id) => run(id, delay, true)));
      expect(counts).toMatchObject({ jobsOkLast: 0, jobsFailingLast: 3, jobsUnknownLast: 0, jobsMissingLast: 0, cronFailures: 3 });
      expect(dispatches).toEqual(jobs.map((job) => ({
        jobName: job.jobname, dispatchStatus: "failed", executionStatus: "unknown", dryRun: job.jobid === 397,
      })));
      expect(subject).toContain("3 of 3 due pg_cron jobs failed");
      for (const row of rows) expect(row).toMatchObject({
        status: "failure", dispatchStatus: "failed", reason: expect.stringContaining("dispatch failed"),
      });
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      const html = renderToStaticMarkup(createElement(CronAuditEmail, props));
      expect(html).toContain("3 of 3 failed");
      expect(html).toContain("ERROR: dispatch failed");
    });

    it("keeps the original inclusive bound for daily and hourly scheduler evidence", async () => {
      const inside = await report([run(394, 1_800_000), run(396, 1_800_000, true)]);
      expect(inside.rows.map(r => r.dispatchStatus)).toEqual(["queued", "failed", "unknown"]);
      const outside = await report([run(394, 1_800_001), run(396, 1_800_001, true)]);
      expect(outside.counts).toMatchObject({ jobsMissingLast: 3, jobsFailingLast: 0, cronFailures: 1 });
      expect(outside.dispatches).toEqual(jobs.map((job) => ({
        jobName: job.jobname, dispatchStatus: "unknown", executionStatus: "unknown", dryRun: job.jobid === 397,
      })));
    });

    it("keeps adjacent drain attempts separate and does not credit a tie or early start", async () => {
      const adjacent = await report([run(397, -240_000, true, 10), run(397, 60_000), run(397, 300_000, true, 11)]);
      expect(adjacent.rows[2]).toMatchObject({ status: "unknown", dispatchStatus: "queued" });
      expect(adjacent.counts).toMatchObject({ jobsFailingLast: 0, cronFailures: 2 });
      for (const offset of [-60_000, 150_000, 150_001]) {
        expect((await report([run(397, offset)])).rows[2].dispatchStatus).toBe("unknown");
      }
    });

    it("withholds queue credit for competing runs, preserving a known failure in either order", async () => {
      const a = run(397, 0), b = run(397, 60_000, false, 91), f = run(397, 60_000, true, 92);
      for (const records of [[a, b], [a, a]]) {
        expect((await report(records)).rows[2]).toMatchObject({ status: "unknown", dispatchStatus: "unknown" });
      }
      for (const records of [[a, f], [f, a]]) {
        expect((await report(records)).rows[2]).toMatchObject({ status: "failure", dispatchStatus: "failed" });
      }
    });

    it("never binds a synthetic positive audit, even with exact-looking scheduler IDs", async () => {
      const daily = run(394, 60_000);
      const synthetic = { job_name: daily.jobname, run_time: "2026-12-19T10:01:02Z", status: "success",
        details: { method: "POST", url: "/api/v1/player-forecasts/jobs/daily", statusCode: 200, jobid: 394, runid: daily.runid,
          response: JSON.stringify({ success: true, scopes: 2, scheduleRevisions: 1, queued: 2 }) } };
      const result = await report([daily], [synthetic]);
      expect(result.counts).toMatchObject({ jobsOkLast: 0, auditSuccesses: 0 });
      expect(result.rows[0]).toMatchObject({ status: "unknown", dispatchStatus: "queued", lastKnownSuccessDisplay: null });
      expect((await report([run(394, 60_000, true)], [synthetic])).rows[0].status).toBe("failure");
    });

    it("shows a failed forecast route audit as its own failure entry, so its receipt is never counted but hidden", async () => {
      const daily = run(394, 60_000);
      const failed = { job_name: daily.jobname, run_time: "2026-12-19T10:01:02Z", status: "failure",
        details: { method: "POST", url: "/api/v1/player-forecasts/jobs/daily", statusCode: 500, jobid: 394, runid: daily.runid, error: "seed failed" } };
      const result = await report([daily], [failed]);
      expect(result.rows[0]).toMatchObject({ status: "unknown", dispatchStatus: "queued" });
      expect(result.props.audits.filter((row: any) => row.status === "failure")).toMatchObject([
        { jobName: "player-forecasts-daily-seed", observationKind: "extra", reason: "seed failed" }]);
      expect(result.props.summary.failedReceiptsByJob).toEqual([
        { jobName: "player-forecasts-daily-seed", failed: 1, firstAt: "2026-12-19T10:01:02Z", lastAt: "2026-12-19T10:01:02Z" }]);
      expect(result.props.summary.ungroupedFailures).toEqual([]);
      expect(result.counts).toMatchObject({ auditFailures: 1, omittedFailureObservations: 0 });
    });

    it("requires a known run, exact command including mode, and a one-row acknowledgement", async () => {
      const rows = [run(394, 0, false, -1), { ...run(396, 0), return_message: "0 rows" },
        { ...run(397, 0), sql_text: jobs[2].command.replace("?dryRun=true", "") }];
      const result = await report(rows);
      expect(result.counts).toMatchObject({ jobsOkLast: 0, jobsUnknownLast: 3 });
      expect(result.rows.map(r => r.dispatchStatus)).toEqual(["unknown", "unknown", "unknown"]);
    });
  });

  describe("BLSH native capture scheduler receipts", () => {
    const route = "/api/v1/db/blsh-native-capture";
    const jobs = [
      { jobid: 404, jobname: "blsh-native-capture", schedule: "5 12 * * *" },
      { jobid: 405, jobname: "blsh-native-capture-backup", schedule: "20 12 * * *" },
    ].map((job) => ({ ...job, method: "POST", route, active: true }));
    // Scheduler and shared audit timestamps from the November 27 reconciliation.
    const runs = [
      { runid: 283792, scheduled_time: "2026-11-27T12:05:00.262531Z", end_time: "2026-11-27T12:05:00.349886Z" },
      { runid: 283825, scheduled_time: "2026-11-27T12:20:00.192398Z", end_time: "2026-11-27T12:20:00.224958Z" },
    ].map((run, index) => ({
      ...run, jobid: jobs[index].jobid, jobname: jobs[index].jobname,
      status: "succeeded", sql_text: `select fhfh_internal.invoke_blsh_endpoint('${route}')`,
    }));
    const sharedAudits = ["12:05:02.005883", "12:20:02.405771"].map((time) => ({
      job_name: "blsh-native-capture", run_time: `2026-11-27T${time}Z`, status: "success",
      details: {
        method: "POST", url: route, statusCode: 200,
        response: JSON.stringify({ success: true, skipped: "disabled", sourceDate: "2026-11-26" }),
      },
    }));

    beforeEach(() => {
      vi.setSystemTime(new Date("2026-11-27T13:00:48.000Z"));
      readFileMock.mockResolvedValue(`\`\`\`json\n${JSON.stringify(jobs)}\n\`\`\``);
      cronJobReportSelectMock.mockResolvedValue({ data: runs, error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: sharedAudits, error: null });
    });

    it("reports both November 27 dispatches without assigning an application or backup result", async () => {
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.counts).toMatchObject({
        scheduledJobs: 2, scheduledJobsWithActivity: 2,
        jobsUnknownLast: 2, jobsMissingLast: 0, jobsOkLast: 0, jobsSkippedLast: 0,
        unscheduledRuns: 2,
      });
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      expect(props.audits).toHaveLength(2);
      for (const job of jobs) {
        expect(props.audits.find((row: any) => row.jobName === job.jobname)).toMatchObject({
          observationKind: "scheduled", method: "POST", status: "unknown", observedExecutionStatus: "unknown",
          statusCode: null, rowsUpserted: null, rowsAffected: null, lastKnownSuccessDisplay: null,
          reason: "Scheduler succeeded; application outcome unverified.",
        });
      }
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      const html = renderToStaticMarkup(createElement(CronAuditEmail, props));
      expect(html).toContain("0 missing · 2 unknown");
      expect(html).toContain("Scheduler succeeded; application outcome unverified.");
    });

    it("groups failed shared BLSH audits that no slot claims under their own failure entry", async () => {
      cronJobAuditSelectMock.mockResolvedValue({ data: sharedAudits.map((audit) => ({ ...audit, status: "failure",
        details: { ...audit.details, statusCode: 500, response: JSON.stringify({ success: false, error: "capture failed" }) } })), error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      expect(res.body.counts).toMatchObject({ auditFailures: 2, jobsUnknownLast: 2, jobsFailingLast: 0, omittedFailureObservations: 1 });
      expect(props.audits.filter((row: any) => row.status === "failure").map((row: any) => row.jobName)).toEqual(["blsh-native-capture"]);
      expect(props.summary.failedReceiptsByJob).toEqual([{ jobName: "blsh-native-capture", failed: 2,
        firstAt: "2026-11-27T12:05:02.005883Z", lastAt: "2026-11-27T12:20:02.405771Z" }]);
      expect(props.summary.ungroupedFailures).toEqual([]);
    });

    it.each([
      ["absent", []],
      ["from a different job ID", [{ ...runs[1], jobid: 404 }]],
      ["from the wrong UTC slot", [{ ...runs[1], scheduled_time: runs[0].scheduled_time }]],
      ["for a different wrapper target", [{ ...runs[1], sql_text: `select fhfh_internal.invoke_blsh_endpoint('${route}?other=1')` }]],
    ])("reports a missing backup scheduler slot when its receipt is %s", async (_label, otherRuns) => {
      cronJobReportSelectMock.mockResolvedValue({ data: [runs[0], ...otherRuns], error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);

      expect(res.body.counts).toMatchObject({ scheduledJobsWithActivity: 1, jobsMissingLast: 1, jobsUnknownLast: 1, jobsOkLast: 0 });
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      expect(props.audits.find((row: any) => row.jobName === "blsh-native-capture-backup")).toMatchObject({
        observedExecutionStatus: "missing", statusCode: null, lastKnownSuccessDisplay: null,
        reason: "No scheduler record matched this slot.",
      });
    });
  });

  it("preserves partial failure evidence and marks query timeouts as incomplete", async () => {
    const audits = Array.from({ length: 1001 }, (_, index) => ({ job_name: `child-${index}`, run_time: "2026-03-20T01:00:00.000Z", status: index === 0 ? "failure" : "success", details: null }));
    cronJobAuditSelectMock.mockResolvedValueOnce({ data: audits, error: null })
      .mockResolvedValue({ data: null, error: { message: "statement timeout" }, count: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body).toMatchObject({ totalsComplete: false, counts: { auditRuns: 1000, auditFailures: 1, jobsOkLast: 0 } });
    expect(res.body.sources.audit.error).toContain("statement timeout");
    expect(resendSendMock.mock.calls[0][0].subject).toContain("incomplete telemetry");
    expect((cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).fetchErrors[0]).toContain("Read stopped after 1,000 rows");
  });

  it("keeps no-output serving-gate receipts unknown without inventing failures", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:05:00.000Z", status: "success", rows_affected: 0,
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", statusCode: 200,
        response: { success: true, result: { requestedGames: 6, processedGames: 0, skippedGames: 6, results: [{ skippedReason: "non-production model" }] } } },
    }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsUnknownLast: 1, jobsOkLast: 0, auditFailures: 0 });
    const briefing = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits[0];
    expect(briefing.reason).toContain("produced no output");
  });

  describe("planned continuations", () => {
    const rollingSchedule = (time: string) =>
      `SELECT cron.schedule('update-rolling-player-averages','${time}',$$select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-rolling-player-averages');$$);`;
    const audit = (runTime: string, status: string, response: Record<string, unknown>) => ({
      job_name: "update-rolling-player-averages", run_time: runTime, status,
      details: { method: "GET", url: "/api/v1/db/update-rolling-player-averages", statusCode: status === "continued" ? 207 : 200, response },
    });
    const continued = { success: false, skipped: true, operationStatus: "partial", resume: { required: true, request: { resumeFrom: 8477000 } } };

    beforeEach(() => {
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    });

    it("shows a same-day continuation as in progress, not a failure", async () => {
      readFileMock.mockResolvedValue(rollingSchedule("0 11 * * *"));
      cronJobAuditSelectMock.mockResolvedValue({ data: [
        audit("2026-03-20T11:00:05.000Z", "continued", continued),
        audit("2026-03-20T11:04:10.000Z", "continued", continued),
      ], error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts).toMatchObject({ jobsContinuedLast: 1, jobsFailingLast: 0, jobsUnknownLast: 0,
        auditFailures: 0, auditUnknown: 0, auditContinued: 2, unscheduledRuns: 0 });
      const briefing = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits[0];
      expect(briefing.status).toBe("continued");
      expect(briefing.reason).toContain("In progress / continued");
      expect(briefing.reason).toContain("2 continued call(s) today");
      expect(briefing.missingObservationWarnings.join(" ")).not.toContain("Continuation incomplete");
    });

    it("reports the completing call after continuations as the job's success", async () => {
      readFileMock.mockResolvedValue(rollingSchedule("0 11 * * *"));
      cronJobAuditSelectMock.mockResolvedValue({ data: [
        audit("2026-03-20T11:00:05.000Z", "continued", continued),
        audit("2026-03-20T11:04:10.000Z", "continued", continued),
        audit("2026-03-20T11:08:30.000Z", "success", { success: true, rowsUpserted: 900 }),
      ], error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts).toMatchObject({ jobsOkLast: 1, jobsContinuedLast: 0, auditFailures: 0, unscheduledRuns: 0 });
      const briefing = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits[0];
      expect(briefing.status).toBe("success");
      expect(briefing.reason).toContain("Completed after 2 continued call(s).");
    });

    it("flags a day that ended with only continuations and no completing run", async () => {
      readFileMock.mockResolvedValue(rollingSchedule("0 13 * * *"));
      cronJobAuditSelectMock.mockResolvedValue({ data: [
        audit("2026-03-19T13:00:05.000Z", "continued", continued),
        audit("2026-03-19T13:04:10.000Z", "continued", continued),
      ], error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts).toMatchObject({ jobsContinuedLast: 0, jobsUnknownLast: 1, jobsFailingLast: 0, auditFailures: 0 });
      const briefing = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits[0];
      expect(briefing.status).toBe("unknown");
      expect(briefing.missingObservationWarnings).toContain(
        "Continuation incomplete: 2026-03-19 UTC ended after 2 continued call(s) without a completing run.");
    });
  });

  describe("rolling catch-up ticks", () => {
    // The planned schedule: three pg_cron entries for the day's 12 ticks. The report runs at 13:00Z the next day.
    const url = "/api/v1/db/rolling-catchup?mode=write";
    const entries = [["rolling-catchup-1", "15,30,45 14 * * *"], ["rolling-catchup-2", "*/15 15,16 * * *"], ["rolling-catchup-3", "0 17 * * *"]];
    const starts = ["14:15", "14:30", "14:45", "15:00", "15:15", "15:30", "15:45", "16:00", "16:15", "16:30", "16:45", "17:00"];
    type Tick = Partial<{ outcome: "success" | "continued" | "skipped" | "failure" } & Record<string, unknown>>;

    // Feed synthetic telemetry through the route's own preview keys and audit insert.
    async function write(start: string, { outcome = "continued", ...telemetry }: Tick) {
      const { default: route } = await import("pages/api/v1/db/rolling-catchup");
      const { runCatchupTick } = await import("lib/rollingCatchup/tick");
      const at = Date.parse(`2026-12-28T${start}:01.000Z`);
      const done = outcome === "success";
      vi.mocked(runCatchupTick).mockResolvedValueOnce({ outcome, error: null, telemetry: { runId: "r", mode: "write", gitSha: "g", closureSha256: "c", inputHighWater: "1",
        changesConsumed: 0, unitsEnqueued: 0, unitsClaimed: 0, playersProcessed: 0, playersRemaining: done ? 0 : 3, playersAbandoned: 0, rowsWritten: 40, rowsNoop: 0, rowsDeleted: 0, unitErrors: 0,
        rowsWouldWrite: telemetry.mode === "shadow" ? 40 : 0, rowsWouldDelete: 0, changedReads: 0, reorderedReads: 0,
        parkedReads: 0, non200Reads: 0, parkedNon200Reads: 0, lateSaveAcks: 0, releaseOwnershipLost: 0,
        staleCommits: 0, driftRejections: 0, sweepCompared: 0, sweepMismatched: 0, otherWriterPlayers: 0, killedTicks: 0, deferredK1: 0, needsApproval: 0, absorbedWithoutApproval: 0,
        unitsFailedState: 0, resumePosition: "none", coverage: "complete", coverageReasons: "none", caughtUp: done, runnableExhausted: done, stopReason: done ? "caught_up" : "budget", ...telemetry } });
      vi.setSystemTime(at);
      cronJobAuditInsertMock.mockResolvedValueOnce({ error: null });
      const mode = telemetry.mode ?? "write";
      const response = Object.assign(createMockRes(), { setHeader: vi.fn() });
      const before = cronJobAuditInsertMock.mock.calls.length;
      await route({ method: "POST", url: url.replace("write", String(mode)), query: { mode }, headers: {} } as any, response);
      expect(cronJobAuditInsertMock.mock.calls).toHaveLength(before + 1);
      const stored = structuredClone(cronJobAuditInsertMock.mock.calls.at(-1)![0]);
      expect(stored.details.responseTruncated).toBe(false);
      expect(JSON.parse(stored.details.response)).toMatchObject({
        non200Reads: response.body.non200Reads, parkedNon200Reads: response.body.parkedNon200Reads,
      });
      return { ...stored, run_time: new Date(at + 5000).toISOString() };
    }
    const wholeDay = async (tick: (start: string, index: number) => Tick) => {
      const rows = [];
      for (const [index, start] of starts.entries()) rows.push(await write(start, tick(start, index)));
      return rows;
    };
    async function report(audits: unknown[], scheduled = true, scheduledUrl = url) {
      vi.setSystemTime(new Date("2026-12-29T13:00:40.000Z"));
      readFileMock.mockResolvedValue("```json\n" + JSON.stringify(scheduled
        ? entries.map(([jobname, schedule], index) => ({ jobid: 501 + index, jobname, schedule, active: true, method: "POST", route: scheduledUrl }))
        : [{ jobid: 9, jobname: "other", schedule: "0 12 * * *", active: true, method: "SQL", route: null }]) + "\n```");
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: audits, error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.statusCode).toBe(200);
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      return { rows: props.audits.filter((row: any) => row.observationKind === "scheduled" && row.routePath === "/api/v1/db/rolling-catchup")
          .sort((a: any, b: any) => a.jobName.localeCompare(b.jobName)), body: res.body, counts: res.body.counts,
        html: renderToStaticMarkup(createElement(CronAuditEmail, props)), subject: resendSendMock.mock.calls.at(-1)![0].subject as string };
    }

    const recovery = () => wholeDay((_, i) => i === 0 ? { non200Reads: 1 } :
      i === 1 ? { outcome: "failure", non200Reads: 1, parkedNon200Reads: 1, stopReason: "failed_units:1" } : { outcome: "success" });

    it.each([
      ["nonzero", 12, "2", "1"],
      ["explicit zero", 12, "0", "0"],
      ["missing parked field", 12, "2", "unknown"],
      ["missing rejection field", 12, "at least 1", "1"],
      ["missing receipt", 11, "1", "1"],
      ["unreadable preview", 12, "at least 1", "unknown"],
    ] as const)("reports non-200 successes from stored previews after recovery: %s", async (kind, seen, rejected, parked) => {
      const audits = kind === "explicit zero" ? await wholeDay(() => ({ outcome: "success" })) : await recovery();
      const failed = audits[1].details;
      const preview = JSON.parse(failed.response);
      if (kind === "missing parked field") delete preview.parkedNon200Reads;
      if (kind === "missing rejection field") delete preview.non200Reads;
      failed.response = kind === "unreadable preview" ? "{broken" : JSON.stringify(preview);
      if (kind === "missing receipt") audits.shift();
      const { html, body } = await report(audits);
      const notice = `Non-200 successes across ${seen} observed receipts — rejected attempts ${rejected}, newly parked units ${parked}.`;
      expect(body.rollingCatchup[0].text).toContain(notice);
      expect(html).toContain(notice);
      if (kind !== "explicit zero") {
        expect(body.rollingCatchup[0].result).toBe("alarm");
        expect(html).toContain("ALARM earlier today");
      }
    });

    it("lists a day of planned stops as continued, not unknown, and says it is not caught up", async () => {
      const { rows, counts, body, html, subject } = await report(await wholeDay(() => ({ stopReason: "deferred_k1", deferredK1: 3 })));
      expect(rows.map((row: any) => row.status)).toEqual(["continued", "continued", "continued"]);
      expect(counts).toMatchObject({ auditContinued: 12, auditUnknown: 0, jobsContinuedLast: 3, jobsUnknownLast: 0, jobsFailingLast: 0, jobsOkLast: 0, auditFailures: 0, unscheduledRuns: 0 });
      expect(body.rollingCatchup).toEqual([expect.objectContaining({ day: "2026-12-28", result: "carried" })]);
      expect(rows[0].reason).toContain("NOT caught up at 17:00Z, 3 left in the queue (3 waiting for the Rankings cutoff)");
      expect(JSON.stringify(rows)).not.toMatch(/Continuation incomplete|In progress/);
      expect(html).toContain("NOT caught up at 17:00Z");
      expect(subject).toMatch(/^⏳ Daily Cron Report — 3 continued/u);
    });

    it("counts earlier planned stops as done when a later entry caught the day up", async () => {
      const { rows, counts, body, subject } = await report(await wholeDay((_start, index) => ({ outcome: index < 8 ? "continued" : "success" })));
      expect(rows.map((row: any) => row.status)).toEqual(["success", "success", "success"]);
      expect(counts).toMatchObject({ jobsOkLast: 3, jobsContinuedLast: 0, jobsUnknownLast: 0, auditContinued: 8, auditSuccesses: 4 });
      expect(body.rollingCatchup[0]).toMatchObject({ result: "caught_up", text: expect.stringContaining("12 tick(s) seen: 4 caught up, 8 continued") });
      expect(rows[0].reason).toContain("caught up at 17:00Z");
      expect(subject).toMatch(/^✅/u);
    });

    it("keeps an alarm red, and never lets it or a held day pass as complete", async () => {
      const red = await report(await wholeDay((_start, index) => index === 11 ? { outcome: "failure", stopReason: "failed_units:1", unitsFailedState: 1 } : {}));
      expect(red.rows.map((row: any) => row.status)).toEqual(["continued", "continued", "failure"]);
      expect(red.body.rollingCatchup[0]).toMatchObject({ result: "alarm" });
      expect(red.subject).toMatch(/^❌/u);
      const held = await report(await wholeDay(() => ({ outcome: "skipped", stopReason: "gate:forge" })));
      expect(held.rows.map((row: any) => row.status)).toEqual(["skipped", "skipped", "skipped"]);
      expect(held.body.rollingCatchup[0]).toMatchObject({ result: "carried" });
      expect(held.counts).toMatchObject({ jobsOkLast: 0, auditSuccesses: 0 });
    });

    it("still reports the day when the inventory has no entry for the job yet", async () => {
      const { html, counts, body } = await report(await wholeDay(() => ({ mode: "shadow" })), false);
      expect(body.rollingCatchup[0]).toMatchObject({ result: "carried" });
      expect(html).toContain("Rolling catch-up 2026-12-28 (shadow, no rolling row written): NOT caught up");
      expect(counts).toMatchObject({ auditContinued: 12, auditUnknown: 0 });
    });

    it("does not show rows a shadow tick only compared as affected rows", async () => {
      const shadow = await report(await wholeDay(() => ({ mode: "shadow" })), true, url.replace("write", "shadow"));
      expect(shadow.html).toContain("Shadow ticks wrote 0 rows and would write 480");
      expect(shadow.rows.map((row: any) => row.rowsAffected)).toEqual([0, 0, 0]);
      const real = await report(await wholeDay(() => ({})));
      expect(real.rows.map((row: any) => row.rowsAffected)).toEqual([40, 40, 40]);
    });

    it("stays unknown when the audit source could not be read whole", async () => {
      const rows = await wholeDay(() => ({}));
      expect((await report(rows)).counts.jobsUnknownLast).toBe(0);
      cronJobAuditSelectMock.mockResolvedValue({ data: rows, count: 999, error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts.jobsUnknownLast).toBe(3);
    });

    it("says nothing when the job has never run", async () => {
      const { body, html } = await report([], false);
      expect(body.rollingCatchup).toEqual([]);
      expect(html).not.toContain("Rolling catch-up");
    });
  });

  describe("job 278 weekly budget stop (R1, 2026-12-20)", () => {
    // R1 retains only the scheduler run, each audit row's status, route, run_time and rows_affected.
    // Every response body here is SYNTHETIC: it follows the shape update-rolling-player-averages.ts
    // responds with, and the real withCronJobAudit writer persists it. HTTP codes, cursors, padding
    // and player counts are constructed, not retained evidence.
    const route = "/api/v1/db/update-rolling-player-averages";
    // A bare GET applies the route's implicit 14-day window ending today, with the "default" strength key.
    const window = { v: 1, windowStartDate: "2026-12-06", windowEndDate: "2026-12-20", strengths: "default" };
    const padding = { synthetic: "x".repeat(5000) }; // Pushes the writer's preview past its 4,000-character cut.
    const summary = (rowsUpserted: number, stoppedReason: string, remainingPlayerCount: number, nextResumeFrom: number | null) => ({
      processedPlayers: 355, rowsUpserted, playersWithRows: 355, remainingPlayerCount, nextResumeFrom, stoppedReason,
      freshnessBlockers: 0, abandonedPlayerCount: 0, sourceTracking: {} });
    const budgetStop = { resumeCursor: { ...window, status: "partial", nextResumeFrom: 8478402 }, dryRunUpsert: false,
      message: "Rolling player averages stopped at the runtime budget before every player was processed; resume required.",
      success: false, operationStatus: "partial", warning: null, executionProfile: "daily_incremental",
      executionScope: { startDate: window.windowStartDate, endDate: window.windowEndDate, implicitDailyWindowApplied: true },
      resume: { required: true, nextResumeFrom: 8478402, remainingPlayerCount: 412, request: { resumeFrom: 8478402 },
        guidance: "Continue on the same UTC day with continueDailyWindow=true, or send resume.request." },
      dependencyContract: padding, runSummary: summary(7100, "runtime_budget", 412, 8478402),
      freshnessGate: { status: "PASS", blockerCount: 0, bypassed: false, action: "None." } };
    // The daily FORGE pipeline calls the route with explicit dates (run-rolling-forge-pipeline.ts baseQuery),
    // so the route builds no daily cursor for it.
    const pipelineCall = (rowsUpserted: number, cut: boolean) => ({ dryRunUpsert: false,
      message: "Rolling player averages processed successfully.", success: true, operationStatus: "success", warning: null,
      executionProfile: "daily_incremental", executionScope: { startDate: "2026-12-19", endDate: "2026-12-19", implicitDailyWindowApplied: false },
      ...(cut ? { dependencyContract: padding } : {}), runSummary: summary(rowsUpserted, "complete", 0, null) });
    const pipelineTimes: Array<[string, number]> = [["10:06:14.166Z", 80], ["10:06:49.377Z", 300], ["10:07:17.628Z", 300],
      ["10:07:41.413Z", 300], ["10:08:00.902Z", 300], ["10:10:34.042Z", 80], ["10:10:45.980Z", 260]];

    async function write(start: string, end: string, url: string, status: number, body: Record<string, unknown>) {
      vi.setSystemTime(new Date(start));
      cronJobAuditInsertMock.mockResolvedValueOnce({ error: null });
      await withCronJobAudit(async (_req, res) => { vi.setSystemTime(new Date(end)); res.status(status).json(body); },
        { includeFinalAuditReceipt: "after_authorization" })({ method: "GET", url, headers: {} } as any, createMockRes());
      return { ...structuredClone(cronJobAuditInsertMock.mock.calls.at(-1)![0]), run_time: end };
    }
    const stop = () => write("2026-12-20T08:15:00.400Z", "2026-12-20T08:18:02.432Z", route, 207, budgetStop);
    async function pipeline(cut: boolean) {
      const calls = [];
      for (const [time, rows] of pipelineTimes) {
        const end = `2026-12-20T${time}`;
        calls.push(await write(new Date(Date.parse(end) - 9000).toISOString(), end,
          `${route}?startDate=2026-12-19&endDate=2026-12-19&fastMode=true&executionProfile=daily_incremental&bypassFreshnessBlockers=true`,
          200, pipelineCall(rows, cut)));
      }
      return calls;
    }

    async function report(audits: unknown[]) {
      vi.setSystemTime(new Date("2026-12-20T13:00:48.000Z"));
      readFileMock.mockResolvedValue("```json\n" + JSON.stringify([
        { jobid: 278, jobname: "update-rolling-player-averages", schedule: "15 8 * * 0", active: true, method: "GET", route },
      ]) + "\n```");
      cronJobReportSelectMock.mockResolvedValue({ data: [{ jobid: 278, runid: 359392, jobname: "update-rolling-player-averages",
        scheduled_time: "2026-12-20T08:15:00.200177Z", end_time: "2026-12-20T08:15:00.325164Z", status: "succeeded",
        return_message: "1 row", sql_text: `select net.http_get(url:='https://fhfhockey.com${route}');` }], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: audits, error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.statusCode).toBe(200);
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      const row = props.audits.find((audit: any) => audit.jobName === "update-rolling-player-averages" && audit.observationKind !== "extra");
      return { row, props, counts: res.body.counts, subject: resendSendMock.mock.calls.at(-1)![0].subject as string };
    }

    it("the writer stores the R1 shape: continued, 7,100 rows, a cut preview and the structured cursor", async () => {
      const stored = await stop();
      expect(stored).toMatchObject({ job_name: route, status: "continued", rows_affected: 7100 });
      expect(stored.details).toMatchObject({ statusCode: 207, responseTruncated: true,
        responseOutcome: { resumeCursor: { ...window, status: "partial", nextResumeFrom: 8478402 },
          runSummary: { stoppedReason: "runtime_budget", remainingPlayerCount: 412 } } });
      for (const call of await pipeline(true)) expect(call).toMatchObject({ job_name: route, status: "success",
        details: { statusCode: 200, responseTruncated: true } });
      expect((await pipeline(true)).map((call) => call.rows_affected)).toEqual(pipelineTimes.map(([, rows]) => rows));
    });

    it.each([true, false])("shows continued / partial, not the later unlinked pipeline calls (pipeline previews cut: %s)", async (cut) => {
      const calls = await pipeline(cut);
      cronJobAuditHistorySelectMock.mockResolvedValue({ data: calls, error: null });
      const { row, props, counts, subject } = await report([await stop(), ...calls]);
      // Success keys carry the query, so the pipeline's explicit-date calls never become 278's last success.
      expect(row.lastKnownSuccessDisplay).toBeNull();
      expect(subject).toMatch(/^⏳ Daily Cron Report — 1 continued \/ partial, 0\/1 jobs ok/u);
      expect(subject).not.toContain("✅");
      expect(row).toMatchObject({ status: "continued", rowsAffected: null, rowsUpserted: null });
      expect(row.reason).toContain("In progress / continued");
      expect(row.reason).toContain("Partial run: stopped at its runtime budget with a resume cursor for 2026-12-06 to 2026-12-20");
      expect(row.reason).not.toMatch(/malformed|Completed after/);
      expect(row.missingObservationWarnings.join(" ")).not.toContain("malformed");
      expect(counts).toMatchObject({ jobsContinuedLast: 1, jobsOkLast: 0, jobsUnknownLast: 0, jobsFailingLast: 0,
        jobsMissingLast: 0, auditContinued: 1, auditFailures: 0, unscheduledRuns: 7, totalRowsUpserted: 0 });
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      const html = renderToStaticMarkup(createElement(CronAuditEmail, props));
      expect(html).toContain("CONTINUED / IN PROGRESS");
      expect(html).toContain("Partial run: stopped at its runtime budget");
      expect(html).toContain("0 succeeded");
      expect(html).not.toContain("Runs look healthy.");
    });

    it("credits a same-window cursor completion, and keeps a same-window partial call continued", async () => {
      const completion = await write("2026-12-20T08:20:00.000Z", "2026-12-20T08:22:30.000Z", `${route}?continueDailyWindow=true`, 200,
        { resumeCursor: { ...window, status: "complete", nextResumeFrom: null }, dryRunUpsert: false, success: true,
          operationStatus: "success", message: "Rolling player averages processed successfully.", runSummary: summary(2400, "complete", 0, null) });
      const done = await report([await stop(), completion, ...await pipeline(true)]);
      expect(done.row.status).toBe("success");
      expect(done.subject).toMatch(/^✅ Daily Cron Report — 1\/1 jobs ok/u);
      expect(done.row.reason).toContain("Completed after 1 continued call(s).");
      expect(done.counts).toMatchObject({ jobsOkLast: 1, jobsContinuedLast: 0, unscheduledRuns: 7 });

      const again = await write("2026-12-20T08:20:00.000Z", "2026-12-20T08:23:02.000Z", `${route}?continueDailyWindow=true`, 207,
        { ...budgetStop, resumeCursor: { ...window, status: "partial", nextResumeFrom: 8480001 } });
      const partial = await report([await stop(), again, ...await pipeline(true)]);
      expect(partial.row.status).toBe("continued");
      expect(partial.row.reason).toContain("2 continued call(s) today");
      expect(partial.counts).toMatchObject({ jobsContinuedLast: 1, jobsOkLast: 0 });

      const other = await write("2026-12-20T08:20:00.000Z", "2026-12-20T08:22:30.000Z", `${route}?continueDailyWindow=true`, 200,
        { resumeCursor: { ...window, windowStartDate: "2026-12-07", status: "complete", nextResumeFrom: null }, success: true });
      const unlinked = await report([await stop(), other]);
      expect(unlinked.row.status).toBe("continued");
      expect(unlinked.counts).toMatchObject({ jobsContinuedLast: 1, jobsOkLast: 0, unscheduledRuns: 1 });
    });

    it("keeps an explicit failure red and malformed evidence without a continuation unknown", async () => {
      const failed = await write("2026-12-20T08:15:00.400Z", "2026-12-20T08:16:10.000Z", route, 500,
        { resumeCursor: { ...window, status: "partial", nextResumeFrom: 8478402 }, message: "write failed", runSummary: summary(0, "complete", 0, null) });
      const red = await report([failed, ...await pipeline(true)]);
      expect(red.row).toMatchObject({ status: "failure" });
      expect(red.row.reason).not.toMatch(/Partial run|In progress/);
      expect(red.counts).toMatchObject({ jobsFailingLast: 1, jobsContinuedLast: 0, jobsOkLast: 0 });

      const malformed = { job_name: route, status: "success", rows_affected: 7100, run_time: "2026-12-20T08:18:02.432Z",
        details: { method: "GET", url: route, statusCode: 207, response: '{"resumeCursor":{"v":1,"windowStartDate":"2026-12-06",…', responseTruncated: true } };
      const unknown = await report([malformed]);
      expect(unknown.row.status).toBe("unknown");
      expect(unknown.row.reason).toContain("Audit response is truncated or malformed");
      expect(unknown.row.reason).not.toMatch(/Partial run|In progress/);
      expect(unknown.counts).toMatchObject({ jobsUnknownLast: 1, jobsContinuedLast: 0, jobsOkLast: 0 });

      const bare = { ...malformed, status: "continued", details: { ...malformed.details, responseOutcome: { success: false } } };
      for (const cut of [true, false]) {
        const continued = await report([bare, ...await pipeline(cut)]);
        expect(continued.row.status).toBe("continued");
        expect(continued.row.reason).toContain("Audit response is truncated or malformed");
        expect(continued.row.reason).not.toMatch(/Partial run|Completed after/);
        expect(continued.counts).toMatchObject({ jobsContinuedLast: 1, jobsOkLast: 0, unscheduledRuns: 7 });
      }
    });
  });

  it("excludes arrivals beyond the fixed window end", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "future", run_time: "2026-03-20T12:11:00.000Z", status: "failure" }], error: null });
    const res = createMockRes();
    await handler({ method: "GET", query: { preview: "json" } } as any, res);
    expect(res.body.window).toEqual({ since: "2026-03-19T12:10:00.000Z", until: "2026-03-20T12:10:00.000Z" });
    expect(res.body.counts.auditFailures).toBe(0);
  });

  it("matches one closest observation per daily slot and retains extra failure evidence", async () => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      { job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:09:00.000Z", status: "failure", details: { method: "POST", url: "/api/v1/db/run-projection-v2", statusCode: 500, error: "extra failed run" } },
      { job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:01.000Z", status: "success", details: { method: "POST", url: "/api/v1/db/run-projection-v2", statusCode: 200 } },
    ], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsOkLast: 1, auditFailures: 1, unscheduledRuns: 1 });
    expect((cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.some((row: any) => row.reason === "extra failed run")).toBe(true);
  });

  it("deduplicates indistinguishable audit identities and reports their completeness as unknown", async () => {
    const row = { job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:01.000Z", status: "failure", details: { method: "POST", url: "/api/v1/db/run-projection-v2", statusCode: 500 } };
    cronJobAuditSelectMock.mockResolvedValue({ data: [row, row], error: null });
    const res = createMockRes();
    await handler({ method: "GET", query: { preview: "json" } } as any, res);
    expect(res.body.counts.auditFailures).toBe(1);
    expect(res.body.sources.audit).toMatchObject({ complete: false, duplicateRows: 1 });
    expect(res.body.totals.auditFailures).toBeNull();
  });

  it("newer unknown must not suppress extra failed observation on same route", async () => {
    cronJobReportSelectMock.mockResolvedValue({data: [], error: null});
    cronJobAuditSelectMock.mockResolvedValue({data: [
      {job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:00.000Z", status: "success", details: {method:"POST",url:"/api/v1/db/run-projection-v2",response:{success:true,rowsUpserted:42}}},
      {job_name: "probe", run_time: "2026-03-20T11:50:00.000Z", status: "failure", details: {method:"POST",url:"/api/v1/db/run-projection-v2",error:"extra actual failure"}},
      {job_name: "probe", run_time: "2026-03-20T12:05:00.000Z", status: "unknown", details: {method:"POST",url:"/api/v1/db/run-projection-v2"}},
    ], error: null});
    const res=createMockRes(); await handler({method:"GET"} as any,res);
    expect(res.body.counts.auditFailures).toBe(1);
    const props=cronAuditEmailMock.mock.calls[0][0];
    expect(props.audits.some((a:any)=>a.status==="failure")).toBe(true);
  });

  it("scheduler timestamp tie cannot borrow failure from another horizon as last success", async () => {
    readFileMock.mockResolvedValue(`SELECT cron.schedule('h1','0 12 * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/game-predictions/forecast?horizonDays=1');$$);\nSELECT cron.schedule('h3','0 12 * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/game-predictions/forecast?horizonDays=3');$$);`);
    cronJobReportSelectMock.mockResolvedValue({data:[],error:null});
    cronJobAuditSelectMock.mockResolvedValue({data:[
      {job_name:"/api/v1/game-predictions/forecast",run_time:"2026-03-20T12:01:00.000Z",status:"success",details:{method:"POST",url:"/api/v1/game-predictions/forecast?horizonDays=1",response:{rowsUpserted:3}}},
      {job_name:"/api/v1/game-predictions/forecast",run_time:"2026-03-20T12:01:00.000Z",status:"failure",details:{method:"POST",url:"/api/v1/game-predictions/forecast?horizonDays=3",error:"h3 failed"}},
    ],error:null});
    const res=createMockRes(); await handler({method:"GET"} as any,res);
    const h3=cronAuditEmailMock.mock.calls[0][0].audits.find((a:any)=>a.jobName==="h3");
    expect(h3.lastKnownSuccessDisplay).toBeNull();
  });

  it("no output processedGames=0 skippedGames=0 must not be productive success",async()=>{
    cronJobReportSelectMock.mockResolvedValue({data:[],error:null});
    cronJobAuditSelectMock.mockResolvedValue({data:[{job_name:"run-forge-projection-v2",run_time:"2026-03-20T12:01:00.000Z",status:"success",rows_affected:0,details:{method:"POST",url:"/api/v1/db/run-projection-v2",response:{success:true,result:{processedGames:0,skippedGames:0}}}}],error:null});
    const res=createMockRes(); await handler({method:"GET"} as any,res);
    expect(res.body.counts.jobsOkLast).toBe(0);
  });


  it("extra SQL failure must not yield an all-green subject",async()=>{
    cronJobReportSelectMock.mockResolvedValue({data:[{jobname:"other-sql-job",scheduled_time:"2026-03-20T12:03:00.000Z",status:"failed",return_message:"ERROR: actual SQL failure",sql_text:"SELECT failing_function();"}],error:null});
    const res=createMockRes();await handler({method:"GET"} as any,res);
    const props=cronAuditEmailMock.mock.calls[0][0]; const subject=resendSendMock.mock.calls[0][0].subject;
    expect(props.audits.some((a:any)=>a.status==="failure")).toBe(true);
    expect(props.audits.find((a:any)=>a.jobName==="other-sql-job").timingProvenance).toBe("Unknown; no SQL execution timing receipt");
    expect(subject).not.toContain("✅");
  });
  it("actual all-skipped shift response must not be productive success",async()=>{
    readFileMock.mockResolvedValue(`SELECT cron.schedule('update-shift-charts','0 12 * * *',$$select net.http_get(url:='https://fhfhockey.com/api/v1/db/shift-charts');$$);`);
    cronJobReportSelectMock.mockResolvedValue({data:[],error:null});
    cronJobAuditSelectMock.mockResolvedValue({data:[{job_name:"update-shift-charts",run_time:"2026-03-20T12:01:00.000Z",status:"success",rows_affected:0,details:{method:"GET",url:"/api/v1/db/shift-charts",response:{success:true,message:"Successfully processed all shift charts.",operationStatus:"warning",rowsAffected:0,rowsVerified:0,rowsPruned:0,idempotentGames:0,preseasonShiftSkips:[{gameId:2026010056,code:"preseason_shift_source_unavailable",stage:"fetch_shifts",reason:"No shift rows"}],dataQualityWarnings:[{code:"preseason_shift_source_unavailable",message:"Skipped approved preseason game 2026010056; relationships remain unverified."}]}}}],error:null});
    const res=createMockRes();await handler({method:"GET"} as any,res);
    expect(res.body.counts.jobsOkLast).toBe(0);
    expect(cronAuditEmailMock.mock.calls[0][0].audits[0].lastKnownSuccessDisplay).toBeNull();
    expect(cronAuditEmailMock.mock.calls[0][0].audits[0].reason).toContain("produced no output");
  });
  it("treats an NHL off-season skip as an expected pause, not missing output",async()=>{
    readFileMock.mockResolvedValue(`SELECT cron.schedule('update-shift-charts','0 12 * * *',$$select net.http_get(url:='https://fhfhockey.com/api/v1/db/shift-charts');$$);`);
    cronJobReportSelectMock.mockResolvedValue({data:[],error:null});
    cronJobAuditSelectMock.mockResolvedValue({data:[{job_name:"update-shift-charts",run_time:"2026-03-20T12:01:00.000Z",status:"success",rows_affected:null,details:{method:"GET",url:"/api/v1/db/shift-charts",response:{success:true,skipped:true,outcome:"skipped",reason:"nhl_off_season",message:"Skipped: NHL off-season."}}}],error:null});
    const res=createMockRes();await handler({method:"GET"} as any,res);
    expect(res.body.counts.jobsOkLast).toBe(1);
    expect(String(cronAuditEmailMock.mock.calls[0][0].audits[0].reason ?? "")).not.toContain("produced no output");
  });


  describe("silent-failure detection (A-19)", () => {
    const ctpiSchedule = "SELECT cron.schedule('update-team-ctpi-daily','0 12 * * *',$$select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-team-ctpi-daily');$$);";
    const ctpiAudit = (rowsAffected: number | null, response: Record<string, unknown>) => ({ data: [{
      job_name: "update-team-ctpi-daily", run_time: "2026-03-20T12:01:00.000Z", status: "success", rows_affected: rowsAffected,
      details: { method: "GET", url: "/api/v1/db/update-team-ctpi-daily", statusCode: 200, durationMs: 1000, response } }], error: null });

    it("derives new game-data routes from canonical metadata and covers their older receipts", async () => {
      loadNhlSeasonWindowMock.mockResolvedValueOnce({ state: "in_season", today: "2026-03-20", seasonId: 20252026, activeFrom: "2025-09-20", activeUntil: "2026-06-20" });
      readFileMock.mockResolvedValue(ctpiSchedule.replaceAll("update-team-ctpi-daily", "new-seasonal-writer"));
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      const old = ctpiAudit(0, { success: true }).data[0];
      old.job_name = "new-seasonal-writer";
      old.details.url = "/api/v1/db/new-seasonal-writer";
      cronJobAuditSelectMock.mockResolvedValue({ data: [old, { ...old,
        run_time: "2026-03-20T11:00:00.000Z", rows_affected: 1,
        details: { ...old.details, cronClassification: "nhl_seasonal_game_data" },
      }], error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts.warnExpectedWork).toBe(1);
      expect(res.body.warnings.expectedWorkJobs).toEqual(["new-seasonal-writer"]);
    });

    it("respects an explicit non-game-data classification over the legacy snapshot", async () => {
      loadNhlSeasonWindowMock.mockResolvedValueOnce({ state: "in_season", today: "2026-03-20", seasonId: 20252026, activeFrom: "2025-09-20", activeUntil: "2026-06-20" });
      readFileMock.mockResolvedValue(ctpiSchedule);
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      const audit = ctpiAudit(0, { success: true });
      cronJobAuditSelectMock.mockResolvedValue({ ...audit,
        data: audit.data.map((row) => ({ ...row, details: { ...row.details, cronClassification: null } })),
      });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts.warnExpectedWork).toBe(0);
    });

    it("warns, without failing, when an in-season game-data run reports 0 rows", async () => {
      loadNhlSeasonWindowMock.mockResolvedValueOnce({ state: "in_season", today: "2026-03-20", seasonId: 20252026, activeFrom: "2025-09-20", activeUntil: "2026-06-20" });
      readFileMock.mockResolvedValue(ctpiSchedule);
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue(ctpiAudit(0, { success: true, rowsUpserted: 0 }));
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts).toMatchObject({ jobsOkLast: 0, jobsUnknownLast: 1, jobsFailingLast: 0, auditFailures: 0, warnExpectedWork: 1 });
      expect(res.body.warnings).toMatchObject({ seasonState: "in_season", expectedWorkJobs: ["update-team-ctpi-daily"] });
      expect(cronAuditEmailMock.mock.calls[0][0].audits[0].reason).toContain("0 rows affected");
      expect(resendSendMock.mock.calls[0][0].subject).toContain("⚠️");
    });

    it("infers 0 rows from the receipt when rows_affected is absent", async () => {
      loadNhlSeasonWindowMock.mockResolvedValueOnce({ state: "in_season", today: "2026-03-20", seasonId: 20252026, activeFrom: "2025-09-20", activeUntil: "2026-06-20" });
      readFileMock.mockResolvedValue(ctpiSchedule);
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue(ctpiAudit(null, { success: true, rowsUpserted: 0 }));
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts).toMatchObject({ jobsOkLast: 0, warnExpectedWork: 1 });
    });

    it("keeps an off-season skip an expected pause with no expected-work warning", async () => {
      loadNhlSeasonWindowMock.mockResolvedValueOnce({ state: "off_season", today: "2026-07-20", lastSeasonId: 20252026, lastActiveUntil: "2026-06-20", nextSeasonId: null, resumesOn: null });
      readFileMock.mockResolvedValue(ctpiSchedule);
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue(ctpiAudit(0, { success: true, skipped: true, outcome: "skipped", reason: "nhl_off_season", message: "Skipped: NHL off-season." }));
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts).toMatchObject({ jobsOkLast: 1, jobsUnknownLast: 0, warnExpectedWork: 0 });
      expect(res.body.warnings.expectedWorkJobs).toEqual([]);
    });

    it("flags a scheduled run with no audit row as missing and notes a possible 240 s kill", async () => {
      readFileMock.mockResolvedValue(ctpiSchedule);
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts).toMatchObject({ jobsMissingLast: 1, jobsOkLast: 0 });
      expect(res.body.warnings.missingObservationJobs[0].warnings.join(" ")).toContain("killed at the 240 s limit");
      expect(cronAuditEmailMock.mock.calls[0][0].audits[0].reason).toContain("killed at the 240 s limit");
      expect(resendSendMock.mock.calls[0][0].subject).toContain("1 missing");
    });

    it("notes a possible 240 s kill when the scheduler submitted but no audit row followed", async () => {
      readFileMock.mockResolvedValue(ctpiSchedule);
      cronJobReportSelectMock.mockResolvedValue({ data: [{ jobname: "update-team-ctpi-daily", scheduled_time: "2026-03-20T12:00:00.000Z", end_time: "2026-03-20T12:00:01.000Z",
        status: "success", return_message: "OK", sql_text: "select net.http_get(url:='https://fhfhockey.com/api/v1/db/update-team-ctpi-daily');" }], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: [], error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(res.body.counts).toMatchObject({ jobsOkLast: 0, warnMissingAudit: 1 });
      expect(res.body.warnings.missingObservationJobs[0].warnings.join(" ")).toContain("killed at the 240 s limit");
    });
  });

  describe("receipts whose only fault is a cut preview, and routes that keep their own receipt (TJ #353)", () => {
    const route = "/api/v1/db/run-projection-accuracy";
    const bulk = { diagnostics: "x".repeat(5000) };
    const clean = { success: true, asOfDate: "2026-03-18", actualDate: "2026-03-19", ...bulk, rowsUpserted: 412, failedRows: 0 };
    async function stored(url: string, status: number, body: unknown) {
      cronJobAuditInsertMock.mockResolvedValueOnce({ error: null });
      await withCronJobAudit(async (_req, res) => { res.status(status).json(body); }, { jobName: "run-projection-accuracy" })(
        { method: "GET", url, headers: {} } as any, createMockRes());
      return { ...structuredClone(cronJobAuditInsertMock.mock.calls.at(-1)![0]), run_time: "2026-03-20T12:00:30.000Z" };
    }
    async function show(audits: unknown[], jobRoute = route, runs: unknown[] = []) {
      readFileMock.mockResolvedValue(`SELECT cron.schedule('job-under-test','0 12 * * *',$$select net.http_get(url:='https://fhfhockey.com${jobRoute}');$$);`);
      cronJobReportSelectMock.mockResolvedValue({ data: runs, error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: audits, error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      return { body: res.body, row: cronAuditEmailMock.mock.calls.at(-1)![0].audits[0], vercel: cronAuditEmailMock.mock.calls.at(-1)![0].configuredVercelSchedules };
    }

    it("credits a success the writer judged from the whole response, and says the preview was cut", async () => {
      const audit = await stored(route, 200, clean);
      expect(audit).toMatchObject({ status: "success", details: { responseTruncated: true, responseOutcome: { success: true, rowsUpserted: 412 } } });
      const { body, row } = await show([audit]);
      expect(row.status).toBe("success");
      expect(row.reason).toContain("Only the stored preview was cut");
      expect(row.reason).not.toContain("malformed");
      expect(body.counts).toMatchObject({ jobsOkLast: 1, jobsUnknownLast: 0, auditUnknown: 0 });
    });

    it("still flags an in-season run that wrote nothing", async () => {
      loadNhlSeasonWindowMock.mockResolvedValueOnce({ state: "in_season", today: "2026-03-20" });
      const audit = await stored(route, 200, { ...clean, rowsUpserted: 0 });
      audit.details.cronClassification = "nhl_seasonal_game_data";
      const { row } = await show([audit]);
      expect(row.status).toBe("unknown");
      expect(row.reason).toContain("reported 0 rows affected");
    });

    it.each([
      ["another route", (a: any) => { a.details.url = "/api/v1/db/update-nst-goalies"; }, "/api/v1/db/update-nst-goalies"],
      ["no structured outcome", (a: any) => { a.details.responseOutcome = null; }, route],
      ["an outcome without success", (a: any) => { delete a.details.responseOutcome.success; }, route],
      ["a preview broken some other way", (a: any) => { a.details.response = a.details.response.slice(1); }, route],
      ["a preview the writer did not mark as cut", (a: any) => { a.details.responseTruncated = false; }, route],
      ["a status other than 200", (a: any) => { a.details.statusCode = 202; }, route],
      ["failed rows", (a: any) => { a.details.failedRows = 3; }, route],
      ["a recorded error", (a: any) => { a.details.error = "late failure"; }, route],
    ])("keeps %s unknown", async (_name, change, jobRoute) => {
      const audit = await stored(route, 200, clean);
      change(audit);
      const { row } = await show([audit], jobRoute);
      expect(row.status).toBe("unknown");
      expect(row.reason).toContain("truncated or malformed");
    });

    it.each([[500, { ...clean, success: false }], [207, clean]])("keeps an HTTP %s failure red", async (status, body) => {
      const { row } = await show([await stored(route, status, body)]);
      expect(row.status).toBe("failure");
    });

    it.each([[false, "success"], [true, "unknown"]])("auto news with dryRun=%s reads %s", async (dryRun, expected) => {
      const url = "/api/v1/db/auto-news-feed-items?limit=300&daysBack=14&perSourceLimit=500";
      const audit = await stored(url, 200, { success: true, dryRun, summary: { rowsLoaded: 200, insertedCount: 2 }, sample: [bulk] });
      const { vercel } = await show([audit]);
      expect(vercel.find((entry: any) => entry.route.startsWith("/api/v1/db/auto-news-feed-items"))).toMatchObject({ receiptCount: 1, latestReceiptStatus: expected });
    });

    it.each([
      ["FORGE rows", { bridge_exact: 380, naive_last5: 400 }, "success"],
      ["only naive controls", { bridge_exact: 0, bridge_reaimed: 0, native: 0, naive_last5: 400 }, "unknown"],
      ["no counts", undefined, "unknown"],
    ])("the served-forecast snapshot with %s", async (_name, countsBySource, expected) => {
      const url = "/api/v1/db/forge-served-forecast-snapshot";
      const audit = await stored(url, 200, { success: true, date: "2026-03-20", rowsUpserted: 780, countsBySource, bridgeRunProofs: [bulk] });
      const { vercel } = await show([audit]);
      expect(vercel.find((entry: any) => entry.route === url)).toMatchObject({ receiptCount: 1, latestReceiptStatus: expected });
    });

    it("names the Rankings receipt table instead of guessing that the run was killed", async () => {
      const url = "/api/internal/rankings-daily-publication";
      const { body, row } = await show([], url, [{ jobname: "job-under-test", scheduled_time: "2026-03-20T12:00:00.000Z", end_time: "2026-03-20T12:00:01.000Z",
        status: "success", return_message: "OK", sql_text: `select net.http_get(url:='https://fhfhockey.com${url}');` }]);
      expect(row.status).toBe("unknown");
      expect(row.reason).toContain("ranking_publication_dispatches");
      expect(JSON.stringify(body)).not.toContain("killed at the 240 s limit");
      expect(body.counts).toMatchObject({ jobsOkLast: 0, jobsUnknownLast: 1, warnMissingAudit: 0 });
    });

    it("still reports a Rankings slot the scheduler never ran as missing", async () => {
      const { body } = await show([], "/api/internal/rankings-daily-publication");
      expect(body.counts).toMatchObject({ jobsMissingLast: 1, jobsUnknownLast: 0 });
    });

    it("covers exactly the routes exempted from the audit table", () => {
      expect([...OWN_RECEIPT_ROUTES.keys()].sort()).toEqual(Object.keys(CRON_AUDIT_EXEMPTIONS).sort());
    });
  });

  it("a single yesterday recurring receipt cannot prove latest slot is healthy",async()=>{
    readFileMock.mockResolvedValue(`SELECT cron.schedule('recurring-lines','*/25 * * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/db/update-line-combinations?count=10');$$);`);
    cronJobReportSelectMock.mockResolvedValue({data:[],error:null});
    cronJobAuditSelectMock.mockResolvedValue({data:[{job_name:"recurring-lines",run_time:"2026-03-19T12:25:01.000Z",status:"success",rows_affected:10,details:{method:"POST",url:"/api/v1/db/update-line-combinations?count=10",durationMs:1000,response:{success:true,rowsUpserted:10}}}],error:null});
    const res=createMockRes();await handler({method:"GET"} as any,res);
    expect(res.body.counts.jobsOkLast).toBe(0);
  });

  describe("recovery proofs (TJ #285: LA–BUF stats and TBL–DET underlying stats)", () => {
    // Game ids, times and counts are Scout's sealed read-only readback (12-21). The team labels come from the mocked
    // games lookup; the real game-to-team mapping is UNPROVEN by that read. The TBL–DET failure receipt is SYNTHETIC.
    const statsRoute = "/api/v1/db/cron/update-stats-cron";
    const underlyingRoute = "/api/v1/db/update-player-underlying-stats";
    const starter = "/api/internal/starter-board";
    const fingerprint = "a".repeat(64);
    const statsFailure = (runTime: string, gameId = 2026020579, expected = { team: 2, skater: 36, goalie: 4 }) => ({
      job_name: statsRoute, run_time: runTime, rows_affected: 0, status: "failure",
      details: { method: "GET", url: `${statsRoute}?count=4`, statusCode: 500, failedRows: 42, responseTruncated: false,
        response: JSON.stringify({ success: false, operationStatus: "failure", seasonId: "20262027",
          message: "Stats backlog processing failed for games that remain pending retry.",
          updatedGameIds: [], nonRealizedGameIds: [], failedGameIds: [gameId], quarantinedGameIds: [], deferredGameIds: [],
          pendingRetryGameIds: [gameId], rowsUpserted: 0, failedRows: 42, attemptedGameIds: [gameId],
          failures: [{ kind: "transactional_game_stats_persistence_failure", code: "TRANSACTIONAL_GAME_STATS_PERSISTENCE_FAILED",
            phase: "persistence_rpc", gameId, requestedRows: 42, expectedTeamRows: expected.team, expectedSkaterRows: expected.skater,
            expectedGoalieRows: expected.goalie, terminalError: { code: "40P01", message: "deadlock detected" } }],
          statusAdvancementFailure: null }) } });
    const statsSuccess = (runTime: string, updatedGameIds: number[], completedGames?: unknown[]) => ({
      job_name: statsRoute, run_time: runTime, rows_affected: updatedGameIds.length, status: "success",
      details: { method: "GET", url: `${statsRoute}?count=4`, statusCode: 200, responseTruncated: false,
        response: JSON.stringify({ success: true, operationStatus: "success", seasonId: "20262027", message: "Processed stats backlog successfully.",
          updatedGameIds, ...(completedGames ? { completedGames } : {}), nonRealizedGameIds: [], failedGameIds: [], quarantinedGameIds: [],
          deferredGameIds: [], pendingRetryGameIds: [], rowsUpserted: updatedGameIds.length, failedRows: 0,
          attemptedGameIds: updatedGameIds, failures: [], statusAdvancementFailure: null }) } });
    // SYNTHETIC failure shape: a one-shot game-mode call whose stage failure body names no game.
    const underlyingFailure = { job_name: underlyingRoute, run_time: "2026-12-21T04:10:00.000Z", status: "failure",
      details: { method: "POST", url: `${underlyingRoute}?gameId=2026020578&skipIfComplete=true`, statusCode: 500,
        response: JSON.stringify({ success: false, error: "Underlying stats raw_ingest failed (transient; SQLSTATE 57014). Writes may have committed; verify before retry.",
          issues: ["Underlying stats raw_ingest failed."], stageFailure: { stage: "raw_ingest", classification: "transient", writes: "may_have_committed" } }) } };
    // The 09:35 repair run: its preview is cut at 4,000 characters inside results[]; summaryBatches closes before the cut (R2a).
    const underlyingBody = { success: true, route: underlyingRoute, mode: "range", seasonId: 20262027,
      summaryBatches: [{ completedAt: "2026-12-21T09:35:30.110Z", gameIds: [2026020578, 2026020579] }],
      processedGameCount: 2, failedGameCount: 0, requestedGameCount: 2, gameIds: [2026020578, 2026020579],
      results: Array.from({ length: 40 }, (_, index) => ({ gameId: 2026020578 + (index % 2), endpoint: "play-by-play", telemetry: "x".repeat(120) })) };
    const underlyingPreview = JSON.stringify(underlyingBody).slice(0, 3999) + "…";
    const underlyingSuccess = { job_name: underlyingRoute, run_time: "2026-12-21T09:35:31.000Z", status: "success",
      details: { method: "GET", url: `${underlyingRoute}?startDate=2026-12-20`, statusCode: 200, responseTruncated: true,
        response: underlyingPreview, responseOutcome: { success: true } } };
    const starterRows = [
      ...["2026-12-21T01:00:00.000Z", "2026-12-21T01:01:00.000Z"].map((runTime) => ({ job_name: starter, run_time: runTime, status: "failure",
        details: { method: "POST", url: starter, statusCode: 503, response: { mode: "capture-only", success: false } } })),
      { job_name: starter, run_time: "2026-12-21T01:05:00.000Z", status: "success", details: { method: "POST", url: starter, statusCode: 200 } },
    ];
    const gameRow = (id: number, away: string, home: string, extra: Record<string, unknown> = {}) =>
      ({ id, away: { abbreviation: away }, home: { abbreviation: home }, ...extra });
    const statsStatus = (completedAt: string, expected = { team: 2, skater: 36, goalie: 4 }, outcome = "complete") => ({
      outcome, contract_version: 1, expected_team_rows: expected.team, observed_team_rows: expected.team,
      expected_skater_rows: expected.skater, observed_skater_rows: expected.skater, expected_goalie_rows: expected.goalie,
      observed_goalie_rows: expected.goalie, completed_at: completedAt });
    const summaryStatus = { normalization_fingerprint: fingerprint, normalization_version: 1, summaries_completed_at: "2026-12-21T09:35:30.11+00:00" };
    const normalizationRow = (overrides: Record<string, unknown> = {}) => ({ game_id: 2026020578, status: "complete",
      normalization_fingerprint: fingerprint, normalization_version: 1, expected_roster_rows: 40, observed_roster_rows: 40,
      expected_event_rows: 336, observed_event_rows: 336, expected_shift_rows: 735, observed_shift_rows: 735,
      pbp_raw_snapshot_version: 1, shift_raw_snapshot_version: 1,
      pbp: { id: 9001, heads: [{ endpoint: "play-by-play", snapshot_version: 1 }] },
      shift: { id: 9002, heads: [{ endpoint: "shiftcharts", snapshot_version: 1 }] }, ...overrides });
    const run = async (rows: unknown[], options: { complete?: boolean } = {}) => {
      vi.setSystemTime(new Date("2026-12-21T13:00:00.000Z"));
      readFileMock.mockResolvedValue("```json\n" + JSON.stringify([
        { jobid: 106, jobname: "update-yahoo-players", schedule: "40 8 * * *", active: true, method: "GET", route: "/api/v1/db/update-yahoo-players" },
      ]) + "\n```");
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue(options.complete === false
        ? { data: rows, error: null, count: rows.length + 1 } : { data: rows, error: null });
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      const html = renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react);
      return { res, props, html };
    };
    const scopeOf = (props: any, jobName: string) => props.summary.recoveryProofs.find((entry: any) => entry.jobName === jobName)?.scopes;
    const bothExamples = [statsFailure("2026-12-21T02:00:02.833Z"), statsSuccess("2026-12-21T02:20:02.100Z", [2026020579, 2026020580]),
      underlyingFailure, underlyingSuccess, ...starterRows];

    it("verifies both named examples from status rows, with labels from the same lookup and the batch stamp labelled", async () => {
      gamesLookupMock.mockResolvedValueOnce({ data: [
        gameRow(2026020578, "TBL", "DET", { underlying_stats_summary_status: summaryStatus, statsUpdateStatus: null }),
        gameRow(2026020579, "LA", "BUF", { statsUpdateStatus: statsStatus("2026-12-21T02:20:01.094359+00:00"), underlying_stats_summary_status: null }),
      ], error: null });
      normalizationLookupMock.mockResolvedValueOnce({ data: [normalizationRow()], error: null });

      const { res, props, html } = await run(bothExamples);

      expect(res.statusCode).toBe(200);
      expect(html).toContain("LA–BUF (2026020579): Recovered at 12/20/2026, 9:20:01 PM EST (verified).");
      // The repair run's receipt is truncated (status unknown), so the failure stays under "Needs attention"; the card only gains the proof.
      expect(html).toMatch(/Needs attention<\/h2>.*FAIL.*update-player-underlying-stats.*TBL–DET \(2026020578\): Recovered at 12\/21\/2026, 4:35:30 AM EST \(verified batch completion\)\..*Recovered since failing/);
      // Starter Board's dropped events are never recovered.
      expect(html).toMatch(/\/api\/internal\/starter-board<\/strong><span[^>]*> · 2 failed receipts · last failed [^<]* · last success [^<]* · Later run succeeded; recovery unverified\.</);
      expect(props.summary.recoveryLookups).toBe(2);
      expect(gamesLookupMock).toHaveBeenCalledTimes(1);
      const games = gamesLookupMock.mock.calls[0][0];
      expect(games.key).toBe("id");
      expect(games.ids).toEqual([2026020578, 2026020579]);
      expect(games.select).toContain("statsUpdateStatus(");
      expect(games.select).toContain("underlying_stats_summary_status(");
      expect(games.select).toContain("home:teams!games_homeTeamId_fkey(abbreviation)");
      expect(normalizationLookupMock.mock.calls[0][0]).toMatchObject({ key: "game_id", ids: [2026020578] });
      // Heads ride in the normalization lookup through the raw-payload FKs: still two requests.
      expect(normalizationLookupMock.mock.calls[0][0].select).toContain("nhl_raw_snapshot_head_exact_payload_fkey(endpoint,snapshot_version)");
    });

    it("takes each game's committed time from post-release receipts, across a minute boundary, and reads only labels", async () => {
      const completed = (gameId: number, completedAt: string) => ({ gameId, completedAt, contractVersion: 1, teamRows: 2, skaterRows: 36, goalieRows: 4 });
      gamesLookupMock.mockResolvedValueOnce({ data: [gameRow(2026020579, "LA", "BUF"), gameRow(2026020580, "NYR", "BOS")], error: null });
      const { props, html } = await run([statsFailure("2026-12-21T02:00:02.833Z"), statsFailure("2026-12-21T02:00:02.900Z", 2026020580),
        statsSuccess("2026-12-21T02:21:01.000Z", [2026020579, 2026020580],
          [completed(2026020579, "2026-12-21T02:20:59.912+00:00"), completed(2026020580, "2026-12-21T02:21:00.047+00:00")])]);

      expect(html).toContain("LA–BUF (2026020579): Recovered at 12/20/2026, 9:20:59 PM EST (verified). NYR–BOS (2026020580): Recovered at 12/20/2026, 9:21:00 PM EST (verified).");
      expect(props.summary.recoveryLookups).toBe(1);
      expect(gamesLookupMock.mock.calls[0][0].select).not.toContain("statsUpdateStatus");
      expect(normalizationLookupMock).not.toHaveBeenCalled();
    });

    it("keys duplicate failures to the latest one: a completion between two failures is not a recovery", async () => {
      const lookupWith = (completedAt: string) => gamesLookupMock.mockResolvedValueOnce({ data: [
        gameRow(2026020579, "LA", "BUF", { statsUpdateStatus: statsStatus(completedAt) })], error: null });
      const rows = [statsFailure("2026-12-21T02:00:02.833Z"), statsFailure("2026-12-21T02:10:02.000Z"), statsSuccess("2026-12-21T02:40:02.000Z", [2026020580])];

      lookupWith("2026-12-21T02:05:00.000+00:00");
      const between = await run(rows);
      expect(scopeOf(between.props, statsRoute)).toEqual([{ gameId: 2026020579, label: "LA–BUF", verdict: "unverified", at: null }]);
      expect(between.html).toContain("LA–BUF (2026020579): Later run succeeded; recovery unverified.");
      expect(between.html).not.toContain("(verified");

      lookupWith("2026-12-21T02:20:01.094359+00:00");
      const after = await run(rows);
      expect(after.html.match(/LA–BUF \(2026020579\)/g)).toHaveLength(1);
      expect(after.html).toContain("LA–BUF (2026020579): Recovered at 12/20/2026, 9:20:01 PM EST (verified).");
    });

    it("never takes an unrelated later success, a 200 or a moved queue as proof", async () => {
      gamesLookupMock.mockResolvedValueOnce({ data: [gameRow(2026020579, "LA", "BUF", { statsUpdateStatus: statsStatus(null as any, undefined, "pending") })], error: null });
      const { props, html } = await run([statsFailure("2026-12-21T02:00:02.833Z"),
        statsSuccess("2026-12-21T02:20:02.000Z", [2026020580, 2026020581]), statsSuccess("2026-12-21T02:40:02.000Z", [2026020582])]);
      expect(scopeOf(props, statsRoute)).toEqual([{ gameId: 2026020579, label: "LA–BUF", verdict: "unverified", at: null }]);
      expect(html).toContain("LA–BUF (2026020579): Later run succeeded; recovery unverified.");
    });

    it("rejects mismatched work: other expected counts, a stale fingerprint or incomplete normalization", async () => {
      gamesLookupMock.mockResolvedValueOnce({ data: [
        gameRow(2026020578, "TBL", "DET", { underlying_stats_summary_status: { ...summaryStatus, normalization_fingerprint: "b".repeat(64) } }),
        gameRow(2026020579, "LA", "BUF", { statsUpdateStatus: statsStatus("2026-12-21T02:20:01.094359+00:00", { team: 2, skater: 38, goalie: 4 }) }),
      ], error: null });
      normalizationLookupMock.mockResolvedValueOnce({ data: [normalizationRow()], error: null });
      const mismatched = await run(bothExamples);
      expect(scopeOf(mismatched.props, statsRoute)[0].verdict).toBe("unverified");
      expect(scopeOf(mismatched.props, underlyingRoute)[0].verdict).toBe("unverified");

      gamesLookupMock.mockResolvedValueOnce({ data: [gameRow(2026020578, "TBL", "DET", { underlying_stats_summary_status: summaryStatus })], error: null });
      normalizationLookupMock.mockResolvedValueOnce({ data: [normalizationRow({ observed_event_rows: 335 })], error: null });
      const incomplete = await run([underlyingFailure, underlyingSuccess]);
      expect(scopeOf(incomplete.props, underlyingRoute)).toEqual([{ gameId: 2026020578, label: "TBL–DET", verdict: "unverified", at: null }]);

      // A newer raw snapshot replaced the inputs after the summaries were built: the head no longer points at them.
      for (const moved of [{ pbp: { id: 9001, heads: [] } }, { shift: { id: 9002, heads: [{ endpoint: "shiftcharts", snapshot_version: 2 }] } }]) {
        gamesLookupMock.mockResolvedValueOnce({ data: [gameRow(2026020578, "TBL", "DET", { underlying_stats_summary_status: summaryStatus })], error: null });
        normalizationLookupMock.mockResolvedValueOnce({ data: [normalizationRow(moved)], error: null });
        const stale = await run([underlyingFailure, underlyingSuccess]);
        expect(scopeOf(stale.props, underlyingRoute)[0].verdict).toBe("unverified");
      }
    });

    it("keeps lookup-1 stats verdicts and labels when lookup 2 hits a PostgREST relationship error, or a head list is empty", async () => {
      const games = () => gamesLookupMock.mockResolvedValueOnce({ data: [
        gameRow(2026020578, "TBL", "DET", { underlying_stats_summary_status: summaryStatus }),
        gameRow(2026020579, "LA", "BUF", { statsUpdateStatus: statsStatus("2026-12-21T02:20:01.094359+00:00") })], error: null });
      games();
      normalizationLookupMock.mockResolvedValueOnce({ data: null, error: { code: "PGRST200",
        message: "Could not find a relationship between 'nhl_api_game_normalization_status' and 'nhl_api_game_payloads_raw' in the schema cache" } });
      const missing = await run(bothExamples);
      expect(scopeOf(missing.props, underlyingRoute)).toEqual([{ gameId: 2026020578, label: "TBL\u2013DET", verdict: "unverified", at: null }]);
      expect(scopeOf(missing.props, statsRoute)).toEqual([{ gameId: 2026020579, label: "LA\u2013BUF", verdict: "verified",
        at: "2026-12-21T02:20:01.094359+00:00" }]);
      expect(missing.html).toContain("LA\u2013BUF (2026020579): Recovered at 12/20/2026, 9:20:01 PM EST (verified).");
      expect(missing.html).not.toContain("2026020578): Recovered");
      expect(missing.res.body.sources.recovery).toEqual({ lookups: 2, errors: ["nhl_api_game_normalization_status lookup unavailable"] });

      games();
      normalizationLookupMock.mockResolvedValueOnce({ data: [normalizationRow({ pbp: { id: 9001, heads: [] }, shift: { id: 9002, heads: [] } })], error: null });
      const empty = await run(bothExamples);
      expect(scopeOf(empty.props, underlyingRoute)[0].verdict).toBe("unverified");
      expect(scopeOf(empty.props, statsRoute)[0].verdict).toBe("verified");
    });

    it("fails closed on a lookup timeout or error, keeping receipt-only completion distinct from a recovery time", async () => {
      const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
      gamesLookupMock.mockRejectedValueOnce(timeout);
      normalizationLookupMock.mockResolvedValueOnce({ data: null, error: { message: "canceling statement due to statement timeout" } });
      const { res, props, html } = await run(bothExamples);
      expect(res.statusCode).toBe(200);
      expect(resendSendMock).toHaveBeenCalled();
      expect(html).toContain("2026020579: Completion verified by the receipt at 12/20/2026, 9:20:02 PM EST; no recorded completion time.");
      // The underlying-stats failure has no later success (its repair receipt is truncated), so it stays a FAIL card with no claim.
      expect(html).not.toContain("2026020578: Recovered");
      expect(html).not.toContain("(verified");
      expect(scopeOf(props, statsRoute)[0]).toMatchObject({ label: null, verdict: "receipt" });
    });

    it("issues no lookup and claims nothing when the audit window read is incomplete", async () => {
      const { res, props, html } = await run(bothExamples, { complete: false });
      expect(res.body.sources.audit.complete).toBe(false);
      expect(gamesLookupMock).not.toHaveBeenCalled();
      expect(normalizationLookupMock).not.toHaveBeenCalled();
      expect(props.summary.recoveryLookups).toBe(0);
      expect(html).not.toContain("(verified");
      expect(html).not.toContain("Completion verified");
    });

    it("reads the failed games and the one-game batch stamp from truncated previews (R2a)", async () => {
      // Four failed games push the failure receipt past the 4,000-character cut inside failures[]; the id lists close first.
      const failed = [2026020579, 2026020583, 2026020584, 2026020585];
      const body = { success: false, operationStatus: "failure", seasonId: "20262027", message: "Stats backlog processing failed for games that remain pending retry.",
        updatedGameIds: [], completedGames: [], nonRealizedGameIds: [], failedGameIds: failed, quarantinedGameIds: [], deferredGameIds: [],
        pendingRetryGameIds: failed, rowsUpserted: 0, failedRows: 168, attemptedGameIds: failed,
        failures: failed.map((gameId) => ({ kind: "transactional_game_stats_persistence_failure", phase: "persistence_rpc", gameId, requestedRows: 42,
          expectedTeamRows: 2, expectedSkaterRows: 36, expectedGoalieRows: 4, playerIds: Array.from({ length: 40 }, (_, index) => 8470000 + index),
          terminalError: { code: "40P01", message: "deadlock detected" } })) };
      const cut = JSON.stringify(body).slice(0, 3999) + "…";
      expect(cut.indexOf('"pendingRetryGameIds"')).toBeLessThan(cut.indexOf('"failures"'));
      const truncatedFailure = { job_name: statsRoute, run_time: "2026-12-21T02:00:02.833Z", status: "failure",
        details: { method: "GET", url: `${statsRoute}?count=4`, statusCode: 500, responseTruncated: true, response: cut } };
      const single = { ...underlyingSuccess, details: { ...underlyingSuccess.details, response: JSON.stringify({ ...underlyingBody,
        summaryBatches: [{ completedAt: "2026-12-21T09:35:30.110Z", gameIds: [2026020578] }] }).slice(0, 3999) + "…" } };
      gamesLookupMock.mockResolvedValueOnce({ data: [
        gameRow(2026020578, "TBL", "DET", { underlying_stats_summary_status: summaryStatus }),
        ...failed.map((id) => gameRow(id, "LA", "BUF", { statsUpdateStatus: statsStatus("2026-12-21T02:20:01.094359+00:00") }))], error: null });
      normalizationLookupMock.mockResolvedValueOnce({ data: [normalizationRow()], error: null });

      const { props, html } = await run([truncatedFailure, statsSuccess("2026-12-21T02:20:02.100Z", failed), underlyingFailure, single]);

      expect(scopeOf(props, statsRoute).map((scope: any) => scope.gameId)).toEqual(failed);
      expect(gamesLookupMock.mock.calls[0][0].ids).toEqual([2026020578, ...failed]);
      expect(html).toContain("TBL–DET (2026020578): Recovered at 12/21/2026, 4:35:30 AM EST (verified).");
      expect(html).not.toContain("verified batch completion");
    });

    it("leaves the headline, grouping and receipt counts unchanged whatever the proofs say", async () => {
      gamesLookupMock.mockResolvedValueOnce({ data: [
        gameRow(2026020578, "TBL", "DET", { underlying_stats_summary_status: summaryStatus }),
        gameRow(2026020579, "LA", "BUF", { statsUpdateStatus: statsStatus("2026-12-21T02:20:01.094359+00:00") })], error: null });
      normalizationLookupMock.mockResolvedValueOnce({ data: [normalizationRow()], error: null });
      const verified = await run(bothExamples);
      const unverified = await run(bothExamples);
      const shape = ({ props, html }: { props: any; html: string }) => ({
        headline: html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1],
        audits: props.audits.map((row: any) => `${row.jobName}|${row.status}|${row.runTimeDisplay}`),
        counts: props.summary.failedReceiptsByJob, ungrouped: props.summary.ungroupedFailures,
        omitted: props.summary.omittedFailureObservations,
        sections: Array.from(html.matchAll(/<h2[^>]*>([^<]*)</g), (match) => match[1]),
      });
      expect(scopeOf(verified.props, statsRoute)[0].verdict).toBe("verified");
      expect(scopeOf(unverified.props, statsRoute)[0].verdict).not.toBe("verified");
      expect(shape(verified)).toEqual(shape(unverified));
    });
  });

  describe("per-job failed receipt counts (12-20 report shape)", () => {
    const at = (start: string, stepMinutes: number, count: number) =>
      Array.from({ length: count }, (_, index) => new Date(Date.parse(start) + index * stepMinutes * 60_000).toISOString());
    const audit = (job: string, url: string, runTime: string, status: string, statusCode: number, error?: string) =>
      ({ job_name: job, run_time: runTime, status, details: { method: "POST", url, statusCode, ...(error ? { error } : {}) } });
    const starter = "/api/internal/starter-board";
    const lines = "/api/v1/db/update-line-sources";
    const fantrax = "/api/internal/fantrax-sync";
    const ccc = "/api/v1/db/update-lines-ccc";
    const yahoo = "/api/v1/db/update-yahoo-players";
    const fantraxHours = at("2026-12-19T14:17:00.000Z", 60, 23);
    const rows = [
      ...at("2026-12-19T16:56:00.000Z", 34, 34).map((time) => audit(starter, starter, time, "failure", 503, "Starter Board dispatch unavailable")),
      audit(starter, starter, "2026-12-20T12:40:00.000Z", "success", 200),
      ...at("2026-12-19T20:01:00.000Z", 13, 16).map((time) => audit(lines, `${lines}?source=gamedaylines`, time, "failure", 422, "Invalid or mixed goalie capture")),
      ...at("2026-12-19T20:07:00.000Z", 13, 16).map((time) => audit(lines, `${lines}?source=ccc`, time, "failure", 422, "Invalid or mixed goalie capture")),
      audit(lines, `${lines}?source=gamedaylines`, "2026-12-20T03:30:00.000Z", "success", 200),
      audit(lines, `${lines}?source=ccc`, "2026-12-20T03:31:00.000Z", "success", 200),
      ...fantraxHours.filter((_, index) => ![1, 3, 5].includes(index)).map((time) => audit(fantrax, fantrax, time, "failure", 200)),
      ...[1, 3, 5].map((index) => audit(fantrax, fantrax, fantraxHours[index], "success", 200)),
      ...at("2026-12-20T02:40:00.000Z", 2, 8).map((time) => audit(ccc, ccc, time, "failure", 422, "Invalid or mixed goalie capture")),
      audit(ccc, ccc, "2026-12-20T02:58:00.000Z", "success", 200),
      // Raw "failure" (HTTP 207) that the report classifies as an ownership-only unknown: counted in neither list.
      { job_name: yahoo, run_time: "2026-12-20T08:40:48.000Z", rows_affected: 1624, status: "failure",
        details: { method: "GET", url: yahoo, statusCode: 207, response: {
          success: false, status: "partial", completeSnapshot: false, gameId: 477,
          sourceRows: 1624, succeeded: 1624, rowsUpserted: 1624,
          failedRows: 0, providerOmitted: 0, deferredRows: 0, errorCategory: null,
          omitted: 1038, ownershipOmitted: 1038, ownershipHistoryUpserted: 586,
          ownershipDiagnostics: { observed: 586, unavailable: 1038, shapeCounts: { absent: 1038, invalid: 0, unrecognized: 0 } },
          sheetExport: { attempted: false, succeeded: false, reason: "incomplete_player_receipt" } } } },
    ];
    const run = async (render = false) => {
      vi.setSystemTime(new Date("2026-12-20T13:00:48.293Z"));
      readFileMock.mockResolvedValue("```json\n" + JSON.stringify([
        { jobid: 106, jobname: "update-yahoo-players", schedule: "40 8 * * *", active: true, method: "GET", route: yahoo },
      ]) + "\n```");
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: rows, error: null });
      if (render) {
        const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
        cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
      }
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      return { res, props: cronAuditEmailMock.mock.calls.at(-1)![0] };
    };

    it("counts failed receipts per displayed job, and the lists sum to auditFailures", async () => {
      const { res, props } = await run();
      expect(res.body.counts).toMatchObject({ auditFailures: 94, omittedFailureObservations: 89 });
      expect(props.audits.filter((row: any) => row.status === "failure")).toHaveLength(5);
      expect(props.audits.find((row: any) => row.jobName === "update-yahoo-players").status).toBe("unknown");
      expect(props.summary.failedReceiptsByJob).toEqual([
        { jobName: starter, failed: 34, firstAt: "2026-12-19T16:56:00.000Z", lastAt: "2026-12-20T11:38:00.000Z" },
        { jobName: lines, failed: 32, firstAt: "2026-12-19T20:01:00.000Z", lastAt: "2026-12-19T23:22:00.000Z" },
        { jobName: fantrax, failed: 20, firstAt: "2026-12-19T14:17:00.000Z", lastAt: "2026-12-20T12:17:00.000Z" },
        { jobName: ccc, failed: 8, firstAt: "2026-12-20T02:40:00.000Z", lastAt: "2026-12-20T02:54:00.000Z" },
      ]);
      expect(props.summary.ungroupedFailures).toEqual([]);
      const listed = [...props.summary.failedReceiptsByJob, ...props.summary.ungroupedFailures];
      expect(listed.reduce((total: number, entry: any) => total + entry.failed, 0)).toBe(res.body.counts.auditFailures);
      expect(listed.map((entry: any) => entry.jobName)).not.toContain(yahoo);
      expect(listed.map((entry: any) => entry.jobName)).not.toContain("update-yahoo-players");
      // No failed game in a proof family (Starter Board and line sources have none): zero lookups.
      expect(props.summary.recoveryProofs).toEqual([]);
      expect(props.summary.recoveryLookups).toBe(0);
      expect(gamesLookupMock).not.toHaveBeenCalled();
      expect(normalizationLookupMock).not.toHaveBeenCalled();
    });

    it("renders receipt counts, an exact repeat itemization and a recovery caveat", async () => {
      await run(true);
      const html = renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react);
      expect(html).toContain("94 failed audit receipts");
      expect(html).toContain("20 failed receipts in 24 h (first 12/19/2026, 9:17:00 AM EST)");
      expect(html).toContain("34 failed receipts · last failed 12/20/2026, 6:38:00 AM EST · last success 12/20/2026, 7:40:00 AM EST · Later run succeeded; recovery unverified.");
      expect(html).toContain("32 failed receipts · last failed 12/19/2026, 6:22:00 PM EST · last success 12/19/2026, 10:31:00 PM EST · Later run succeeded; recovery unverified.");
      expect(html).toContain("8 failed receipts · last failed 12/19/2026, 9:54:00 PM EST · last success 12/19/2026, 9:58:00 PM EST · Later run succeeded; recovery unverified.");
      expect(html).toContain(
        `Repeat failures included above: ${starter} 33, ${lines} 30, ${fantrax} 19, ${ccc} 7.`);
      expect(html).toContain("A later success does not show that the failed work was redone; queue-backed jobs may have dropped it.");
      expect(html).not.toContain("omitted from the job groups");
      expect(html).not.toContain("Recovery status unknown");
      expect(html).not.toContain("belong to jobs not shown above");
      expect(html).not.toContain("(2×)");
      expect(html).not.toContain(" · OK ");
      // Unchanged: the section title and the headline rule.
      expect(html).toContain("Recovered since failing");
      expect(html).toContain("Failures need attention.");
    });

    it("keys a pg_cron job's latest and earlier failures to one card without counting one route twice", async () => {
      readFileMock.mockResolvedValue("```json\n" + JSON.stringify([
        { jobid: 901, jobname: "update-teams", schedule: "0 * * * *", active: true, method: "GET", route: "/api/v1/db/update-teams" },
      ]) + "\n```");
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: ["10:00:01", "11:00:01", "12:00:01"].map((time) => ({ job_name: "update-teams", run_time: `2026-03-20T${time}.000Z`, status: "failure",
        details: { method: "GET", url: "/api/v1/db/update-teams", statusCode: 500, error: "teams failed" } })), error: null });
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      expect(props.audits.filter((row: any) => row.status === "failure").map((row: any) => row.jobName)).toEqual(["update-teams", "update-teams"]);
      expect(props.summary.failedReceiptsByJob).toEqual([{ jobName: "update-teams", failed: 3, firstAt: "2026-03-20T10:00:01.000Z", lastAt: "2026-03-20T12:00:01.000Z" }]);
      expect(props.summary.ungroupedFailures).toEqual([]);
      expect(res.body.counts).toMatchObject({ auditFailures: 3, omittedFailureObservations: 1 });
      const html = renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react);
      expect(html.match(/>update-teams</g)).toHaveLength(1);
      expect(html).toContain("3 failed receipts in 24 h (first 3/20/2026, 6:00:01 AM EDT)");
      expect(html).not.toContain(" routes");
      expect(html).toContain("Repeat failures included above: update-teams 1.");
    });

    it("lists receipts beyond the alert cap as ungrouped, still summing to auditFailures", async () => {
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      const failures = Array.from({ length: 10 }, (_, index) => ({ job_name: `failed-${index}`, run_time: "2026-03-20T10:00:00.000Z", status: "failure", details: { method: "POST", url: `/extra/${index}`, error: `failure ${index}` } }));
      cronJobAuditSelectMock.mockResolvedValue({ data: [...failures, ...[0, 9].map((index) => ({ ...failures[index], run_time: "2026-03-20T10:30:00.000Z" }))], error: null });
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      cronAuditEmailMock.mockImplementationOnce((props: any) => createElement(CronAuditEmail, props));
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      const grouped = props.summary.failedReceiptsByJob;
      const ungrouped = props.summary.ungroupedFailures;
      expect(grouped).toHaveLength(8);
      expect(ungrouped).toHaveLength(2);
      expect([...grouped, ...ungrouped].reduce((total: number, entry: any) => total + entry.failed, 0)).toBe(res.body.counts.auditFailures);
      expect(res.body.counts.auditFailures).toBe(12);
      const html = renderToStaticMarkup(resendSendMock.mock.calls.at(-1)![0].react);
      const shown = new Set(grouped.map((entry: any) => entry.jobName));
      expect(html).toContain(`${ungrouped.reduce((total: number, entry: any) => total + entry.failed, 0)} failed receipts belong to jobs not shown above: `);
      for (const entry of ungrouped) expect(html).toContain(`${entry.jobName} ${entry.failed}`);
      expect(ungrouped.every((entry: any) => !shown.has(entry.jobName))).toBe(true);
      expect(html).not.toContain("Recovery status unknown");
    });
  });

  it("puts failures ahead of eight newer unknown routes and reports omitted failure detail counts", async () => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const failures = Array.from({ length: 10 }, (_, index) => ({ job_name: `failed-${index}`, run_time: "2026-03-20T10:00:00.000Z", status: "failure", details: { method: "POST", url: `/extra/${index}`, error: `failure ${index}` } }));
    const unknown = Array.from({ length: 8 }, (_, index) => ({ job_name: `unknown-${index}`, run_time: "2026-03-20T12:05:00.000Z", status: "unknown", details: { method: "POST", url: `/unknown/${index}` } }));
    cronJobAuditSelectMock.mockResolvedValue({ data: [...unknown, ...failures], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const props = cronAuditEmailMock.mock.calls[0][0];
    expect(props.audits.filter((row: any) => row.status === "failure")).toHaveLength(8);
    expect(props.summary.omittedFailureObservations).toBe(2);
    expect(res.body.counts).toMatchObject({ auditFailures: 10, omittedFailureObservations: 2 });
  });

  it("retains failure details for distinct forecast operations sharing a path", async () => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [1, 3].map((horizon) => ({ job_name: "forecast", run_time: "2026-03-20T12:00:00.000Z", status: "failure", details: { method: "POST", url: `/api/v1/game-predictions/forecast?horizonDays=${horizon}`, error: `h${horizon} failed` } })), error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const failures = cronAuditEmailMock.mock.calls[0][0].audits.filter((row: any) => row.status === "failure");
    expect(failures.map((row: any) => row.reason).sort()).toEqual(["h1 failed", "h3 failed"]);
    expect(res.body.counts.omittedFailureObservations).toBe(0);
  });

  it.each([
    { rowsAffected: 0, rowsVerified: 40, rowsPruned: 0, idempotentGames: 1 },
    { rowsAffected: 40, rowsVerified: 40, rowsPruned: 0, idempotentGames: 0 },
    { rowsAffected: 0, rowsVerified: 0, rowsPruned: 3, idempotentGames: 0 },
  ])("keeps verified/idempotent/mixed shift runs productive: %j", async (metrics) => {
    readFileMock.mockResolvedValue("SELECT cron.schedule('update-shift-charts','0 12 * * *',$$select net.http_get(url:='https://fhfhockey.com/api/v1/db/shift-charts');$$);");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "update-shift-charts", run_time: "2026-03-20T12:01:00.000Z", status: "success", rows_affected: metrics.rowsAffected,
      details: { method: "GET", url: "/api/v1/db/shift-charts", response: { success: true, operationStatus: "warning", ...metrics, preseasonShiftSkips: [{ gameId: 2026010056 }] } } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ jobsOkLast: 1, auditUnknown: 0 });
    expect(cronAuditEmailMock.mock.calls[0][0].audits[0].lastKnownSuccessDisplay).not.toBeNull();
  });

  it("keeps generic zero-row successes productive", async () => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:01.000Z", status: "success", rows_affected: 0,
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", response: { success: true, rowsUpserted: 0 } } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts.jobsOkLast).toBe(1);
  });

  it.each(["complete", "incomplete"])("checks the latest recurring slot with %s telemetry", async (coverage) => {
    readFileMock.mockResolvedValue("SELECT cron.schedule('recurring-lines','*/25 * * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/db/update-line-combinations?count=10');$$);");
    cronJobReportSelectMock.mockResolvedValue(coverage === "complete" ? { data: [], error: null } : { data: null, error: { message: "statement timeout" } });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "recurring-lines", run_time: "2026-03-19T12:25:01.000Z", status: "success",
      details: { method: "POST", url: "/api/v1/db/update-line-combinations?count=10", response: { rowsUpserted: 10 } } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts.jobsOkLast).toBe(0);
    expect(res.body.counts[coverage === "complete" ? "jobsMissingLast" : "jobsUnknownLast"]).toBe(1);
    const job = cronAuditEmailMock.mock.calls[0][0].audits[0];
    expect(job.reason).toContain("2026-03-20T12:00:00.000Z");
    expect(job.reason).toContain("five-minute");
    expect(job.runTimeDisplay).toContain("2026-03-19T12:25:01.000Z");
  });

  it("uses the previous required recurring slot during the explicit completion grace", async () => {
    vi.setSystemTime(new Date("2026-03-20T12:03:00.000Z"));
    readFileMock.mockResolvedValue("SELECT cron.schedule('recurring-lines','*/25 * * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/db/update-line-combinations?count=10');$$);");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "recurring-lines", run_time: "2026-03-20T11:50:01.000Z", status: "success",
      details: { method: "POST", url: "/api/v1/db/update-line-combinations?count=10", response: { rowsUpserted: 10 } } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts.jobsOkLast).toBe(1);
  });

  it("retains an earlier recurring failure after the latest slot recovers", async () => {
    readFileMock.mockResolvedValue("SELECT cron.schedule('recurring-lines','*/25 * * * *',$$select net.http_post(url:='https://fhfhockey.com/api/v1/db/update-line-combinations?count=10');$$);");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      { job_name: "recurring-lines", run_time: "2026-03-20T11:50:01.000Z", status: "failure", details: { method: "POST", url: "/api/v1/db/update-line-combinations?count=10", error: "earlier failure" } },
      { job_name: "recurring-lines", run_time: "2026-03-20T12:00:01.000Z", status: "success", details: { method: "POST", url: "/api/v1/db/update-line-combinations?count=10", response: { rowsUpserted: 10 } } },
    ], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts.jobsOkLast).toBe(1);
    expect(cronAuditEmailMock.mock.calls[0][0].audits.some((row: any) => row.reason === "earlier failure")).toBe(true);
    expect(resendSendMock.mock.calls[0][0].subject).not.toContain("✅");
  });

  it("preserves failure and skip identities when mixed with a newer unknown observation", async () => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const route = "/api/v1/game-predictions/forecast";
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      { job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:00.000Z", status: "success", details: { method: "POST", url: "/api/v1/db/run-projection-v2", response: { rowsUpserted: 42 } } },
      { job_name: "forecast", run_time: "2026-03-20T11:50:00.000Z", status: "failure", details: { method: "POST", url: `${route}?horizonDays=1`, error: "h1 failed" } },
      { job_name: "forecast", run_time: "2026-03-20T12:05:00.000Z", status: "unknown", details: { method: "POST", url: `${route}?horizonDays=1` } },
      { job_name: "forecast", run_time: "2026-03-20T12:03:00.000Z", status: "success", details: { method: "POST", url: `${route}?horizonDays=3`, response: { success: true, result: { processedGames: 0, skippedGames: 2 } } } },
    ], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const extra = cronAuditEmailMock.mock.calls[0][0].audits.slice(1);
    expect(extra).toHaveLength(2);
    expect(extra[0]).toMatchObject({ status: "failure", reason: "h1 failed", route: `${route}?horizonDays=1` });
    expect(extra[1]).toMatchObject({ status: "unknown", route: `${route}?horizonDays=3`, lastKnownSuccessDisplay: null });
    expect(extra[1].missingObservationWarnings).toContain("Operation was skipped or produced no output; successful HTTP execution does not establish data refresh.");
    expect(res.body.counts).toMatchObject({ auditFailures: 1, auditUnknown: 2, jobsOkLast: 1, omittedFailureObservations: 0 });
  });

  it("explains truncated producer receipts and retains visible timing provenance and operation budget", async () => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "run-rolling-forge-pipeline", run_time: "2026-03-20T12:00:01.000Z", status: "failure",
      details: { method: "GET", url: "/api/v1/db/run-rolling-forge-pipeline", statusCode: 500,
        timing: { startedAt: "2026-03-20T11:58:18.000Z", endedAt: "2026-03-20T12:00:01.000Z", durationMs: 103000, timer: "01:43", source: "audit" },
        response: '{"success":false,"runtimeBudget":{"budgetMs":210000},"termination":{"state":"stopped_on_blocking_failure"},"dependencyContract":{"stages":[…' },
    }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const row = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.find((row: any) => row.jobName === "run-rolling-forge-pipeline");
    expect(row).toMatchObject({ status: "failure", durationMs: 103000, timingProvenance: "Route audit timing receipt", runtimeBudgetMs: 210000, repositoryLimitMs: 240000 });
    expect(row.reason).toContain("stopped on blocking failure");
    expect(row.reason).toContain("root cause unavailable");
    expect(row.reason).not.toContain('"dependencyContract"');
  });


  describe("rolling FORGE HTTP 207 receipts", () => {
    const name = "run-rolling-forge-pipeline";
    const url = "/api/v1/db/" + name;
    const first = { stageId: "projection_execution", stepId: "goalie", code: "source_rejected", statusCode: 400 };
    const stop = { stageId: "projection_execution", code: "attempts_exhausted" };
    const blocked = { state: "stopped_on_blocking_failure", resumeRequired: false };
    const body = { success: false, failureSummary: { failedStepCount: 0,
      firstFailure: { ...stop, stepId: null, statusCode: 207, error: "Earlier invocations failed" },
      terminalStop: stop, degradedSteps: [] }, termination: blocked };

    async function show(details: Record<string, unknown>, status = "failure", rows: number | null = null) {
      readFileMock.mockResolvedValue("```json\n" + JSON.stringify([
        { jobid: 10001, jobname: name, method: "POST", route: url, active: true, schedule: "0 12 * * *" },
      ]) + "\n```");
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: name, status, rows_affected: rows,
        run_time: "2026-03-20T12:00:01.000Z", details: { method: "POST", url, statusCode: 207, ...details },
      }], error: null });
      const report = createMockRes();
      await handler({ method: "GET" } as any, report);
      expect(report.statusCode).toBe(200);
      const props = cronAuditEmailMock.mock.calls.at(-1)![0];
      return { row: props.audits[0], counts: report.body.counts, props };
    }

    it.each([
      [4000, false], [4001, false], [9600, false], [9600, true],
    ] as const)("keeps the failed stage for a %i-character writer response (legacy %s)", async (size, legacy) => {
      const full = { ...body, dependencyContract: "" };
      full.dependencyContract = "x".repeat(size - JSON.stringify({ ...full,
        finalAudit: { owner: "withCronJobAudit", status: "persisted" } }).length);
      const output = createMockRes();
      await withCronJobAudit(async (_req, res) => res.status(207).json(full), {
        jobName: name, includeFinalAuditReceipt: true,
      })({ method: "POST", url } as any, output);
      const stored = structuredClone(cronJobAuditInsertMock.mock.calls.at(-1)![0]);
      expect(JSON.stringify(output.body)).toHaveLength(size);
      expect(stored.details.responseTruncated).toBe(size > 4000);
      if (legacy) delete stored.details.responseOutcome;
      const { row, counts } = await show(stored.details, stored.status);
      expect(row).toMatchObject({ status: "failure", failureStage: "projection_execution",
        reason: "projection_execution (attempts_exhausted) [HTTP 207]", rowsUpserted: null, rowsAffected: null });
      expect(counts).toMatchObject({ jobsOkLast: 0, jobsFailingLast: 1 });
    });

    it.each(["projection_execution", "downstream_projection_consumers"])("retains the first child before a later %s stop", async (stageId) => {
      const responseOutcome = { success: false, termination: blocked, failureSummary: {
        firstFailure: { ...first, error: "untrusted raw child error" }, terminalStop: { ...stop, stageId },
      } };
      const { row, props } = await show({ response: '{"success":false,"pipeline":[…', responseTruncated: true, responseOutcome });
      expect(row).toMatchObject({ status: "failure", failureStage: first.stageId, rowsUpserted: null });
      expect(row.reason).toContain("projection_execution/goalie (source_rejected) [HTTP 400]");
      expect(row.reason).toContain(stageId + " (attempts_exhausted)");
      expect(row.reason).not.toContain("untrusted raw child error");
      const { CronAuditEmail } = await vi.importActual<typeof import("components/CronReportEmail/CronAuditEmail")>("components/CronReportEmail/CronAuditEmail");
      const html = renderToStaticMarkup(createElement(CronAuditEmail, props));
      expect(html).toContain("projection_execution/goalie (source_rejected) [HTTP 400]");
      expect(html).not.toContain("untrusted raw child error");
    });

    it.each([
      '{"success":false,"failureSummary":{"firstFailure":{"stageId":"projection_execution","code":"source_rejected"},',
      '{"success":false,"graph":{"failureSummary":{"firstFailure":{"stageId":"projection_execution"}},"termination":{},',
      '{"success":true,"failureSummary":{"firstFailure":{"stageId":"projection_execution"}},"termination":{},',
      '{"success":false,"failureSummary":{"firstFailure":{"stageId":"unsafe child detail"}},"termination":{},',
      '{"success":false,"failureSummary":{"firstFailure":null,"firstFailure":{"stageId":"projection_execution"}},"termination":{},',
    ])("refuses a broken, nested, contradictory or unsafe preview member %#", async (prefix) => {
      const { row } = await show({ response: prefix.padEnd(3999, "x") + "…", responseTruncated: true });
      expect(row).toMatchObject({ status: "failure", rowsUpserted: null, rowsAffected: null });
      expect(row.failureStage).toBeUndefined();
      expect(row.reason).toMatch(/root cause (?:is )?unavailable/);
      expect(row.reason).not.toContain("unsafe child detail");
    });

    it("prefers the structured outcome over a conflicting cut preview and preserves a planned continuation", async () => {
      const preview = JSON.stringify({ ...body, padding: "x".repeat(5000) }).slice(0, 3999) + "…";
      const failed = await show({ response: preview, responseTruncated: true, responseOutcome: {
        success: false, failureSummary: { firstFailure: first, terminalStop: null }, termination: blocked,
      } });
      expect(failed.row.reason).toBe("projection_execution/goalie (source_rejected) [HTTP 400]");
      const continued = await show({ response: preview, responseTruncated: true, responseOutcome: {
        success: true, termination: { state: "continuation_required", resumeRequired: true },
      } }, "continued");
      expect(continued.row.status).toBe("continued");
      expect(continued.row.failureStage).toBeUndefined();
      expect(continued.row.reason).not.toMatch(/attempts_exhausted|malformed/);
    });

    it.each([url, null])("withholds success for an ambiguous 207 despite serving evidence (URL %s)", async (receiptUrl) => {
      readForgeServingHealthMock.mockResolvedValueOnce({ status: "ok", servedRun: { servable: true } });
      const { row, counts } = await show({ url: receiptUrl, response: { success: true, rowsUpserted: 91 } }, "success", 91);
      expect(row.reason).toContain("HTTP 207 alone cannot confirm completion");
      expect(row).toMatchObject({ status: "unknown", rowsAffected: null, rowsUpserted: null, lastKnownSuccessDisplay: null });
      expect(counts).toMatchObject({ jobsOkLast: 0, jobsUnknownLast: 1, auditSuccesses: 0 });
    });

    it("keeps an intact HTTP 200 completion healthy and ignores conflicting fallback telemetry", async () => {
      const { row, counts } = await show({ statusCode: 200, response: { success: true }, responseOutcome: body }, "success");
      expect(row).toMatchObject({ status: "success", statusCode: 200 });
      expect(row.failureStage).toBeUndefined();
      expect(counts).toMatchObject({ jobsOkLast: 1, jobsFailingLast: 0, auditSuccesses: 1 });
    });

    it("keeps a malformed response unknown without assigning it a success or a failure", async () => {
      const { row, counts } = await show({ response: '{"success":true,"incomplete":' }, "success", 99);
      expect(row).toMatchObject({ status: "unknown", rowsAffected: null, rowsUpserted: null, lastKnownSuccessDisplay: null });
      expect(row.failureStage).toBeUndefined();
      expect(counts).toMatchObject({ jobsUnknownLast: 1, auditFailures: 0, auditSuccesses: 0 });
    });

    it("requires a failed audit and the exact writer cutoff for a legacy summary", async () => {
      const preview = JSON.stringify({ ...body, padding: "x".repeat(5000) }).slice(0, 3999) + "…";
      for (const details of [{ response: preview }, { response: preview.slice(1), responseTruncated: true },
        { response: preview, responseTruncated: true, responseOutcome: {} }]) {
        const { row } = await show(details);
        expect(row.status).toBe("failure");
        expect(row.failureStage).toBeUndefined();
        expect(row.reason).not.toContain("attempts_exhausted");
      }
      const { row } = await show({ response: preview, responseTruncated: true }, "success");
      expect(row.status).toBe("unknown");
      expect(row.failureStage).toBeUndefined();
    });

    it("retains the terminal stop when the first failure is absent", async () => {
      const { row } = await show({ response: { success: false, failureSummary: { firstFailure: null, terminalStop: stop } } });
      expect(row).toMatchObject({ status: "failure", failureStage: stop.stageId,
        reason: "projection_execution (attempts_exhausted)" });
    });

    it.each(["verified", "short", "mismatch", "prior", "dry-run", "parent-dry", "failed-operations",
      "missing-audit", "cut", "failed-stage", "duplicate", "stage-dry", "step-dry", "invalid-failures",
      "error-count", "stage-error", "step-skipped"])(
      "only describes verified child output under a failed parent (%s)", async (mode) => {
        const stage = { id: "projection_input_ingest", status: mode === "failed-stage" ? "failure" : "success",
          completedEarlier: mode === "prior", dryRun: mode === "stage-dry", error: mode === "stage-error" ? "rejected" : null,
          steps: [{
            id: "ingest-projection-inputs", route: "/api/v1/db/ingest-projection-inputs", statusCode: 200, status: "success",
            dryRun: mode === "step-dry", skipped: mode === "step-skipped",
            summary: { success: true, rowsUpserted: 7, rowsVerified: mode === "short" ? 6 : mode === "mismatch" ? 8 : 7,
              dryRun: mode === "dry-run", failedRows: mode === "failed-operations" ? 1 : mode === "invalid-failures" ? "1" : 0,
              errors: mode === "error-count" ? { count: 1 } : [],
              finalAudit: mode === "missing-audit" ? null : { status: "persisted" } },
          }] };
        const response = { ...body, dryRun: mode === "parent-dry", stages: mode === "duplicate" ? [stage, stage] : [stage] };
        const { row, counts } = await show({ response, responseTruncated: mode === "cut" }, "failure", 7);
        expect(row).toMatchObject({ status: "failure", rowsAffected: null, rowsUpserted: null, lastKnownSuccessDisplay: null });
        expect(counts).toMatchObject({ jobsFailingLast: 1, jobsOkLast: 0, totalRowsUpserted: 0 });
        if (mode === "verified") expect(row.reason).toContain("Verified partial output from ingest-projection-inputs (7 upserts)");
        else expect(row.reason).not.toContain("Verified partial output");
      });
  });

  it("reports retained rolling FORGE terminal failure without inferring writes", async () => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "run-rolling-forge-pipeline", run_time: "2026-03-20T12:00:01.000Z", status: "failure",
      details: { method: "GET", url: "/api/v1/db/run-rolling-forge-pipeline", statusCode: 207,
        response: '{"success":false,"pipeline":[…', responseTruncated: true,
        responseOutcome: { success: false, termination: { state: "stopped_on_blocking_failure" },
          rowsUpserted: 99,
          failureSummary: {
            firstFailure: { stageId: "upstream_skater_sources", stepId: "nst", statusCode: 207, error: "NST handoff missing" },
            terminalStop: { stageId: "upstream_skater_sources", code: "nst_persistence_unconfirmed" },
          },
        },
      },
    }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const row = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.find(
      (candidate: any) => candidate.jobName === "run-rolling-forge-pipeline");
    expect(row).toMatchObject({
      status: "failure", rowsUpserted: null, failedRows: null,
      reason: "upstream_skater_sources/nst (nst_persistence_unconfirmed) [HTTP 207]",
    });
    expect(row.missingObservationWarnings).toContain(
      "The audit recorded a failure. The incomplete preview cannot verify durable output.");
  });

  it("uses retained responseOutcome failures when the response preview is truncated", async () => {
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "ingest-projection-inputs", run_time: "2026-03-20T12:00:01.000Z", status: "failure",
      details: { method: "POST", url: "/api/v1/db/ingest-projection-inputs", statusCode: 500,
        response: '{"success":false,"results":[…',
        responseTruncated: true,
        responseOutcome: { success: false, error: "INVALID_PROJECTION_RAW_SHIFT_ROWS", rowsUpserted: 0,
          errors: { count: 15, sample: [{ gameId: 2026010056, date: "2026-09-26", message: "duplicate raw interval" }] } } },
    }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    const row = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.find((row: any) => row.jobName === "ingest-projection-inputs");
    expect(row).toMatchObject({ status: "failure", reason: "INVALID_PROJECTION_RAW_SHIFT_ROWS", rowsUpserted: null, failedRows: null });
    expect(row.failedRowSamples).toEqual(["date: 2026-09-26 | game: 2026010056 | duplicate raw interval"]);
  });

  it("uses retained responseOutcome failed preflight gates without claiming missing tail metrics", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:01.000Z", status: "failure",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", response: '{"success":false,"pipeline":[…',
        responseOutcome: { success: false, error: "Preflight freshness checks failed.", preflight: {
          status: "FAIL", gateCount: 10, failedGateCount: 3,
          failedGates: [{ gate_key: "skater_derived_freshness", status: "FAIL", detail: "six teams missing recent rows" },
            { gate_key: "projection_derived_v2", status: "FAIL", detail: "player_latest=none" },
            { gate_key: "stale_goalie_game_rows", status: "FAIL", detail: "five teams missing goalie rows" }] } } },
    }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    const row = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.find((row: any) => row.jobName === "run-forge-projection-v2");
    expect(row.reason).toBe("Preflight freshness checks failed.");
    expect(row.failedRowSamples).toEqual([
      "gate: skater_derived_freshness | six teams missing recent rows",
      "gate: projection_derived_v2 | player_latest=none",
      "gate: stale_goalie_game_rows | five teams missing goalie rows",
    ]);
    expect(row.rowsUpserted).toBeNull();
  });

  it("prefers an intact full response over a conflicting responseOutcome summary", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{
      job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:01.000Z", status: "failure",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2",
        response: { success: false, error: "complete original failure", errors: ["complete witness"] },
        responseOutcome: { success: false, error: "conflicting summary", errors: { sample: ["summary witness"] } } },
    }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    const row = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.find((row: any) => row.jobName === "run-forge-projection-v2");
    expect(row.reason).toBe("complete original failure");
    expect(row.failedRowSamples).toEqual(["complete witness"]);
  });

  it("prefers a nested failed-stage root cause over generic summary and declaration metadata", async () => {
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:01.000Z", status: "failure",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", response: { success: false, message: "Pipeline failed", pipeline: { stages: [{ message: "declarative contract" }] }, results: [{ status: "success", message: "healthy stage" }, { status: "failed", error: { message: "[NHL] Invalid shift roster for game 2026010001" } }] } } }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    expect((cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.find((row: any) => row.jobName === "run-forge-projection-v2").reason).toBe("[NHL] Invalid shift roster for game 2026010001");
  });

  it("labels empty stats attempts as no output and distinguishes observed success from incomplete schedule health", async () => {
    readFileMock.mockResolvedValue('```json\n' + JSON.stringify([{ jobname: "stats", active: true, method: "GET", schedule: "0 12 * * *", route: "/api/v1/db/cron/update-stats-cron" }]) + '\n```');
    cronJobReportSelectMock.mockResolvedValue({ data: null, error: { message: "statement timeout" } });
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "stats", run_time: "2026-03-20T12:00:01.000Z", status: "success", details: { method: "GET", url: "/api/v1/db/cron/update-stats-cron", durationMs: 483, response: { success: true, attemptedGameIds: [], updatedGameIds: [] } } }], error: null });
    const res = createMockRes(); await handler({ method: "GET" } as any, res);
    const row = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.find((row: any) => row.jobName === "stats");
    expect(row.status).toBe("unknown");
    expect(row.rowsUpserted).toBeNull();
    expect(row.missingObservationWarnings.join(" ")).toContain("skipped or produced no output");
    expect(row.timingProvenance).toContain("scope unverified");
  });

  it("uses a shared 180-second read allowance and reserves 60 seconds under the 240-second repository limit", async () => {
    for (const mock of [cronJobReportSelectMock, cronJobAuditSelectMock]) {
      mock.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 8_000));
        return { data: [], error: null };
      });
    }
    const res = createMockRes();
    const pending = handler({ method: "GET", query: { preview: "json" } } as any, res);
    await vi.advanceTimersByTimeAsync(16_000);
    await pending;
    expect(res.body.sources.cron.complete).toBe(true);
    expect(res.body.sources.audit.complete).toBe(true);
    expect(res.body.window.until).toBe("2026-03-20T12:10:00.000Z");
    expect(res.body.executionBudget).toMatchObject({
      repositoryLimitMs: 240_000, sourceBudgetMs: 180_000, sourceElapsedMs: 16_000,
      sourceDeadlineAt: "2026-03-20T12:13:00.000Z", requestTimeoutMs: 15_000,
      phaseReservesMs: { assemblyAndRender: 20_000, emailDelivery: 20_000, auditAndResponse: 20_000 },
    });
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("completes both core sources in parallel before the shared deadline", async () => {
    const cron = Array.from({ length: 5000 }, (_, id) => ({
      runid: id + 1, jobname: "child-sql", scheduled_time: "2026-03-20T12:00:00.000Z",
      status: "success", sql_text: "SELECT 1;",
    }));
    const audits = Array.from({ length: 6184 }, (_, id) => ({
      job_name: "child-" + id, run_time: "2026-03-20T12:00:00.000Z",
      status: id < 83 ? "failure" : "success", details: null,
    }));
    cronJobReportSelectMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 12_000)); return { data: cron, error: null };
    });
    cronJobAuditSelectMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5_000)); return { data: audits, error: null };
    });
    const res = createMockRes();
    const pending = handler({ method: "GET" } as any, res);
    await vi.advanceTimersByTimeAsync(120_000);
    await pending;
    expect(res.body.executionBudget.sourceElapsedMs).toBe(120_000);
    expect(res.body.sources.cron.complete).toBe(true);
    expect(res.body.sources.audit).toMatchObject({ complete: true, enumerationComplete: true, pages: 7, verificationPages: 7 });
    expect(res.body.counts).toMatchObject({ auditRuns: 6184, auditFailures: 83 });
    expect(res.body.totals.auditFailures).toBe(83);
    expect(resendSendMock.mock.calls[0][0].subject).not.toContain("incomplete telemetry");
  });

  it("retains complete audit observations even when cron history consumes the entire source deadline", async () => {
    const cron = Array.from({ length: 8000 }, (_, id) => ({ runid: id + 1, jobname: "child-sql",
      scheduled_time: "2026-03-20T12:00:00.000Z", status: "success", sql_text: "SELECT 1;" }));
    cronJobReportSelectMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 12_000)); return { data: cron, error: null };
    });
    const res = createMockRes();
    const pending = handler({ method: "GET" } as any, res);
    await vi.advanceTimersByTimeAsync(0);
    // The old serial reader never attempted this source until its budget was gone.
    expect(cronJobAuditSelectMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(180_000);
    await pending;
    expect(res.body.executionBudget.sourceElapsedMs).toBe(180_000);
    expect(res.body.sources.cron).toMatchObject({ complete: false, enumerationComplete: true });
    expect(res.body.sources.audit).toMatchObject({ complete: true, pages: 1, verificationPages: 1 });
    expect(res.body.counts.auditRuns).toBe(1);
    expect(res.body.totalsComplete).toBe(false);
    expect(cronAuditEmailMock.mock.calls.at(-1)?.[0].audits[0])
      .toMatchObject({ status: "unknown", observedExecutionStatus: "success" });
    expect(resendSendMock.mock.calls[0][0].subject).toContain("incomplete telemetry");
  });

  // 2026-10-17 regression: pg_cron job 234 (21:15 UTC) was intentionally
  // disabled, and the Vercel 13:00 UTC report warned that it was missing.
  const reportInventory = (reportJobActive: boolean) => "```json\n" + JSON.stringify([
    { jobid: 234, jobname: "daily-cron-report", schedule: "15 21 * * *", active: reportJobActive, method: "GET", route: "/api/v1/db/cron-report" },
    { jobid: 326, jobname: "rebuild-sustainability-baselines", schedule: "40 10 * * *", active: true, method: "GET", route: "/api/v1/db/sustainability/rebuild-baselines" },
    { jobid: 327, jobname: "update-predictions-sko", schedule: "45 10 * * *", active: true, method: "GET", route: "/api/v1/ml/update-predictions-sko" },
  ]) + "\n```";
  const baselineTimeoutAudit = {
    job_name: "/api/v1/db/sustainability/rebuild-baselines", run_time: "2026-10-17T10:41:10.103Z", status: "failure", rows_affected: 400,
    details: { method: "GET", url: "/api/v1/db/sustainability/rebuild-baselines", statusCode: 500, rowsUpserted: 400,
      timing: { startedAt: "2026-10-17T10:40:00.864Z", endedAt: "2026-10-17T10:41:10.085Z", durationMs: 69221, timer: "01:09", source: "audit" },
      response: JSON.stringify({ success: false, message: "Supabase query error on table=player_totals_unified select=* range=0-999: canceling statement due to statement timeout",
        snapshot_date: "2026-10-17", processed: 400, rowsUpserted: 400, partialWrite: true }) },
  };

  it.each([false, true])("excludes a disabled schedule and still reports an active missing job (job 234 active: %s)", async (reportJobActive) => {
    vi.setSystemTime(new Date("2026-10-17T13:00:30.000Z"));
    readFileMock.mockResolvedValue(reportInventory(reportJobActive));
    cronJobReportSelectMock.mockResolvedValue({ data: [{ jobid: 326, jobname: "rebuild-sustainability-baselines", scheduled_time: "2026-10-17T10:40:00.137Z",
      end_time: "2026-10-17T10:40:00.150Z", status: "succeeded", return_message: "1 row",
      sql_text: "select net.http_get(url:='https://fhfhockey.com/api/v1/db/sustainability/rebuild-baselines');" }], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [baselineTimeoutAudit,
      // Yesterday's Vercel report self-audit is an unscheduled success, not an alert.
      { job_name: "daily-cron-report", run_time: "2026-10-16T13:01:10.000Z", status: "success",
        details: { method: "GET", url: "/api/v1/db/cron-report", statusCode: 200, durationMs: 40_000 } },
    ], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const audits = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits;
    const missing = reportJobActive ? 2 : 1;
    expect(res.body.counts).toMatchObject({ scheduledJobs: reportJobActive ? 3 : 2, jobsFailingLast: 1, jobsMissingLast: missing });
    expect(audits.some((row: any) => row.jobName === "daily-cron-report" && row.observationKind === "scheduled")).toBe(reportJobActive);
    expect(audits.find((row: any) => row.jobName === "update-predictions-sko").missingObservationWarnings)
      .toContain("No cron or audit observation matched this scheduled slot.");
    const baseline = audits.find((row: any) => row.jobName === "rebuild-sustainability-baselines");
    expect(baseline).toMatchObject({ status: "failure", durationMs: 69221 });
    expect(baseline.reason).toContain("canceling statement due to statement timeout");
    expect(resendSendMock.mock.calls[0][0].subject).toBe(`❌ Daily Cron Report — 1 of ${reportJobActive ? 3 : 2} due pg_cron jobs failed at the required slot, ${missing} missing`);
  });

  it("computes UTC daily slots across midnight and the report hour regardless of process timezone", async () => {
    vi.stubEnv("TZ", "America/New_York");
    try {
      vi.setSystemTime(new Date("2026-10-17T13:00:30.000Z"));
      const jobs = [
        { jobname: "evening-utc", schedule: "30 23 * * *", route: "/api/evening", ranAt: "2026-10-16T23:30:04.000Z" },
        { jobname: "after-midnight-utc", schedule: "5 0 * * *", route: "/api/midnight", ranAt: "2026-10-17T00:05:03.000Z" },
        // Today's 13:05 slot has not happened, so yesterday's slot is required.
        { jobname: "after-report-hour", schedule: "5 13 * * *", route: "/api/after", ranAt: "2026-10-16T13:05:02.000Z" },
        // Yesterday's 12:55 receipt is outside the window and cannot fill today's slot.
        { jobname: "before-report-hour", schedule: "55 12 * * *", route: "/api/before", ranAt: "2026-10-16T12:55:01.000Z" },
      ];
      readFileMock.mockResolvedValue("```json\n" + JSON.stringify(jobs.map(({ ranAt: _ranAt, ...job }) => ({ ...job, active: true, method: "GET" }))) + "\n```");
      cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
      cronJobAuditSelectMock.mockResolvedValue({ data: jobs.map((job) => ({ job_name: job.jobname, run_time: job.ranAt, status: "success",
        details: { method: "GET", url: job.route, statusCode: 200, durationMs: 1000, response: { success: true, rowsUpserted: 5 } } })), error: null });
      const res = createMockRes();
      await handler({ method: "GET" } as any, res);
      expect(new Date().getHours()).toBe(9);
      expect(res.body.counts).toMatchObject({ scheduledJobs: 4, jobsOkLast: 3, jobsMissingLast: 1, unscheduledRuns: 0 });
      const audits = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits;
      expect(audits.find((row: any) => row.jobName === "before-report-hour").missingObservationWarnings)
        .toContain("No cron or audit observation matched this scheduled slot.");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("deduplicates identical inventory rows and keeps same-name schedules distinct", async () => {
    const dup = { jobid: 900, jobname: "dup-job", schedule: "0 8 * * *", active: true, method: "GET", route: "/api/dup" };
    const split = [9, 11].map((hour) => ({ jobid: 900 + hour, jobname: "split-job", schedule: `0 ${hour} * * *`, active: true, method: "GET", route: "/api/split" }));
    readFileMock.mockResolvedValue("```json\n" + JSON.stringify([dup, { ...dup }, ...split]) + "\n```");
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    const audit = (jobName: string, runTime: string, route: string, failed = false) => ({ job_name: jobName, run_time: runTime, status: failed ? "failure" : "success",
      details: { method: "GET", url: route, statusCode: failed ? 500 : 200, durationMs: 1000, ...(failed ? { error: "11:00 slot failed" } : { response: { success: true, rowsUpserted: 1 } }) } });
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      audit("dup-job", "2026-03-20T08:00:20.000Z", "/api/dup"),
      audit("split-job", "2026-03-20T09:00:20.000Z", "/api/split"),
      audit("split-job", "2026-03-20T11:00:15.000Z", "/api/split", true),
    ], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ scheduledJobs: 3, jobsOkLast: 2, jobsFailingLast: 1, unscheduledRuns: 0 });
    const audits = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits;
    expect(audits.filter((row: any) => row.jobName === "dup-job")).toHaveLength(1);
    expect(audits.find((row: any) => row.jobName === "split-job [GET 09:00 UTC]").status).toBe("success");
    expect(audits.find((row: any) => row.jobName === "split-job [GET 11:00 UTC]")).toMatchObject({ status: "failure", reason: "11:00 slot failed" });
  });

  it.each([
    ["rejected", () => resendSendMock.mockResolvedValue({ data: null, error: { message: "rate limited" } }), "Audit email failed: rate limited"],
    ["thrown", () => resendSendMock.mockRejectedValue(new Error("socket hang up")), "Audit email exception: socket hang up"],
  ])("reports a generated briefing with %s email transport as a transport failure", async (_kind, arrange, expected) => {
    arrange();
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(cronAuditEmailMock).toHaveBeenCalledTimes(1);
    expect(resendSendMock).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ message: "One or more operations failed.", auditEmailResult: { success: false } });
    expect(res.body.errors).toContain(expected);
    expect(res.body.code).toBeUndefined();
  });

  it("fails report generation before rendering or any transport attempt", async () => {
    readFileMock.mockRejectedValue(new Error("ENOENT"));
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.code).toBe("CRON_SCHEDULE_INVENTORY_UNAVAILABLE");
    expect(cronAuditEmailMock).not.toHaveBeenCalled();
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("bounds long plain-text diagnostics while keeping the leading cause", async () => {
    const cause = "canceling statement due to statement timeout";
    cronJobAuditSelectMock.mockResolvedValue({ data: [{ job_name: "run-forge-projection-v2", run_time: "2026-03-20T12:00:01.000Z", status: "failure",
      details: { method: "POST", url: "/api/v1/db/run-projection-v2", statusCode: 500, error: `${cause}; ${"detail ".repeat(120)}` } }], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    const row = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits.find((row: any) => row.jobName === "run-forge-projection-v2");
    expect(row.status).toBe("failure");
    expect(row.reason.startsWith(cause)).toBe(true);
    expect(row.reason.length).toBeLessThanOrEqual(300);
    expect(row.reason.endsWith("…")).toBe(true);
  });

  it("keeps skipped and failed sustainability receipts distinct from success", async () => {
    vi.setSystemTime(new Date("2026-10-17T13:00:30.000Z"));
    readFileMock.mockResolvedValue(reportInventory(false));
    cronJobReportSelectMock.mockResolvedValue({ data: [], error: null });
    cronJobAuditSelectMock.mockResolvedValue({ data: [
      baselineTimeoutAudit,
      { job_name: "/api/v1/ml/update-predictions-sko", run_time: "2026-10-17T10:45:30.000Z", status: "success",
        details: { method: "GET", url: "/api/v1/ml/update-predictions-sko", statusCode: 200, durationMs: 30_000, response: { success: true, rowsUpserted: 812 } } },
      // Vercel score offsets are unscheduled here; 2026-10-17 offset 250 skipped after offset 0.
      { job_name: "/api/v1/sustainability/rebuild-score", run_time: "2026-10-17T11:06:54.480Z", status: "success",
        details: { method: "GET", url: "/api/v1/sustainability/rebuild-score?season=current&limit=250&offset=250", statusCode: 200, durationMs: 900,
          response: { success: true, skipped: true, reason: "source_already_processed", snapshot_date: "2026-10-17" } } },
    ], error: null });
    const res = createMockRes();
    await handler({ method: "GET" } as any, res);
    expect(res.body.counts).toMatchObject({ scheduledJobs: 2, jobsOkLast: 1, jobsFailingLast: 1, jobsMissingLast: 0, auditFailures: 1 });
    const audits = (cronAuditEmailMock.mock.calls.at(-1)?.[0] as any).audits;
    const score = audits.find((row: any) => row.route?.includes("rebuild-score"));
    expect(score).toMatchObject({ status: "skipped", lastKnownSuccessDisplay: null,
      reason: "source_already_processed" });
    expect(res.body.counts.auditSkipped).toBe(1);
    expect(resendSendMock.mock.calls[0][0].subject).not.toContain("✅");
  });

});
