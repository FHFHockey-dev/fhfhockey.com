import {
  buildTeamStatusDirectory,
  fetchBellMediaInjuries,
  fetchCurrentHomepagePlayerStatuses,
  mapPlayerStatusRowsToHomepageRows,
  normalizeBellMediaInjuryRows,
  type HomepagePlayerStatusRow,
} from "lib/sources/injuryStatusIngestion";

type InjuryList = {
  data: HomepagePlayerStatusRow[];
  error: string | null;
  readAt: string | null;
};

const unavailable: InjuryList = {
  data: [],
  error: "Injury updates aren't available right now",
  readAt: null,
};

function realDay(day: unknown, today: string): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || day.startsWith("0000")) return false;
  const timestamp = Date.parse(day);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day;
}

function newestFirst(a: HomepagePlayerStatusRow, b: HomepagePlayerStatusRow) {
  return b.date.localeCompare(a.date);
}

function bellList(teams: Awaited<ReturnType<typeof fetchBellMediaInjuries>>, readAt: string): InjuryList {
  const listed = teams.filter(team => Array.isArray(team?.playerInjuries));
  if (listed.length < 20) return unavailable;

  const today = readAt.slice(0, 10);
  const directory = buildTeamStatusDirectory();
  const rosterByTeam = new Map();
  const data: HomepagePlayerStatusRow[] = [];
  let total = 0;
  let dated = 0;
  for (const team of listed) {
    for (const injury of team.playerInjuries ?? []) {
      total++;
      const name = injury?.player?.displayName;
      if (typeof name !== "string" || !name.trim()) continue;
      const date = realDay(injury.date, today) ? injury.date : "";
      if (date) dated++;
      // Bind the date to this exact report, even for namesakes or a skipped row.
      const rows = normalizeBellMediaInjuryRows({
        rawTeams: [{ competitor: team.competitor, playerInjuries: [injury] }],
        snapshotDate: date,
        directory,
        rosterByTeam,
      });
      data.push(...mapPlayerStatusRowsToHomepageRows(rows));
    }
  }
  if (!total || dated * 10 < total * 9) return unavailable;
  return { data: data.sort(newestFirst), error: null, readAt };
}

const WAIT_MS = 5_000;
const CACHE_MS = 10 * 60_000;

async function readBell(): Promise<InjuryList> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    // The shared reader accepts no abort signal. A late response must never replace a timeout.
    const teams = await Promise.race([
      fetchBellMediaInjuries(),
      new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), WAIT_MS); }),
    ]);
    return Array.isArray(teams) ? bellList(teams, new Date().toISOString()) : unavailable;
  } catch {
    return unavailable;
  } finally {
    clearTimeout(timeout);
  }
}

// One shared request per warm Home server instance, including unsuccessful reads.
let bellCache: { expires: number; result: Promise<InjuryList> } | undefined;
function liveList() {
  const now = Date.now();
  if (!bellCache || now >= bellCache.expires) {
    bellCache = { expires: now + CACHE_MS, result: readBell() };
  }
  return bellCache.result;
}

export async function loadHomepageInjuries(
  args: Parameters<typeof fetchCurrentHomepagePlayerStatuses>[0],
  builtAt: string,
): Promise<InjuryList> {
  try {
    const selected = await fetchCurrentHomepagePlayerStatuses(args);
    if (selected === null) return liveList();
    // A confirmed return can close the last injury. Never refill that empty list.
    if (!selected.length) return { data: [], error: null, readAt: null };
    const today = builtAt.slice(0, 10);
    const earliest = Date.parse(today) - 2 * 86_400_000;
    const data = selected.filter(row => realDay(row.date, today) && Date.parse(row.date) >= earliest);
    return data.length ? { data: data.sort(newestFirst), error: null, readAt: null } : liveList();
  } catch {
    return unavailable;
  }
}
