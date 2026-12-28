import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import type { FantraxRosterRead } from "lib/integrations/fantrax/rosterRead";
import { deviceStorage } from "lib/rosterScheduleOptimizer/deviceStorage";
import {
  applyFantraxRosterRead, fantraxLoadBlock, fantraxRecordFor, fantraxReadAnswers, fantraxSourceMatches, fantraxSyncStale, fantraxSyncStorageKey,
  readFantraxSync, writeFantraxSync, type FantraxLoadGap, type FantraxLoadRequest, type FantraxSyncRecord,
} from "lib/rosterScheduleOptimizer/fantraxRosterLoad";
import type { PlanningPlayer, PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

import { SignInChanged } from "./signInChanged";
import styles from "./RosterScheduleOptimizer.module.scss";

/** Shown only when the build turns it on; the server keeps its own default-off switch and answers 409 without it. */
export const FANTRAX_ROSTER_LOAD_UI = process.env.NEXT_PUBLIC_FANTRAX_RSO_ROSTER_READ === "true";

export type FantraxLinkedTeam = { id: string; teamName: string; leagueName: string };
export type FantraxRequest = (body: Record<string, unknown>, signal: AbortSignal) => Promise<{ status: number; body: unknown }>;
type TeamList = { leagueKey: string; leagueName: string; sample: boolean; teams: Array<{ teamKey: string; name: string }> };

const GAP_REASON: Record<FantraxLoadGap["reason"], string> = {
  needs_match: "needs a match", not_in_player_list: "not in this week's player list", no_eligibility: "Fantrax listed no positions",
};
const CHOSEN_LABEL = "Chosen by you, not verified";
const VERIFIED_LABEL = "Verified team";

function failureText(status: number, body: unknown) {
  const row = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const text = typeof row.error === "string" && row.error.trim() ? row.error : `Fantrax could not be reached (${status}).`;
  const wait = typeof row.retryAfterSeconds === "number" && row.retryAfterSeconds > 0 && !/try again/i.test(text) ? ` Try again in ${Math.ceil(row.retryAfterSeconds / 60)} min.` : "";
  return status === 409 && row.code === undefined ? "Loading from Fantrax isn't switched on here." : `${text}${wait}`;
}

const when = (iso: string) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };
const day = (value: string) => value.slice(0, 10);

/**
 * Load a Manual roster from Fantrax: a linked team (the server re-checks with Fantrax that it is the user's: verified)
 * or a team picked from a pasted league ID (chosen by the user, never verified). The roster in the workspace is the last
 * good snapshot; a failed or stale sync leaves it as it is and says so.
 */
