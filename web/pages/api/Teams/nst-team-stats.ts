import { currentNstJob, withNstJobDispatch, assertNstJobActive, NstJobLifecycleError, withNstJobLifecycle } from "lib/nst/jobLifecycle.server";
import { NextApiResponse } from "next";

import { formatInTimeZone } from "date-fns-tz";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { withNhlOffSeasonSkip } from "lib/cron/nhlOffSeason";
import {
  NST_TEAM_STATS_SAFE_INTERVAL_MS,
  resolveNstTeamStatsRequestPlan,
} from "lib/cron/nstBurstPlans";
import {
  buildNstTeamStatsDiagnostics,
  isNstConfigurationFailure,
  NstTeamStatsSkip,
} from "lib/cron/nstTeamStatsOutcome";
import adminOnly from "utils/adminOnlyMiddleware";
import { getCurrentSeason } from "lib/NHL/server";
import { teamsInfo, teamNameToAbbreviationMap } from "lib/teamsInfo";
import { assessNstRequestPlan } from "lib/cron/nstRateLimitPolicy";
import { TEAM_REPAIR_TABLES, readTeamRepairCoverage, readTeamRepairMissing, readTeamRepairSpecialDay, StoredTeamCohortUnknown, repairDateIsValid, type TeamRepairTable, type TeamRepairDay } from "lib/nst/teamRepairCoverage.server";

const teamTableFunctionUrl =
  "https://functions-fhfhockey.vercel.app/api/fetch_team_table";
const TIME_ZONE = "America/New_York";

const MAX_DURATION_MS = 285_000;
const MIN_REQUEST_BUDGET_MS = 55_000;
const MAX_NIGHTLY_DAILY_REQUESTS=8;
const DAY_MS=86_400_000;

export const config = {
  maxDuration: 300,
};

/** Nightly: no params or date=all. Manual: explicit tables, from, to;
 * current regular season through yesterday ET. No legacy unselected range. */
const dateBasedResponseKeys: {
  [key: string]: { situation: string; rate: string; table: string };
} = {
  countsAll: { situation: "all", rate: "n", table: "nst_team_all" },
  counts5v5: { situation: "5v5", rate: "n", table: "nst_team_5v5" },
  countsPP: { situation: "pp", rate: "n", table: "nst_team_pp" },
  countsPK: { situation: "pk", rate: "n", table: "nst_team_pk" },
};

const seasonBasedResponseKeys: {
  [key: string]: { situation: string; rate: string; table: string };
} = {
  seasonStats: { situation: "all", rate: "n", table: "nst_team_stats" },
  lastSeasonStats: { situation: "all", rate: "n", table: "nst_team_stats_ly" },
};

interface PythonScriptOutput {
  debug?: { [key: string]: any };
  data: TeamStat[];
}

interface TeamStat {
  situation: string;
  Team: string;
  GP: string;
  TOI: string;
  W: string;
  L: string;
  OTL: string;
  Points: string;
  CF: string;
  CA: string;
  CFPct: number | null;
  FF: string;
  FA: string;
  FFPct: number | null;
  SF: string;
  SA: string;
  SFPct: number | null;
  GF: string;
  GA: string;
  GFPct: number | null;
  xGF: string;
  xGA: string;
  xGFPct: number | null;
  SCF: string;
  SCA: string;
  SCFPct: number | null;
  HDCF: string;
  HDCA: string;
  HDCFPct: number | null;
  HDSF: string;
  HDSA: string;
  HDSFPct: number | null;
  HDGF: string;
  HDGA: string;
  HDGFPct: number | null;
  SHPct: number | null;
  SVPct: number | null;
  PDO: string | null;
}

type NstPace={lastCompletedAt:number;sequence:number};
type RepairPair={date:string;table:TeamRepairTable;expected:string[];opponents:Record<string,string>};
type OpenPair={date:string;table:TeamRepairTable;remainingTeams:number|null;reason:string};
const normalizedTeamLookup = new Map<string, string>();

Object.entries(
  teamsInfo as Record<string, { name: string; shortName?: string }>
).forEach(([abbr, info]) => {
  normalizedTeamLookup.set(normalizeTeamName(info.name), abbr);
  if (info.shortName) {
    normalizedTeamLookup.set(normalizeTeamName(info.shortName), abbr);
  }
});

Object.entries(teamNameToAbbreviationMap as Record<string, string>).forEach(
  ([name, abbr]) => {
    normalizedTeamLookup.set(normalizeTeamName(name), abbr);
  }
);

