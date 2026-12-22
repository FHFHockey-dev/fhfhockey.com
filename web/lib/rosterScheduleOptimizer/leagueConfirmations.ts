import type { LeagueRules, ManagerRuleOverrides, PlanIntent, PlanningContext } from "./planningTypes";

/**
 * F-25 (TJ 2026-12-06): a manager confirms a league's unreported rules once, not every week. Each workspace is stored
 * per date range, so these league-level answers are also kept in one browser record per principal and league team
 * (no dates) and carried into each new range. Every answer is content-addressed: a rule note by its exact text, an
 * input key by its value (`rso-input:add-timing:same_day`), the day boundary by its zone. A changed Yahoo deadline,
 * rule or zone therefore no longer matches and is asked again. This record lives in this browser only; the carried
 * answers reach the account only through the manager's own "Save to account".
 * Account save (TJ 2026-12-06): for a signed-in manager the same record is also kept on the account, per league team,
 * with the goalie setup choices (`leagueSettingsAccount.ts`); this browser record stays the offline fallback.
 */
export type LeagueConfirmations = {
  version: 1;
  confirmedRuleNotes: string[];
  timeZone?: string;
  acquisitionTiming?: Exclude<LeagueRules["acquisitionTiming"], "unknown">;
  goalieCounts?: Exclude<LeagueRules["goalieMinimum"]["counts"], "unknown">;
  goaliePenalty?: Exclude<LeagueRules["goalieMinimum"]["penalty"], "unknown">;
  /** The goalie setup the manager last chose for this league (account save, TJ 2026-12-06). */
  setup?: LeagueSetup;
};
export type LeagueSetup = Pick<PlanIntent, "goalieCoverage" | "goalieWindow" | "goalieSplit">;
/** One remembered answer, named for display and removable on its own. */
export type LeagueConfirmationItem = { id: string; label: string };

export const LEAGUE_CONFIRMATIONS_KEY = "fhfh:rso:league-confirmations:v1";
const MAX_NOTES = 20;

/** No dates in the key: every range of this team shares one record. Manual leagues have no league identity. */
export function leagueConfirmationsKey(principalId: string, context: Pick<PlanningContext, "provider" | "seasonId" | "leagueId" | "teamId">): string | null {
  if (context.provider === "manual" || !context.teamId.trim() || context.teamId === "manual") return null;
  return `${LEAGUE_CONFIRMATIONS_KEY}:principal:${encodeURIComponent(principalId)}:league:${encodeURIComponent(JSON.stringify([context.provider, context.seasonId, context.leagueId, context.teamId]))}`;
}

/** Manual-league lineup keys belong to their own setup, never a provider league. */
const carriedNote = (note: string) => typeof note === "string" && note.length > 0 && note.length <= 2000 && !note.startsWith("rso-input:lineup:");
const family = (note: string) => note.startsWith("rso-input:") ? note.split(":").slice(0, 2).join(":") + ":" : null;

/** The league-level answers in a workspace's overrides. Week values (moves left, credited goalie starts) never carry. */
export function leagueConfirmationsFrom(overrides: ManagerRuleOverrides = {}): LeagueConfirmations {
  const record: LeagueConfirmations = { version: 1, confirmedRuleNotes: [...new Set((overrides.confirmedRuleNotes ?? []).filter(carriedNote))].slice(-MAX_NOTES) };
  if (overrides.timeZone) record.timeZone = overrides.timeZone;
  if (overrides.acquisitionTiming && overrides.acquisitionTiming !== "unknown") record.acquisitionTiming = overrides.acquisitionTiming;
  const goalie = overrides.goalieMinimum;
  if (goalie?.counts && goalie.counts !== "unknown") record.goalieCounts = goalie.counts;
  if (goalie?.penalty && goalie.penalty !== "unknown") record.goaliePenalty = goalie.penalty;
  return record;
}

const empty = (record: LeagueConfirmations) => !record.confirmedRuleNotes.length && !record.timeZone && !record.acquisitionTiming && !record.goalieCounts && !record.goaliePenalty && !record.setup;
const withSetup = (record: LeagueConfirmations, setup: LeagueSetup | undefined): LeagueConfirmations => setup ? { ...record, setup } : record;

function parseSetup(value: any): LeagueSetup | undefined {
  return value && ["accept_risk", "cover"].includes(value.goalieCoverage) && ["early", "late", "any"].includes(value.goalieWindow)
    && ["mon_thu", "mon_wed"].includes(value.goalieSplit)
    ? { goalieCoverage: value.goalieCoverage, goalieWindow: value.goalieWindow, goalieSplit: value.goalieSplit } : undefined;
}

/** A stored record (browser or account) re-derived through the same filter, so a hand-edited or foreign value can
 * only carry the supported fields and values. Null when it is not a record at all. */
