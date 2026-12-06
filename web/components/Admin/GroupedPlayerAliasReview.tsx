import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Head from "next/head";

import AuthModal from "components/auth/AuthModal";
import { useAuth } from "contexts/AuthProviderContext";
import type { IdentityProof, ReaderWitness, ReviewMode, ReviewPreview, ReviewQueueRow, ReviewScope } from "lib/sources/aliasReview/contracts";
import supabase from "lib/supabase";
import styles from "pages/db/player-aliases.module.scss";

const endpoint = "/api/v1/db/player-name-aliases";
const pageSize = 50;
const progressInterval = 30_000;
type ReviewAction = ReviewMode | "replace";
const actionLabels: Record<ReviewAction, string> = {
  mention: "This mention only",
  apply: "Apply to eligible pending mentions",
  save: "Save for future posts only",
  save_apply: "Save alias & apply to eligible pending mentions",
  ignore: "Ignore this mention",
  defer: "Leave open",
  undo: "Undo this decision",
  replace: "Replace alias for future posts",
};

type Group = { spelling: string; mentions: number; posts: number; newest: string | null };
type Mention = ReviewQueueRow & { open: boolean; disposition: string; publishedAt: string | null; originalId: string | null; snapshotRevision: string;
  outstanding?: { decisionId: string; state: string; reason: string | null } | null };
type Player = { id: number; fullName: string; team_id?: number | null; position?: string | null };
type Evidence = IdentityProof & { players?: Player[] };
type Page<T> = { items: T[]; total: number; snapshot: string; nextOffset: number | null; writesReady?: boolean; historyEnabled?: boolean };
type MentionResponse = { item: Mention; writesReady?: boolean };
type Progress = {
  available: boolean; windowStart: string; windowEnd: string; asOf: string;
  opening: number; closed: number; cleared: number; ignored: number;
  liveMentions: number; liveGroups: number; arrivals: number; reopens: number; decisions: number; mentions: number;
};
type Discovery = {
  coverage: { complete: boolean; partitions: Array<{ partition: string; watermark: string | null; checked: number | null; matched: number | null; reason: string | null }> };
  items: Array<{ reference: string; originalId: string; revision: string; literal: string; reason: string; eligible: boolean }>;
  nextOffset: number | null;
  revision?: string;
};
type DecisionTarget = {
  id?: string; target_key?: string; queue_id?: string | null; queueId?: string | null;
  status?: string; state?: string; reason?: string | null; due_at?: string | null;
  correction_id?: string | null;
};
type Decision = {
  decision: { id: string; status?: string; state?: string; mode?: ReviewMode; created_at?: string; createdAt?: string; alias_id?: string | null };
  targets: DecisionTarget[];
  events: Array<{ kind?: string; at?: string; target_id?: string | null; data?: { readers?: ReaderWitness[] } }>;
};
type StoredRule = { aliasId: string; teamId: number | null; positionGroup: string | null; source: string; updatedAt: string };
type PreparedPreview = Omit<ReviewPreview, "mode"> & { mode: ReviewAction; idempotencyKey?: string; existingRule?: StoredRule | null;
  targetOffset?: number; nextTargetOffset?: number | null };
type Preparation = { preview?: PreparedPreview; pendingPreview?: { id: string; nextOffset: number; total: number } };
type Selection = { view: "name" | "tweet"; name: string | null; id: string | null; decisionId: string | null };
export type MentionLink = { id: string; token: string };
type RenderAdvanced = (row: ReviewQueueRow, onFinished: (message: string) => void) => ReactNode;

class ReviewRequestError extends Error {
  constructor(message: string, readonly status: number, readonly disabled = false) { super(message); }
}

async function request<T>(query: URLSearchParams, body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const linkOnly = query.has("reviewToken") || Boolean(body?.reviewToken);
  const token = linkOnly ? undefined : (await supabase.auth.getSession()).data.session?.access_token;
  const serializedQuery = query.toString();
  const suffix = serializedQuery ? `?${serializedQuery}` : "";
  const response = await fetch(`${endpoint}${suffix}`, {
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), signal,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    referrerPolicy: "no-referrer",
  });
  const payload = await response.json();
  if (!response.ok || !payload.success) {
    throw new ReviewRequestError(payload.message ?? "The review request failed.", response.status, response.status === 409 && payload.groupedReviewEnabled === false);
  }
  return payload;
}

function get<T>(view: string, params: Record<string, string | number | null> = {}, signal?: AbortSignal) {
  const query = new URLSearchParams({ view });
  for (const [key, value] of Object.entries(params)) if (value !== null) query.set(key, String(value));
  return request<T>(query, undefined, signal);
}

