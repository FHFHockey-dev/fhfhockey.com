import type { LeagueRules, PlanIntent, PlanningContext, PlanningData, PlanningPlayer, PlanningSnapshot, PlanningWorkspace, ProviderCapabilities, RevisionProposal } from "./planningTypes";
import { saveWorkspaceSchema, snapshotSchema, workspaceSchema, WORKSPACE_SAVE_BYTE_BUDGET, WORKSPACE_SAVE_UNPACKED_BYTE_BUDGET } from "lib/in-season/workspaceSchema";
import { jsonUtf8Bytes, packPlanningSnapshots } from "lib/rosterScheduleData/bridgeForecastWire";
import { alignAddPeriods, alignReset, calendarWeek, datesBetween, localDate, nextLocalMidnight, planningDay, planningDayEnd, planningDayStart, slateDay } from "./planningDates";

export const WORKSPACE_KEY = "fhfh:rso:workspace:v1";
export const WORKSPACE_HISTORY_LIMIT = 20;
export const SHARED_FORECAST_SAVE_NOTE = "Current shared forecasts are loaded separately when you reopen this workspace.";

type AccountWorkspaceSave = { workspace: PlanningWorkspace; snapshot: PlanningSnapshot | null; expectedVersion: number | null };

/** Serialize an ordinary account save. Its evaluated snapshot receives a new shared graph on reopen. */
export function prepareAccountWorkspaceSave(input: AccountWorkspaceSave): { body: string; reloadsSharedForecasts: boolean } {
  const packed = JSON.stringify(packPlanningSnapshots(input));
  const fits = (body: string, unpacked: AccountWorkspaceSave) => new TextEncoder().encode(body).byteLength <= WORKSPACE_SAVE_BYTE_BUDGET
    && jsonUtf8Bytes(unpacked) <= WORKSPACE_SAVE_UNPACKED_BYTE_BUDGET;
  if (fits(packed, input)) return { body: packed, reloadsSharedForecasts: false };

  const { snapshot } = input;
  if (snapshot) {
    // A private Yahoo read can reprice every goalie in a team-game with a mark, but only for today's games.
    const date = planningDay(snapshot.context.asOf);
    const todayGames = new Set(snapshot.games.filter(game => slateDay(game) === date).map(game => game.id));
    const goalies = new Set(snapshot.players.filter(player => player.playerClass === "goalie").map(player => player.id));
    const forecasts = snapshot.context.provider === "yahoo" ? snapshot.forecasts.filter(row =>
      todayGames.has(row.gameId) && goalies.has(row.playerId)
      || row.limitations.some(note => note.startsWith("Yahoo lists ") && note.endsWith("; start chances for that game follow it."))) : [];
    const reduced = { ...input, snapshot: { ...snapshot, forecasts, baselineSources: [], participationSources: [],
      forecastManifest: forecasts.length ? snapshot.forecastManifest : undefined, forecastInputExclusions: undefined,
      evidence: { ...snapshot.evidence, sharedForecastSave: { source: "Account save", asOf: snapshot.context.asOf,
        seasonId: snapshot.context.seasonId, completeness: "partial" as const, limitations: [SHARED_FORECAST_SAVE_NOTE] } } } };
    const body = JSON.stringify(packPlanningSnapshots(reduced));
    if (fits(body, reduced)) return { body, reloadsSharedForecasts: true };
  }
  throw new Error("This workspace is too large to save. Shorten the planning range. Your local plan is unchanged.");
}

export function workspaceContextKey(context: PlanningContext): string {
  return JSON.stringify([context.provider, context.seasonId, context.leagueId, context.teamId, context.startDate, context.endDate, context.timeZone]);
}

/** The signed-out slot. The bare WORKSPACE_KEY layout predates per-account scoping and is only migrated. */
export const ANONYMOUS_WORKSPACE_KEY = `${WORKSPACE_KEY}:anonymous`;

/** Each signed-in principal has its own namespace; signed-out visitors share the one anonymous manual slot. */
export function workspaceStorageKey(principalId: string | null = null): string {
  return principalId ? `${WORKSPACE_KEY}:principal:${encodeURIComponent(principalId)}` : ANONYMOUS_WORKSPACE_KEY;
}

export function contextStorageKey(context: PlanningContext, principalId: string | null = null): string {
  return `${workspaceStorageKey(principalId)}:context:${encodeURIComponent(workspaceContextKey(context))}`;
}

export const WORKSPACE_WRITER_LOCK = `${WORKSPACE_KEY}:writer`;
export const WORKSPACE_PRESERVATION_JOURNAL = "fhfh:rso:preservation:v1";
export type PreservedKey = { key: string; value: string | null };
export type PreservationRemote = { receiptId: string; row: Record<string, unknown> | null };
export type PreservationProvider = {
  connected: PlanningSnapshot | null; capabilities: ProviderCapabilities | null; proposal: RevisionProposal | null;
  refresh: { key: string; userId: string | undefined; state: "busy" | "success" | "partial" | "error"; text: string } | null;
  schedule: { key: string; userId: string | undefined; nextAutoAt: number; cooldownUntil: number; delay: number; blocked: boolean } | null;
  settledRefresh: number; lastUpdated: string | null;
};
export type WorkspacePreservation = {
  version: 2; principalId: string; contextKey: string;
  workspace: PlanningWorkspace; history: PlanningWorkspace[];
  view: { selectedDate: { context: string; date: string } | null; selectedPlayer: string | null; tab: string };
  local: PreservedKey[]; session: PreservedKey; remote: PreservationRemote; provider: PreservationProvider | null; checksum: string;
};