export function parseLeagueConfirmations(value: unknown): LeagueConfirmations | null {
  const raw = value as any;
  if (!raw || typeof raw !== "object" || raw.version !== 1 || !Array.isArray(raw.confirmedRuleNotes)) return null;
  return withSetup(leagueConfirmationsFrom({ confirmedRuleNotes: raw.confirmedRuleNotes.filter((note: unknown) => typeof note === "string"),
    ...(typeof raw.timeZone === "string" && raw.timeZone.length <= 64 ? { timeZone: raw.timeZone } : {}),
    ...(["same_day", "next_day"].includes(raw.acquisitionTiming) ? { acquisitionTiming: raw.acquisitionTiming } : {}),
    goalieMinimum: { ...(["starts", "appearances"].includes(raw.goalieCounts) ? { counts: raw.goalieCounts } : {}),
      ...(["lose_goalie_categories", "lose_goalie_points", "none"].includes(raw.goaliePenalty) ? { penalty: raw.goaliePenalty } : {}) } }), parseSetup(raw.setup));
}

export function readLeagueConfirmations(storage: Pick<Storage, "getItem">, key: string | null): LeagueConfirmations | null {
  if (!key) return null;
  try { return parseLeagueConfirmations(JSON.parse(storage.getItem(key) ?? "null")); } catch { return null; }
}

/** Replaces the record with the current answers (an empty set removes it). Returns false when the browser refused. */
export function writeLeagueConfirmations(storage: Pick<Storage, "setItem" | "removeItem">, key: string | null, record: LeagueConfirmations): boolean {
  if (!key) return true;
  try { if (empty(record)) storage.removeItem(key); else storage.setItem(key, JSON.stringify(record)); return true; }
  catch { return false; }
}

function asOverrides(record: LeagueConfirmations): ManagerRuleOverrides {
  return { confirmedRuleNotes: record.confirmedRuleNotes, ...(record.timeZone ? { timeZone: record.timeZone } : {}),
    ...(record.acquisitionTiming ? { acquisitionTiming: record.acquisitionTiming } : {}),
    ...(record.goalieCounts || record.goaliePenalty ? { goalieMinimum: { ...(record.goalieCounts ? { counts: record.goalieCounts } : {}),
      ...(record.goaliePenalty ? { penalty: record.goaliePenalty } : {}) } } : {}) };
}

/** Adds this range's answers to the league record. An answer replaces the record's answer to the same question (a
 * new add-timing key replaces the old one, a zone the old zone), so a stale answer never stays to match again. Only
 * an explicit Ask again removes one (`forgetInLeagueRecord`): an Undo to an older entry never shrinks the record. */
export function mergeLeagueConfirmations(record: LeagueConfirmations | null, overrides: ManagerRuleOverrides = {}): LeagueConfirmations {
  const answers = leagueConfirmationsFrom(overrides);
  if (!record) return answers;
  const families = new Set(answers.confirmedRuleNotes.map(family).filter(Boolean));
  const kept = record.confirmedRuleNotes.filter(note => !answers.confirmedRuleNotes.includes(note) && !families.has(family(note)));
  return withSetup(leagueConfirmationsFrom({ ...asOverrides(record), confirmedRuleNotes: [...kept, ...answers.confirmedRuleNotes],
    ...(answers.timeZone ? { timeZone: answers.timeZone } : {}), ...(answers.acquisitionTiming ? { acquisitionTiming: answers.acquisitionTiming } : {}),
    goalieMinimum: { ...(answers.goalieCounts ?? record.goalieCounts ? { counts: answers.goalieCounts ?? record.goalieCounts } : {}),
      ...(answers.goaliePenalty ?? record.goaliePenalty ? { penalty: answers.goaliePenalty ?? record.goaliePenalty } : {}) } }), record.setup);
}

export function forgetInLeagueRecord(record: LeagueConfirmations | null, id: string): LeagueConfirmations | null {
  return record && withSetup(leagueConfirmationsFrom(forgetLeagueConfirmation(asOverrides(record), id)), record.setup);
}

const setupOf = (intent: LeagueSetup): LeagueSetup => ({ goalieCoverage: intent.goalieCoverage, goalieWindow: intent.goalieWindow, goalieSplit: intent.goalieSplit });
const sameSetup = (a: LeagueSetup, b: LeagueSetup) => a.goalieCoverage === b.goalieCoverage && a.goalieWindow === b.goalieWindow && a.goalieSplit === b.goalieSplit;

/** The goalie setup always holds a value, so "lacks" means an untouched plan (intent revision 0, as a new device or a
 * fresh workspace starts): only then does the league's last choice fill it. A plan the manager has edited keeps its
 * own setup. The carry is an edit, so the revision moves on and the next load does not carry again. */
export function carryLeagueSetup(intent: PlanIntent, record: LeagueConfirmations | null): { intent: PlanIntent; carried: boolean } {
  if (!record?.setup || intent.revision !== 0 || sameSetup(setupOf(intent), record.setup)) return { intent, carried: false };
  return { intent: { ...intent, ...record.setup, revision: intent.revision + 1 }, carried: true };
}

