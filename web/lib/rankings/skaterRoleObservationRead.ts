import type { PlayerMatrixResponse } from "./playerMatrix";
import type { RoleObservation } from "./skaterRoleObservation";

const labels: Record<string,string> = {
  L1:"first line", L2:"second line", L3:"third line", L4:"fourth line",
  P1:"first pair", P2:"second pair", P3:"third pair",
};
export function observationText(row: RoleObservation): string | null {
  const {slot, games, played, votes, known, seconds} = row;
  if (!slot || !Object.prototype.hasOwnProperty.call(labels,slot) || !Array.isArray(games) ||
      new Set(games).size !== games.length || !games.every(id => typeof id === "string" && id.length > 0) ||
      ![played, known, votes, seconds].every(Number.isSafeInteger) ||
      seconds < 300 || votes > known || known > played || played > games.length ||
      known < 3 || 10 * known < 4 * games.length || 10 * votes < 4 * known) return null;

  const prefix = row.win === "season" ? "Season, " + games.length + " team games" : "Last " + games.length + " team games";
  let verdict = "";
  if (10 * votes < 8 * known) verdict = " · mixed";
  else if (known >= 4 && 10 * known >= 7 * games.length) verdict = " · steady";
  const allKnown = !verdict && votes === known;
  const role = labels[slot] + (allKnown ? " in all " : " in ") + votes;
  const parts = ["played " + played];
  if (known < played) parts.push("line known in " + known);
  parts.push(role);
  const count = known === games.length && !allKnown ? role + " of " + games.length : parts.join(", ");
  return prefix + ": " + count + verdict;
}
export type RolePageObservation = {
  season:number; date:string; window:string; lines:{skater:number;team:number;text:string}[];
};
export type ReadRoleArgs = {p_date:string; p_window:string; p_subjects:{skater:number;team:number|null}[]};
export async function attachRoleObservations(page:PlayerMatrixResponse, read:(args:ReadRoleArgs)=>Promise<unknown>, enabled=false, comparisonPlayerIds?:ReadonlySet<number>):Promise<PlayerMatrixResponse> {
  const {request, meta} = page;
  if (!enabled || comparisonPlayerIds || request.pageForSelected || page.rows.length > 50 || !page.success || request.entity !== "skaters" || request.season !== 20262027 ||
    request.strength !== "5v5" || request.windowScope === "cross_season" || /^(PP|PK)/i.test(request.deployment) ||
    meta.rankingSource !== "entity_metric_rankings" || meta.sourceTable !== "entity_metric_rankings" ||
    !meta.editionDate || meta.snapshotDate !== meta.editionDate) return page;
  const subjects: ReadRoleArgs["p_subjects"] = page.rows.flatMap(r=>r.team.id ? [{skater:r.entity.id,team:r.team.id}] : []);
  if (!subjects.length) return page;
  if (request.selectedPlayerId && !subjects.some(s => s.skater === request.selectedPlayerId)) {
    subjects.push({skater:request.selectedPlayerId,team:null});
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Optional observation data must not hold up the ranked page.
    // The race observes late rejections as well as late successful results.
    const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1_000); });
    const data = await Promise.race([
      read({p_date:meta.editionDate,p_window:request.window,p_subjects:subjects}),
      timeout,
    ]);
    if (!Array.isArray(data) || !data.length) return page;
    let key: string | undefined;
    const lines: RolePageObservation["lines"] = [];
    const seen = new Set<number>();
    for (const row of data as (RoleObservation & {token:string; batch:number; date:string})[]) {
      if (!row || row.win !== request.window || seen.has(row.skater) || !subjects.some(s=>s.skater === row.skater && (s.team === row.team || s.team === null))) return page;
      if (!Number.isSafeInteger(row.team) || row.team<=0 || typeof row.token !== "string" || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(row.token) ||
        row.date !== meta.editionDate || !Number.isSafeInteger(row.batch) || row.batch <= 0) return page;
      const identity = JSON.stringify([request.season, row.date, row.token, row.batch, request.window]);
      if (key && key !== identity) return page;
      key = identity;
      seen.add(row.skater);
      const text = observationText(row);
      if (text) lines.push({skater:row.skater,team:row.team,text});
    }
    return key ? {...page,meta:{...meta,roleObservations:{season:request.season,date:meta.editionDate,window:request.window,lines}}} : page;
  } catch { return page; } finally { if (timer !== undefined) clearTimeout(timer); }
}
