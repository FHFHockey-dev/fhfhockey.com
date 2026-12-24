import { CUSTOM_CSV_SESSION_KEY, LEGACY_CUSTOM_CSV_SESSION_KEYS } from "./csvImportSession";
import { DRAFTS_PER_PERSON } from "./draftOwnerSwitch";
import { LEGACY_DRAFT_TAB_KEY } from "./recovery";
import { LEGACY_SOURCE_CONTROL_KEYS, SOURCE_CONTROL_PREFERENCES_KEY } from "./sourceControlPreferences";

/** Which person's draft the Draft Dashboard is working on: a signed-in user's id, or null while nobody is signed in.
 * Each person's draft has its own storage keys, so changing person never moves, copies or deletes a draft. */
export type DraftOwner = string | null;
export type DraftArea = "tab" | "device";
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const DRAFT_SNAPSHOT_KEY = "draft.snapshot.v2";
export const DRAFT_DEVICE_KEY = "draftDashboard.session.v1";
export const DRAFT_FAVORITES_KEY = "projections.favorites";
/** The draft itself: what is taken over when somebody says a signed-out draft is theirs. */
const CONTENT: Record<DraftArea, readonly string[]> = {
  tab: [DRAFT_SNAPSHOT_KEY, CUSTOM_CSV_SESSION_KEY, ...LEGACY_CUSTOM_CSV_SESSION_KEYS, LEGACY_DRAFT_TAB_KEY, "draft.resume.declined"],
  device: [DRAFT_DEVICE_KEY, SOURCE_CONTROL_PREFERENCES_KEY, ...LEGACY_SOURCE_CONTROL_KEYS, "draftDashboard.baselineMode", "draftDashboard.needWeight.v1", "draftDashboard.needAlpha.v1",
    "draftDashboard.forwardGrouping.v1", "draftDashboard.personalizeReplacement.v1", "projections.prorate84", "projections.prorate82", "projections.riskSd", DRAFT_FAVORITES_KEY],
};
const YAHOO_LIVE_KEY = "draftDashboard.yahooLiveDraft.v3";
/** Which live draft is being followed. */
const LIVE = [YAHOO_LIVE_KEY, "fhfh:espn:draft-dashboard:live-session:v1", "fhfh:fantrax:draft-dashboard:live-session:v1"];
const PERSONAL = new Set([...CONTENT.tab, ...CONTENT.device, ...LIVE]);

/** Nobody signed in keeps the plain names, which is also where every draft from before this split is. */
const nameFor = (owner: DraftOwner, key: string) => owner && PERSONAL.has(key) ? `${key}:user:${owner}` : key;
export const draftKey = (owner: DraftOwner, key: string) => DRAFTS_PER_PERSON ? nameFor(owner, key) : key;

const area = (name: DraftArea): Storage => name === "tab" ? window.sessionStorage : window.localStorage;
const named = (owner: DraftOwner, name: DraftArea, key: string) => area(name).getItem(nameFor(owner, key));
/** Browser storage as one person sees it. Keys that aren't part of a draft are shared by everyone, as before. */
export const draftStore = (owner: DraftOwner, name: DraftArea): DraftStore => ({
  getItem: key => area(name).getItem(draftKey(owner, key)),
  setItem: (key, value) => area(name).setItem(draftKey(owner, key), value),
  removeItem: key => area(name).removeItem(draftKey(owner, key)),
});

const filled = (value: unknown) => Array.isArray(value) ? value.length > 0 : !!value && typeof value === "object" && Object.keys(value).length > 0;
/** The dashboard saves an empty draft as soon as it is opened. Work is anything a person would miss; a record that can't be read may hold some. */
function hasWork(raw: string | null) {
  if (!raw) return false;
  try {
    const draft = JSON.parse(raw);
    if (!draft || typeof draft !== "object") return true;
    return draft.v === 4 || draft.configured === true || ["draftedPlayers", "keepers", "pickTrades", "notes", "tiers", "customCsvList", "customCsvEntries", "customSourceMetadata"].some(key => filled(draft[key]));
  } catch { return true; }
}
const hasRows = (raw: string | null) => !!raw && raw !== "[]";

