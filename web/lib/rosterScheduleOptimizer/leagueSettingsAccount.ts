import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import supabase from "lib/supabase/client";
import { deviceStorage } from "./deviceStorage";
import { carryLeagueConfirmations, carryLeagueSetup, forgetInLeagueRecord, leagueConfirmationsKey, mergeLeagueConfirmations, parseLeagueConfirmations,
  readLeagueConfirmations, rememberLeagueSetup, writeLeagueConfirmations, type LeagueConfirmations } from "./leagueConfirmations";
import type { PlanningContext, PlanningWorkspace } from "./planningTypes";
import { workspaceContextKey } from "./workspace";

/**
 * League settings saved to the account (TJ 2026-12-06). F-25's per-league record (`leagueConfirmations.ts`) also lives on
 * the signed-in account, per league team, so it follows the login to any browser or device, with no button:
 * - Each league team is read once per page session. An account record, when there is one, is authoritative: it
 *   replaces this browser's copy, so an "Ask again" made on another device stays made. With none yet, this browser's
 *   F-25 record seeds it. If the account cannot be reached the page keeps the browser record and saves nothing there.
 * - Changes are queued as edits to whatever the account holds and sent after a short pause, with the record's version.
 *   If another device saved first, the latest record is read and the same edits are applied to it once more.
 * - Nothing is sent for a team whose read has not finished, an unchanged record, or a record that would only create
 *   an empty row. Manual leagues and signed-out visitors have no key, so nothing is read or saved for them.
 */
export type LeagueTeam = Pick<PlanningContext, "provider" | "seasonId" | "leagueId" | "teamId">;
export type LeagueSession = { accessToken: string; userId: string };
type Edit = (base: LeagueConfirmations | null) => LeagueConfirmations | null;
type Server = { version: number | null; record: LeagueConfirmations | null };
type KeyState = {
  team: LeagueTeam; principalId: string; ready: Promise<LeagueConfirmations | null>;
  /** null: the account could not be read, so this key stays browser-only for the page session. */
  server: Server | null; base: LeagueConfirmations | null; edits: Edit[];
  timer: ReturnType<typeof setTimeout> | null; flushing: Promise<void> | null;
};

export const LEAGUE_SETTINGS_PATH = "/api/v1/roster-schedule-optimizer/league-settings";
export const LEAGUE_SETTINGS_DEBOUNCE_MS = 1500;
/** A stalled read must not hold the page off its browser record: it counts as unavailable. */
export const LEAGUE_SETTINGS_READ_TIMEOUT_MS = 5000;

const emptyRecord = (record: LeagueConfirmations | null) => !record || (!record.confirmedRuleNotes.length && !record.timeZone && !record.acquisitionTiming
  && !record.goalieCounts && !record.goaliePenalty && !record.setup);
const sameRecord = (a: LeagueConfirmations | null, b: LeagueConfirmations | null) => JSON.stringify(a) === JSON.stringify(b);
const teamOf = (context: LeagueTeam): LeagueTeam => ({ provider: context.provider, seasonId: context.seasonId, leagueId: context.leagueId, teamId: context.teamId });
const query = (team: LeagueTeam) => new URLSearchParams({ provider: team.provider, seasonId: String(team.seasonId), leagueId: team.leagueId, teamId: team.teamId }).toString();

type Account = { status: "found"; record: LeagueConfirmations; version: number } | { status: "absent" } | { status: "conflict" } | { status: "unavailable" };
async function readAccount(response: Response): Promise<Account> {
  if (response.status === 409) return { status: "conflict" };
  if (!response.ok) return { status: "unavailable" };
  const body = await response.json();
  if (body?.data === null) return { status: "absent" };
  const version = body?.data?.version;
  if (!Number.isInteger(version)) return { status: "unavailable" };
  return { status: "found", record: parseLeagueConfirmations(body.data.settings) ?? { version: 1, confirmedRuleNotes: [] }, version };
}

export async function fetchAccountLeagueSettings(team: LeagueTeam, session: LeagueSession, fetchImpl: typeof fetch = fetch,
  timeoutMs = LEAGUE_SETTINGS_READ_TIMEOUT_MS): Promise<Account> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<Account>(resolve => { timer = setTimeout(() => { controller.abort(); resolve({ status: "unavailable" }); }, timeoutMs); });
  try {
    return await Promise.race([timedOut, fetchImpl(`${LEAGUE_SETTINGS_PATH}?${query(team)}`,
      { headers: { Authorization: `Bearer ${session.accessToken}` }, cache: "no-store", signal: controller.signal }).then(readAccount)]);
  } catch { return { status: "unavailable" }; } finally { clearTimeout(timer); }
}