function normalizeTeamName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toLowerCase();
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDuration(ms: number): string {
  if (ms <= 0) {
    return "0s";
  }

  if (ms < 1000) {
    return `${ms}ms`;
  }

  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  return `${minutes}m ${seconds.toFixed(1)}s`;
}

function formatRemainingWait(ms: number): string {
  return ms > 0 ? formatDuration(ms) : "no wait";
}

function logNst(message: string) {
  console.log(`[NST Team Stats] ${message}`);
}

export const safeParseNumber = (value: string): number | null => {
  if (value.trim() === "-") return null;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? null : parsed;
};

export const convertToSeconds = (toi: string): number | null => {
  if (!toi || toi === "-") return null;
  const parts = toi.split(":");
  if (parts.length !== 2) return null;
  const minutes = parseInt(parts[0], 10);
  const seconds = parseInt(parts[1], 10);
  if (Number.isNaN(minutes) || Number.isNaN(seconds)) return null;
  return minutes * 60 + seconds;
};

function getTodayEstString(): string {
  return formatInTimeZone(new Date(), TIME_ZONE, "yyyy-MM-dd");
}

function resolveTeam(
  teamName: string
): { abbreviation: string; name: string } | null {
  let teamAbbreviation: string | undefined =
    teamNameToAbbreviationMap[teamName];
  if (!teamAbbreviation) {
    teamAbbreviation = normalizedTeamLookup.get(normalizeTeamName(teamName));
  }
  if (!teamAbbreviation && teamName === "Utah Utah HC") {
    teamAbbreviation = "UTA";
  }
  if (!teamAbbreviation) {
    return null;
  }
  return {
    abbreviation: teamAbbreviation,
    name: teamsInfo[teamAbbreviation]?.name || teamName,
  };
}

function mapStatToRow(
  stat: TeamStat,
  options: { date?: string; season?: string }
) {
  const team = resolveTeam(stat.Team);
  if (!team) {
    console.error(`Unable to find abbreviation for team name "${stat.Team}".`);
    return null;
  }

  return {
    team_abbreviation: team.abbreviation,
    team_name: team.name,
    gp: safeParseNumber(stat.GP),
    toi: convertToSeconds(stat.TOI),
    w: safeParseNumber(stat.W),
    l: safeParseNumber(stat.L),
    otl: safeParseNumber(stat.OTL),
    points: safeParseNumber(stat.Points),
    cf: safeParseNumber(stat.CF),
    ca: safeParseNumber(stat.CA),
    cf_pct: stat.CFPct !== null ? parseFloat(stat.CFPct.toFixed(2)) : null,
    ff: safeParseNumber(stat.FF),
    fa: safeParseNumber(stat.FA),
    ff_pct: stat.FFPct !== null ? parseFloat(stat.FFPct.toFixed(2)) : null,
    sf: safeParseNumber(stat.SF),
    sa: safeParseNumber(stat.SA),
    sf_pct: stat.SFPct !== null ? parseFloat(stat.SFPct.toFixed(2)) : null,
    gf: safeParseNumber(stat.GF),
    ga: safeParseNumber(stat.GA),
    gf_pct: stat.GFPct !== null ? parseFloat(stat.GFPct.toFixed(2)) : null,
    xgf: safeParseNumber(stat.xGF),
    xga: safeParseNumber(stat.xGA),
    xgf_pct: stat.xGFPct !== null ? parseFloat(stat.xGFPct.toFixed(2)) : null,
    scf: safeParseNumber(stat.SCF),
    sca: safeParseNumber(stat.SCA),
    scf_pct: stat.SCFPct !== null ? parseFloat(stat.SCFPct.toFixed(2)) : null,
    hdcf: safeParseNumber(stat.HDCF),
    hdca: safeParseNumber(stat.HDCA),
    hdcf_pct:
      stat.HDCFPct !== null ? parseFloat(stat.HDCFPct.toFixed(2)) : null,
    hdsf: safeParseNumber(stat.HDSF),
    hdsa: safeParseNumber(stat.HDSA),
    hdsf_pct:
      stat.HDSFPct !== null ? parseFloat(stat.HDSFPct.toFixed(2)) : null,
    hdgf: safeParseNumber(stat.HDGF),
    hdga: safeParseNumber(stat.HDGA),
    hdgf_pct:
      stat.HDGFPct !== null ? parseFloat(stat.HDGFPct.toFixed(2)) : null,
    sh_pct: stat.SHPct !== null ? parseFloat(stat.SHPct.toFixed(2)) : null,
    sv_pct: stat.SVPct !== null ? parseFloat(stat.SVPct.toFixed(2)) : null,
    pdo: stat.PDO !== null ? parseFloat(stat.PDO) : null,
    situation: stat.situation || "all",
    ...(options.date ? { date: options.date } : {}),
    ...(options.season ? { season: options.season } : {}),
  };
}