/** Following a live draft right now, in the page's own words for each provider. */
function followsLive(owner: DraftOwner) {
  return LIVE.some(key => {
    const raw = named(owner, "tab", key);
    if (!raw || key !== YAHOO_LIVE_KEY) return !!raw;
    try { const saved = JSON.parse(raw); return saved?.mode === "yahoo" && !!saved.sessionId; } catch { return false; }
  });
}

/** Is there a draft worth asking about, or keeping, for this person in this browser? */
export function hasDraft(owner: DraftOwner) {
  try {
    return hasWork(named(owner, "tab", DRAFT_SNAPSHOT_KEY)) || hasWork(named(owner, "tab", LEGACY_DRAFT_TAB_KEY)) || hasWork(named(owner, "device", DRAFT_DEVICE_KEY)) || followsLive(owner)
      || [CUSTOM_CSV_SESSION_KEY, ...LEGACY_CUSTOM_CSV_SESSION_KEYS].some(key => hasRows(named(owner, "tab", key)));
  } catch { return false; }
}

/** Enough to recognize the signed-out draft by, and nothing more: it may be a stranger's. */
export type DraftGlimpse = { savedAt: number | null; picks: number | null; live: boolean };
export function glimpseSignedOutDraft(): DraftGlimpse {
  const glimpse: DraftGlimpse = { savedAt: null, picks: null, live: false };
  try {
    glimpse.live = followsLive(null);
    for (const [name, key] of [["tab", DRAFT_SNAPSHOT_KEY], ["device", DRAFT_DEVICE_KEY], ["tab", LEGACY_DRAFT_TAB_KEY]] as const) {
      const raw = named(null, name, key);
      if (!hasWork(raw)) continue;
      try {
        const draft = JSON.parse(raw!);
        if (Array.isArray(draft.draftedPlayers)) return { ...glimpse, picks: draft.draftedPlayers.length, savedAt: typeof draft.ts === "number" && draft.ts > 0 ? draft.ts : null };
      } catch { /* The next record may be readable. */ }
    }
  } catch { /* Storage refused. */ }
  return glimpse;
}

const list = (raw: string | null): string[] => { try { const value = JSON.parse(raw ?? "[]"); return Array.isArray(value) ? value.map(String) : []; } catch { return []; } };
/** Favorites the person already had are kept beside the draft's own. */
function withFavorites(raw: string, mine: string[]) {
  if (!mine.length) return raw;
  try { const draft = JSON.parse(raw); return Array.isArray(draft.favorites) ? JSON.stringify({ ...draft, favorites: [...new Set([...draft.favorites.map(String), ...mine])] }) : raw; } catch { return raw; }
}

/** What a wrong Yes needs to be undone, for this tab only: the person's own values it replaced, the draft's favorites and live draft as they were,
 * and whether a mock draft moved too. `draft` is false when only a mock draft moved. */
export type MovedDraft = { owner: string; draft: boolean; mock: boolean; mine: Record<string, string>; was: Record<string, string>; favorites: string[] };
const MOVED_KEY = "draft.movedOnYes.v1", RESTORED = [DRAFT_FAVORITES_KEY, ...LIVE];
const values = (owner: DraftOwner, keys: readonly string[]) => Object.fromEntries((["tab", "device"] as const).flatMap(name => keys.map(key => [key, named(owner, name, key)])).filter(([, value]) => value !== null)) as Record<string, string>;
export function noteMove(owner: string): MovedDraft | null {
  try {
    const was = values(null, [...PERSONAL]), saved = [DRAFT_SNAPSHOT_KEY, DRAFT_DEVICE_KEY].map(key => { try { return JSON.parse(was[key]).favorites; } catch { return null; } }).find(Array.isArray);
    return { owner, draft: hasDraft(null), mock: false, mine: values(owner, [...PERSONAL]), was: Object.fromEntries(Object.entries(was).filter(([key]) => RESTORED.includes(key))), favorites: saved?.map(String) ?? list(was[DRAFT_FAVORITES_KEY] ?? null) };
  } catch { return null; }
}
export function rememberMove(move: MovedDraft | null) { try { window.sessionStorage.removeItem(MOVED_KEY); if (move) window.sessionStorage.setItem(MOVED_KEY, JSON.stringify(move)); } catch { /* No offer to put it back. */ } }
export function movedDraft(owner: DraftOwner): MovedDraft | null { try { const move = JSON.parse(window.sessionStorage.getItem(MOVED_KEY) ?? "null"); return owner && move?.owner === owner ? move : null; } catch { return null; } }
export function setFavorites(raw: string, favorites: string[]) { try { return JSON.stringify({ ...JSON.parse(raw), favorites }); } catch { return raw; } }