export function FantraxRosterLoader({ workspace, edit, catalog, linkedTeams, principalId, readOnly, today, request, onLoaded }: {
  workspace: PlanningWorkspace;
  edit: (change: (current: PlanningWorkspace) => PlanningWorkspace) => void;
  catalog: readonly PlanningPlayer[];
  linkedTeams: readonly FantraxLinkedTeam[];
  principalId: string | null;
  readOnly: boolean;
  today: string;
  request: FantraxRequest;
  onLoaded: (text: string) => void;
}) {
  const storageKey = fantraxSyncStorageKey(principalId, workspace.context);
  const [storedRecord, setRecord] = useState<FantraxSyncRecord | null>(null);
  // Shown and used only while it still describes this roster (see fantraxRecordFor).
  const record = fantraxRecordFor(workspace, storedRecord);
  const [mode, setMode] = useState<"linked" | "league">(linkedTeams.length ? "linked" : "league");
  const [linkedId, setLinkedId] = useState("");
  const [leagueInput, setLeagueInput] = useState("");
  const [teamList, setTeamList] = useState<TeamList | null>(null);
  const [teamKey, setTeamKey] = useState("");
  const [busy, setBusy] = useState<"teams" | "roster" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failedAt, setFailedAt] = useState<string | null>(null);
  const sequence = useRef(0);
  const latest = useRef(workspace);
  latest.current = workspace;
  const controller = useRef<AbortController | null>(null);

  // A new roster (league name or account) has its own record; any request still out belongs to the old one.
  useEffect(() => {
    setRecord(typeof window === "undefined" ? null : readFantraxSync(deviceStorage(), storageKey));
    setError(null); setFailedAt(null);
    return () => { sequence.current += 1; controller.current?.abort(); };
  }, [storageKey]);
  useEffect(() => { if (!linkedId && linkedTeams[0]) setLinkedId(linkedTeams[0].id); }, [linkedId, linkedTeams]);

  const begin = () => {
    sequence.current += 1; controller.current?.abort();
    const next = new AbortController(); controller.current = next;
    const ticket = sequence.current;
    return { signal: next.signal, current: () => ticket === sequence.current };
  };
  /** Any change of choice drops a reply still on its way (A → B → A never applies A's late answer to B). */
  const changeChoice = (apply: () => void) => { sequence.current += 1; controller.current?.abort(); setBusy(null); setError(null); apply(); };

  const selected: FantraxLoadRequest | null = mode === "linked"
    ? linkedId ? { access: "verified_owner", teamId: linkedId } : null
    : teamList && teamKey ? { access: "chosen_by_user", leagueKey: teamList.leagueKey, teamKey } : null;
  const block = selected ? fantraxLoadBlock(workspace, record, selected) : null;
  const syncing = Boolean(selected && record && fantraxSourceMatches(record.source, selected));
  const loadReason = readOnly ? "This saved plan is read-only." : !selected ? (mode === "linked" ? "Choose a linked team." : "Find the league's teams, then choose one.") : block;

  const findTeams = async () => {
    const { signal, current } = begin();
    setBusy("teams"); setError(null); setTeamList(null); setTeamKey("");
    try {
      const response = await request({ provider: "fantrax", read: "league-teams", leagueId: leagueInput.trim() }, signal);
      if (!current()) return;
      // The route answers { success, league: { access, league: { externalLeagueKey, name }, teams, sample? } }.
      const body = response.body as { success?: boolean; league?: { league?: { externalLeagueKey?: string; name?: string }; teams?: TeamList["teams"]; sample?: boolean } } | null;
      const league = body?.league;
      if (response.status !== 200 || !body?.success || !league?.league?.externalLeagueKey || !Array.isArray(league.teams)) { setError(failureText(response.status, body)); return; }
      setTeamList({ leagueKey: league.league.externalLeagueKey, leagueName: league.league.name ?? league.league.externalLeagueKey, sample: league.sample === true, teams: league.teams });
      setTeamKey(league.teams?.length === 1 ? league.teams[0].teamKey : "");
    } catch (caught) {
      if (current() && !(caught instanceof Error && caught.name === "AbortError")) setError(caught instanceof SignInChanged ? caught.message : "Fantrax could not be reached. Nothing was changed.");
    } finally { if (current()) setBusy(null); }
  };

  const load = async () => {
    if (!selected || loadReason) return;
    const requested = selected;
    const { signal, current } = begin();
    setBusy("roster"); setError(null);
    const date = today;
    try {
      const response = await request(requested.access === "verified_owner"
        ? { provider: "fantrax", read: "roster", teamId: requested.teamId, date }
        : { provider: "fantrax", read: "chosen-roster", leagueId: requested.leagueKey, teamKey: requested.teamKey, date }, signal);
      if (!current()) return;
      const body = response.body as { success?: boolean; roster?: FantraxRosterRead } | null;
      if (response.status !== 200 || !body?.success || !body.roster) {
        setError(failureText(response.status, body)); setFailedAt(new Date().toISOString()); return;
      }
      const read = body.roster;
      if (!fantraxReadAnswers(read, requested)) { setError("Fantrax answered for a different team; nothing was loaded."); setFailedAt(new Date().toISOString()); return; }
      if (read.period?.selectedForDate !== date) { setError("Fantrax answered for a different day; nothing was loaded."); setFailedAt(new Date().toISOString()); return; }
      if (!read.players?.length) { setError("Fantrax returned an empty roster for this team; nothing was loaded."); setFailedAt(new Date().toISOString()); return; }
      const options = { requested, synced: fantraxRecordFor(latest.current, storedRecord), syncedAt: new Date().toISOString() };
      const base = latest.current;
      let result: ReturnType<typeof applyFantraxRosterRead>;
      // The destination rule is checked again here, against the roster as it is now, not as it was when Load was pressed.
      try { result = applyFantraxRosterRead(base, read, catalog, options); }
      catch (caught) { setError(caught instanceof Error ? caught.message : "Nothing was loaded."); return; }
      edit((now) => {
        if (now === base) return result.workspace;
        try { return applyFantraxRosterRead(now, read, catalog, options).workspace; } catch { return now; }
      });
      const saved = result.record;
      if (typeof window !== "undefined") writeFantraxSync(deviceStorage(), storageKey, saved);
      setRecord(saved); setFailedAt(null);
      onLoaded(`Loaded ${saved.teamName} from Fantrax: ${saved.playerIds.length} ${saved.playerIds.length === 1 ? "player" : "players"}${saved.gaps.length ? `, ${saved.gaps.length} not added (listed under Load from Fantrax)` : ""}.`);
    } catch (caught) {
      if (current() && !(caught instanceof Error && caught.name === "AbortError")) { setError(caught instanceof SignInChanged ? caught.message : "Fantrax could not be reached. Nothing was changed."); setFailedAt(new Date().toISOString()); }
    } finally { if (current()) setBusy(null); }
  };

  const stale = record ? fantraxSyncStale(record, today) : false;
  const sourceLabel = record?.source.access === "verified_owner" ? VERIFIED_LABEL : CHOSEN_LABEL;
  return (
    <div role="group" aria-labelledby="rso-fantrax-load-heading">
      <p><strong id="rso-fantrax-load-heading">Load from Fantrax</strong></p>
      <div className={`${styles.objectiveSwitch} ${styles.tabRow}`} role="group" aria-label="Fantrax team source">
        <button type="button" aria-pressed={mode === "linked"} onClick={() => changeChoice(() => setMode("linked"))}>Linked team</button>
        <button type="button" aria-pressed={mode === "league"} onClick={() => changeChoice(() => setMode("league"))}>League ID</button>
      </div>
      {mode === "linked" ? (linkedTeams.length ? <>
        <label className={styles.field}>Linked Fantrax team<select value={linkedId} onChange={(event) => { const value = event.target.value; changeChoice(() => setLinkedId(value)); }}>
          {linkedTeams.map((team) => <option key={team.id} value={team.id}>{team.teamName} — {team.leagueName}</option>)}</select></label>
        <small>{VERIFIED_LABEL}: each load asks Fantrax to confirm this team is yours.</small>
      </> : <p className={styles.setupNote}>No Fantrax team is linked. <Link href="/account">Link one in Account settings ›</Link> or use a league ID.</p>) : <>
        <label className={styles.field}>Fantrax league ID or league page address<input value={leagueInput} onChange={(event) => { const value = event.target.value; changeChoice(() => { setLeagueInput(value); setTeamList(null); setTeamKey(""); }); }} placeholder="From your league page address" /></label>
        <button type="button" onClick={() => void findTeams()} disabled={busy !== null || !leagueInput.trim()}>{busy === "teams" ? "Finding teams…" : "Find teams"}</button>
        {teamList && <label className={styles.field}>Team in {teamList.leagueName}{teamList.sample ? " (sample data)" : ""}<select value={teamKey} onChange={(event) => { const value = event.target.value; changeChoice(() => setTeamKey(value)); }}>
          <option value="">Choose a team</option>{teamList.teams.map((team) => <option key={team.teamKey} value={team.teamKey}>{team.name}</option>)}</select></label>}
        <small>{CHOSEN_LABEL}: FHFH doesn&apos;t check that this team is yours.</small>
      </>}
      <button type="button" onClick={() => void load()} disabled={busy !== null || Boolean(loadReason)} aria-describedby={loadReason ? "rso-fantrax-load-reason" : undefined}>
        {busy === "roster" ? "Loading…" : syncing ? "Sync again" : "Load roster"}</button>
      {loadReason && <small id="rso-fantrax-load-reason">{loadReason}</small>}
      {syncing && !loadReason && <small>Sync again replaces this roster with the team&apos;s Fantrax roster.</small>}
      {error && <p className={styles.limitation} role="alert">{error}{record ? " This roster is unchanged." : ""}</p>}
      {record && <div role="status" aria-label="Fantrax sync">
        <p>{sourceLabel}: {record.teamName} · {record.leagueName}{record.sample ? " · sample data (local fixture)" : ""}</p>
        <p>Roster period {record.period.number} ({day(record.period.startDate)}{day(record.period.endDate) !== day(record.period.startDate) ? ` to ${day(record.period.endDate)}` : ""}) · last successful sync {when(record.syncedAt)}</p>
        {(stale || failedAt) && <p className={styles.limitation}>Last good snapshot from {when(record.syncedAt)}{failedAt ? `; the latest sync failed at ${when(failedAt)}` : ""}{stale ? `; Fantrax's roster period ${record.period.number} has ended` : ""}. Sync again for the current roster.</p>}
        {record.gaps.length > 0 && <><p>Not added ({record.gaps.length}). Match named players under Find a player:</p>
          <ul>{record.gaps.map((gap) => <li key={gap.fantraxPlayerId}>{gap.label}: {GAP_REASON[gap.reason]}</li>)}</ul></>}
      </div>}
    </div>
  );
}