/** Records the manager's own setup choice. Call it on a real change only, never when a range opens, so opening an
 * older week cannot push its setup over a newer choice. */
export function rememberLeagueSetup(record: LeagueConfirmations | null, intent: LeagueSetup): LeagueConfirmations {
  return { ...(record ?? { version: 1, confirmedRuleNotes: [] }), setup: setupOf(intent) };
}

/** Fills the answers this range lacks from the league record; the range's own answers win. Returns the ids carried. */
export function carryLeagueConfirmations(overrides: ManagerRuleOverrides = {}, record: LeagueConfirmations | null): { overrides: ManagerRuleOverrides; carried: string[] } {
  if (!record) return { overrides, carried: [] };
  const own = overrides.confirmedRuleNotes ?? [];
  const ownFamilies = new Set(own.map(family).filter(Boolean));
  const notes = record.confirmedRuleNotes.filter(note => !own.includes(note) && !ownFamilies.has(family(note)));
  const next: ManagerRuleOverrides = { ...overrides };
  const carried: string[] = notes.map(note => `note:${note}`);
  if (notes.length) next.confirmedRuleNotes = [...own, ...notes].slice(-MAX_NOTES);
  if (record.timeZone && !overrides.timeZone) { next.timeZone = record.timeZone; carried.push("timeZone"); }
  if (record.acquisitionTiming && overrides.acquisitionTiming === undefined) { next.acquisitionTiming = record.acquisitionTiming; carried.push("acquisitionTiming"); }
  const goalie = { ...overrides.goalieMinimum };
  if (record.goalieCounts && goalie.counts === undefined) { goalie.counts = record.goalieCounts; carried.push("goalieCounts"); }
  if (record.goaliePenalty && goalie.penalty === undefined) { goalie.penalty = record.goaliePenalty; carried.push("goaliePenalty"); }
  if (goalie.counts !== overrides.goalieMinimum?.counts || goalie.penalty !== overrides.goalieMinimum?.penalty) next.goalieMinimum = goalie;
  return carried.length ? { overrides: next, carried } : { overrides, carried };
}

const timing = (value: string) => value === "same_day" ? "same-day" : value === "next_day" ? "next-day" : value;
function noteLabel(note: string) {
  const input = /^rso-input:([a-z-]+):(.*)$/.exec(note);
  if (input?.[1] === "add-timing") return `Adds take effect ${timing(input[2])}`;
  if (input?.[1] === "weekly-reset") return "Weekly adds reset Monday at 3:00 a.m. ET";
  if (/^Add timing is inferred/.test(note)) return "Add timing inferred from Yahoo's weekly deadline";
  if (/^Yahoo does not report these league rules;/.test(note)) return "League rules Yahoo doesn't report (add timing, goalie minimum counting and penalty)";
  return note.length > 120 ? `${note.slice(0, 117)}…` : note;
}

/** The league-level answers this range holds, for the League rules list. */
export function leagueConfirmationItems(overrides: ManagerRuleOverrides = {}): LeagueConfirmationItem[] {
  const record = leagueConfirmationsFrom(overrides);
  return [
    ...(record.timeZone ? [{ id: "timeZone", label: `League time zone: ${record.timeZone}` }] : []),
    ...(record.acquisitionTiming ? [{ id: "acquisitionTiming", label: `Adds take effect ${timing(record.acquisitionTiming)}` }] : []),
    ...(record.goalieCounts ? [{ id: "goalieCounts", label: `Goalie minimum counts ${record.goalieCounts}` }] : []),
    ...(record.goaliePenalty ? [{ id: "goaliePenalty", label: `Goalie minimum penalty: ${record.goaliePenalty === "none" ? "none" : record.goaliePenalty === "lose_goalie_points" ? "lose all goalie points" : "lose goalie categories"}` }] : []),
    ...record.confirmedRuleNotes.map(note => ({ id: `note:${note}`, label: noteLabel(note) })),
  ];
}

/** "Ask again": removes one answer, so its question returns (and the league record follows). */
export function forgetLeagueConfirmation(overrides: ManagerRuleOverrides = {}, id: string): ManagerRuleOverrides {
  const next: ManagerRuleOverrides = { ...overrides };
  if (id === "timeZone") delete next.timeZone;
  else if (id === "acquisitionTiming") delete next.acquisitionTiming;
  else if (id === "goalieCounts" || id === "goaliePenalty") {
    const goalie = { ...next.goalieMinimum };
    delete goalie[id === "goalieCounts" ? "counts" : "penalty"];
    if (Object.keys(goalie).length) next.goalieMinimum = goalie; else delete next.goalieMinimum;
  } else if (id.startsWith("note:")) next.confirmedRuleNotes = (next.confirmedRuleNotes ?? []).filter(note => note !== id.slice(5));
  return next;
}