/** Moves a whole draft from one owner's names to another's. All of it moves or none of it does: on any failure both sides are put back and the
 * answer is false. Each value is removed before it is written under its new name, so a nearly full browser needs room for the longer names only. */
function moveDraft(giver: DraftOwner, taker: DraftOwner, back: MovedDraft | null = null): boolean {
  const undo: Array<() => void> = [];
  try {
    const mine = list(named(taker, "device", DRAFT_FAVORITES_KEY)), keys = { tab: [...CONTENT.tab, ...LIVE], device: CONTENT.device };
    const moves = (["tab", "device"] as const).flatMap(name => keys[name].map(key => { const from = nameFor(giver, key), to = nameFor(taker, key), store = area(name); return { store, key, from, to, value: store.getItem(from), old: store.getItem(to) }; }));
    for (const { store, key, from, to, value, old } of moves) {
      const isDraft = key === DRAFT_SNAPSHOT_KEY || key === DRAFT_DEVICE_KEY;
      if (!back && value === null && (old === null || key === DRAFT_FAVORITES_KEY)) continue;
      undo.unshift(() => { store.removeItem(to); store.removeItem(from); if (value !== null) store.setItem(from, value); if (old !== null) store.setItem(to, old); });
      store.removeItem(from);
      store.removeItem(to);
      if (back) {
        const theirs = RESTORED.includes(key) ? back.was[key] ?? null : value !== null && isDraft ? setFavorites(value, back.favorites) : value;
        if (theirs !== null) store.setItem(to, theirs);
        if (back.mine[key] !== undefined) store.setItem(from, back.mine[key]);
      } else if (value !== null) store.setItem(to, key === DRAFT_FAVORITES_KEY ? JSON.stringify([...new Set([...list(value), ...mine])]) : isDraft ? withFavorites(value, mine) : value);
    }
    return true;
  } catch {
    for (const step of undo) { try { step(); } catch { /* The next step may free the room this one needs. */ } }
    return false;
  }
}
/** Somebody said the signed-out draft is theirs. */
export const takeOverSignedOutDraft = (owner: string) => moveDraft(null, owner);
/** The Yes was wrong: the draft goes back to the signed-out names, and the person's own values return. */
export const putBackDraft = (move: MovedDraft) => moveDraft(move.owner, null, move);
/** Only while DRAFTS_PER_PERSON is off: puts a person's draft back under the names everybody shares, unless a draft is there already. */
export const returnToSharedNames = (owner: string) => !hasDraft(owner) || hasDraft(null) ? false : moveDraft(owner, null);

const LEFT_KEY = "draft.signedOutDraftLeft.v1";
/** "No" is remembered for this tab only. */
export function leaveSignedOutDraft(owner: string) { try { window.sessionStorage.setItem(LEFT_KEY, JSON.stringify([...new Set([...list(window.sessionStorage.getItem(LEFT_KEY)), owner])])); } catch { /* Asked again next time. */ } }
export function leftSignedOutDraft(owner: string) { try { return list(window.sessionStorage.getItem(LEFT_KEY)).includes(owner); } catch { return false; } }