function spelling(row: Mention) { return row.normalized_name?.trim() || row.raw_name.trim().toLowerCase(); }
function label(value: string) { return value.replace(/[_-]+/g, " ").replace(/^./, initial => initial.toUpperCase()); }
function errorText(error: unknown) { return error instanceof Error ? error.message : "The review request failed."; }
function count(value: number, unit: string, plural = `${unit}s`) { return `${value} ${value === 1 ? unit : plural}`; }
function clock(value: string | null | undefined) {
  if (!value) return "Unknown";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Unknown" : `${date.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short" })} (${value})`;
}

function fromUrl(): Selection {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("unresolvedId");
  return { view: params.get("reviewView") === "name" ? "name" : params.get("reviewView") === "tweet" || id ? "tweet" : "name", name: params.get("name"), id, decisionId: params.get("decisionId") };
}

function storeSelection(selection: Selection, stripToken = false) {
  const url = new URL(window.location.href);
  const values = { reviewView: selection.view, name: selection.name, unresolvedId: selection.id, decisionId: selection.decisionId };
  for (const [key, value] of Object.entries(values)) if (value === null) url.searchParams.delete(key); else url.searchParams.set(key, value);
  if (stripToken) url.searchParams.delete("reviewToken");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

function useReviewPage<T>(query: string | null, refresh: number, initial?: Page<T>) {
  const loadedPages = useRef(new Map<string, number>());
  const seeded = useRef(initial);
  const [state, setState] = useState<{ query: string | null; page: Page<T> | null; error: string; busy: boolean }>({ query: initial ? "view=groups" : null, page: initial ?? null, error: "", busy: false });
  const context = useRef<AbortController | null>(null);
  useEffect(() => {
    if (query === null) return;
    if (seeded.current) {
      seeded.current = undefined;
      if (refresh === 0) return;
    }
    const controller = new AbortController();
    context.current = controller;
    setState(previous => ({ query, page: previous.query === query ? previous.page : null, busy: true, error: "" }));
    const params = new URLSearchParams(query);
    params.set("limit", String(pageSize));
    async function load() {
      let page = await request<Page<T>>(params, undefined, controller.signal);
      const items = [...page.items];
      const pages = loadedPages.current.get(query!) ?? 1;
      for (let i = 1; i < pages && page.nextOffset !== null; i++) {
        params.set("offset", String(page.nextOffset));
        params.set("snapshot", page.snapshot);
        page = await request<Page<T>>(params, undefined, controller.signal);
        items.push(...page.items);
      }
      if (!controller.signal.aborted) setState({ query, page: { ...page, items }, busy: false, error: "" });
    }
    load().catch(error => { if (!controller.signal.aborted) setState(previous => ({ ...previous, busy: false, error: errorText(error) })); });
    return () => controller.abort();
  }, [query, refresh]);
  function more() {
    if (!query || state.page?.nextOffset == null || state.busy) return;
    const params = new URLSearchParams(query);
    params.set("limit", String(pageSize));
    params.set("offset", String(state.page.nextOffset));
    params.set("snapshot", state.page.snapshot);
    const controller = new AbortController();
    context.current = controller;
    const items = state.page.items;
    setState(previous => ({ ...previous, busy: true, error: "" }));
    request<Page<T>>(params, undefined, controller.signal).then(page => {
      if (controller.signal.aborted) return;
      loadedPages.current.set(query, (loadedPages.current.get(query) ?? 1) + 1);
      setState({ query, page: { ...page, items: [...items, ...page.items] }, busy: false, error: "" });
    }).catch(error => { if (!controller.signal.aborted) setState(previous => ({ ...previous, busy: false, error: errorText(error) })); });
  }
  useEffect(() => () => context.current?.abort(), [query, refresh]);
  return { page: state.query === query ? state.page : null, error: state.query === query ? state.error : "", busy: state.query === query ? state.busy : query !== null, more };
}

function useProgress(enabled: boolean, refresh: number) {
  const [value, setValue] = useState<Progress | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(enabled);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      clearTimeout(timer);
      try {
        const { progress } = await get<{ progress: Progress }>("progress", {}, controller.signal);
        if (controller.signal.aborted) return;
        if (progress.available) setValue(progress);
        setUnavailable(!progress.available);
        const cutoff = Date.parse(progress.windowEnd) - Date.now();
        timer = setTimeout(read, cutoff > 0 ? Math.min(progressInterval, cutoff + 25) : progressInterval);
      } catch {
        if (controller.signal.aborted) return;
        setUnavailable(true);
        timer = setTimeout(read, progressInterval);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    void read();
    const onFocus = () => { if (document.visibilityState === "visible") void read(); };
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", onFocus); window.removeEventListener("focus", onFocus); };
  }, [enabled, refresh, retry]);
  return { value, unavailable, busy, retry: () => setRetry(previous => previous + 1) };
}

function ProgressPanel({ refresh }: { refresh: number }) {
  const { value, unavailable, busy, retry } = useProgress(true, refresh);
  return <section className={styles.reviewPanel} aria-label="Review progress">
    {busy && <p role="status">Loading review progress…</p>}
    {unavailable && <div className={styles.actionRow}><p role="status">Progress unavailable</p><button type="button" onClick={retry}>Retry progress</button></div>}
    {value && <div className={styles.progressDetails}>
      <p><strong>Shared progress since 7 a.m. Eastern</strong><br />{value.opening === 0 ? "No mentions open at 7" : `${value.closed} of ${count(value.opening, "opening mention")} closed · ${value.cleared} verified · ${value.ignored} ignored`}</p>
      {value.opening > 0 && <progress aria-label="Opening mentions closed" value={value.closed} max={value.opening} />}
      <p><strong>Your verified work</strong><br />{count(value.decisions, "decision")} · {count(value.mentions, "mention")}</p>
      <p><strong>Queue</strong><br />{count(value.liveMentions, "open mention")} · {count(value.liveGroups, "group")} · {count(value.arrivals, "arrival")} · {count(value.reopens, "reopen")}</p>
      <p>Window opened <time dateTime={value.windowStart}>{clock(value.windowStart)}</time></p>
      <p>{unavailable ? "Previous values as of " : "Updated "}<time dateTime={value.asOf}>{clock(value.asOf)}</time></p>
    </div>}
  </section>;
}

function formatDisposition(row: Mention) {
  if (row.outstanding) return row.outstanding.reason || label(row.outstanding.state);
  if (row.disposition === "reader_stale" || row.disposition === "awaiting_reader") return "Awaiting verification — reader stale";
  if (row.disposition === "verified" || row.disposition === "cleared") return "Verified clear";
  if (row.disposition === "pending" || row.disposition === "open") return "Open";
  return label(row.disposition);
}

function EvidencePanel({ row, evidence, error }: { row: Mention; evidence: Evidence | null; error: string }) {
  const original = evidence?.original;
  const source = original?.author ?? row.source;
  const hasSpan = original && original.units === "utf16" && original.start >= 0 && original.end <= original.body.length
    && original.start < original.end && original.body.slice(original.start, original.end) === original.literal;
  const originalId = original?.originalId ?? row.originalId;
  const carrier = original?.carrierId;
  return <article className={styles.context} aria-label="Selected mention evidence">
    <h2>{row.raw_name || "Unnamed mention"}</h2>
    <p><strong>{formatDisposition(row)}</strong> · {source}{original?.role === "quote" ? " · Quoted original" : ""}</p>
    <dl className={styles.evidenceFields}>
      <div><dt>Published</dt><dd>{clock(original?.publishedAt ?? row.publishedAt)}</dd></div>
      <div><dt>Received</dt><dd>{clock(original?.receivedAt)}</dd></div>
      <div><dt>Dated team and role</dt><dd>{evidence?.teamId ? `NHL team ${evidence.teamId}` : row.team_abbreviation ?? "Team unverified"} · {evidence?.role ? label(evidence.role) : "Role unverified"}</dd></div>
      <div><dt>Occurrence</dt><dd>{row.id}</dd></div>
      {original && <div><dt>Capture revision</dt><dd>{original.revision}{hasSpan ? ` · UTF-16 ${original.start}–${original.end}` : ""}</dd></div>}
    </dl>
    <div className={styles.actionRow}>
      {originalId && /^\d+$/.test(originalId) && <a className={styles.sourceLink} href={`https://x.com/i/status/${originalId}`} target="_blank" rel="noreferrer">Original post</a>}
      {carrier && carrier !== originalId && /^\d+$/.test(carrier) && <a className={styles.sourceLink} href={`https://x.com/i/status/${carrier}`} target="_blank" rel="noreferrer">Carrier post</a>}
    </div>
    {error && <p role="alert">{error}</p>}
    {evidence?.reason && <p>{label(evidence.reason)}</p>}
    {Number.isSafeInteger(row.metadata?.splitSuggestedPlayerId) && <p>Proposed split identity NHL {row.metadata?.splitSuggestedPlayerId}. Verify the selection for this span.</p>}
    {Array.isArray(row.metadata?.groupedSplit?.children) && <p>This original remains open. Its two split mentions are pending independent review.</p>}
    {hasSpan ? <pre>{original.body.slice(0, original.start)}<mark aria-label="Selected unresolved occurrence">{original.literal}</mark>{original.body.slice(original.end)}</pre>
      : <><p>Exact retained highlight unavailable.</p>{original?.body && <pre>{original.body}</pre>}</>}
  </article>;
}

