import { describe, expect, it } from "vitest";
import { carryLeagueConfirmations, carryLeagueSetup, forgetInLeagueRecord, forgetLeagueConfirmation, leagueConfirmationItems, leagueConfirmationsFrom,
  leagueConfirmationsKey, mergeLeagueConfirmations, parseLeagueConfirmations, readLeagueConfirmations, rememberLeagueSetup, writeLeagueConfirmations } from "./leagueConfirmations";
import { defaultIntent } from "./workspace";
import type { ManagerRuleOverrides } from "./planningTypes";

const context = { provider: "yahoo" as const, seasonId: 20262027, leagueId: "league", teamId: "team" };
const timingNote = "Add timing is inferred from Yahoo's weekly deadline (same-day); change it in League rules if your league differs.";
const rulesNote = "Yahoo does not report these league rules; confirm them in League rules: whether the add timing inferred from Yahoo's weekly deadline is right; how the goalie minimum counts (starts or appearances) and its penalty.";
const confirmed: ManagerRuleOverrides = { timeZone: "America/New_York", confirmedRuleNotes: [timingNote, rulesNote, "rso-input:add-timing:same_day", "rso-input:weekly-reset:America/New_York"],
  goalieMinimum: { counts: "starts", penalty: "none", credited: 2 }, periods: [{ id: "week", start: "2026-12-07T05:00:00Z", end: "2026-12-14T05:00:00Z", remaining: 3, source: "manager" }] };
function memoryStorage() {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) };
}