export async function putAccountLeagueSettings(team: LeagueTeam, settings: LeagueConfirmations, expectedVersion: number | null, session: LeagueSession,
  fetchImpl: typeof fetch = fetch): Promise<Account> {
  try {
    return await readAccount(await fetchImpl(LEAGUE_SETTINGS_PATH, { method: "PUT", keepalive: true,
      headers: { Authorization: `Bearer ${session.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ team: teamOf(team), settings, expectedVersion }) }));
  } catch { return { status: "unavailable" }; }
}

async function supabaseSession(): Promise<LeagueSession | null> {
  const session = (await supabase.auth.getSession()).data.session;
  return session?.access_token && session.user?.id ? { accessToken: session.access_token, userId: session.user.id } : null;
}

export class LeagueSettingsSync {
  private keys = new Map<string, KeyState>();
  constructor(private options: { session?: () => Promise<LeagueSession | null>; fetchImpl?: typeof fetch; debounceMs?: number; readTimeoutMs?: number } = {}) {}
  private session() { return (this.options.session ?? supabaseSession)(); }

  /** The record this league team starts from: the account's, else this browser's. Read once per key: only that first
   * call reports `fromAccount`, so a later call (a team switched back to) never rewinds this browser's newer copy. */
  load(key: string, team: LeagueTeam, principalId: string, browser: LeagueConfirmations | null): Promise<{ record: LeagueConfirmations | null; fromAccount: boolean }> {
    const existing = this.keys.get(key);
    if (existing) return existing.ready.then(() => ({ record: existing.base, fromAccount: false }));
    const state: KeyState = { team: teamOf(team), principalId, server: null, base: browser, edits: [], timer: null, flushing: null, ready: Promise.resolve(browser) };
    state.ready = (async () => {
      const session = await this.session().catch(() => null);
      if (!session || session.userId !== principalId) return browser;
      const account = await fetchAccountLeagueSettings(state.team, session, this.options.fetchImpl, this.options.readTimeoutMs);
      if (account.status === "found") { state.server = { version: account.version, record: account.record }; state.base = account.record; }
      else if (account.status === "absent") state.server = { version: null, record: null };
      return state.base;
    })();
    this.keys.set(key, state);
    return state.ready.then(record => ({ record, fromAccount: state.server?.version != null }));
  }

  /** Queues one edit for the account and sends it after the pause. A key that was never loaded is not saved. */
  save(key: string, edit: Edit): void {
    const state = this.keys.get(key);
    if (!state) return;
    state.edits.push(edit);
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => { state.timer = null; void this.flush(key); }, this.options.debounceMs ?? LEAGUE_SETTINGS_DEBOUNCE_MS);
  }

  async flushAll(): Promise<void> { await Promise.all([...this.keys.keys()].map(key => this.flush(key))); }

  async flush(key: string): Promise<void> {
    const state = this.keys.get(key);
    if (!state) return;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    if (state.flushing) { await state.flushing; if (state.edits.length) return this.flush(key); return; }
    state.flushing = this.send(state).finally(() => { state.flushing = null; });
    await state.flushing;
  }

  private async send(state: KeyState): Promise<void> {
    await state.ready;
    for (let attempt = 0; attempt < 2 && state.edits.length; attempt += 1) {
      const server = state.server;
      // Browser-only key, or the account changed hands: the edits stay in this browser's record only.
      const session = server ? await this.session().catch(() => null) : null;
      if (!server || !session || session.userId !== state.principalId) { state.edits = []; return; }
      // A copy: edits queued while this write is in flight stay queued for the next one.
      const edits = [...state.edits];
      const desired = edits.reduce<LeagueConfirmations | null>((record, edit) => edit(record), state.base);
      if (!desired || (server.version === null && emptyRecord(desired)) || (server.version !== null && sameRecord(desired, server.record))) {
        state.edits = state.edits.slice(edits.length); state.base = desired; return;
      }
      const result = await putAccountLeagueSettings(state.team, desired, server.version, session, this.options.fetchImpl);
      if (result.status === "found") {
        state.server = { version: result.version, record: result.record }; state.base = result.record; state.edits = state.edits.slice(edits.length); return;
      }
      if (result.status !== "conflict") { state.edits = []; return; }
      // Another device saved first: start again from its record and apply the same edits once more.
      const latest = await fetchAccountLeagueSettings(state.team, session, this.options.fetchImpl, this.options.readTimeoutMs);
      if (latest.status === "found") { state.server = { version: latest.version, record: latest.record }; state.base = latest.record; }
      else if (latest.status === "absent") { state.server = { version: null, record: null }; }
      else { state.edits = []; return; }
    }
    state.edits = [];
  }

  /** What the account side holds for a key now (after saves), for mirroring into this browser. */
  current(key: string): LeagueConfirmations | null | undefined { return this.keys.get(key)?.base; }
}

const setupKey = (workspace: PlanningWorkspace) => `${workspace.intent.goalieCoverage}:${workspace.intent.goalieWindow}:${workspace.intent.goalieSplit}`;

/**
 * The page's league-settings wiring: reads the league team's record (account first), carries what a range lacks,
 * records each answer and setup change in this browser and on the account, and returns the "Ask again" handler.
 * `ready` is false while the workspace is loading, a saved plan is read-only, or preservation holds the plan.
 */
export function useLeagueSettings({ principalId, workspace, ready, setWorkspace, sync: injected }: {
  principalId: string | null; workspace: PlanningWorkspace; ready: boolean;
  setWorkspace: Dispatch<SetStateAction<PlanningWorkspace>>; sync?: LeagueSettingsSync;
}) {
  const syncRef = useRef<LeagueSettingsSync | null>(injected ?? null);
  if (!syncRef.current) syncRef.current = new LeagueSettingsSync();
  const sync = syncRef.current;
  const accountKey = workspaceContextKey(workspace.context);
  const leagueKey = principalId ? leagueConfirmationsKey(principalId, workspace.context) : null;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [carried, setCarried] = useState<{ key: string; ids: string[] } | null>(null);
  const mergedRange = useRef<string | null>(null);
  const openedSetup = useRef<{ range: string; setup: string } | null>(null);
  const loaded = ready && leagueKey !== null && loadedKey === leagueKey;

  useEffect(() => {
    if (!ready || !leagueKey || !principalId) return;
    let live = true;
    void sync.load(leagueKey, workspace.context, principalId, readLeagueConfirmations(deviceStorage(), leagueKey)).then(({ record, fromAccount }) => {
      // The account record is authoritative: this browser's copy becomes it.
      if (fromAccount && record) writeLeagueConfirmations(deviceStorage(), leagueKey, record);
      if (live) setLoadedKey(leagueKey);
    });
    return () => { live = false; };
    // The key holds the team; the context object changes with every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, leagueKey, principalId, sync]);

  // League answers (F-25): once per range fill what it lacks; afterwards each change updates the record.
  useEffect(() => {
    if (!loaded || !leagueKey) return;
    if (mergedRange.current !== accountKey) {
      mergedRange.current = accountKey;
      const record = readLeagueConfirmations(deviceStorage(), leagueKey);
      const { carried: ids } = carryLeagueConfirmations(workspace.managerRuleOverrides, record);
      setCarried({ key: accountKey, ids });
      if (ids.length) {
        setWorkspace(current => workspaceContextKey(current.context) === accountKey
          ? { ...current, managerRuleOverrides: carryLeagueConfirmations(current.managerRuleOverrides, record).overrides } : current);
        return;
      }
    }
    const overrides = workspace.managerRuleOverrides;
    writeLeagueConfirmations(deviceStorage(), leagueKey, mergeLeagueConfirmations(readLeagueConfirmations(deviceStorage(), leagueKey), overrides));
    sync.save(leagueKey, base => mergeLeagueConfirmations(base, overrides));
  }, [loaded, leagueKey, accountKey, workspace.managerRuleOverrides, setWorkspace, sync]);

  // Goalie setup: an untouched plan takes the league's last choice when its range opens; only a real change records one.
  const setup = setupKey(workspace);
  useEffect(() => {
    if (!loaded || !leagueKey) return;
    if (openedSetup.current?.range !== accountKey) {
      const record = readLeagueConfirmations(deviceStorage(), leagueKey);
      const { intent, carried: took } = carryLeagueSetup(workspace.intent, record);
      openedSetup.current = { range: accountKey, setup: `${intent.goalieCoverage}:${intent.goalieWindow}:${intent.goalieSplit}` };
      if (took) setWorkspace(current => workspaceContextKey(current.context) === accountKey ? { ...current, intent: carryLeagueSetup(current.intent, record).intent } : current);
      return;
    }
    if (openedSetup.current.setup === setup) return;
    openedSetup.current = { range: accountKey, setup };
    const intent = workspace.intent;
    writeLeagueConfirmations(deviceStorage(), leagueKey, rememberLeagueSetup(readLeagueConfirmations(deviceStorage(), leagueKey), intent));
    sync.save(leagueKey, base => rememberLeagueSetup(base, intent));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, leagueKey, accountKey, setup, setWorkspace, sync]);

  // Unsent changes go out when the page is hidden or left.
  useEffect(() => {
    const flush = () => { void sync.flushAll(); };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [sync]);

  /** "Ask again": forgets one answer in this browser's record and on the account. The caller clears it in the range. */
  const forget = (id: string) => {
    if (!leagueKey) return;
    const record = forgetInLeagueRecord(readLeagueConfirmations(deviceStorage(), leagueKey), id);
    if (record) writeLeagueConfirmations(deviceStorage(), leagueKey, record);
    sync.save(leagueKey, base => forgetInLeagueRecord(base, id));
    setCarried(current => current && { ...current, ids: current.ids.filter(carriedId => carriedId !== id) });
  };
  return { leagueKey, carriedIds: carried?.key === accountKey ? carried.ids : [], forget };
}