function reportWording(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'").replace(/[‐‑‒–—]/g, "-")
    .replace(/([.!?])(?=\p{L})/gu, "$1 ").replace(/\s+/gu, " ").trim();
}

function MentionList({ rows, selected, onSelect, busy, similarReports = false }: { rows: Mention[]; selected: string | null; onSelect: (row: Mention) => void; busy: boolean; similarReports?: boolean }) {
  const list = useRef<HTMLUListElement>(null);
  const byPost = new Map<string, Mention[]>();
  for (const row of rows) {
    const key = row.originalId ?? row.tweet_id ?? row.id;
    const siblings = byPost.get(key) ?? [];
    siblings.push(row);
    byPost.set(key, siblings);
  }
  const reports = new Map<string, { posts: string[]; mentions: Mention[] }>();
  for (const [post, mentions] of byPost) {
    const first = mentions[0];
    const wording = reportWording(first.context_text ?? "");
    // Presentation only. Spans, receipts and identity evidence remain individually selected.
    const key = similarReports && wording && wording !== reportWording(first.raw_name) ? `wording:${wording}` : `post:${post}`;
    const report = reports.get(key) ?? { posts: [], mentions: [] };
    report.posts.push(post);
    report.mentions.push(...mentions);
    reports.set(key, report);
  }
  function button(row: Mention) {
    return <li key={row.id}><button type="button" disabled={busy} aria-pressed={selected === row.id} onClick={() => onSelect(row)}>
      <strong>{row.raw_name || "Unnamed mention"}</strong><span>{row.source} · {formatDisposition(row)} · {row.id}{row.originalId ? ` · Original ${row.originalId}` : ""}{row.tweet_id && row.tweet_id !== row.originalId ? ` · Carrier ${row.tweet_id}` : ""}</span>
    </button></li>;
  }
  const collapsible = [...reports.values()].some(report => report.mentions.length > 1);
  return <>
    {collapsible && <div className={styles.reviewPanelControls}><button type="button" onClick={() => {
      list.current?.querySelectorAll("details").forEach(details => { details.open = true; });
    }}>Expand all receipts</button></div>}
    <ul className={styles.queueList} ref={list}>{[...reports].map(([key, { posts, mentions }]) => mentions.length === 1 ? button(mentions[0]) : <li key={key}>
      <details open={mentions.some(row => row.id === selected) || undefined}><summary>{posts.length > 1 ? `Similar wording · ${count(posts.length, "post")}` : `Original ${posts[0]}`} · {count(mentions.length, "receipt")}</summary>
        <ul className={styles.queueList}>{mentions.map(button)}</ul>
      </details>
    </li>)}</ul>
  </>;
}

function RelatedSpellings({ name, snapshot, onSelect }: { name: string; snapshot: string | null; onSelect: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || !snapshot) return;
    const controller = new AbortController();
    get<{ groups: Group[] }>("related", { name, snapshot }, controller.signal).then(result => {
      if (!controller.signal.aborted) { setGroups(result.groups); setError(""); }
    }).catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [name, snapshot, open]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Related spellings</summary>
    {error ? <p role="alert">{error}</p> : groups === null ? <p role="status">Checking the queue for related spellings…</p> : groups.length === 0 ? <p>No related spellings in this queue snapshot.</p> : <ul>
      {groups.map(group => <li key={group.spelling}><a className={styles.sourceLink} href={`?${new URLSearchParams({ reviewView: "name", name: group.spelling })}`} onClick={event => {
        if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        onSelect(group.spelling);
      }}>{group.spelling || "Unnamed legacy mentions"}</a> · {count(group.mentions, "mention")} · {count(group.posts, "post")}</li>)}
    </ul>}
  </details>;
}

function ruleScope(teamId: number | null, role: string | null) {
  return `${teamId === null ? "Any team" : `NHL team ${teamId}`} · ${role ?? "Any role"}`;
}

function PreviewPanel({ preview, busy, writesReady, onConfirm, onClose, onLoadMore, onReplace }: { preview: PreparedPreview; busy: boolean; writesReady: boolean; onConfirm: () => void;
  onClose: () => void; onLoadMore: () => void; onReplace?: () => void }) {
  const confirmLabel = preview.scope === "history" ? "Confirm selected older corrections"
    : preview.mode === "apply" ? `Apply to ${count(preview.counts.eligible, "eligible pending mention")}`
    : preview.mode === "save_apply" ? `Save alias & apply to ${count(preview.counts.eligible, "eligible pending mention")}` : actionLabels[preview.mode];
  const scopeMismatch = Boolean(preview.existingRule && preview.reusable && (preview.existingRule.teamId !== preview.reusable.teamId
    || preview.existingRule.positionGroup !== preview.reusable.positionGroup));
  const ordinarySave = preview.mode === "save" || preview.mode === "save_apply";
  const futureOnly = preview.mode === "save" || preview.mode === "replace";
  const mayConfirm = writesReady && !busy && Boolean(preview.idempotencyKey) && (preview.counts.eligible > 0 || futureOnly && preview.reusable !== null)
    && (!ordinarySave || preview.reusable !== null && !scopeMismatch) && (preview.mode !== "replace" || preview.reusable !== null);
  return <section className={styles.reviewNotes} aria-label="Frozen decision preview">
    <h3>{preview.scope === "history" ? "Older corrections preview" : "Decision preview"}</h3>
    <p>Preview {preview.id} · Expires <time dateTime={preview.expiresAt}>{clock(preview.expiresAt)}</time></p>
    <p>{count(preview.total, "mention")} evaluated · {preview.counts.eligible} eligible · {preview.counts.held} held · {preview.counts.unavailable} unavailable · {preview.counts.unchanged} unchanged</p>
    {preview.reusable && <p>Future spelling <strong>{preview.reusable.alias}</strong> for {preview.reusable.playerName} · {ruleScope(preview.reusable.teamId, preview.reusable.positionGroup)}. {label(preview.reusable.basis)}</p>}
    {(ordinarySave || preview.mode === "replace") && !preview.reusable && <p>Reusable spelling unavailable for the selected evidence.</p>}
    {scopeMismatch && preview.existingRule && <p>Existing scope {ruleScope(preview.existingRule.teamId, preview.existingRule.positionGroup)} · {label(preview.existingRule.source)} · Rule {preview.existingRule.aliasId}</p>}
    {preview.mode === "replace" && <p>The replacement applies to future originals. Earlier corrections retain their recorded effects.</p>}
    {ordinarySave && scopeMismatch && onReplace && <><p>Changing an existing scope requires its own approval and reason.</p>
      <button type="button" disabled={busy || !writesReady} onClick={onReplace}>Preview replacement for future posts</button></>}
    {preview.targets.length > 0 && <details open><summary>Mentions and expected reader effects</summary>
      {preview.targetOffset !== undefined && <p>{preview.targets.length} of {count(preview.total, "mention")} shown</p>}
      <ul>{preview.targets.map(target => <li key={target.key}>
        <strong>{target.original?.literal ?? "Mention"} · {label(target.classification)}</strong> <span>{target.original?.originalId ?? target.queueId ?? target.key}</span>
        <p>{label(target.reason)}</p>
        {target.readers.length > 0 && <ul>{target.readers.map(reader => <li key={`${reader.surface}:${reader.key}`}>
          <strong>{reader.surface === "news" ? "News" : "Lines"}</strong> · {label(reader.outcome)} · {reader.key} · {reader.policy}
          {typeof reader.expected?.reason === "string" && <p>{reader.expected.reason}</p>}
          {typeof reader.expected?.audience === "string" && <p>Audience {reader.expected.audience}</p>}
        </li>)}</ul>}
      </li>)}</ul>
      {preview.nextTargetOffset != null && <button type="button" disabled={busy} onClick={onLoadMore}>Load more preview mentions</button>}
    </details>}
    <div className={styles.actionRow}><button type="button" className={styles.primaryAction} disabled={!mayConfirm} onClick={onConfirm}>{confirmLabel}</button><button type="button" disabled={busy} onClick={onClose}>Close preview</button></div>
  </section>;
}

