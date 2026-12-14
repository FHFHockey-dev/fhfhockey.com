// Local rehearsal only. No default transport, credential provider or server imports.
// Responses are decoded mock evidence, not a parser for live Yahoo payloads.
import { isDeepStrictEqual as equal } from "node:util";
import { wireIssue } from "lib/frontOffice/valuation/evidence";
import { instant, leagueDay } from "lib/frontOffice/valuation/league";
import { prepareYahooDesk, type YahooInput } from "lib/frontOffice/valuation/yahooDesk";
import {
  qualificationLimits as limits, verifyYahooQualification, type QualificationProof,
} from "lib/frontOffice/valuation/yahooQualification";
import { validDay } from "lib/frontOffice/workspace";

type Attempt = QualificationProof["attempts"][number];
type Resource = Attempt["resource"];
type Roster = QualificationProof["home"];
type Page = QualificationProof["pages"][number];
type Pair = Parameters<typeof verifyYahooQualification>[2];
type Verdict = ReturnType<typeof verifyYahooQualification>;
type Scope = {
  principal: string; account: string; generation: string;
  gameKey: string; leagueKey: string; teamKey: string; peerKey: string;
  selection: QualificationProof["selection"];
};

export type MockAuthorization = {
  kind: "mock-read-only";
  binding: Scope;
  expiresAt: string;
  entitled: boolean;
  owned: boolean;
  activeDraftedNHL: boolean;
  canRefresh: false;
  canWrite: false;
};
type Team = { id: string; key: string; date: string; roster: Roster };
export type MockBody = { leagueKey: string; seasonId: number } & (
  | { resource: "settings"; data: { asOf: string; zone: string; rules: YahooInput["read"]["snapshot"]["rules"]; teams?: number } }
  | { resource: "owner"; data: Team & { owned: boolean } }
  | { resource: "scoreboard"; data: { owner: string; peer: string; start: string; end: string }[] }
  | { resource: "rosters"; data: { declared: number; teams: Team[] } }
  | { resource: "wire-0" | "wire-25"; data: Page }
);
export type MockTransport = (request: Readonly<{
  method: "GET"; url: string; redirect: "error"; credentials: "omit"; cache: "no-store"; signal: AbortSignal;
}>) => Promise<Pick<Response, "status" | "redirected" | "url" | "headers"> & { json(): Promise<MockBody> }>;

const base = "https://fantasysports.yahooapis.com/fantasy/v2/";
const order: Resource[] = ["settings", "owner", "scoreboard", "rosters", "wire-0", "wire-25"];
// Object identity prevents accidental reuse of this one-shot mock grant within a process.
const spent = new WeakSet<MockAuthorization>();

function routes({ leagueKey, teamKey }: Scope, today: string): Record<Resource, string> {
  const league = base + "league/" + leagueKey;
  const page = (offset: number) =>
    league + "/players;status=A;sort=OR;start=" + offset + ";count=25/ownership?format=json";
  return {
    settings: league + "/settings?format=json",
    owner: base + "team/" + teamKey + "/roster;date=" + today + "?format=json",
    scoreboard: league + "/scoreboard?format=json",
    rosters: league + "/teams/roster/players?format=json",
    "wire-0": page(0), "wire-25": page(25),
  };
}

function validScope(scope: Scope, frame: YahooInput, today: string) {
  const { principal, account, generation, gameKey, leagueKey, teamKey, peerKey, selection: s } = scope;
  const { context, matchupWeeks } = frame.read.snapshot;
  const team = (key: string) => /^\d+\.l\.\d+\.t\.\d+$/.test(key) && key.startsWith(leagueKey + ".t.");
  return [principal, account, generation, gameKey, leagueKey, teamKey, peerKey, s.teamId, s.leagueId, s.peerId]
    .every(x => typeof x === "string" && !!x.trim() && x === x.trim())
    && /^\d+$/.test(gameKey) && /^\d+\.l\.\d+$/.test(leagueKey) && leagueKey.startsWith(gameKey + ".l.")
    && team(teamKey) && team(peerKey) && teamKey !== peerKey && s.teamId !== s.peerId
    && s.authorized === true && context.provider === "yahoo" && context.teamId === s.teamId
    && context.leagueId === s.leagueId && context.seasonId === s.seasonId && context.timeZone === s.timeZone
    && validDay(s.startDate) && validDay(s.endDate) && today < s.startDate && s.startDate <= s.endDate
    && s.startDate === context.startDate && s.endDate === context.endDate && s.peerId === frame.review?.opponent?.teamId
    && matchupWeeks?.filter(w => w.gameKey === gameKey && w.startDate === s.startDate && w.endDate === s.endDate).length === 1;
}