export function preservationKeys(principalId: string, context: PlanningContext): string[] {
  const key = contextStorageKey(context, principalId);
  const view = JSON.stringify([principalId, workspaceContextKey(context)]);
  return [workspaceStorageKey(principalId), key, `${key}:undo`, `fhfh:rso:view-date:v1:${encodeURIComponent(view)}`];
}

export function readPreservedKeys(storage: Pick<Storage, "getItem">, keys: readonly string[]): PreservedKey[] {
  return keys.map(key => ({ key, value: storage.getItem(key) }));
}

export function preservationJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(preservationJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => `${JSON.stringify(key)}:${preservationJson(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

export async function preservationChecksum(value: unknown): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("Secure backup checksums are unavailable in this browser.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(preservationJson(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function validatePreservation(backup: WorkspacePreservation, principalId: string, contextKey: string,
  digest = preservationChecksum): Promise<void> {
  if (!backup || backup.version !== 2 || backup.principalId !== principalId || backup.contextKey !== contextKey
    || !principalId || !/^[a-f0-9]{64}$/.test(backup.checksum ?? "")) throw new Error("Backup principal or context does not match.");
  const { checksum, ...payload } = backup;
  if (await digest(payload) !== checksum) throw new Error("Backup checksum does not match. Nothing was restored.");
  const workspace = workspaceSchema.parse(backup.workspace);
  if (workspaceContextKey(workspace.context) !== contextKey || !Array.isArray(backup.history) || backup.history.length > WORKSPACE_HISTORY_LIMIT) throw new Error("Invalid backup context or Undo history.");
  if (backup.provider !== null) {
    const provider = backup.provider;
    if (!provider || !Number.isInteger(provider.settledRefresh) || provider.settledRefresh < 0
      || provider.lastUpdated !== null && !Number.isFinite(Date.parse(provider.lastUpdated))) throw new Error("Invalid provider authority backup.");
    if (provider.connected !== null && workspaceContextKey(snapshotSchema.parse(provider.connected).context) !== contextKey) throw new Error("Provider backup belongs to another context.");
    if (provider.capabilities !== null && (!provider.capabilities || ["roster", "availability", "rules", "matchup", "acquisitions"].some(key => typeof provider.capabilities![key as keyof ProviderCapabilities] !== "boolean")
      || !Array.isArray(provider.capabilities.limitations) || provider.capabilities.limitations.some(item => typeof item !== "string"))) throw new Error("Invalid provider capabilities backup.");
    const proposal = provider.proposal;
    if (proposal !== null) {
      if (!proposal || typeof proposal.snapshotId !== "string" || !Number.isInteger(proposal.intentRevision) || proposal.intentRevision < 0
        || !Array.isArray(proposal.issues) || proposal.issues.some(issue => !issue || issue.stepId !== null && typeof issue.stepId !== "string" || typeof issue.message !== "string")) throw new Error("Invalid provider proposal backup.");
      if (proposal.suggestedSteps !== null) workspaceSchema.parse({ ...workspace, intent: { ...workspace.intent, steps: proposal.suggestedSteps } });
    }
    for (const state of [provider.refresh, provider.schedule]) if (state !== null && (!state || state.key !== contextKey || state.userId !== principalId)) throw new Error("Provider refresh backup belongs to another principal or context.");
    if (provider.refresh !== null && (!["busy", "success", "partial", "error"].includes(provider.refresh.state) || typeof provider.refresh.text !== "string")) throw new Error("Invalid provider refresh backup.");
    if (provider.schedule !== null && ([provider.schedule.nextAutoAt, provider.schedule.cooldownUntil, provider.schedule.delay].some(value => !Number.isFinite(value) || value < 0) || typeof provider.schedule.blocked !== "boolean")) throw new Error("Invalid provider schedule backup.");
  }
  for (const entry of backup.history) if (workspaceContextKey(workspaceSchema.parse(entry).context) !== contextKey) throw new Error("Undo history belongs to another context.");
  if (!backup.view || !["itinerary", "roster", "candidates", "matchup"].includes(backup.view.tab)
    || backup.view.selectedPlayer !== null && typeof backup.view.selectedPlayer !== "string") throw new Error("Invalid backup view.");
  const day = backup.view.selectedDate;
  if (day && (day.context !== JSON.stringify([principalId, contextKey]) || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)
    || day.date < workspace.context.startDate || day.date > workspace.context.endDate)) throw new Error("Backup selected day belongs to another context.");
  const keys = preservationKeys(principalId, workspace.context);
  if (!backup.session || backup.session.key !== WORKSPACE_PRESERVATION_JOURNAL || backup.session.value !== null && typeof backup.session.value !== "string") throw new Error("Unexpected preservation journal scope.");
  if (!Array.isArray(backup.local) || backup.local.length !== keys.length || backup.local.some((entry, i) => entry.key !== keys[i]
    || entry.value !== null && typeof entry.value !== "string")) throw new Error("Backup contains unexpected storage keys.");
  // Raw persisted bytes and actual in-memory state are independent evidence. Preserve both even after a failed save.
  if (!backup.remote || typeof backup.remote.receiptId !== "string" || !backup.remote.receiptId) throw new Error("Missing authenticated backup receipt.");
  const row = backup.remote.row;
  if (row !== null) {
    if (typeof row.id !== "string" || row.user_id !== principalId || !Number.isInteger(row.lock_version) || Number(row.lock_version) < 1) throw new Error("Remote backup identity or version does not match.");
    const saved = saveWorkspaceSchema.parse({ workspace: row.workspace, snapshot: row.snapshot, expectedVersion: row.lock_version });
    const context = saved.workspace.context;
    if (workspaceContextKey(context) !== contextKey || row.provider !== context.provider || row.season_id !== context.seasonId
      || row.league_id !== context.leagueId || row.team_id !== context.teamId || row.start_date !== context.startDate || row.end_date !== context.endDate) throw new Error("Remote backup context does not match.");
  }
  if (preservationJson(backup).length > 8 * 1024 * 1024) throw new Error("Backup exceeds the safe restore request size.");
}

export async function capturePreservation(storage: Pick<Storage, "getItem">, principalId: string,
  workspace: PlanningWorkspace, history: readonly PlanningWorkspace[], view: WorkspacePreservation["view"], remote: PreservationRemote, originalJournal: string | null = null, provider: PreservationProvider | null = null): Promise<WorkspacePreservation> {
  const payload = JSON.parse(JSON.stringify({ version: 2, principalId, contextKey: workspaceContextKey(workspace.context), workspace,
    history, view, local: readPreservedKeys(storage, preservationKeys(principalId, workspace.context)), session: { key: WORKSPACE_PRESERVATION_JOURNAL, value: originalJournal }, remote, provider })) as Omit<WorkspacePreservation, "checksum">;
  const backup = { ...payload, checksum: await preservationChecksum(payload) };
  await validatePreservation(backup, principalId, payload.contextKey);
  assertPreservedKeys(storage, payload.local);
  return backup;
}

export function assertPreservedKeys(storage: Pick<Storage, "getItem">, expected: readonly PreservedKey[]): void {
  if (expected.some(entry => storage.getItem(entry.key) !== entry.value)) throw new Error("Workspace storage changed in another writer. Preservation is held.");
}

export function restorePreservedKeys(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  backup: readonly PreservedKey[], expected: readonly PreservedKey[]): void {
  if (backup.length !== expected.length || backup.some((entry, i) => entry.key !== expected[i].key)) throw new Error("Restore key scope does not match.");
  assertPreservedKeys(storage, expected);
  const put = (entry: PreservedKey) => entry.value === null ? storage.removeItem(entry.key) : storage.setItem(entry.key, entry.value);
  try { backup.forEach(put); assertPreservedKeys(storage, backup); }
  catch (error) {
    try { expected.forEach(put); assertPreservedKeys(storage, expected); }
    catch { throw new Error("Local restoration and rollback failed. Keep preservation held and retain the backup."); }
    throw error;
  }
}

/** Every cooperating RSO writer uses this origin-wide lock, including the global active pointer. */
/** Another tab is writing: an ordinary save there takes an instant, a preservation hold much longer. */
export class WorkspaceWriterBusy extends Error {}
export async function withWorkspaceWriter<T>(locks: LockManager | undefined, write: () => T): Promise<T> {
  if (!locks) return write();
  let asked = false;
  try {
    return await locks.request(WORKSPACE_WRITER_LOCK, { ifAvailable: true }, lock => {
      asked = true;
      if (!lock) throw new WorkspaceWriterBusy("Another RSO writer holds this workspace. Local changes have not been saved.");
      return write();
    });
  } catch (error) {
    // A browser that refuses storage refuses the lock too, in every tab, so there is no other writer to wait for.
    if (asked || (error as DOMException | null)?.name !== "SecurityError") throw error;
    return write();
  }
}

export async function acquirePreservationWriter(locks: LockManager | undefined): Promise<{ release: () => void }> {
  if (!locks) throw new Error("Exclusive workspace locking is unavailable. Preservation cannot be admitted.");
  return new Promise((resolve, reject) => {
    void locks.request(WORKSPACE_WRITER_LOCK, { ifAvailable: true }, lock => {
      if (!lock) { reject(new Error("Another RSO writer is active. Preservation cannot be admitted.")); return; }
      return new Promise<void>(release => resolve({ release }));
    }).catch(reject);
  });
}

/** The week RSO is on. The day turns at 3:00 a.m. New York time in every league (`planningDay`), so the Mon–Sun week resets
 * at Monday 3:00 a.m. there and the league's zone does not move it. A provider matchup that holds that day keeps its own
 * dates: it is entered at 3:00 a.m. on its first day and left at 3:00 a.m. after its last, never re-dated or split. */
export function currentPlanningRange(now: Date, _timeZone: string, period?: { startDate: string | null; endDate: string | null }) {
  const today = planningDay(now.toISOString());
  const valid = (date: string | null): date is string => Boolean(date && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(`${date}T12:00:00Z`)) && new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) === date);
  if (period && valid(period.startDate) && valid(period.endDate) && period.startDate <= today && today <= period.endDate)
    return { startDate: period.startDate, endDate: period.endDate, source: "provider" as const };
  return { ...calendarWeek(today), source: "calendar" as const };
}

/** A range whose last day is before RSO's day (it turns at 3:00 a.m. New York time): every game in it has been played, so nothing is left to
 * plan. A zone that cannot be read is not called ended. */
export function planningRangeEnded(context: Pick<PlanningContext, "endDate" | "timeZone">, now: Date) {
  try { new Intl.DateTimeFormat("en", { timeZone: context.timeZone }); } catch { return false; }
  return context.endDate < planningDay(now.toISOString());
}

/** The matchup a saved workspace belongs to, when its own entries say it runs past one week (TJ #333): an add or goalie
 * period that covers the saved dates, else saved dates of 8 to 21 days that hold a score or an opponent. Longer periods are
 * season or monthly limits, not matchups. Weekly periods say nothing about the matchup, so null means unknown. */
export function savedMatchup({ context, rules, managerRuleOverrides, realized, opponent }: PlanningWorkspace): { startDate: string; endDate: string } | null {
  const length = (span: { startDate: string; endDate: string }) => datesBetween(span.startDate, span.endDate).length;
  const long = (span: { startDate: string; endDate: string }) => length(span) > 7 && length(span) <= 21;
  // Noon puts a period written from a league's midnight on its first day; an end instant or date is the day after the last.
  const spans = [...rules.periods, ...managerRuleOverrides?.periods ?? []].filter(period => period.source === "manager").flatMap(period => {
    const start = Date.parse(period.start), end = Date.parse(period.end);
    return Number.isFinite(start) && Number.isFinite(end) ? [{ startDate: planningDay(new Date(start + 12 * 3_600_000).toISOString()), endDate: planningDay(new Date(end - 1).toISOString()) }] : [];
  });
  for (const goalie of [rules.goalieMinimum, managerRuleOverrides?.goalieMinimum]) if (goalie?.periodStart && goalie.periodEnd) {
    const last = datesBetween(goalie.periodStart, goalie.periodEnd).at(-2);
    if (last) spans.push({ startDate: goalie.periodStart, endDate: last });
  }
  const covering = spans.filter(span => long(span) && span.startDate <= context.startDate && context.endDate <= span.endDate)
    .sort((left, right) => length(left) - length(right))[0];
  if (covering) return covering;
  const saved = { startDate: context.startDate, endDate: context.endDate };
  return long(saved) && (opponent || Object.keys(realized ?? {}).length) ? saved : null;
}

/** TJ #171 (2026-12-17): RSO opens on the current week. The roster and league settings come along; what belongs to
 * another week does not, because adds reset every Monday: selected moves and manager locks outside the new dates, and
 * add periods that do not cover them. Week values (remaining waiver budget, goalie starts credited and their period,
 * matchup totals) are cleared when the new dates start outside the old range. A saved matchup that runs on into the new
 * week is not another week (TJ #333): it stays whole, with its score, opponent, goalie starts, locks and add periods; only
 * the past week's moves stay behind. One whose last day is before `today` is over, also midweek: the current week starts
 * without its values, and without add periods, moves and locks from before today. A move submitted before today goes too,
 * even when it takes effect today (TJ #612). `today` is RSO's day at the instant `current` was taken. Returns the same
 * object when nothing changes. */
export function moveToPlanningRange(workspace: PlanningWorkspace, current: { startDate: string; endDate: string }, today: string): PlanningWorkspace {
  const { context } = workspace, matchup = savedMatchup(workspace), over = matchup !== null && matchup.endDate < today;
  const running = matchup && !over && matchup.startDate <= current.endDate && current.startDate <= matchup.endDate ? matchup : null;
  // A provider's own longer dates are the matchup already.
  const range = running && !(current.startDate <= running.startDate && running.endDate <= current.endDate) ? running : current;
  const week = current.startDate > range.startDate ? current.startDate : range.startDate, movesFrom = over && today > week ? today : week;
  const inRange = (date: string) => date >= movesFrom && date <= range.endDate;
  const onDay = (instant: string) => { try { return inRange(planningDay(instant)); } catch { return false; } };
  const from = Date.parse(planningDayStart(over ? movesFrom : range.startDate)), until = Date.parse(planningDayEnd(range.endDate));
  const covers = (period: LeagueRules["periods"][number]) => Date.parse(period.end) > from && Date.parse(period.start) < until;
  const kept = new Set<string>();
  const steps = workspace.intent.steps.filter(step => {
    const keep = onDay(step.effectiveAt) && (!over || planningDay(step.at) >= today) && step.dependsOn.every(id => kept.has(id));
    if (keep) kept.add(step.id);
    return keep;
  });
  if (context.startDate === range.startDate && context.endDate === range.endDate && (range === current || steps.length === workspace.intent.steps.length)) return workspace;
  const sameWeek = running !== null || !over && context.startDate <= range.startDate && range.startDate <= context.endDate;
  const rules: LeagueRules = { ...workspace.rules, periods: workspace.rules.periods.filter(covers),
    ...(sameWeek ? {} : { goalieMinimum: { ...workspace.rules.goalieMinimum, credited: null, periodStart: null, periodEnd: null },
      ...(workspace.rules.waivers ? { waivers: { ...workspace.rules.waivers, remainingBudget: null } } : {}) }) };
  let overrides = workspace.managerRuleOverrides;
  if (overrides) {
    overrides = { ...overrides, ...(overrides.periods ? { periods: overrides.periods.filter(covers) } : {}) };
    if (overrides.periods && !overrides.periods.length) delete overrides.periods;
    if (!sameWeek) {
      if (overrides.waivers) overrides.waivers = { ...overrides.waivers, remainingBudget: null };
      if (overrides.goalieMinimum) {
        const { credited: _credited, periodStart: _start, periodEnd: _end, ...goalie } = overrides.goalieMinimum;
        if (Object.keys(goalie).length) overrides.goalieMinimum = goalie; else delete overrides.goalieMinimum;
      }
    }
  }
  return { ...workspace, context: { ...context, startDate: range.startDate, endDate: range.endDate }, rules,
    ...(overrides ? { managerRuleOverrides: overrides } : {}),
    ...(workspace.lockedAssignments ? { lockedAssignments: workspace.lockedAssignments.filter(lock => sameWeek && lock.date <= range.endDate || inRange(lock.date)) } : {}),
    intent: steps.length === workspace.intent.steps.length ? workspace.intent : { ...workspace.intent, steps, revision: workspace.intent.revision + 1 },
    ...(sameWeek ? {} : { realized: {}, opponent: null }) };
}

/** TJ #273 (2026-12-20): context.asOf is evidence time (the retained roster and retained schedule are read as of it), so
 * only a manual edit of the workspace stamps it. A week move (opening on the current week, Current week, a time-zone change
 * that recomputes the week) and a draft restored under its own dates keep the as-of they had. */
export function stampManualEdit(workspace: PlanningWorkspace, now: Date, transition: "edit" | "week_move" | "restored"): PlanningWorkspace {
  return workspace.context.provider === "manual" && transition === "edit"
    ? { ...workspace, context: { ...workspace.context, asOf: now.toISOString() } } : workspace;
}

/** A plan's dates in a sentence: "Dec 14–20", "Dec 28–Jan 3". */
export function datesText({ startDate, endDate }: Pick<PlanningContext, "startDate" | "endDate">): string {
  const day = (date: string) => new Date(`${date}T12:00:00Z`);
  const month = (date: string) => day(date).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return month(startDate) === month(endDate) ? `${month(startDate)} ${day(startDate).getUTCDate()}–${day(endDate).getUTCDate()}`
    : `${month(startDate)} ${day(startDate).getUTCDate()}–${month(endDate)} ${day(endDate).getUTCDate()}`;
}

/** When this league's adds reset after the plan's last day, from the add limit that covers it: a weekday for a weekly limit, with
 * the date for a longer one (a two-week matchup, a month). Null when the league has no limit or RSO doesn't know it. */
export function addsReset({ context, rules, managerRuleOverrides }: PlanningWorkspace): string | null {
  const last = Date.parse(planningDayEnd(context.endDate)) - 1;
  const limit = [...rules.periods, ...managerRuleOverrides?.periods ?? []].filter(period => period.source !== "unknown").map(period => {
    const end = alignReset(period.end, context.timeZone), start = Date.parse(alignReset(period.start, context.timeZone));
    return { end, start, length: Date.parse(end) - start, unlimited: period.unlimited };
  }).filter(period => period.start <= last && last < Date.parse(period.end)).sort((a, b) => a.length - b.length)[0];
  if (!limit) return managerRuleOverrides?.confirmedRuleNotes?.some(note => note.startsWith("rso-input:weekly-reset:")) ? "Monday" : null;
  if (limit.unlimited) return null;
  const day = new Date(`${planningDay(limit.end)}T12:00:00Z`), text = (options: Intl.DateTimeFormatOptions) => day.toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
  // An hour more or less where the clocks change inside the week.
  return limit.length <= 7.1 * 86_400_000 ? text({ weekday: "long" }) : `${text({ weekday: "long" })}, ${text({ month: "short", day: "numeric" })}`;
}

/** TJ #181 (2026-12-18): one line saying what opening on the current week left behind, or null when nothing was.
 * Counts selected moves, lineup locks and the manager's own Adds left entries; provider-reported periods are not his.
 * `stays`: that plan is proven stored under its own dates, so nothing was lost (TJ, December 28, 2026). */
export function clearedWeekNotice(before: PlanningWorkspace, after: PlanningWorkspace, stays = true): string | null {
  const managerPeriods = (workspace: PlanningWorkspace) => workspace.rules.periods.filter(period => period.source === "manager").length
    + (workspace.managerRuleOverrides?.periods?.length ?? 0);
  const cleared = [
    after.intent.steps.length < before.intent.steps.length && "planned moves",
    (after.lockedAssignments?.length ?? 0) < (before.lockedAssignments?.length ?? 0) && "lineup locks",
    managerPeriods(after) < managerPeriods(before) && "Adds left",
  ].filter((item): item is string => Boolean(item));
  if (!cleared.length) return null;
  // The same matchup in its next week: only the played week's moves went. One that is over left its values behind.
  const matchup = savedMatchup(before);
  if (!(matchup && matchup.startDate < after.context.startDate) && after.context.startDate <= before.context.startDate && before.context.endDate <= after.context.endDate)
    return "Planned moves from last week were cleared. This matchup's score, opponent and locks were kept.";
  const list = cleared.length === 1 ? cleared[0] : `${cleared.slice(0, -1).join(", ")} and ${cleared.at(-1)}`;
  const plural = cleared.length > 1 || cleared[0] !== "Adds left", reset = addsReset(before);
  const where = `with that ${datesBetween(before.context.startDate, before.context.endDate).length > 7 ? "matchup" : "week"}`;
  return `${list[0].toUpperCase()}${list.slice(1)} for ${datesText(before.context)} ${stays ? `${plural ? "stay" : "stays"} ${where}` : plural ? "were cleared" : "was cleared"}${reset ? `; adds reset ${reset}` : ""}.`;
}

export function currentProviderPeriod(snapshot: PlanningSnapshot | null, context: PlanningContext, now: Date) {
  const evidence = snapshot?.acquisitionEvidence;
  if (!snapshot || snapshot.context.provider !== "yahoo" || context.provider !== "yahoo"
    || snapshot.context.teamId !== context.teamId || snapshot.context.leagueId !== context.leagueId || snapshot.context.seasonId !== context.seasonId
    || snapshot.evidence.roster?.completeness !== "complete" || !evidence?.asOf
    || evidence.source !== "Yahoo team roster_adds and league current_week" || evidence.counter.coverageType !== "week"
    || evidence.counter.used === null || !evidence.period.containsHorizon
    || !evidence.period.week || evidence.counter.coverageWeek !== evidence.period.week
    // Matchup dates stay true for the whole period, so evidence read during this period is current (not only for
    // two minutes after the read: the range line fell back to Mon–Sun on the next render). Evidence from a clock
    // ahead of ours, or read before the period began, is not.
    || !Number.isFinite(Date.parse(evidence.asOf)) || Date.parse(evidence.asOf) - now.getTime() > 120000
    || !evidence.period.startDate || localDate(evidence.asOf, context.timeZone) < evidence.period.startDate) return undefined;
  return evidence.period;
}

export function defaultContext(now = new Date(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"): PlanningContext {
  const range = currentPlanningRange(now, timeZone);
  const today = planningDay(now.toISOString());
  const year = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 8 ? 1 : 0);
  return { provider: "manual", seasonId: year * 10000 + year + 1, leagueId: "manual", teamId: "manual", startDate: range.startDate, endDate: range.endDate, timeZone, asOf: now.toISOString() };
}

export function defaultRules(): LeagueRules {
  return { lineupMode: "daily", rosterSlots: { C: 2, LW: 2, RW: 2, D: 4, G: 2, UTIL: 1, BN: 4 }, acquisitionTiming: "unknown", acquisitionCost: null, periods: [], lineupPeriods: [], scoring: { mode: "points", weights: {}, categories: [] }, goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "unknown", periodStart: null, periodEnd: null }, unsupported: [] };
}

export function defaultIntent(): PlanIntent {
  return { revision: 0, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "early", goalieSplit: "mon_thu", alternativeCount: 10 };
}

export function defaultWorkspace(now = new Date()): PlanningWorkspace {
  return { version: 1, context: defaultContext(now), rules: defaultRules(), managerRuleOverrides: {}, roster: [], lockedAssignments: [], intent: defaultIntent(), manualPlayers: [], unresolvedNames: [], realized: {}, opponent: null };
}

/** Keep only the season, dates and time zone; nothing that could belong to an account. */
function ownerlessWorkspace(workspace: PlanningWorkspace): PlanningWorkspace {
  const { seasonId, startDate, endDate, timeZone, asOf } = workspace.context;
  return { ...defaultWorkspace(), context: { provider: "manual", seasonId, leagueId: "manual", teamId: "manual", startDate, endDate, timeZone, asOf } };
}

/** The anonymous slot never shows provider data. */
export function anonymousWorkspace(workspace: PlanningWorkspace): PlanningWorkspace {
  return workspace.context.provider === "manual" ? workspace : ownerlessWorkspace(workspace);
}

/** One-time move off the device-global layout. Its entries have no known owner (a manual one may hold a
 * "Continue manually" copy of an account's Yahoo roster and plan), so only the dates carry over. */
export function migrateLegacyWorkspace(storage: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">): void {
  const legacyKeys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => key === WORKSPACE_KEY || key?.startsWith(`${WORKSPACE_KEY}:context:`) === true);
  try {
    const raw = storage.getItem(WORKSPACE_KEY);
    const legacy = raw ? workspaceSchema.safeParse(JSON.parse(raw)) : null;
    if (legacy?.success && storage.getItem(ANONYMOUS_WORKSPACE_KEY) === null) storage.setItem(ANONYMOUS_WORKSPACE_KEY, JSON.stringify(ownerlessWorkspace(legacy.data)));
  } catch { /* An unreadable legacy pointer carries nothing over. */ }
  // Each key on its own, so one failure cannot leave later legacy entries behind.
  for (const key of legacyKeys) try { storage.removeItem(key); } catch { /* Retried on the next load. */ }
}

const PLANNED_STEP = /^(?:add|reserve):.+:\d+:(\d{4}-\d{2}-\d{2})(?::drop:.+)?$/, STREAMED_STEP = /^stream:\d+:\d+:/;
/** One saved move, with only the midnights RSO itself wrote moved to 3:00 a.m. New York time. The planner put `at` at league
 * midnight of the date in its own step id (the day before for next-day adds), and RSO derived a next-day add's effect as
 * the following midnight. A time the manager typed, "now", or a waiver's own clear time matches none of these and stays. */
function alignPlannedStep(step: PlanIntent["steps"][number], zone: string, nextDay: boolean): PlanIntent["steps"][number] {
  try {
    const planned = PLANNED_STEP.exec(step.id)?.[1], on = localDate(step.at, zone);
    const ours = STREAMED_STEP.test(step.id) || planned !== undefined && planned === (nextDay ? localDate(nextLocalMidnight(on, zone), zone) : on);
    const at = ours ? alignReset(step.at, zone) : step.at;
    const effectiveAt = step.effectiveAt === step.at ? at
      : nextDay && Date.parse(step.effectiveAt) === Date.parse(nextLocalMidnight(on, zone)) ? alignReset(step.effectiveAt, zone) : step.effectiveAt;
    return at === step.at && effectiveAt === step.effectiveAt ? step : { ...step, at, effectiveAt };
  } catch { return step; }
}

/** A workspace saved when adds reset at league midnight, moved to 3:00 a.m. New York time (D1): its date-only add periods and
 * the moves the manager selected from RSO's plans, so their scenario stays legal and in the same week. */
export function alignWorkspaceResets(workspace: PlanningWorkspace): PlanningWorkspace {
  const zone = workspace.context.timeZone, overrides = workspace.managerRuleOverrides;
  const periods = alignAddPeriods(workspace.rules.periods, zone), own = overrides?.periods && alignAddPeriods(overrides.periods, zone);
  const same = (a: readonly unknown[], b: readonly unknown[]) => a.every((item, index) => item === b[index]);
  const nextDay = (overrides?.acquisitionTiming ?? workspace.rules.acquisitionTiming) === "next_day";
  const steps = workspace.intent.steps.map(step => alignPlannedStep(step, zone, nextDay));
  if (same(periods, workspace.rules.periods) && (!own || same(own, overrides!.periods!)) && same(steps, workspace.intent.steps)) return workspace;
  return { ...workspace, intent: { ...workspace.intent, steps }, rules: { ...workspace.rules, periods }, ...(own ? { managerRuleOverrides: { ...overrides, periods: own } } : {}) };
}

/** The same move for an account save, whose plan and rules are shown as saved until the manager continues with them. An older
 * tab may still write midnights there; they are moved each time the save is opened, never written back on their own. */
export function alignAccountResets<T extends { workspace: PlanningWorkspace; snapshot: PlanningSnapshot | null }>(saved: T): T {
  if (!saved.workspace) return saved; // a save receipt can come back without its plan
  const workspace = alignWorkspaceResets(saved.workspace), { snapshot } = saved;
  const periods = snapshot && alignAddPeriods(snapshot.rules.periods, snapshot.context.timeZone);
  const same = !periods || periods.every((period, index) => period === snapshot.rules.periods[index]);
  return workspace === saved.workspace && same ? saved
    : { ...saved, workspace, snapshot: same ? snapshot : { ...snapshot, rules: { ...snapshot!.rules, periods: periods! } } };
}

export function readWorkspace(storage: Pick<Storage, "getItem">, context?: PlanningContext, principalId: string | null = null): PlanningWorkspace | null {
  try {
    const raw = (context ? storage.getItem(contextStorageKey(context, principalId)) : null) ?? storage.getItem(workspaceStorageKey(principalId));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    const parsed = workspaceSchema.safeParse(value);
    return parsed.success && (!context || workspaceContextKey(parsed.data.context) === workspaceContextKey(context)) ? alignWorkspaceResets(parsed.data) : null;
  } catch { return null; }
}

export function readWorkspaceHistory(storage: Pick<Storage, "getItem">, workspace: PlanningWorkspace, principalId: string | null = null): PlanningWorkspace[] {
  try {
    const raw = storage.getItem(`${contextStorageKey(workspace.context, principalId)}:undo`);
    if (!raw) return [];
    const saved = JSON.parse(raw);
    if (saved.version !== 1 || !Array.isArray(saved.entries) || saved.entries.length > WORKSPACE_HISTORY_LIMIT) return [];
    const current = workspaceSchema.safeParse(saved.current);
    const requested = workspaceSchema.safeParse(workspace);
    if (!current.success || !requested.success || JSON.stringify(alignWorkspaceResets(current.data)) !== JSON.stringify(requested.data)) return [];
    const entries: PlanningWorkspace[] = [];
    for (const entry of saved.entries) {
      const parsed = workspaceSchema.safeParse(entry);
      if (!parsed.success || workspaceContextKey(parsed.data.context) !== workspaceContextKey(workspace.context)) return [];
      entries.push(alignWorkspaceResets(parsed.data));
    }
    return entries;
  } catch { return []; }
}

/** The Undo steps as they are stored beside their plan. */
export const workspaceUndo = (workspace: PlanningWorkspace, history: readonly PlanningWorkspace[]) => JSON.stringify({ version: 1, current: workspace,
  entries: history.filter(entry => workspaceContextKey(entry.context) === workspaceContextKey(workspace.context)).slice(-WORKSPACE_HISTORY_LIMIT) });

export function writeWorkspace(storage: Pick<Storage, "setItem">, workspace: PlanningWorkspace, history: readonly PlanningWorkspace[] = [], principalId: string | null = null): string | null {
  try {
    const value = JSON.stringify(workspace);
    storage.setItem(contextStorageKey(workspace.context, principalId), value);
    storage.setItem(workspaceStorageKey(principalId), value);
    storage.setItem(`${contextStorageKey(workspace.context, principalId)}:undo`, workspaceUndo(workspace, history));
    return null;
  }
  catch { return "This browser could not save the workspace. Your current changes remain available until this tab closes or reloads."; }
}

/** Keep only inputs needed to resume a local plan; provider availability must be reverified. */
export function retainProviderInputs(workspace: PlanningWorkspace, snapshot: PlanningSnapshot): PlanningWorkspace {
  const referenced = new Set([
    ...snapshot.roster.map((entry) => entry.playerId),
    ...(workspace.lockedAssignments ?? []).map((entry) => entry.playerId),
    ...workspace.intent.steps.flatMap((step) => [step.playerId, step.dropPlayerId].filter((id): id is string => Boolean(id))),
    ...workspace.intent.protectedPlayerIds,
    ...workspace.intent.excludedPlayerIds,
  ]);
  const players = new Map([...workspace.manualPlayers, ...snapshot.players].filter((player) => referenced.has(player.id)).map((player) => [player.id, player]));
  const manualPlayers: PlanningPlayer[] = [...players.values()].map((player) => ({
    id: player.id, nhlId: player.nhlId, name: player.name, teamAbbreviation: player.teamAbbreviation,
    nhlTeamId: player.nhlTeamId, rosterRevision: player.rosterRevision,
    eligiblePositions: player.eligiblePositions, playerClass: player.playerClass,
    eligibilityVerified: workspace.manualPlayers.some(manual => manual.id === player.id && manual.eligibilityVerified === true),
    availability: "unknown", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [],
  }));
  return { ...workspace, context: snapshot.context, rules: snapshot.rules, roster: snapshot.roster, manualPlayers };
}

export function resolveImportedNames(names: string, catalog: readonly PlanningPlayer[]): { matched: PlanningPlayer[]; unresolved: string[] } {
  const byName = new Map<string, PlanningPlayer[]>();
  for (const player of catalog) {
    const key = player.name.trim().toLocaleLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), player]);
  }
  const matched = new Map<string, PlanningPlayer>();
  const unresolved: string[] = [];
  for (const name of names.split(/[\n,;]+/).map((part) => part.trim()).filter(Boolean)) {
    const candidates = byName.get(name.toLocaleLowerCase()) ?? [];
    if (candidates.length === 1) matched.set(candidates[0].id, candidates[0]);
    else unresolved.push(name);
  }
  return { matched: [...matched.values()], unresolved };
}

/** Retained roster evidence supports schedule analysis, never fresh availability or transactions. */
export function retainedScheduleSnapshot(workspace: PlanningWorkspace, data: PlanningData, asOf: string): PlanningSnapshot | null {
  if (!workspace.roster.length) return null;
  const catalog = new Map(data.players.map(player => [player.id, player]));
  const players = [...new Map([...data.players, ...workspace.manualPlayers].map((player): [string, PlanningPlayer] => {
    const current = catalog.get(player.id);
    const sameIdentity = !!current && current.nhlId === player.nhlId && current.teamAbbreviation === player.teamAbbreviation;
    return [player.id, { ...player, availability: "unknown" as const, canDrop: null, reserveEligibility: [],
      nhlTeamId: sameIdentity ? current.nhlTeamId ?? player.nhlTeamId : undefined,
      rosterRevision: sameIdentity ? current.rosterRevision ?? player.rosterRevision : undefined,
      eligibilityVerified: sameIdentity ? player.eligibilityVerified ?? current.eligibilityVerified ?? false
        : !current && player.eligibilityVerified === true } ];
  })).values()];
  return {
    id: `retained:${workspace.context.teamId}:${workspace.context.startDate}:${workspace.context.endDate}:${asOf}`,
    context: { ...workspace.context, asOf }, players, roster: workspace.roster, games: data.games, forecasts: data.forecasts, baselineSources: data.baselineSources, participationSources: data.participationSources, forecastManifest: data.forecastManifest,
    rules: { ...workspace.rules, acquisitionTiming: "unknown", acquisitionCost: null, periods: [], goalieMinimum: { ...workspace.rules.goalieMinimum, credited: null }, unsupported: [...workspace.rules.unsupported, "Retained roster inputs are unverified; this is provisional schedule analysis."] },
    lockedAssignments: workspace.lockedAssignments ?? [], realized: {}, opponent: null,
    evidence: { ...data.evidence, roster: { source: "Retained local roster", asOf: workspace.context.asOf, seasonId: workspace.context.seasonId, completeness: "partial", limitations: ["Yahoo has not verified this roster, its locks or player availability for the current analysis."] } },
  };
}