function DecisionPanel({ receipt, decisionId, error, busy, writesReady, onRefresh, onUndo, onRetry }: { receipt: Decision | null; decisionId: string;
  error: string; busy: boolean; writesReady: boolean; onRefresh: () => void; onUndo?: () => void; onRetry?: (targetId: string) => void }) {
  const readerResults = new Map<string, ReaderWitness[]>();
  for (const event of receipt?.events ?? []) {
    if (event.target_id && event.data?.readers?.length) readerResults.set(event.target_id, event.data.readers);
  }
  const verified = receipt?.targets.filter(target => target.state === "verified").length ?? 0;
  const total = receipt?.targets.length ?? 0;
  return <section className={styles.reviewNotes} aria-label="Decision readback">
    <h3>Decision recorded</h3><p>{decisionId}</p>
    {error && <p role="alert">{error}</p>}
    {receipt && <>
      {receipt.decision.alias_id && <p><strong>Alias saved</strong> · {receipt.decision.alias_id}</p>}
      {receipt.decision.created_at && <p>Recorded <time dateTime={receipt.decision.created_at}>{clock(receipt.decision.created_at)}</time></p>}
      {total > 1 && verified > 0 && verified < total && <p>Partially verified · {verified} of {total}</p>}
      {receipt.events.length > 0 && <details><summary>Decision milestones</summary><ul>{receipt.events.map((event, index) => <li key={`${event.kind}:${event.at}:${index}`}>{label(event.kind ?? "recorded")} · {clock(event.at)}</li>)}</ul></details>}
      {receipt.targets.length > 0 && <ul>{receipt.targets.map((target, index) => <li key={target.id ?? target.target_key ?? index}>
        <strong>{target.reason || label(target.state ?? "awaiting verification")}</strong> · {target.queue_id ?? target.target_key ?? "Source"}
        {target.correction_id && <p>Correction {target.correction_id}</p>}
        {target.due_at && target.state !== "verified" && <p>Next check <time dateTime={target.due_at}>{clock(target.due_at)}</time></p>}
        {(target.id ? readerResults.get(target.id) : null)?.map(reader => <div key={reader.surface}>
          <p>{label(reader.surface)} · {label(reader.state)} · {count(reader.changes, "reader change")}{reader.reason ? ` · ${reader.reason}` : ""}</p>
          {reader.revision && <p>Observed edition {reader.revision}</p>}
          {reader.state === "stale" && <p>Expected correction in reader lineage {reader.correctionId}</p>}
        </div>)}
        {onRetry && target.id && ["awaiting", "deferred", "exhausted"].includes(target.state ?? "") && <button type="button" disabled={busy || !writesReady} onClick={() => onRetry(target.id!)}>Retry {target.correction_id ? "reader verification" : "this target"}</button>}
      </li>)}</ul>}
    </>}
    <div className={styles.actionRow}><button type="button" disabled={busy} onClick={onRefresh}>Refresh decision and queue</button>{receipt && onUndo && <button type="button" disabled={busy || !writesReady} onClick={onUndo}>Preview undo</button>}</div>
  </section>;
}