async function waitForNextNstRequestSlot(pace:NstPace): Promise<number> {
  if (pace.lastCompletedAt === 0) {
    return 0;
  }

  const elapsed = Date.now() - pace.lastCompletedAt;
  if (elapsed < NST_TEAM_STATS_SAFE_INTERVAL_MS) {
    const waitMs = NST_TEAM_STATS_SAFE_INTERVAL_MS - elapsed;
    await delay(waitMs);
    return waitMs;
  }

  return 0;
}

function getRemainingNstWaitMs(pace:NstPace): number {
  if (pace.lastCompletedAt === 0) {
    return 0;
  }

  const elapsed = Date.now() - pace.lastCompletedAt;
  return elapsed < NST_TEAM_STATS_SAFE_INTERVAL_MS
    ? NST_TEAM_STATS_SAFE_INTERVAL_MS - elapsed
    : 0;
}

function teamTableCallerSecret() {
  const secret = (process.env.NST_TEAM_TABLE_SECRET ?? "").trim();
  return /^[\x21-\x7e]+$/.test(secret) ? secret : null;
}

async function fetchTeamTable(
  params: URLSearchParams,
  context: {
    label: string;
    table: string;
    situation: string;
    plannedRequestCount: number;
  }, pace:NstPace
): Promise<
  PythonScriptOutput & {
    requestSequence: number;
    waitMs: number;
    fetchDurationMs: number;
  }
> {
  const callerSecret = teamTableCallerSecret();
  if (!callerSecret) {
    throw new Error('Team table caller authentication unavailable: {"code":"caller_auth_unavailable"}');
  }
  const requestSequence = ++pace.sequence;
  const waitMs = getRemainingNstWaitMs(pace);
  logNst(
    `${context.label} | request ${requestSequence} | table=${context.table} | situation=${context.situation} | next fetch in ${formatRemainingWait(
      waitMs
    )}`
  );
  const actualWaitMs = await waitForNextNstRequestSlot(pace);
  logNst(
    `${context.label} | request ${requestSequence} | starting fetch after waiting ${formatDuration(
      actualWaitMs
    )}`
  );

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  const fullUrl = `${teamTableFunctionUrl}?${params.toString()}`;
  const fetchStartedAt = Date.now();

  try {
    return await withNstJobDispatch(async()=>{
    const response = await fetch(fullUrl, {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${callerSecret}`,
        "X-NST-Planned-Requests": "0",
        "X-NST-Admission-Budget-Ms": "7000",
        ...(currentNstJob() ? { "X-NST-Job-Token": currentNstJob()!.token } : {}) },
    });
    const responseText = await response.text();
    pace.lastCompletedAt = Date.now();

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${responseText.slice(0, 300)}`);
    }

    const parsed = JSON.parse(responseText);
    const output =
      typeof parsed === "string"
        ? (JSON.parse(parsed) as PythonScriptOutput)
        : (parsed as PythonScriptOutput);
    const fetchDurationMs = Date.now() - fetchStartedAt;

    logNst(
      `${context.label} | request ${requestSequence} | fetch completed in ${formatDuration(
        fetchDurationMs
      )} | raw rows=${output.data?.length ?? 0}`
    );

    return {
      ...output,
      requestSequence,
      waitMs: actualWaitMs,
      fetchDurationMs,
    };
    });
  } finally {
    pace.lastCompletedAt=Date.now();
    clearTimeout(timeout);
  }
}