describe("per-league confirmations (F-25)", () => {
  it("keys one record per principal and league team, with no dates, and none for a manual league", () => {
    const key = leagueConfirmationsKey("user-1", context)!;
    expect(leagueConfirmationsKey("user-1", { ...context })).toBe(key);
    expect(key).not.toMatch(/2026-12/);
    expect(leagueConfirmationsKey("user-2", context)).not.toBe(key);
    expect(leagueConfirmationsKey("user-1", { ...context, teamId: "other" })).not.toBe(key);
    expect(leagueConfirmationsKey("user-1", { ...context, provider: "manual" })).toBeNull();
    expect(leagueConfirmationsKey("user-1", { ...context, teamId: "manual" })).toBeNull();
  });

  it("keeps league answers only: never this week's moves left or credited goalie starts", () => {
    expect(leagueConfirmationsFrom(confirmed)).toEqual({ version: 1, confirmedRuleNotes: confirmed.confirmedRuleNotes,
      timeZone: "America/New_York", goalieCounts: "starts", goaliePenalty: "none" });
    expect(leagueConfirmationsFrom({ confirmedRuleNotes: ["rso-input:lineup:[\"daily\"]"], acquisitionTiming: "unknown" }))
      .toEqual({ version: 1, confirmedRuleNotes: [] });
  });

  it("carries the answers a new week lacks into it, keeping the week's own answers", () => {
    const record = leagueConfirmationsFrom(confirmed);
    const { overrides, carried } = carryLeagueConfirmations({}, record);
    expect(overrides).toEqual({ confirmedRuleNotes: record.confirmedRuleNotes, timeZone: "America/New_York", goalieMinimum: { counts: "starts", penalty: "none" } });
    expect(carried).toEqual([...record.confirmedRuleNotes.map(note => `note:${note}`), "timeZone", "goalieCounts", "goaliePenalty"]);
    // The week's own answer to the same question wins: no stale same-day key beside a next-day one.
    const own = carryLeagueConfirmations({ timeZone: "America/Chicago", confirmedRuleNotes: ["rso-input:add-timing:next_day"], goalieMinimum: { counts: "appearances" } }, record);
    expect(own.overrides.timeZone).toBe("America/Chicago");
    expect(own.overrides.confirmedRuleNotes).toEqual(["rso-input:add-timing:next_day", timingNote, rulesNote, "rso-input:weekly-reset:America/New_York"]);
    expect(own.overrides.goalieMinimum).toEqual({ counts: "appearances", penalty: "none" });
    expect(carryLeagueConfirmations(confirmed, record).carried).toEqual([]);
    expect(carryLeagueConfirmations(confirmed, null)).toEqual({ overrides: confirmed, carried: [] });
  });

  it("replaces the record's answer to the same question and shrinks only through Ask again", () => {
    const record = leagueConfirmationsFrom(confirmed);
    const merged = mergeLeagueConfirmations(record, { timeZone: "America/Chicago", confirmedRuleNotes: ["rso-input:add-timing:next_day"] });
    expect(merged.timeZone).toBe("America/Chicago");
    expect(merged.confirmedRuleNotes).toEqual([timingNote, rulesNote, "rso-input:weekly-reset:America/New_York", "rso-input:add-timing:next_day"]);
    // An older week (an Undo, say) with fewer answers never removes any.
    expect(mergeLeagueConfirmations(record, {})).toEqual(record);
    const forgotten = forgetInLeagueRecord(record, "timeZone")!;
    expect(forgotten.timeZone).toBeUndefined();
    expect(forgetInLeagueRecord(record, `note:${rulesNote}`)!.confirmedRuleNotes).not.toContain(rulesNote);
    expect(forgetInLeagueRecord(record, "goalieCounts")).toMatchObject({ goaliePenalty: "none" });
    expect(forgetInLeagueRecord(null, "timeZone")).toBeNull();
  });

  it("asks a changed Yahoo deadline, rule or zone again: answers match only their exact value", () => {
    const { overrides } = carryLeagueConfirmations({}, leagueConfirmationsFrom(confirmed));
    expect(overrides.confirmedRuleNotes).not.toContain(timingNote.replace("same-day", "next-day"));
    expect(overrides.confirmedRuleNotes).not.toContain("rso-input:add-timing:next_day");
    expect(overrides.timeZone).not.toBe("America/Chicago");
  });

  it("forgets one answer from a week's overrides", () => {
    expect(forgetLeagueConfirmation(confirmed, "timeZone").timeZone).toBeUndefined();
    expect(forgetLeagueConfirmation(confirmed, "goalieCounts").goalieMinimum).toEqual({ penalty: "none", credited: 2 });
    expect(forgetLeagueConfirmation({ goalieMinimum: { counts: "starts" } }, "goalieCounts").goalieMinimum).toBeUndefined();
    expect(forgetLeagueConfirmation(confirmed, `note:${timingNote}`).confirmedRuleNotes).not.toContain(timingNote);
    expect(forgetLeagueConfirmation(confirmed, "unknown-id")).toEqual(confirmed);
  });

  it("round-trips through storage, drops unsupported values and removes an empty record", () => {
    const storage = memoryStorage(), key = leagueConfirmationsKey("user-1", context);
    expect(writeLeagueConfirmations(storage, key, leagueConfirmationsFrom(confirmed))).toBe(true);
    expect(readLeagueConfirmations(storage, key)).toEqual(leagueConfirmationsFrom(confirmed));
    storage.setItem(key!, JSON.stringify({ version: 1, confirmedRuleNotes: ["ok", 4], timeZone: 7, acquisitionTiming: "later", goalieCounts: "starts", goaliePenalty: "huge" }));
    expect(readLeagueConfirmations(storage, key)).toEqual({ version: 1, confirmedRuleNotes: ["ok"], goalieCounts: "starts" });
    storage.setItem(key!, JSON.stringify({ version: 1, confirmedRuleNotes: [], goaliePenalty: "lose_goalie_points" }));
    expect(readLeagueConfirmations(storage, key)).toEqual({ version: 1, confirmedRuleNotes: [], goaliePenalty: "lose_goalie_points" });
    expect(leagueConfirmationItems({ goalieMinimum: { penalty: "lose_goalie_points" } }).map(item => item.label)).toContain("Goalie minimum penalty: lose all goalie points");
    storage.setItem(key!, "{not json");
    expect(readLeagueConfirmations(storage, key)).toBeNull();
    writeLeagueConfirmations(storage, key, { version: 1, confirmedRuleNotes: [] });
    expect(storage.values.has(key!)).toBe(false);
    expect(readLeagueConfirmations(storage, null)).toBeNull();
    expect(writeLeagueConfirmations({ setItem: () => { throw new Error("quota"); }, removeItem: () => undefined }, key, leagueConfirmationsFrom(confirmed))).toBe(false);
  });

  it("names each answer for the League rules list", () => {
    expect(leagueConfirmationItems({ ...confirmed, acquisitionTiming: "next_day" }).map(item => item.label)).toEqual([
      "America/New_York day boundary", "Adds take effect next-day", "Goalie minimum counts starts", "Goalie minimum penalty: none",
      "Add timing inferred from Yahoo's weekly deadline", "League rules Yahoo doesn't report (add timing, goalie minimum counting and penalty)",
      "Adds take effect same-day", "Weekly add reset at midnight, America/New_York"]);
  });
});