function HistoryCoverage({ playerId, name, busy, writesReady, onPreview }: { playerId: string; name: string | null; busy: boolean; writesReady: boolean; onPreview: (references: string[]) => void }) {
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [references, setReferences] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const missingPageRevision = discovery?.nextOffset != null && !discovery.revision;
  useEffect(() => () => active.current?.abort(), []);
  async function read(more = false) {
    const revision = more ? discovery?.revision ?? null : null;
    const params = { name, playerId: playerId || null, offset: more ? discovery?.nextOffset ?? null : null, limit: pageSize, revision };
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setLoading(true);
    setError("");
    if (!more) setReferences([]);
    try {
      const result = await get<Discovery>("discovery", params, controller.signal);
      if (more && result.revision !== revision) throw new ReviewRequestError("The archive history changed. Read from page one to continue.", 409);
      if (!controller.signal.aborted) setDiscovery({ ...result, items: more ? [...(discovery?.items ?? []), ...result.items] : result.items });
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(errorText(error));
        if (!more || error instanceof ReviewRequestError && error.status === 409) {
          setDiscovery(null);
          setReferences([]);
        }
      }
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }
  return <section className={styles.reviewNotes} aria-label="History coverage">
    <h3>History coverage</h3>
    <p>Older archive-only corrections require their own preview and approval.</p>
    <button type="button" disabled={!playerId || loading || busy} onClick={() => void read()}>{loading ? "Checking history…" : error || missingPageRevision ? "Refresh older corrections" : "Find older corrections"}</button>
    {(error || missingPageRevision || discovery && !discovery.coverage.complete) && <p role="status"><strong>History coverage incomplete</strong>{error ? ` · ${error}` : missingPageRevision ? " · Archive revision unavailable. Read from page one to continue." : ""}</p>}
    {discovery && <>
      {discovery.coverage.complete && !missingPageRevision && <p>History coverage complete for the ranges below.</p>}
      <ul>{discovery.coverage.partitions.map(partition => <li key={partition.partition}>{partition.partition} · {partition.checked == null ? "Unknown originals checked" : count(partition.checked, "original checked", "originals checked")} · {partition.matched == null ? "Unknown match count" : count(partition.matched, "match", "matches")}{partition.watermark ? ` · Watermark ${partition.watermark}` : ""}{partition.reason ? ` · ${label(partition.reason)}` : ""}</li>)}</ul>
      {discovery.items.length > 0 && <ul>{discovery.items.map(item => <li key={item.reference}>
        <label><input type="checkbox" disabled={!item.eligible || busy || loading} checked={references.includes(item.reference)} onChange={event => { const checked = event.currentTarget.checked; setReferences(previous => checked ? [...previous, item.reference] : previous.filter(reference => reference !== item.reference)); }} /> {item.literal} · {item.originalId} · {item.revision}</label>
        <p>{item.eligible ? "Unapproved" : label(item.reason)}{item.eligible && item.reason ? ` · ${label(item.reason)}` : ""}</p>
      </li>)}</ul>}
      {discovery.nextOffset != null && !missingPageRevision && <button type="button" disabled={busy || loading} onClick={() => void read(true)}>Load more older matches</button>}
      <button type="button" disabled={busy || loading || !writesReady || !references.length} onClick={() => onPreview(references)}>Preview selected older corrections</button>
    </>}
  </section>;
}

function signInContinuation(setSignIn: (open: boolean) => void) {
  return () => {
    storeSelection(fromUrl(), true);
    setSignIn(true);
  };
}