const previousDate=(date:string,days:number)=>new Date(Date.parse(date+"T00:00:00Z")-days*DAY_MS).toISOString().slice(0,10);
const maxDate=(a:string,b:string)=>a>b?a:b;
const minDate=(a:string,b:string)=>a<b?a:b;
const dayAge=(today:string,date:string)=>(Date.parse(today+"T00:00:00Z")-Date.parse(date+"T00:00:00Z"))/DAY_MS;
function budgetLimit(startedAt:number){
  // The enclosing optional lease is 240s, shorter than the Vercel function.
  // Leave settlement headroom even if the route was manually invoked.
  return startedAt+(process.env.NST_JOB_LIFECYCLE_ENABLED==="true"?225_000:MAX_DURATION_MS);
}
function hasBudgetForRequests(startedAt:number,requestCount:number){
  return budgetLimit(startedAt)-Date.now()>=requestCount*MIN_REQUEST_BUDGET_MS;
}
function selectedManual(query:Record<string,unknown>,seasonStart:string,cutoff:string,today:string):{manual:boolean;tables:TeamRepairTable[];from:string;to:string}|null{
  const keys=Object.keys(query);
  if(!keys.length||keys.length===1&&query.date==="all")return {manual:false,tables:[...TEAM_REPAIR_TABLES],from:maxDate(seasonStart,previousDate(today,30)),to:cutoff};
  if(keys.length!==3||!keys.every(k=>["tables","from","to"].includes(k))||typeof query.tables!=="string"||!repairDateIsValid(query.from)||!repairDateIsValid(query.to))return null;
  const tables=query.tables.split(",") as TeamRepairTable[];
  if(!tables.length||new Set(tables).size!==tables.length||tables.some(t=>!TEAM_REPAIR_TABLES.includes(t))||tables.includes("nst_team_all")&&tables.length!==1||query.from<seasonStart||query.to>cutoff||query.from>query.to)return null;
  return {manual:true,tables,from:query.from,to:query.to};
}
function mapRepairPage(raw:unknown,pair:RepairPair,situation:string):Record<string,unknown>[]|null{
  if(!Array.isArray(raw))return null;
  const rows:Record<string,unknown>[]=[];const seen=new Set<string>();
  try{
    for(const item of raw){
      if(!item||typeof item!=="object"||typeof item.Team!=="string"||item.date!==pair.date||item.situation!==situation||String(item.GP)!=="1"||typeof item.TOI!=="string"||!/^\d+:\d{2}$/.test(item.TOI)||Number(item.TOI.split(":")[1])>=60)return null;
      const seconds=convertToSeconds(item.TOI);
      if(seconds===null||!Number.isFinite(seconds)||seconds<=0)return null;
      const numeric=["W","L","OTL","Points","CF","CA","FF","FA","SF","SA","GF","GA","xGF","xGA","SCF","SCA","HDCF","HDCA","HDSF","HDSA","HDGF","HDGA"];
      const numberText=/^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
      if(numeric.some(k=>item[k]!==null&&(typeof item[k]!=="string"||item[k]!=="-"&&(!numberText.test(item[k])||!Number.isFinite(Number(item[k]))))))return null;
      const pct=["CFPct","FFPct","SFPct","GFPct","xGFPct","SCFPct","HDCFPct","HDSFPct","HDGFPct","SHPct","SVPct"];
      if(pct.some(k=>item[k]!==null&&(typeof item[k]!=="number"||!Number.isFinite(item[k])))||item.PDO!==null&&(typeof item.PDO!=="string"||!numberText.test(item.PDO)||!Number.isFinite(Number(item.PDO))))return null;
      // The Python proxy converts '-' to explicit null. The existing mapper's
      // '-' marker preserves SQL null without coercing missing metrics to zero.
      const normalized=Object.fromEntries(numeric.map(k=>[k,item[k]===null?"-":item[k]]));
      const row=mapStatToRow({...item,...normalized,GP:"1"},{date:pair.date});
      if(!row||row.gp!==1||!pair.expected.includes(row.team_abbreviation)||seen.has(row.team_abbreviation))return null;
      seen.add(row.team_abbreviation);rows.push(row);
    }
  }catch{return null;}
  return rows;
}
async function insertAbsentTeams(client:any,table:TeamRepairTable,rows:Record<string,unknown>[],deadlineAt:number){
  const c=new AbortController(),remaining=Math.min(15000,deadlineAt-Date.now());
  if(remaining<=0)throw Error("Write deadline exceeded");
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    assertNstJobActive();
    const reply=await Promise.race([
      client.from(table).upsert(rows,{onConflict:"team_abbreviation,date",ignoreDuplicates:true}).select("team_abbreviation,date").abortSignal(c.signal),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>{c.abort();reject(Error("Write acknowledgement unknown"));},remaining);})
    ]);
    if(reply.error||!Array.isArray(reply.data)||new Set(reply.data.map((r:any)=>r.team_abbreviation)).size!==reply.data.length||reply.data.some((r:any)=>!rows.some(x=>x.team_abbreviation===r.team_abbreviation&&x.date===r.date)))throw Error("Write acknowledgement unknown");
    return reply.data.length as number;
  }finally{clearTimeout(timer);}
}
const workHandler=withNhlOffSeasonSkip(async(req:any,res:NextApiResponse)=>{
  const scriptStartTime=Date.now(),pace:NstPace={lastCompletedAt:0,sequence:0};
  const {supabase}=req;
  try{
    const currentSeason=await getCurrentSeason();
    const {seasonId,lastSeasonId,regularSeasonStartDate,regularSeasonEndDate}=currentSeason;
    const today=getTodayEstString(),cutoff=minDate(previousDate(today,1),String(regularSeasonEndDate).slice(0,10));
    const scope=selectedManual(req.query??{},regularSeasonStartDate,cutoff,today);
    if(!scope||scope.manual&&req.method!=="POST")return res.status(400).json({success:false,message:"Use POST with tables=nst_team_5v5 (one or more explicit names; nst_team_all alone), from=YYYY-MM-DD and to=YYYY-MM-DD through yesterday ET. For nightly mode use date=all."});
    const fetchIssues:string[]=[],skippedRequests:NstTeamStatsSkip[]=[],processedTables:string[]=[],processedDates:string[]=[];
    const openPairs:OpenPair[]=[];
    let fatalNstConfigurationFailure=false,ranSeasonTables=false,seasonFailure=false,unknownWrite=false,coverageUnknown=false;
    const seasonBasedConfigs=Object.entries(seasonBasedResponseKeys);
    let coverage;
    try{
      coverage=scope.from>scope.to?{days:[],newestStoredDate:{}}:await readTeamRepairCoverage(supabase,seasonId,scope.from,scope.to,scope.tables,Math.min(budgetLimit(scriptStartTime)-MIN_REQUEST_BUDGET_MS,Date.now()+20000));
    }catch(e){
      return res.status(207).json({teamAllFreeze:null,success:false,complete:false,repairSettled:true,message:"Team repair coverage unreadable or incomplete; no work started. "+(e instanceof Error?e.message:"Unknown read failure"),processedDates:[],processedTables:[],remainingDates:[],remainingDatesCount:null,remainingPairsCount:null});
    }
    const missingAll=scope.manual?0:coverage.days.filter(d=>d.complete.nst_team_all===false).length;
    const teamAllFreeze=missingAll>10?{frozen:true,missingPlayedDays:missingAll,newestDay:coverage.newestStoredDate.nst_team_all??null}:null;
    const activeDays=coverage.days.filter(d=>scope.manual||dayAge(today,d.date)<=14);
    const allPairs:RepairPair[]=activeDays.flatMap(day=>[...TEAM_REPAIR_TABLES].filter(table=>scope.tables.includes(table)&&day.complete[table]===false).map(table=>({date:day.date,table,expected:day.expected,opponents:day.opponents})));
    const unknownKeys=new Set<string>();
    const markUnknown=(date:string,table:TeamRepairTable)=>{
      const key=date+"/"+table;if(unknownKeys.has(key))return;unknownKeys.add(key);
      fetchIssues.push("stored_cohort_unknown: "+table+" "+date);
      openPairs.push({date,table,remainingTeams:null,reason:"stored_cohort_unknown"});
    };
    for(const day of coverage.days)for(const table of TEAM_REPAIR_TABLES)if(day.unknown?.[table])markUnknown(day.date,table);
    const queue=allPairs.filter(pair=>(!teamAllFreeze||pair.table!=="nst_team_all")&&!unknownKeys.has(pair.date+"/"+pair.table));
    const pending=new Map(allPairs.map(pair=>[pair.date+"/"+pair.table,activeDays.find(d=>d.date===pair.date)!.physicalMissing[pair.table]!.length]));
    const dailyLimit=scope.manual?Math.ceil(MAX_DURATION_MS/NST_TEAM_STATS_SAFE_INTERVAL_MS):MAX_NIGHTLY_DAILY_REQUESTS;
    const seasonConfigsForRun=scope.manual?[]:seasonBasedConfigs.filter(([key])=>key==="seasonStats"||queue.length<=dailyLimit&&!teamAllFreeze);
    const selectedPlan=resolveNstTeamStatsRequestPlan({queuedDates:new Set(queue.map(p=>p.date)).size,dateRequestCount:queue.length,seasonRequestCount:seasonConfigsForRun.length});
    // Always use the hard 21s pace even when the shared planner permits a burst.
    const nstRequestPlan={...selectedPlan,requestIntervalMs:NST_TEAM_STATS_SAFE_INTERVAL_MS,burstAllowed:false,
      assessment:assessNstRequestPlan({requestCount:selectedPlan.requestCount,intervalMs:NST_TEAM_STATS_SAFE_INTERVAL_MS})};
    const refreshSeasonTable = async (
      [key, { situation, rate, table }]: (typeof seasonBasedConfigs)[number],
      seasonIndex: number
    ) => {
      if (!hasBudgetForRequests(scriptStartTime, 1)) {
        logNst(
          `Skipping ${table} season refresh | insufficient remaining runtime budget`
        );
        return;
      }
      ranSeasonTables = true;
      const season = key === "seasonStats" ? seasonId : lastSeasonId;
      const queryParams = new URLSearchParams({
        sit: situation,
        rate,
        from_season: season.toString(),
        thru_season: season.toString(),
        stype: "2",
        score: "all",
        team: "all",
        loc: "B",
        gpf: "410",
      });
      const runLabel = `Season ${season} | table ${key} ${seasonIndex + 1}/${seasonConfigsForRun.length}`;

      try {
        const scriptOutput = await fetchTeamTable(queryParams, {
          label: runLabel,
          table,
          situation,
          plannedRequestCount: nstRequestPlan.requestCount,
        },pace);
        if (!scriptOutput.data || scriptOutput.data.length === 0) {
          logNst(
            `${runLabel} | request ${scriptOutput.requestSequence} | table=${table} | situation=${situation} | raw rows=0 | skipping upsert`
          );
          skippedRequests.push({
            scope: "season",
            table,
            season,
            reason: "empty_source",
          });
          return;
        }

        const upsertData = scriptOutput.data
          .map((stat) => mapStatToRow(stat, { season: season.toString() }))
          .filter(
            (entry): entry is NonNullable<typeof entry> => entry !== null
          );

        if (upsertData.length === 0) {
          logNst(
            `${runLabel} | request ${scriptOutput.requestSequence} | table=${table} | situation=${situation} | raw rows=${scriptOutput.data.length} | mapped rows=0 | skipping upsert`
          );
          fetchIssues.push(
            `Transform produced no rows for ${table} in season ${season} from ${scriptOutput.data.length} source rows.`
          );
          return;
        }

        const upsertStartedAt = Date.now();
        logNst(
          `${runLabel} | request ${scriptOutput.requestSequence} | table=${table} | situation=${situation} | raw rows=${scriptOutput.data.length} | mapped rows=${upsertData.length} | upserting=${upsertData.length}`
        );
        assertNstJobActive();
        const { error } = await supabase.from(table).upsert(upsertData, {
          onConflict: "team_abbreviation,season",
        });

        if (error) {
          throw new Error(
            `Supabase upsert error for ${table}: ${error.message}`
          );
        }

        logNst(
          `${runLabel} | request ${scriptOutput.requestSequence} | table=${table} | situation=${situation} | upsert complete in ${formatDuration(
            Date.now() - upsertStartedAt
          )} | request cycle=${formatDuration(
            scriptOutput.waitMs +
              scriptOutput.fetchDurationMs +
              (Date.now() - upsertStartedAt)
          )}`
        );
        processedTables.push(`${table}:${season}`);
      } catch (error: any) {
        const failureReason = error?.message ?? String(error);
        const message = `Failed for ${table}: ${failureReason}`;
        console.error(message);
        fetchIssues.push(message);
        if (isNstConfigurationFailure(failureReason)||error instanceof NstJobLifecycleError) {
          fatalNstConfigurationFailure = true;
        }
      }
    };

    const currentSeasonConfig=seasonConfigsForRun.find(([key])=>key==="seasonStats");
    if(currentSeasonConfig){const failuresBefore=fetchIssues.length;await refreshSeasonTable(currentSeasonConfig,0);seasonFailure=fetchIssues.length>failuresBefore;}
    const touched=new Set<string>();let dailyStarted=0;
    const special=(table:TeamRepairTable)=>table==="nst_team_pp"||table==="nst_team_pk";
    const syncSpecial=(day:TeamRepairDay)=>{
      for(const table of TEAM_REPAIR_TABLES)if(day.unknown?.[table])markUnknown(day.date,table);
      for(const table of ["nst_team_pp","nst_team_pk"] as const){
        if(!scope.tables.includes(table))continue;
        const k=day.date+"/"+table;
        if(unknownKeys.has(k)){pending.set(k,day.physicalMissing[table]!.length);continue;}
        if(day.complete[table]){if(pending.delete(k)&&!processedTables.includes(table+":"+day.date))processedTables.push(table+":"+day.date);}
        else pending.set(k,day.physicalMissing[table]!.length);
      }
    };
    for(let index=0;index<queue.length;index++){
      const pair=queue[index],pairKey=pair.date+"/"+pair.table;
      if(!pending.has(pairKey)||unknownKeys.has(pairKey))continue;
      if(fatalNstConfigurationFailure||unknownWrite||coverageUnknown||dailyStarted>=dailyLimit||!hasBudgetForRequests(scriptStartTime,1))break;
      touched.add(pair.date);
      const cfg=Object.values(dateBasedResponseKeys).find(c=>c.table===pair.table)!;
      const queryParams=new URLSearchParams({sit:cfg.situation,rate:cfg.rate,fd:pair.date,td:pair.date,from_season:String(seasonId),thru_season:String(seasonId),stype:"2",score:"all",team:"all",loc:"B",gpf:"410"});
      let startedWrite=false,reading=false;
      try{
        const deadline=budgetLimit(scriptStartTime)-5000;
        reading=true;
        let beforeRequest:string[];
        if(special(pair.table)){
          const check=await readTeamRepairSpecialDay(supabase,pair.date,pair.expected,pair.opponents,deadline);
          syncSpecial(check);reading=false;
          if(unknownKeys.has(pairKey)||check.complete[pair.table])continue;
          if(!check.complete.nst_team_5v5){openPairs.push({date:pair.date,table:pair.table,remainingTeams:pending.get(pairKey)??0,reason:"waiting_5v5"});continue;}
          beforeRequest=check.physicalMissing[pair.table]!;
          if(!beforeRequest.length){openPairs.push({date:pair.date,table:pair.table,remainingTeams:0,reason:"opponent_counterpart_open"});continue;}
        }else{
          beforeRequest=await readTeamRepairMissing(supabase,pair.table,pair.date,pair.expected,deadline);
          reading=false;
          if(!beforeRequest.length){
            pending.delete(pairKey);processedTables.push(pair.table+":"+pair.date);
            if(pair.table==="nst_team_5v5"&&scope.tables.some(special)){reading=true;syncSpecial(await readTeamRepairSpecialDay(supabase,pair.date,pair.expected,pair.opponents,deadline));reading=false;}
            continue;
          }
        }
        if(!hasBudgetForRequests(scriptStartTime,1))break;
        dailyStarted++;
        const output=await fetchTeamTable(queryParams,{label:"Repair "+pair.date,table:pair.table,situation:cfg.situation,plannedRequestCount:nstRequestPlan.requestCount},pace);
        const parsed=mapRepairPage(output.data,pair,cfg.situation);
        if(parsed===null){fetchIssues.push("page_format: "+pair.table+" "+pair.date);openPairs.push({date:pair.date,table:pair.table,remainingTeams:pending.get(pairKey)!,reason:"page_format"});continue;}
        reading=true;
        let before:string[];
        if(special(pair.table)){
          const check=await readTeamRepairSpecialDay(supabase,pair.date,pair.expected,pair.opponents,deadline);
          syncSpecial(check);reading=false;
          if(unknownKeys.has(pairKey)||check.complete[pair.table])continue;
          if(!check.complete.nst_team_5v5){openPairs.push({date:pair.date,table:pair.table,remainingTeams:pending.get(pairKey)??0,reason:"waiting_5v5"});continue;}
          before=check.physicalMissing[pair.table]!;
        }else{
          before=await readTeamRepairMissing(supabase,pair.table,pair.date,pair.expected,deadline);
          reading=false;
        }
        const absent=new Set(before),rows=parsed.filter(r=>absent.has(String(r.team_abbreviation)));
        if(rows.length){
          if(Date.now()+20000>=deadline){openPairs.push({date:pair.date,table:pair.table,remainingTeams:before.length,reason:"time_budget"});break;}
          startedWrite=true;
          await insertAbsentTeams(supabase,pair.table,rows,deadline);
          startedWrite=false;
        }
        reading=rows.length>0||special(pair.table);
        if(special(pair.table)){
          const after=await readTeamRepairSpecialDay(supabase,pair.date,pair.expected,pair.opponents,deadline);
          syncSpecial(after);reading=false;
          if(!unknownKeys.has(pairKey)&&!after.complete[pair.table])openPairs.push({date:pair.date,table:pair.table,remainingTeams:after.physicalMissing[pair.table]!.length,reason:!parsed.length?"empty_source":"partial_source"});
        }else{
          const after=rows.length?await readTeamRepairMissing(supabase,pair.table,pair.date,pair.expected,deadline):before;
          reading=false;
          if(after.length){pending.set(pairKey,after.length);openPairs.push({date:pair.date,table:pair.table,remainingTeams:after.length,reason:!parsed.length?"empty_source":"partial_source"});}
          else {
            pending.delete(pairKey);processedTables.push(pair.table+":"+pair.date);
            if(pair.table==="nst_team_5v5"&&scope.tables.some(special)){reading=true;syncSpecial(await readTeamRepairSpecialDay(supabase,pair.date,pair.expected,pair.opponents,deadline));reading=false;}
          }
        }
      }catch(error){
        if(error instanceof StoredTeamCohortUnknown){markUnknown(error.date,error.table);continue;}
        if(startedWrite){unknownWrite=true;fetchIssues.push("write_unknown: "+pair.table+" "+pair.date);openPairs.push({date:pair.date,table:pair.table,remainingTeams:pending.get(pairKey)!,reason:"write_unknown"});break;}
        const reason=error instanceof Error?error.message:"Unknown team repair request";
        fetchIssues.push("Failed for "+pair.table+" on "+pair.date+": "+reason);
        if(isNstConfigurationFailure(reason)||error instanceof NstJobLifecycleError){fatalNstConfigurationFailure=true;break;}
        if(reading){coverageUnknown=true;openPairs.push({date:pair.date,table:pair.table,remainingTeams:pending.get(pairKey)!,reason:"coverage_unknown"});break;}
        openPairs.push({date:pair.date,table:pair.table,remainingTeams:pending.get(pairKey)!,reason:"request_or_coverage_unknown"});
      }
    }
    const remainingDates=[...new Set([...pending.keys()].map(k=>k.split("/")[0]))].sort().reverse();
    for(const date of touched)if(!remainingDates.includes(date))processedDates.push(date);
    const lastSeasonConfig=seasonConfigsForRun.find(([key])=>key==="lastSeasonStats");
    if(!fatalNstConfigurationFailure&&!unknownWrite&&!coverageUnknown&&lastSeasonConfig&&!remainingDates.length&&!teamAllFreeze){
      const failuresBefore=fetchIssues.length;await refreshSeasonTable(lastSeasonConfig,1);seasonFailure ||= fetchIssues.length>failuresBefore;
    }
    const complete=remainingDates.length===0&&!teamAllFreeze,success=fetchIssues.length===0;
    const diagnostics=buildNstTeamStatsDiagnostics({failures:fetchIssues,skips:skippedRequests,deferredDates:remainingDates});
    const status=success?200:fatalNstConfigurationFailure?503:207;
    return res.status(status).json({
      teamAllFreeze,
      openPairs:openPairs.filter(p=>pending.has(p.date+"/"+p.table)).slice(0,14),openPairsCount:openPairs.filter(p=>pending.has(p.date+"/"+p.table)).length,
      message:!success?"NST team stats encountered "+fetchIssues.length+" issue(s): "+fetchIssues[0]:complete?"NST team stats complete.":"NST team stats open: "+pending.size+" date/table pairs remain"+(teamAllFreeze?"; nst_team_all frozen.":"."),
      success,complete,repairSettled:!fatalNstConfigurationFailure&&!seasonFailure,requiresReview:false,
      ranSeasonTables,nstRequestPlan,...diagnostics,processedDates,remainingDatesCount:remainingDates.length,remainingPairsCount:pending.size,remainingDates:remainingDates.slice(0,10),
      nextStartDate:remainingDates[0]??null,nextEndDate:null,processedTables,issues:fetchIssues.slice(0,10)
    });
  }catch(error){
    const text=error instanceof Error?error.message:String(error);
    console.error("Error in nst-team-stats API:",text);
    return res.status(500).json({success:false,message:"Failed to upsert team statistics: "+text});
  }
});

async function handler(req: any, res: NextApiResponse) {
  if(req.method!=="GET"&&req.method!=="POST")return res.status(405).json({success:false,message:"Use GET or POST for NST team stats."});
  // Check before the off-season wrapper can perform season/database lookups.
  if (!teamTableCallerSecret()) {
    return res.status(503).json({
      success: false,
      code: "caller_auth_unavailable",
      message: "Team table caller authentication is not configured.",
    });
  }
  return workHandler(req, res);
}

export default adminOnly(withNstJobLifecycle(withCronJobAudit(handler), "nst-team-stats", req => req.method !== "GET" && req.method !== "POST",
  { lazy:true,auditUnadmitted: respond => withCronJobAudit(respond),
    settled: body=>body?.repairSettled===true||body?.success!==false&&body?.retrySafe!==false }));