const stop = (reason: string) => ({ status: "stop", reason, lineups: false, slotDepth: false, replacement: false } as const);
const receipt = (verdict: Verdict, attempts: Attempt[]) => ({
  mode: "offline-mock" as const, ...verdict, attempts: attempts.map(a => ({ ...a })),
});
type Receipt = ReturnType<typeof receipt>;

/** A single grant, fixed sequence and one in-flight GET. next() cannot choose a URL or method. */
export function createQualificationHarness(input: { confirmed: Scope; frame: YahooInput; pair: Pair },
  authorization: MockAuthorization | null, transport: MockTransport) {
  const attempts: Attempt[] = [];
  let closed = false, started = 0;
  let current: AbortController | undefined;
  let state: typeof input;
  let today: string, expires: number;
  let owner: Team, proof: QualificationProof;
  let failure = "invalid-input";
  const elapsed = () => Math.ceil(performance.now() - started);
  function requireCheck(value: unknown, reason: string): asserts value {
    if (!value) {
      failure = reason;
      throw new Error("Qualification stopped");
    }
  }
  function checkSession() {
    const auth = authorization;
    requireCheck(auth?.kind === "mock-read-only" && auth.entitled === true && auth.owned === true &&
      auth.activeDraftedNHL === true && auth.canRefresh === false && auth.canWrite === false &&
      equal(auth.binding, state.confirmed) && equal(input.confirmed, state.confirmed), "scope-or-authorization");
    requireCheck(expires === instant(auth.expiresAt) && Date.now() < expires, "expired-authorization");
    requireCheck(leagueDay(new Date().toISOString(), state.confirmed.selection.timeZone) === today, "date-changed");
    requireCheck(elapsed() < limits.totalMs, "total-timeout");
  }
  function preflight() {
    started = performance.now();
    requireCheck(authorization && !spent.has(authorization), "no-unused-grant");
    spent.add(authorization);
    state = structuredClone(input);
    const { confirmed, frame } = state;
    expires = instant(authorization.expiresAt);
    today = leagueDay(new Date().toISOString(), confirmed.selection.timeZone) ?? "";
    checkSession();
    requireCheck(today && validScope(confirmed, frame, today), "unconfirmed-scope");
    frame.policy.decisionAt = new Date().toISOString();
    requireCheck(!frame.read.code && frame.read.retryAfterSeconds == null && prepareYahooDesk(frame).context,
      "missing-local-evidence");
  }

  // Check each response before the next resource is permitted. Only these decoded
  // responses and the actual dispatch ledger can populate the verifier's proof.
  function accept(resource: Resource, body: MockBody): Verdict | null {
    const { confirmed, frame, pair } = state;
    const { selection: s, teamKey, peerKey } = confirmed;
    const { snapshot } = frame.read;
    requireCheck(body.resource === resource && body.leagueKey === confirmed.leagueKey &&
      body.seasonId === s.seasonId, "response-scope");
    requireCheck(!("error" in body || "code" in body || "retryAfterSeconds" in body), "provider-error");
    switch (body.resource) {
      case "settings":
        requireCheck(equal(body.data, { asOf: frame.review!.confirmedSettingsAsOf, zone: s.timeZone,
          rules: snapshot.rules, teams: frame.review!.teamCount }), "settings-mismatch");
        return null;
      case "owner": {
        const rows = snapshot.roster.map(({ playerId, position }) => {
          const p = snapshot.players.find(x => x.id === playerId)!;
          return { key: p.providerId, playerId, position, eligiblePositions: p.eligiblePositions };
        });
        requireCheck(equal(body.data, { id: s.teamId, key: teamKey, date: today, owned: true,
          roster: { asOf: snapshot.evidence.roster.asOf, declared: rows.length, rows, openForModel: true } }), "owner-roster");
        owner = { id: s.teamId, key: teamKey, date: today, roster: body.data.roster };
        return null;
      }
      case "scoreboard":
        requireCheck(equal(body.data, [{ owner: teamKey, peer: peerKey, start: s.startDate, end: s.endDate }]), "wrong-matchup");
        return null;
      case "rosters": {
        const { teams, declared } = body.data;
        const peer = teams.find(t => t.id === s.peerId);
        requireCheck(peer && peer.key === peerKey && peer.date === today &&
          equal(teams.find(t => t.id === s.teamId), owner), "roster-scope");
        requireCheck(declared === teams.length && teams.every(t => t.date === today &&
          t.key.startsWith(confirmed.leagueKey + ".t.") && t.roster.rows.length === t.roster.declared) &&
          new Set(teams.map(t => t.key)).size === declared, "roster-collection");
        proof = { selection: s, snapshotId: snapshot.id, attempts, home: owner.roster,
          peer: peer.roster, rosterTeamIds: teams.map(t => t.id), pages: [] };
        break;
      }
      default: {
        const page = body.data;
        requireCheck(page.start === (resource === "wire-0" ? 0 : limits.pageSize)
          && page.leagueId === s.leagueId && page.seasonId === s.seasonId, "wire-scope");
        requireCheck(Array.isArray(page.rows) && page.rows.length <= limits.pageSize &&
          page.declared <= limits.pageSize && proof.pages.length < limits.pages, "page-limit");
        proof.pages.push(page);
      }
    }
    frame.policy.decisionAt = new Date().toISOString();
    const verdict = verifyYahooQualification(frame, proof, pair);
    if (resource === "rosters" && verdict.reason === "no-original-scan" && frame.review?.scan) return null;
    if (resource === "wire-0" && verdict.reason === "no-terminal-page") {
      const page = proof.pages[0];
      if (page.declared === limits.pageSize) {
        // The verifier checks the final set only after seeing a terminal page.
        // Reject an already impossible scan before spending the last attempt.
        if (page.population !== null && page.population < page.declared) return { ...verdict, reason: "population-count" };
        const keys = new Set(frame.review?.scan?.providerIds);
        if (!page.rows.every(row => keys.has(row.key))) return { ...verdict, reason: "scan-mismatch" };
        const issue = wireIssue(prepareYahooDesk(frame).league, frame.policy);
        return issue ? { ...verdict, reason: issue } : null;
      }
    }
    return verdict;
  }

  async function next(): Promise<Receipt | null> {
    if (closed || current || attempts.length >= limits.requests) {
      closed = true;
      failure = current ? "overlap" : attempts.length >= limits.requests ? "request-cap" : "run-closed";
      current?.abort();
      return receipt(stop(failure), attempts);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt: Attempt | undefined;
    try {
      if (!attempts.length) preflight();
      checkSession();
      const resource = order[attempts.length];
      const url = routes(state.confirmed, today)[resource];
      const controller = new AbortController();
      current = controller;
      const { signal } = controller;
      const startMs = elapsed();
      const remaining = limits.totalMs - startMs;
      const lifetime = expires - Date.now();
      const budget = Math.min(limits.perRequestMs, remaining, lifetime);
      const deadline = budget === lifetime ? "expired-authorization" : budget === remaining ? "total-timeout" : "request-timeout";
      requireCheck(budget > 0, deadline);
      const canceled = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Canceled")), { once: true });
        timer = setTimeout(() => { failure = deadline; controller.abort(); }, budget);
      });
      const active = () => {
        if (signal.aborted) throw new Error("Canceled");
        checkSession();
        requireCheck(elapsed() - startMs < budget, deadline);
      };
      // Debit before dispatch. A timeout, redirect or failed response consumes the attempt.
      const record = { resource, startMs, endMs: startMs, status: 0 };
      attempts.push(record);
      attempt = record;
      failure = "transport-error";
      const receive = async () => {
        const response = await transport(Object.freeze({
          method: "GET", url, credentials: "omit", redirect: "error", cache: "no-store", signal,
        }));
        active();
        const { status, headers } = response;
        if (Number.isInteger(status) && status >= 100 && status <= 599) record.status = status;
        requireCheck(response.redirected === false && response.url === url && !headers.has("location")
          && !(status >= 300 && status < 400), "redirect-or-url");
        requireCheck(status === 200 && !headers.has("retry-after"), "http-or-retry");
        const date = Date.parse(headers.get("date") ?? "");
        const age = headers.get("age");
        requireCheck(Math.abs(Date.now() - date) <= 120_000 &&
          (age === null || (/^\d+$/.test(age) && Number(age) <= 60)), "response-freshness");
        failure = "invalid-response";
        const body = await response.json();
        active();
        return structuredClone(body);
      };
      const body = await Promise.race([receive(), canceled]);
      active();
      record.endMs = elapsed();
      const verdict = accept(resource, body);
      checkSession();
      if (!verdict) return null;
      closed = true;
      return receipt(verdict, attempts);
    } catch {
      closed = true;
      if (attempt) attempt.endMs = elapsed();
      current?.abort();
      return receipt(stop(failure), attempts);
    } finally {
      clearTimeout(timer);
      current = undefined;
    }
  }

  return { next, async run() {
    let result: Receipt | null;
    do { result = await next(); } while (!result);
    return result;
  } };
}