function GroupedReview({ admin, initialGroups, initialRow, initialWritesReady, reviewToken, renderAdvanced }: { admin: boolean; initialGroups?: Page<Group>;
  initialRow?: Mention; initialWritesReady?: boolean; reviewToken: string | null; renderAdvanced: RenderAdvanced }) {
  const [selection, setSelection] = useState(fromUrl);
  const [selected, setSelected] = useState<Mention | null>(initialRow ?? null);
  const [mentionWritesReady, setMentionWritesReady] = useState(initialWritesReady);
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [evidenceError, setEvidenceError] = useState("");
  const [selectedError, setSelectedError] = useState("");
  const [players, setPlayers] = useState<Player[]>([]);
  const [playerId, setPlayerId] = useState("");
  const [search, setSearch] = useState("");
  const [reason, setReason] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [readback, setReadback] = useState<Decision | null>(null);
  const [readbackError, setReadbackError] = useState("");
  const [preview, setPreview] = useState<PreparedPreview | null>(null);
  const [preparing, setPreparing] = useState<Preparation["pendingPreview"]>();
  const [preparationInFlight, setPreparationInFlight] = useState(false);
  const preparationRequest = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [status, setStatus] = useState("");
  const [actionError, setActionError] = useState("");
  const [signIn, setSignIn] = useState(false);
  const [advancedRowId, setAdvancedRowId] = useState<string | null>(null);
  const lastReadback = useRef("");
  const groups = useReviewPage<Group>(admin && selection.view === "name" ? "view=groups" : null, refresh, initialGroups);
  const activeName = selection.name ?? (selection.view === "name" ? groups.page?.items[0]?.spelling ?? null : null);
  const mentionQuery = new URLSearchParams({ view: "mentions" });
  if (selection.view === "name" && activeName !== null) mentionQuery.set("name", activeName);
  const list = useReviewPage<Mention>(admin && (selection.view === "tweet" || activeName !== null) ? mentionQuery.toString() : null, refresh);
  const writesReady = groups.page?.writesReady !== false && list.page?.writesReady !== false && mentionWritesReady !== false;
  const historyEnabled = groups.page?.historyEnabled === true || list.page?.historyEnabled === true;
  const historyQuery = activeName === null ? null : new URLSearchParams({ view: "history", name: activeName }).toString();
  const history = useReviewPage<Mention>(admin && showHistory ? historyQuery : null, refresh);
  const originalQuery = selection.view === "tweet" && selected?.originalId ? new URLSearchParams({ view: "mentions", originalId: selected.originalId }).toString() : null;
  const samePost = useReviewPage<Mention>(admin ? originalQuery : null, refresh);
  const scoped = !admin && reviewToken && selection.id ? { reviewToken, unresolvedId: selection.id } : null;
  const actionReason = reason.trim();
  const selectionLocked = busy && !preparationInFlight;

  const abortPreviewPreparation = useCallback(() => {
    if (!preparationRequest.current) return;
    preparationRequest.current.abort();
    preparationRequest.current = null;
    locked.current = false;
    setPreparationInFlight(false);
    setBusy(false);
    setStatus("");
  }, []);

  useEffect(() => () => preparationRequest.current?.abort(), []);
  useEffect(() => {
    if (!writesReady && preparationRequest.current) abortPreviewPreparation();
  }, [writesReady, abortPreviewPreparation]);

  const navigate = useCallback((next: Selection) => {
    storeSelection(next, admin);
    setSelection(next);
  }, [admin]);

  useEffect(() => {
    if (admin && selected && selected.id === selection.id && selected.outstanding && !selection.decisionId) {
      navigate({ ...selection, decisionId: selected.outstanding.decisionId });
    }
  }, [admin, selected, selection, navigate]);

  const select = useCallback((row: Mention) => {
    if (locked.current && !preparationRequest.current) return;
    abortPreviewPreparation();
    setSelected(row);
    setEvidence(null);
    setPlayerId("");
    setSearch("");
    setReason("");
    setPreview(null);
    setPreparing(undefined);
    setActionError("");
    navigate({ ...selection, id: row.id, name: spelling(row) });
  }, [abortPreviewPreparation, navigate, selection]);

  function selectGroup(name: string) {
    if ((locked.current && !preparationRequest.current) || name === activeName) return;
    abortPreviewPreparation();
    setSelected(null);
    setEvidence(null);
    setPreview(null);
    setPreparing(undefined);
    setPlayerId("");
    setSearch("");
    setReason("");
    setActionError("");
    setStatus("");
    setReadback(null);
    lastReadback.current = "";
    navigate({ view: "name", name, id: null, decisionId: null });
  }

  useEffect(() => {
    if (selection.id || !admin || list.busy) return;
    if (list.page?.items[0]) select(list.page.items[0]);
  }, [selection.id, admin, list.busy, list.page, select]);

  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    get<{ players: Player[] }>("players", {}, controller.signal).then(result => setPlayers(result.players)).catch(error => {
      if (!controller.signal.aborted) setStatus(errorText(error));
    });
    return () => controller.abort();
  }, [admin]);

  useEffect(() => {
    if (!selection.id) return;
    if (refresh === 0 && initialRow?.id === selection.id) return;
    const controller = new AbortController();
    setSelectedError("");
    const params = { unresolvedId: selection.id, reviewToken: admin ? null : reviewToken };
    get<MentionResponse>("mention", params, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setSelected(result.item);
        setMentionWritesReady(result.writesReady);
      }
    }).catch(error => { if (!controller.signal.aborted) setSelectedError(errorText(error)); });
    return () => controller.abort();
  }, [admin, selection.id, reviewToken, refresh, initialRow]);

  useEffect(() => {
    if (!selection.id) return;
    const controller = new AbortController();
    setEvidenceError("");
    const params = { unresolvedId: selection.id, playerId: playerId || null, reviewToken: admin ? null : reviewToken };
    get<{ evidence: Evidence }>("evidence", params, controller.signal).then(result => {
      if (!controller.signal.aborted) setEvidence(result.evidence);
    }).catch(error => { if (!controller.signal.aborted) { setEvidence(null); setEvidenceError(errorText(error)); } });
    return () => controller.abort();
  }, [admin, selection.id, reviewToken, playerId, refresh]);

  useEffect(() => {
    if (!selection.decisionId || !admin && (!reviewToken || !selection.id)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const receipt = await get<Decision>("decision", { decisionId: selection.decisionId,
          unresolvedId: admin ? null : selection.id, reviewToken: admin ? null : reviewToken }, controller.signal);
        if (controller.signal.aborted) return;
        setReadback(receipt);
        setReadbackError("");
        const fingerprint = JSON.stringify([receipt.decision, receipt.targets, receipt.events]);
        if (lastReadback.current && lastReadback.current !== fingerprint) setRefresh(value => value + 1);
        lastReadback.current = fingerprint;
      } catch (error) {
        if (controller.signal.aborted) return;
        setReadbackError(errorText(error));
      }
      timer = setTimeout(poll, progressInterval);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [admin, reviewToken, selection.decisionId, selection.id, refresh]);

  async function act(body: Record<string, unknown>) {
    if (locked.current || !writesReady) return;
    const controller = body.action === "preview" || body.action === "continue_preview" ? new AbortController() : null;
    if (controller) {
      preparationRequest.current = controller;
      setPreparationInFlight(true);
    }
    let lastPending = body.action === "continue_preview" ? preparing : undefined;
    locked.current = true;
    setBusy(true);
    setActionError("");
    try {
      const authority = scoped ?? (selection.id ? { unresolvedId: selection.id } : {});
      const send = (input: Record<string, unknown>) => request<Preparation & { decisionId?: string; retried?: boolean }>(
        new URLSearchParams(), { ...input, ...authority }, controller?.signal);
      let result = await send(body);
      while (controller && result.pendingPreview && !controller.signal.aborted) {
        const { id, nextOffset, total } = result.pendingPreview;
        if (!id || !Number.isSafeInteger(nextOffset) || !Number.isSafeInteger(total) || nextOffset <= 0 || nextOffset >= total
          || lastPending && (lastPending.id !== id || lastPending.total !== total || lastPending.nextOffset >= nextOffset)) {
          throw new Error("The preview preparation cursor did not advance. Start a fresh preview if it cannot resume.");
        }
        lastPending = result.pendingPreview;
        setPreparing(lastPending);
        setStatus(`Preparing preview · ${nextOffset} of ${count(total, "mention")}`);
        result = await send({ action: "continue_preview", previewId: id });
      }
      if (controller?.signal.aborted) return;
      if (result.decisionId) {
        setPreview(null);
        setPreparing(undefined);
        setReason("");
        setReadback(null);
        lastReadback.current = "";
        navigate({ ...selection, decisionId: result.decisionId });
        setStatus(`Decision recorded · ${result.decisionId}. Checking durable outcomes.`);
        setRefresh(value => value + 1);
        return;
      }
      if (result.preview) {
        setPreview(result.preview);
        setPreparing(undefined);
        setStatus(`Preview ready · ${count(result.preview.total, "mention")} evaluated.`);
      }
      if (result.retried !== undefined) {
        setStatus(result.retried ? "Verification queued for the existing target." : "The existing target no longer needs a retry.");
        setRefresh(value => value + 1);
      }
    } catch (error) {
      if (controller?.signal.aborted) return;
      setActionError(errorText(error));
      if (error instanceof ReviewRequestError && (error.status === 410 || error.status === 409 && /stale|expire|changed/i.test(error.message))) {
        setPreview(null);
        setPreparing(undefined);
        setRefresh(value => value + 1);
      } else if (lastPending) {
        setStatus(`Preview paused · ${lastPending.nextOffset} of ${count(lastPending.total, "mention")} checked.`);
      }
    } finally {
      if (!controller || preparationRequest.current === controller) {
        preparationRequest.current = null;
        setPreparationInFlight(false);
        locked.current = false;
        setBusy(false);
      }
    }
  }

  function startPreview(mode: ReviewAction, scope: ReviewScope = "pending", references?: string[]) {
    if (locked.current) return;
    setPreview(null);
    setPreparing(undefined);
    void act({ action: "preview", scope, mode, spelling: activeName ?? (selected ? spelling(selected) : undefined), queueId: selection.id ?? undefined,
      playerId: playerId ? Number(playerId) : undefined, reason: actionReason || undefined, decisionId: mode === "undo" ? selection.decisionId : undefined, references });
  }

  async function loadMorePreviewTargets() {
    const offset = preview?.nextTargetOffset;
    if (!preview || offset == null || locked.current) return;
    locked.current = true;
    setBusy(true);
    setActionError("");
    try {
      const { preview: page } = await get<{ preview: PreparedPreview }>("preview", { previewId: preview.id, offset, limit: pageSize,
        unresolvedId: scoped?.unresolvedId ?? null, reviewToken: scoped?.reviewToken ?? null });
      if (!page || page.id !== preview.id || page.snapshot !== preview.snapshot || page.idempotencyKey !== preview.idempotencyKey
        || page.total !== preview.total || page.targetOffset !== offset || !Array.isArray(page.targets) || !page.targets.length) {
        throw new Error("This page did not match the frozen preview. Refresh the preview to continue.");
      }
      const targets = [...preview.targets, ...page.targets];
      if (offset !== preview.targets.length || new Set(targets.map(target => target.key)).size !== targets.length
        || (page.nextTargetOffset == null ? targets.length !== preview.total : page.nextTargetOffset !== targets.length || targets.length >= preview.total)) {
        throw new Error("The frozen preview page was incomplete. Refresh the preview to continue.");
      }
      setPreview({ ...preview, targets, nextTargetOffset: page.nextTargetOffset });
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const current = selected?.id === selection.id ? selected : null;
  const reviewable = current && !current.outstanding && (current.open || admin && /legacy/i.test(current.disposition));
  const freshManual = Boolean(admin && current?.outstanding && ["conflict", "exhausted"].includes(current.outstanding.state));
  const visibleDecisionId = selection.decisionId;
  const options = admin ? players : evidence?.players ?? [];
  const matchingPlayers = options.filter(player => !search || player.id === Number(playerId) || `${player.fullName} ${player.id}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <main className={`${styles.page} ${styles.groupedPage}`}>
    <Head><title>Player alias review | FHFHockey</title><meta name="referrer" content="no-referrer" /></Head>
    <header className={styles.header}><h1>Player alias review</h1>{admin && <div className={styles.reviewPanelControls}><button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh queue</button></div>}</header>
    {!writesReady && <p className={styles.statusMessage} role="status">Review is read-only while the replay worker is paused.</p>}
    {admin ? <>
      <ProgressPanel refresh={refresh} />
      <nav className={styles.reviewPanelControls} aria-label="Queue view">
        <button type="button" disabled={busy} aria-pressed={selection.view === "name"} onClick={() => navigate({ ...selection, view: "name" })}>By name</button>
        <button type="button" disabled={busy} aria-pressed={selection.view === "tweet"} onClick={() => navigate({ ...selection, view: "tweet" })}>By tweet</button>
      </nav>
    </> : <div className={styles.reviewPanelControls}><button type="button" onClick={signInContinuation(setSignIn)}>Sign in to review the queue</button><AuthModal open={signIn} onClose={() => setSignIn(false)} /></div>}
    {status && <p className={styles.statusMessage} role="status">{status}</p>}
    <div className={admin ? styles.layout : undefined}>
      {admin && <aside className={styles.queuePanel} aria-label="Open queue">
        {selection.view === "name" && <section>
          <h2>Name groups</h2>
          {groups.page && <p>{count(groups.page.total, "group")}</p>}
          {groups.error && <p role="alert">{groups.error}</p>}
          {groups.busy && <p role="status">Loading name groups…</p>}
          {groups.page && <ul className={styles.queueList}>{groups.page.items.map(group => <li key={group.spelling}>
            <button type="button" disabled={selectionLocked} aria-pressed={group.spelling === activeName} onClick={() => selectGroup(group.spelling)}><strong>{group.spelling || "Unnamed legacy mentions"}</strong><span>{count(group.mentions, "mention")} · {count(group.posts, "post")}</span></button>
          </li>)}</ul>}
          {groups.page?.nextOffset != null && <div className={styles.reviewPanelControls}><button type="button" disabled={groups.busy} onClick={groups.more}>Load more groups</button></div>}
        </section>}
        <section>
          <h2>{selection.view === "tweet" ? "Posts" : "Open mentions"}</h2>
          {list.page && <p>{count(list.page.total, "open mention")}</p>}
          {list.error && <p role="alert">{list.error}</p>}
          {list.busy && <p role="status">Loading mentions…</p>}
          {!list.busy && list.page && !list.page.items.length && <p>No open mentions in this view.</p>}
          {list.page && <MentionList rows={list.page.items} selected={selection.id} onSelect={select} busy={selectionLocked} similarReports={selection.view === "name"} />}
          {list.page?.nextOffset != null && <div className={styles.reviewPanelControls}><button type="button" disabled={list.busy} onClick={list.more}>Load more mentions</button></div>}
        </section>
        {selection.view === "name" && activeName && <RelatedSpellings key={activeName} name={activeName} snapshot={list.page?.snapshot ?? groups.page?.snapshot ?? null} onSelect={selectGroup} />}
        {selection.view === "tweet" && samePost.page && samePost.page.total > 1 && <section aria-label="Selected post receipts">
          <h2>Selected post receipts</h2><MentionList rows={samePost.page.items} selected={selection.id} onSelect={select} busy={selectionLocked} />
          {samePost.page.nextOffset != null && <div className={styles.reviewPanelControls}><button type="button" disabled={samePost.busy} onClick={samePost.more}>Load more receipts for this post</button></div>}
        </section>}
        {activeName !== null && <details onToggle={event => setShowHistory(event.currentTarget.open)}>
          <summary>Closed mentions for {activeName || "unnamed spelling"}</summary>
          {history.error && <p role="alert">{history.error}</p>}
          {history.busy && <p role="status">Loading closed mentions…</p>}
          {history.page && <><p>{count(history.page.total, "closed mention")}</p><MentionList rows={history.page.items} selected={selection.id} onSelect={select} busy={selectionLocked} /></>}
          {history.page?.nextOffset != null && <div className={styles.reviewPanelControls}><button type="button" disabled={history.busy} onClick={history.more}>Load more closed mentions</button></div>}
        </details>}
      </aside>}
      <div className={styles.groupedDetails}>
        {selectedError && <p role="alert">{selectedError}</p>}
        {current && <EvidencePanel row={current} evidence={evidence} error={evidenceError} />}
        {(current || visibleDecisionId) && <section className={styles.reviewPanel} aria-label="Review actions">
          {(reviewable || freshManual) && <>
            <label className={styles.field}>Filter players<input value={search} onChange={event => setSearch(event.target.value)} placeholder="Name or NHL ID" /></label>
            <label className={styles.field}>Match player<select value={playerId} disabled={selectionLocked} onChange={event => { abortPreviewPreparation(); setPlayerId(event.target.value); setPreview(null); setPreparing(undefined); setActionError(""); }}>
              <option value="">Choose a player</option>{matchingPlayers.map(player => <option key={player.id} value={player.id}>{player.fullName} · NHL {player.id}</option>)}
            </select></label>
            <div className={styles.actionRow}>
              <button type="button" disabled={!writesReady || !playerId || busy || freshManual && !actionReason} onClick={() => startPreview("mention")}>{actionLabels.mention}</button>
              {admin && reviewable && <button type="button" disabled={!writesReady || !playerId || busy} onClick={() => startPreview("apply")}>{actionLabels.apply}</button>}
              {admin && reviewable && <button type="button" disabled={!writesReady || !playerId || busy} onClick={() => startPreview("save")}>{actionLabels.save}</button>}
              {admin && reviewable && <button type="button" disabled={!writesReady || !playerId || busy} onClick={() => startPreview("save_apply")}>{actionLabels.save_apply}</button>}
            </div>
            {admin && evidence && !evidence.reusable && <p className={styles.emptyState}>Reusable spelling still needs separate proof in the preview.</p>}
          </>}
          {(reviewable || freshManual || admin && visibleDecisionId) && <label className={styles.field}>{admin ? "Reason for ignore, leave open, retry, undo or scope change" : "Reason for ignore or leave open"}<input value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /></label>}
          {reviewable && <div className={styles.actionRow}>
            <button type="button" className={styles.dangerAction} disabled={!writesReady || !actionReason || busy} onClick={() => startPreview("ignore")}>{actionLabels.ignore}</button>
            <button type="button" disabled={!writesReady || !actionReason || busy} onClick={() => startPreview("defer")}>{actionLabels.defer}</button>
          </div>}
          {actionError && <p role="alert">{actionError}</p>}
          {preparing && <div className={styles.reviewNotes}><p>Preview {preparing.id} · {preparing.nextOffset} of {count(preparing.total, "mention")} checked.</p>{!preparationInFlight && <button type="button" disabled={busy || !writesReady} onClick={() => void act({ action: "continue_preview", previewId: preparing.id })}>Continue preparing preview</button>}</div>}
          {preview && <>{!preview.idempotencyKey && <p role="alert">Confirmation key unavailable. Generate a fresh preview.</p>}<PreviewPanel preview={preview} busy={busy} writesReady={writesReady} onConfirm={() => void act({ action: "confirm", previewId: preview.id, idempotencyKey: preview.idempotencyKey })} onClose={() => setPreview(null)} onLoadMore={() => void loadMorePreviewTargets()} onReplace={admin ? () => {
            if (actionReason) startPreview("replace"); else setActionError("Enter a reason before previewing the scope replacement.");
          } : undefined} /></>}
          {admin && current && (historyEnabled
            ? <HistoryCoverage key={`${playerId}:${activeName ?? ""}`} playerId={playerId} name={activeName ?? spelling(current)} busy={busy} writesReady={writesReady} onPreview={references => startPreview("apply", "history", references)} />
            : <p>Older archive posts have not been checked in this pending-queue release.</p>)}
          {admin && current?.status === "pending" && !current.outstanding && <>
            <button type="button" disabled={busy || !writesReady} aria-expanded={writesReady && advancedRowId === current.id} onClick={() => setAdvancedRowId(advancedRowId === current.id ? null : current.id)}>Split or verify membership</button>
            {writesReady && advancedRowId === current.id && <section aria-label="Advanced review for this mention">{renderAdvanced(current, message => {
              setAdvancedRowId(null);
              setStatus(message);
              setRefresh(value => value + 1);
            })}</section>}
          </>}
          {visibleDecisionId && <DecisionPanel receipt={readback} decisionId={visibleDecisionId} error={readbackError} busy={busy} writesReady={writesReady} onRefresh={() => setRefresh(value => value + 1)} onUndo={admin ? () => {
            if (actionReason) startPreview("undo"); else setActionError("Enter an undo reason before requesting a preview.");
          } : undefined} onRetry={admin ? targetId => {
            if (actionReason) void act({ action: "retry", targetId, reason: actionReason }); else setActionError("Enter a reason before retrying this target.");
          } : undefined} />}
        </section>}
      </div>
    </div>
  </main>;
}

export default function GroupedPlayerAliasEntry({ renderLegacy, renderAdvanced }: { renderLegacy: (link?: MentionLink) => ReactNode; renderAdvanced: RenderAdvanced }) {
  const { user, isLoading, isRoleLoading } = useAuth();
  const admin = user?.role === "admin";
  const userId = user?.id;
  const [signIn, setSignIn] = useState(false);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ admin: boolean; userId: string | undefined; groups?: Page<Group>; row?: Mention;
    writesReady?: boolean; token?: string; disabled?: boolean; legacyLink?: MentionLink; error?: string } | null>(null);
  useEffect(() => {
    if (isLoading || userId && !admin && isRoleLoading) return;
    const controller = new AbortController();
    const search = new URLSearchParams(window.location.search);
    const token = search.get("reviewToken")?.trim();
    const unresolvedId = search.get("unresolvedId");
    async function load() {
      if (admin) {
        if (token && !controller.signal.aborted) storeSelection(fromUrl(), true);
        const groups = await get<Page<Group>>("groups", { limit: pageSize }, controller.signal);
        if (!Array.isArray(groups.items)) throw new Error("The name group response was incomplete.");
        return { admin, userId, groups };
      }
      if (!token || !unresolvedId) return { admin, userId, error: "An administrator must sign in to open this review queue link." };
      const { item: row, writesReady } = await get<MentionResponse>("mention", { unresolvedId, reviewToken: token }, controller.signal);
      return { admin, userId, row, token, writesReady };
    }
    load().then(value => { if (!controller.signal.aborted) setResult(value); }).catch(error => {
      if (controller.signal.aborted) return;
      const disabled = error instanceof ReviewRequestError && error.disabled;
      const legacyLink = disabled && !admin && token && unresolvedId ? { id: unresolvedId, token } : undefined;
      setResult({ admin, userId, disabled, legacyLink, error: errorText(error) });
    });
    return () => controller.abort();
  }, [admin, isLoading, isRoleLoading, retry, userId]);
  if (!result || result.admin !== admin || result.userId !== userId) return <main className={styles.page}><p role="status">Opening player alias review…</p></main>;
  if (result.disabled && admin) return <>{renderLegacy()}</>;
  if (result.disabled && result.legacyLink) return <>
    {renderLegacy(result.legacyLink)}
    <div className={styles.reviewPanelControls}>
      <button type="button" onClick={signInContinuation(setSignIn)}>Sign in to review the queue</button>
      <AuthModal open={signIn} onClose={() => setSignIn(false)} />
    </div>
  </>;
  if (result.error) return <main className={styles.page}>
    <Head><title>Player alias review | FHFHockey</title><meta name="referrer" content="no-referrer" /></Head>
    <h1>Player alias review</h1><p role="alert">{result.error}</p>
    <div className={styles.reviewPanelControls}>
      {admin ? <button type="button" onClick={() => setRetry(value => value + 1)}>Retry review</button> : <button type="button" onClick={signInContinuation(setSignIn)}>Sign in to continue</button>}
    </div>
    {!admin && <AuthModal open={signIn} onClose={() => setSignIn(false)} />}
  </main>;
  return <GroupedReview key={admin ? `admin:${userId}` : result.row?.id} admin={admin} initialGroups={result.groups} initialRow={result.row}
    initialWritesReady={result.writesReady} reviewToken={result.token ?? null} renderAdvanced={renderAdvanced} />;
}