describe("account-saved league settings (TJ 2026-12-06)", () => {
  const setup = { goalieCoverage: "cover", goalieWindow: "late", goalieSplit: "mon_wed" } as const;

  it("parses a stored or posted record through the same filter, keeping a valid goalie setup only", () => {
    const record = { ...leagueConfirmationsFrom(confirmed), setup };
    expect(parseLeagueConfirmations(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(parseLeagueConfirmations({ version: 1, confirmedRuleNotes: ["ok"], setup: { ...setup, goalieWindow: "never" }, credited: 3, user_id: "other" }))
      .toEqual({ version: 1, confirmedRuleNotes: ["ok"] });
    expect(parseLeagueConfirmations({ version: 1, confirmedRuleNotes: [], timeZone: "x".repeat(65) })).toEqual({ version: 1, confirmedRuleNotes: [] });
    expect(parseLeagueConfirmations({ version: 2, confirmedRuleNotes: [] })).toBeNull();
    expect(parseLeagueConfirmations("record")).toBeNull();
    expect(parseLeagueConfirmations(null)).toBeNull();
  });

  it("keeps the setup through answer merges and Ask again, and stores a setup-only record", () => {
    const record = { ...leagueConfirmationsFrom(confirmed), setup };
    expect(mergeLeagueConfirmations(record, { timeZone: "America/Chicago" }).setup).toEqual(setup);
    expect(forgetInLeagueRecord(record, "timeZone")!.setup).toEqual(setup);
    const storage = memoryStorage(), key = leagueConfirmationsKey("user-1", context);
    writeLeagueConfirmations(storage, key, rememberLeagueSetup(null, { ...defaultIntent(), ...setup }));
    expect(readLeagueConfirmations(storage, key)).toEqual({ version: 1, confirmedRuleNotes: [], setup });
  });

  it("fills an untouched plan's goalie setup only, and records the choice without week values", () => {
    const edited = { ...defaultIntent(), ...setup, revision: 4 };
    const record = rememberLeagueSetup(leagueConfirmationsFrom(confirmed), edited);
    expect(record.setup).toEqual(setup);
    expect(record).not.toHaveProperty("revision");
    const fresh = carryLeagueSetup(defaultIntent(), record);
    expect(fresh.carried).toBe(true);
    expect(fresh.intent).toMatchObject({ ...setup, revision: 1 });
    // A plan the manager has edited keeps its own setup, and a setup that already matches is left alone.
    expect(carryLeagueSetup({ ...defaultIntent(), revision: 2 }, record)).toEqual({ intent: { ...defaultIntent(), revision: 2 }, carried: false });
    expect(carryLeagueSetup({ ...defaultIntent(), ...setup }, record).carried).toBe(false);
    expect(carryLeagueSetup(defaultIntent(), leagueConfirmationsFrom(confirmed)).carried).toBe(false);
    expect(carryLeagueSetup(defaultIntent(), null).carried).toBe(false);
  });
});
