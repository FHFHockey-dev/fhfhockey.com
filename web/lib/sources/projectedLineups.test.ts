// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { publicProjectionReport, selectProjectedUnitSets, verifiedOriginalTweetUrl, type ProjectionReport } from "./projectedLineups";
import type { TweetInterpretation, TweetUnit } from "./tweetInterpretation";
import { enrichTweetInjuryHistory, fetchTweetProjectionReports, persistTweetProjectionReports, projectedSetsToForecastRows, projectionReportFromSource } from "./tweetProjectionStorage";
import { extractTweetPlayerEvents } from "./tweetPlayerEvents";
import { interpretTweetUnits } from "./tweetInterpretation";
import { verifiedRetweetFromPayload } from "./tweetAttribution";
import { assignmentsFor } from "../player-forecasts/sourceObservations";
import { fetchLineCombinationSourceRowsForDate } from "./lineSourceLineCombinations";
import { toLinesCccRow } from "./linesCccIngestion";

function liveProjectionFixture(kind: "goalie" | "injury" | "pp", number = 1) {
  const publishedAt = `2026-10-04T15:0${number}:00Z`;
  const text = kind === "pp" ? `PP${number} tonight` : kind === "goalie" ? "Norris starts tonight" : "Norris out tonight";
  const interpretation = { ...report(`report-${number}`, number).interpretation, context: "game" as const,
    units: kind === "pp" ? [unit(number)] : [],
    events: kind === "pp" ? [] : extractTweetPlayerEvents({ text, players: [{ playerId: 2, fullName: "Josh Norris", lastName: "Norris", position: kind === "goalie" ? "G" : "C" }], publishedAt }),
  };
  const source: any = { snapshotDate: "2026-10-04", team: { id: 59, abbreviation: "UTA", name: "Utah Mammoth" },
    gameId: 2026020040, tweetId: `${number}`, sourceUrl: `https://x.com/reporter/status/${number}`,
    tweetPostedAt: publishedAt, observedAt: "2026-10-04T15:05:00Z", nhlFilterStatus: "accepted", rawText: text,
    sourceHandle: "RelayReporter", authorName: "Relay Reporter", metadata: { interpretation } };
  const snapshot: any = { capture_key: `raw:${number}`, source: "gamedaylines", source_group: "gdl_suite",
    source_key: "gamedaylines", source_account: "gamedaylines", snapshot_date: source.snapshotDate,
    tweet_id: source.tweetId, source_url: source.sourceUrl, tweet_url: source.sourceUrl,
    game_id: source.gameId, team_id: 59, team_abbreviation: "UTA", team_name: source.team.name,
    status: "observed", nhl_filter_status: "accepted", raw_text: text, metadata: source.metadata,
    observed_at: source.observedAt, tweet_posted_at: source.tweetPostedAt, updated_at: source.observedAt };
  return { source, snapshot };
}

function quotedProjectionFixture() {
  const fixture = liveProjectionFixture("goalie");
  Object.assign(fixture.source, { primaryTextSource: "quoted_oembed", quotedRawText: fixture.source.rawText,
    quotedTweetId: "99", quotedTweetUrl: "https://x.com/OrigReporter/status/99", quotedAuthorHandle: "OrigReporter", rawText: "Relay wrapper" });
  Object.assign(fixture.snapshot, { primary_text_source: "quoted_oembed", quoted_raw_text: fixture.source.quotedRawText,
    quoted_tweet_id: "99", quoted_tweet_url: fixture.source.quotedTweetUrl,
    quoted_author_handle: fixture.source.quotedAuthorHandle, raw_text: fixture.source.rawText });
  return fixture;
}

function projectionDatabase(fixtures: ReturnType<typeof liveProjectionFixture>[], sourceTable = "line_source_snapshots") {
  const tables = new Map<string, Map<string, any>>([[sourceTable, new Map(fixtures.map(({ snapshot }) => [snapshot.capture_key, structuredClone(snapshot)]))],
    // Every fixture game is still ahead, so the capture's start check keeps its rows.
    ["games", new Map(fixtures.map(({ snapshot }) => [String(snapshot.game_id), { id: snapshot.game_id, date: "2099-01-01", startTime: "2099-01-01T00:00:00Z" }]))]]);
  const calls: string[] = [];
  const children = new Map<string, any>();
  const failures = { parent: false, acknowledgement: false, queue: false, readback: false };
  const db: any = {
    from: (table: string) => ({
      upsert: async (rows: any[], options: any) => {
        calls.push(`write:${table}`);
        if (table === "line_source_snapshots" && failures.parent) throw new Error("parent write failed");
        const stored = tables.get(table) ?? new Map();
        for (const row of rows) {
          if (table === "line_source_snapshots") {
            expect(row.source_account).toBeTruthy();
            expect(row.team_name).toBeTruthy();
            expect(row.team_abbreviation).toBeTruthy();
          }
          if (!options.ignoreDuplicates || !stored.has(row[options.onConflict])) stored.set(row[options.onConflict], structuredClone(row));
        }
        tables.set(table, stored);
        if (table === "line_source_snapshots" && failures.acknowledgement) { failures.acknowledgement = false; throw new Error("uncertain parent acknowledgement"); }
        return { error: null };
      },
      select: (columns?: string) => {
        const predicates: Array<(row: any) => boolean> = [];
        const result = () => {
          const rows = [...(tables.get(table)?.values() ?? [])].filter((row) => predicates.every((filter) => filter(row)));
          const data = columns?.startsWith("url:payload->>originalUrl") ? rows.map(row => ({
            url: row.payload.originalUrl, relay: row.payload.provenance?.relayTweetId ?? null, version: row.interpretation_version,
            created_at: row.created_at,
          })) : rows;
          return { data, count: data.length, error: null };
        };
        const query: any = { eq: (key: string, value: any) => { predicates.push((row) => row[key] === value); return query; },
          neq: (key: string, value: any) => { predicates.push((row) => row[key] !== value); return query; },
          in: (key: string, values: any[]) => { predicates.push((row) => values.includes(row[key])); return query; },
          gte: () => query, or: () => query, abortSignal: () => query,
          order: () => query, range: () => query, then: (resolve: any, reject: any) => {
            calls.push(`read:${table}`);
            if (table === "line_source_snapshots" && failures.readback) return Promise.reject(new Error("parent readback failed")).then(resolve, reject);
            return Promise.resolve(result()).then(resolve, reject);
          } };
        return query;
      },
    }),
    rpc: async (name: string, args: any) => {
      calls.push(`rpc:${name}`);
      if (name === "enqueue_player_forecast_job") {
        if (failures.queue) { failures.queue = false; return { error: new Error("queue failed") }; }
        return { error: null };
      }
      const observations = name === "capture_starter_board_lineup" ? [args.p_snapshot] : args.p_observations;
      for (const observation of observations) {
        if (!tables.get("line_source_snapshots")?.has(observation.source_capture_key)) throw new Error("23503 source capture FK");
        const key = `${name}:${observation.source_capture_key}:${observation.player_id ?? "lineup"}`;
        if (!children.has(key)) children.set(key, structuredClone(observation));
      }
      return { data: { insertedSnapshot: true, insertedAssignments: args.p_assignments?.length ?? 0, insertedObservations: observations.length, insertedConflicts: 0 }, error: null };
    },
  };
  return { db, tables, calls, children, failures };
}

function unit(number: number, overrides: Partial<TweetUnit> = {}): TweetUnit {
  return { situation: "pp", number, explicitNumber: true, complete: true, group: null, evidence: [],
    players: Array.from({ length: 5 }, (_, index) => ({ playerId: number * 10 + index, name: `Player ${number * 10 + index}` })), ...overrides };
}
function report(key: string, number: number, overrides: Partial<ProjectionReport> = {}): ProjectionReport {
  return { key, teamId: 59, teamAbbreviation: "UTA", gameId: null, session: "morning practice", date: "2026-09-18",
    publishedAt: "2026-09-18T15:00:00Z", originalPublishedAt: overrides.publishedAt === undefined ? "2026-09-18T15:00:00Z" : overrides.publishedAt, receivedAt: "2026-09-18T15:01:00Z", originalUrl: `https://x.com/reporter${number}/status/${number}`, text: "", interpretation: { version: "test", units: [unit(number)], unresolved: [], context: "practice", certainty: "reported" }, ...overrides };
}

it("keeps five-forward PP personnel and removes a legacy game label based only on today", () => {
  const text = "RT @LeggetNHL: Kings working with a 5-forward power play on the top unit today\n\nPP1\nPanarin – Byfield – Laferriere\nKempe – Fiala";
  const original = report("five-forward", 1, { text, teamId: 26, session: null, gameId: 42 });
  original.interpretation = { ...original.interpretation, context: "game" };
  const publicRow = publicProjectionReport(original);
  expect(publicRow).toMatchObject({ gameId: null, interpretation: { context: "unknown", version: original.interpretation.version } });
  expect(publicRow.interpretation.units).toEqual(original.interpretation.units);
  expect(original.gameId).toBe(42);
  expect(interpretTweetUnits(text, []).context).toBe("unknown");
  expect(interpretTweetUnits(text + "\nDuring the first period", []).lineContext?.phase).toBe("in_game");
});

describe("projected unit publishing", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
  function enableLivePublishing() {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-04T16:00:00Z"));
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true"); vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
  }
  it.each(["goalieNamedBackupPair", "goalieObservationContinuation", "goalieClubMatchup", "clubGoalieGraphic"])(
    "keeps a stored %s claim out of ordinary writes and selected-game readers", async marker => {
      enableLivePublishing();
      const { source } = liveProjectionFixture("goalie");
      const saved = projectionReportFromSource(source)!;
      const reading = source.metadata.interpretation;
      if (marker === "clubGoalieGraphic") reading.clubGoalieGraphic = { originalId: source.tweetId };
      else reading.events[0][marker] = true;
      const database = projectionDatabase([]);
      await persistTweetProjectionReports(database.db, [source]);
      expect(database.calls).toEqual([]);
      database.tables.set("tweet_projection_reports", new Map([[saved.key, {
        report_key: saved.key, team_id: saved.teamId, game_id: saved.gameId, report_date: saved.date, payload: saved,
      }]]));
      for (const internal of [true, false]) {
        expect(await fetchTweetProjectionReports(database.db, { date: saved.date, gameId: saved.gameId!, internal })).toEqual([]);
      }
    },
  );

  it.each(["goalie", "injury", "pp"] as const)("retains truthful %s derivation and reads parent before children", async (kind) => {
    enableLivePublishing();
    const fixtures = kind === "pp" ? [liveProjectionFixture(kind), liveProjectionFixture(kind, 2)] : [liveProjectionFixture(kind)];
    const database = projectionDatabase(fixtures);
    await persistTweetProjectionReports(database.db, fixtures.map(({ source }) => source));
    const parent = [...database.tables.get("line_source_snapshots")!.values()].find((row) => row.metadata.derived);
    expect(parent).toBeDefined(); expect(parent.source).toBe("tweet_projection");
    if (kind === "injury") {
      expect(parent.goalie_1_player_id).toBeNull(); expect(parent.goalie_1_name).toBeNull();
      expect(parent.goalie_2_player_id).toBeNull(); expect(parent.goalie_2_name).toBeNull();
      expect(parent.metadata.interpretation.events).toMatchObject([{ kind: "injury", playerId: 2 }]);
    }
    expect(parent.tweet_id).toBeNull(); expect(parent.quoted_tweet_id).toBeNull();
    expect(parent.source_handle).toBeNull(); expect(parent.author_name).toBeNull();
    expect(parent.metadata.sourceAccountKind).toBe("internal_derivation");
    expect(parent.raw_payload.sources.map((entry: any) => entry.snapshot).sort((a: any, b: any) => a.capture_key.localeCompare(b.capture_key)))
      .toEqual(fixtures.map(({ snapshot }) => snapshot));
    expect(new Set(parent.raw_payload.reports.map((row: any) => row.key))).toEqual(new Set(database.tables.get("tweet_projection_reports")!.keys()));
    expect(database.children.size).toBe(1);
    // Goalie and injury children credit the verified original reporter (riskyStarts shows the handle); PP units name none.
    expect([...database.children.values()][0].source_account).toBe(kind === "pp" ? null : "reporter");
    expect(database.calls.indexOf("write:line_source_snapshots")).toBeLessThan(database.calls.lastIndexOf("read:line_source_snapshots"));
    expect(database.calls.lastIndexOf("read:line_source_snapshots")).toBeLessThan(database.calls.findIndex((call) => call.startsWith("rpc:capture_")));
    const downstream = await fetchLineCombinationSourceRowsForDate({ supabase: database.db, date: "2026-10-04" });
    expect(downstream.some((row) => row.capture_key === parent.capture_key)).toBe(false);
  });
  it("preserves inherited goalie names without assigning injured players to goalie slots", async () => {
    enableLivePublishing();
    const fixture = liveProjectionFixture("injury");
    // Synthetic role fields; these names do not assert a current roster or starter.
    Object.assign(fixture.source, { goalies: ["Fixture Goalie One", "Fixture Goalie Two"], injuries: ["Fixture Skater"] });
    Object.assign(fixture.snapshot, { goalie_1_name: "Fixture Goalie One", goalie_2_name: "Fixture Goalie Two", injured_player_names: ["Fixture Skater"] });
    const injury = { ...fixture.source.metadata.interpretation.events[0], playerId: 9001, playerName: "Fixture Skater" };
    fixture.source.metadata.interpretation.events = [injury];
    const database = projectionDatabase([fixture]);
    await persistTweetProjectionReports(database.db, [fixture.source]);
    const retained = database.tables.get("line_source_snapshots")!.get(`${projectionReportFromSource(fixture.source)!.key}:injury`);
    expect(retained).toMatchObject({
      classification: "injury", goalie_1_name: "Fixture Goalie One", goalie_2_name: "Fixture Goalie Two",
      goalie_1_player_id: null, goalie_2_player_id: null,
      injured_player_names: ["Fixture Skater"], injured_player_ids: [null],
    });
    expect(retained.metadata.interpretation.events).toEqual([injury]);
    expect(database.calls).not.toContain("rpc:capture_starter_board_goalies");
    expect([...database.children.values()].some((row) => row.unit_type === "goalie_order" && row.player_id === 9001)).toBe(false);
  });
  it.each(["direct","quoted"])("independent: rejects mismatched retained %s original identity", async (kind) => {
    enableLivePublishing();const fixture=liveProjectionFixture("goalie");
    if(kind==="quoted") {
      Object.assign(fixture.source,{primaryTextSource:"quoted_oembed",quotedRawText:fixture.source.rawText,
        quotedTweetUrl:"https://x.com/OrigReporter/status/99",quotedAuthorHandle:"OrigReporter",rawText:"Relay wrapper"});
      Object.assign(fixture.snapshot,{primary_text_source:"quoted_oembed",quoted_raw_text:fixture.source.quotedRawText,
        quoted_tweet_url:"https://x.com/DifferentReporter/status/88",quoted_author_handle:"DifferentReporter",raw_text:"Relay wrapper"});
    } else fixture.snapshot.source_url="https://x.com/DifferentReporter/status/88";
    const database=projectionDatabase([fixture]);
    await expect(persistTweetProjectionReports(database.db,[fixture.source])).rejects.toThrow(/lineage|identity|version/);
    expect(database.calls).not.toContain("write:line_source_snapshots");
    expect(database.children.size).toBe(0);
  });
  it.each(["quote_author", "quote_id", "quote_mode", "direct_missing_url", "direct_self_quote", "relay_url"])("rejects retained %s contradiction before publication", async (fault) => {
    enableLivePublishing(); const fixture = fault.startsWith("quote_") ? quotedProjectionFixture() : liveProjectionFixture("goalie");
    if (fault === "quote_author") fixture.snapshot.quoted_author_handle = "OtherAuthor";
    if (fault === "quote_id") fixture.snapshot.quoted_tweet_id = "88";
    if (fault === "quote_mode") { fixture.snapshot.primary_text_source = "ifttt_text"; fixture.snapshot.raw_text = fixture.source.quotedRawText; }
    if (fault === "direct_missing_url") fixture.snapshot.source_url = null;
    if (fault === "direct_self_quote") Object.assign(fixture.snapshot, { primary_text_source: "quoted_oembed",
      quoted_raw_text: fixture.source.rawText, quoted_tweet_url: fixture.source.sourceUrl, quoted_author_handle: "reporter" });
    if (fault === "relay_url") fixture.snapshot.tweet_url = "https://x.com/reporter/status/88";
    const database = projectionDatabase([fixture]);
    await expect(persistTweetProjectionReports(database.db, [fixture.source])).rejects.toThrow("lineage");
    expect(database.calls).not.toContain("write:line_source_snapshots"); expect(database.children.size).toBe(0);
  });
  it("uses validated retained quoted attribution instead of an incoming author label", async () => {
    enableLivePublishing(); const fixture = quotedProjectionFixture();
    fixture.source.quotedAuthorHandle = "WrongIncoming";
    const database = projectionDatabase([fixture]);
    await persistTweetProjectionReports(database.db, [fixture.source]);
    expect([...database.children.values()][0]).toMatchObject({ source_account: "origreporter",
      source_url: "https://x.com/OrigReporter/status/99", metadata: { originalAuthorKnown: true } });
  });
  it.each(["direct", "quoted"])("keeps %s pending attribution unresolved without inventing an original", async (mode) => {
    enableLivePublishing(); const fixture = mode === "quoted" ? quotedProjectionFixture() : liveProjectionFixture("goalie");
    if (mode === "quoted") {
      fixture.source.quotedTweetUrl = fixture.snapshot.quoted_tweet_url = "https://x.com/GameDayGoalies/status/99";
      fixture.source.quotedAuthorHandle = fixture.snapshot.quoted_author_handle = "GameDayGoalies";
    } else fixture.source.sourceUrl = fixture.snapshot.source_url = fixture.snapshot.tweet_url = "https://x.com/GameDayGoalies/status/1";
    const database = projectionDatabase([fixture]);
    await persistTweetProjectionReports(database.db, [fixture.source]);
    const child = [...database.children.values()][0];
    expect(child.source_account).toBeNull(); expect(child.source_url).toBeNull();
    if (mode === "quoted") expect(child.metadata.originalAuthorKnown).toBe(false);
    const parent = [...database.tables.get("line_source_snapshots")!.values()].find((row) => row.metadata.derived);
    expect(parent.raw_payload.reports[0]).toMatchObject({ originalUrl: null,
      provenance: { originalTweetId: null, attributionStatus: "pending" } });
  });
  it("retains CCC originals without claiming the derivation is an original source", async () => {
    enableLivePublishing(); const fixture = liveProjectionFixture("goalie");
    const database = projectionDatabase([fixture], "lines_ccc");
    await persistTweetProjectionReports(database.db, [fixture.source]);
    const parent = [...database.tables.get("line_source_snapshots")!.values()][0];
    expect(parent.raw_payload.sources).toEqual([{ table: "lines_ccc", snapshot: fixture.snapshot }]);
    expect(database.children.size).toBe(1);
  });
  it("preserves verified quoted goalie author attribution only on the child", async () => {
    enableLivePublishing(); const fixture = liveProjectionFixture("goalie");
    Object.assign(fixture.source, { primaryTextSource: "quoted_oembed", quotedRawText: fixture.source.rawText,
      quotedTweetUrl: "https://x.com/OrigReporter/status/99", quotedAuthorHandle: "OrigReporter", rawText: "Relay wrapper" });
    Object.assign(fixture.snapshot, { primary_text_source: "quoted_oembed", quoted_raw_text: fixture.source.quotedRawText,
      quoted_tweet_url: fixture.source.quotedTweetUrl, quoted_author_handle: fixture.source.quotedAuthorHandle, raw_text: fixture.source.rawText });
    const database = projectionDatabase([fixture]);
    await persistTweetProjectionReports(database.db, [fixture.source]);
    const parent = [...database.tables.get("line_source_snapshots")!.values()].find((row) => row.metadata.derived);
    expect(parent.quoted_author_handle).toBeNull(); expect(parent.primary_text_source).toBeNull();
    expect([...database.children.values()][0]).toMatchObject({ source_account: "origreporter",
      source_url: fixture.source.quotedTweetUrl, metadata: { originalAuthorKnown: true } });
  });
  it.each(["parent", "acknowledgement", "readback", "queue"] as const)("recovers %s partial failure without replacing immutable evidence", async (stage) => {
    enableLivePublishing(); const fixture = liveProjectionFixture("goalie"); const database = projectionDatabase([fixture]);
    database.failures[stage] = true;
    await expect(persistTweetProjectionReports(database.db, [fixture.source])).rejects.toThrow();
    if (stage !== "queue") expect(database.children.size).toBe(0);
    database.failures[stage] = false;
    const parentBefore = structuredClone([...database.tables.get("line_source_snapshots")!.values()].find((row) => row.metadata.derived));
    database.tables.get("line_source_snapshots")!.get(fixture.snapshot.capture_key).updated_at = "2026-10-04T16:01:00Z";
    await persistTweetProjectionReports(database.db, [{ ...fixture.source, observedAt: "2026-10-04T16:01:00Z" }]);
    expect(database.children.size).toBe(1);
    const parentAfter = [...database.tables.get("line_source_snapshots")!.values()].find((row) => row.metadata.derived);
    if (parentBefore) expect(parentAfter).toEqual(parentBefore);
    expect(Date.parse([...database.children.values()][0].available_at)).toBe(Date.parse(fixture.source.observedAt));
  });
  it.each(["missing", "ambiguous", "scope", "version", "text", "timing"])("rejects %s original lineage before parent/child publication", async (fault) => {
    enableLivePublishing(); const fixture = liveProjectionFixture("goalie"); const database = projectionDatabase([fixture]);
    const originals = database.tables.get("line_source_snapshots")!;
    if (fault === "missing") originals.clear();
    if (fault === "ambiguous") originals.set("second", { ...fixture.snapshot, capture_key: "second" });
    if (fault === "scope") originals.get(fixture.snapshot.capture_key).game_id++;
    if (fault === "version") originals.get(fixture.snapshot.capture_key).metadata.interpretation.version = "other";
    if (fault === "text") originals.get(fixture.snapshot.capture_key).raw_text = "different source text";
    if (fault === "timing") originals.get(fixture.snapshot.capture_key).observed_at = "2026-10-04T16:00:00Z";
    await expect(persistTweetProjectionReports(database.db, [fixture.source])).rejects.toThrow("lineage");
    expect(database.calls).not.toContain("write:line_source_snapshots"); expect(database.children.size).toBe(0);
  });
  it.each([
    ["DFOFantasy", "present"], ["CcCMiddleton", "present"], ["DFOFantasy", "absent"], ["CcCMiddleton", "absent"],
  ] as const)("reuses the first retained Blackwood relay (%s) with the derived parent %s", async (first, state) => {
    enableLivePublishing(); vi.setSystemTime(new Date("2026-11-18T21:01:00Z"));
    const text = "Mackenzie Blackwood looks like the starter for tonight in Utah for the Avs.";
    const originalId = "2123128707800093023", originalUrl = `https://x.com/cmasisak22/status/${originalId}`;
    const publishedAt = "2026-11-18T18:58:24.420Z";
    const relay = (handle: "DFOFantasy" | "CcCMiddleton") => {
      const dfo = handle === "DFOFantasy";
      const tweetId = dfo ? "2123128977002840404" : "2123155518365831188";
      const observedAt = dfo ? "2026-11-18T19:00:04.027199+00:00" : "2026-11-18T20:46:09.312151+00:00";
      const rawText = dfo ? "🥅: Mackenzie Blackwood (COL) 🅿️ is expected to start Wednesday @ UTA." : "Avalanche Starting Goalie: Mackenzie Blackwood";
      const events = extractTweetPlayerEvents({text, players:[{playerId:8478406,fullName:"Mackenzie Blackwood",lastName:"Blackwood",position:"G",teamId:21}], publishedAt});
      const source = { ...quotedProjectionFixture().source, snapshotDate: "2026-11-18", gameId: 2026020346,
        team:{id:21,abbreviation:"COL",name:"Colorado Avalanche"}, tweetId, sourceUrl:`https://x.com/${handle}/status/${tweetId}`,
        sourceHandle:handle, observedAt, tweetPostedAt:publishedAt, rawText, enrichedText:rawText,
        quotedRawText:text, quotedEnrichedText:text, quotedTweetId:originalId, quotedTweetUrl:originalUrl, quotedAuthorHandle:"cmasisak22",
        metadata:{interpretation:{...report("fixture",1).interpretation,version:"2026-11-16.2",context:"game",units:[],events}} };
      const snapshot = {...toLinesCccRow({source}), capture_key:`${dfo?"dfofantasy:":""}2026-11-18:21:2026020346:${tweetId}:${originalId}:goalie_start:accepted`};
      return {source, snapshot};
    };
    const dfo = relay("DFOFantasy"), ccc = relay("CcCMiddleton");
    const winner = first === "DFOFantasy" ? dfo : ccc, later = winner === dfo ? ccc : dfo;
    const db = projectionDatabase([dfo]);
    db.tables.set("lines_ccc", new Map([[ccc.snapshot.capture_key,ccc.snapshot]]));
    const key = projectionReportFromSource(winner.source)!.key;
    expect(projectionReportFromSource(later.source)?.key).toBe(key);
    db.failures.parent = state === "absent";
    if (db.failures.parent) await expect(persistTweetProjectionReports(db.db,[winner.source])).rejects.toThrow("parent write failed");
    else await persistTweetProjectionReports(db.db,[winner.source]);
    db.failures.parent = false;
    await persistTweetProjectionReports(db.db,[later.source,later.source]);
    const parent = db.tables.get("line_source_snapshots")!.get(`${key}:goalie`);
    expect(parent).toMatchObject({raw_text:winner.source.rawText,enriched_text:winner.source.enrichedText,
      raw_payload:{sources:[{table:winner === dfo ? "line_source_snapshots" : "lines_ccc",snapshot:{capture_key:winner.snapshot.capture_key}}],
        reports:[{provenance:{relayTweetId:winner.source.tweetId,originalTweetId:originalId}}]}});
    expect(db.children.size).toBe(1);
    expect([...db.children.values()][0]).toMatchObject({player_id:8478406,game_id:2026020346,source_account:"cmasisak22",source_capture_key:`${key}:goalie`});
    const before = structuredClone(parent);
    const revised = {...later.source, metadata:{interpretation:{...later.source.metadata.interpretation,version:"2026-11-19.1"}}};
    const table = db.tables.get(later === dfo ? "line_source_snapshots" : "lines_ccc")!;
    table.set(later.snapshot.capture_key, {...later.snapshot,metadata:revised.metadata});
    await persistTweetProjectionReports(db.db,[revised]);
    expect(db.tables.get("line_source_snapshots")!.get(`${key}:goalie`)).toEqual(before);
    const newKey = projectionReportFromSource(revised)!.key;
    expect(newKey).not.toBe(key);
    expect(db.tables.get("line_source_snapshots")!.get(`${newKey}:goalie`).raw_payload.sources[0].snapshot.capture_key).toBe(later.snapshot.capture_key);
  });
  it("holds separate pending relays with identical words when the original is unknown", async () => {
    enableLivePublishing(); const first = quotedProjectionFixture();
    first.source.quotedTweetUrl = first.snapshot.quoted_tweet_url = null;
    first.source.quotedTweetId = first.snapshot.quoted_tweet_id = null;
    const db = projectionDatabase([first]);
    await persistTweetProjectionReports(db.db, [first.source]);
    const later = {...first.source,tweetId:"222",sourceUrl:"https://x.com/GameDayLines/status/222",rawText:"A separate relay"};
    await expect(persistTweetProjectionReports(db.db,[later])).rejects.toThrow("version conflict");
    expect(db.children.size).toBe(1);
  });
  it.each(["other starter", "ruled out", "same relay", "opposite availability"])("retains %s disagreement for public review without retrying or publishing a second claim", async (caseName) => {
    enableLivePublishing();
    const first = quotedProjectionFixture();
    const prior = {...first.source.metadata.interpretation.events[0],state:"confirmed",goalieRole:"starter"};
    if (caseName === "opposite availability") Object.assign(prior,{kind:"injury",state:"unknown",availability:"available"});
    first.source.metadata.interpretation.version = "2026-11-16.2";
    first.source.metadata.interpretation.events = [prior];
    const db = projectionDatabase([first]);
    await persistTweetProjectionReports(db.db,[first.source]);
    const publishedChildren = structuredClone([...db.children.values()]);
    const second = structuredClone(first);
    if (caseName !== "same relay") {
      second.source.tweetId = second.snapshot.tweet_id = "222";
      second.source.sourceUrl = second.snapshot.source_url = second.snapshot.tweet_url = "https://x.com/relay/status/222";
      second.snapshot.capture_key = "second-relay";
    }
    const alternative = caseName === "other starter" || caseName === "same relay" ? {playerId:44,playerName:"Other Goalie"}
      : caseName === "opposite availability" ? {availability:"out"} : {state:"ruled_out",availability:"out"};
    second.source.metadata.interpretation.events = [{...prior,...alternative}];
    second.snapshot.metadata = second.source.metadata;
    db.tables.get("line_source_snapshots")!.set(second.snapshot.capture_key,second.snapshot);
    const secondKey = projectionReportFromSource(second.source)!.key;
    expect(secondKey).not.toBe(projectionReportFromSource(first.source)!.key);
    const before = db.calls.filter(c => c.startsWith("rpc:capture")).length;
    await persistTweetProjectionReports(db.db,[second.source]);
    expect(db.calls.filter(c => c.startsWith("rpc:capture"))).toHaveLength(before);
    expect([...db.children.values()]).toEqual(publishedChildren);
    expect(db.tables.get("tweet_projection_reports")!.size).toBe(2);
    expect([...db.tables.get("tweet_player_events")?.values() ?? []].some(row => row.event_key.startsWith(secondKey))).toBe(false);
    const publicRows = await fetchTweetProjectionReports(db.db,{date:first.source.snapshotDate,gameId:first.source.gameId});
    expect(publicRows).toHaveLength(2);
    for (const row of publicRows) expect(row).toMatchObject({originalUrl:first.source.quotedTweetUrl,gameId:first.source.gameId,
      reviewReason:"conflicting_claims",interpretation:{certainty:"reported",events:[],units:[]}});
    second.source.metadata.interpretation.version = "2026-11-19.1";
    await persistTweetProjectionReports(db.db,[second.source]);
    const corrected = await fetchTweetProjectionReports(db.db,{date:first.source.snapshotDate,gameId:first.source.gameId});
    expect(corrected).toHaveLength(1);
    expect(corrected[0]!.reviewReason).toBeUndefined();
    expect(corrected[0]!.interpretation.events).toMatchObject([alternative]);
  });
  it("preserves compatible evidence spans, distinct skaters and a starter with a separately named backup", async () => {
    enableLivePublishing();
    const first = quotedProjectionFixture();
    const starter = {...first.source.metadata.interpretation.events[0],goalieRole:"starter",state:"confirmed"};
    first.source.metadata.interpretation.events = [starter];
    const db = projectionDatabase([first]);
    await persistTweetProjectionReports(db.db,[first.source]);
    const second = structuredClone(first);
    second.source.tweetId = second.snapshot.tweet_id = "222";
    second.source.sourceUrl = second.snapshot.source_url = second.snapshot.tweet_url = "https://x.com/relay/status/222";
    second.snapshot.capture_key = "second-relay";
    second.source.quotedRawText = second.snapshot.quoted_raw_text = "Tonight: Norris starts. Jones backs him up.";
    second.source.metadata.interpretation.events = [
      {...starter,evidence:{text:"Norris starts.",start:9,end:23}},
      {...starter,playerId:44,playerName:"Jones",goalieRole:"backup"},
      {...starter,kind:"injury",playerId:45,playerName:"Extra Skater",availability:"out"},
    ];
    second.snapshot.metadata = second.source.metadata;
    db.tables.get("line_source_snapshots")!.set(second.snapshot.capture_key,second.snapshot);
    await persistTweetProjectionReports(db.db,[second.source]);
    expect([...db.tables.get("line_source_snapshots")!.values()].some(row => row.capture_key === `${projectionReportFromSource(second.source)!.key}:goalie`)).toBe(true);
    const read = await fetchTweetProjectionReports(db.db,{date:first.source.snapshotDate});
    expect(read.every(row => !row.reviewReason)).toBe(true);
  });
  it.each(["payload", "hash", "scope", "interpretation"])("rejects same-key different %s and preserves parent", async (fault) => {
    enableLivePublishing(); const fixture = liveProjectionFixture("goalie"); const database = projectionDatabase([fixture]);
    await persistTweetProjectionReports(database.db, [fixture.source]);
    const parent = [...database.tables.get("line_source_snapshots")!.values()].find((row) => row.metadata.derived);
    if (fault === "payload") parent.raw_payload.reports[0].text = "different evidence";
    if (fault === "hash") parent.metadata.provenanceHash = "different hash";
    if (fault === "scope") parent.team_id = 1;
    if (fault === "interpretation") parent.metadata.interpretation.version = "other";
    const before = structuredClone(parent); const rpcCount = database.calls.filter((call) => call.startsWith("rpc:")).length;
    await expect(persistTweetProjectionReports(database.db, [fixture.source])).rejects.toThrow("version conflict");
    expect(parent).toEqual(before); expect(database.calls.filter((call) => call.startsWith("rpc:"))).toHaveLength(rpcCount);
  });
  it("replays a stored report whose goalie capture was rejected with identical capture inputs and no duplicate output", async () => {
    enableLivePublishing();
    const fixture = liveProjectionFixture("goalie");
    const database = projectionDatabase([fixture]);
    const rpc = database.db.rpc;
    const sent: any[] = [];
    let reject = true;
    database.db.rpc = async (name: string, args: any) => {
      if (name !== "capture_starter_board_goalies") return rpc(name, args);
      sent.push(structuredClone(args.p_observations));
      // The atomic RPC writes nothing when it rejects (12-20 02:40-03:00Z).
      if (reject) return { data: null, error: { code: "P0001", message: "Invalid or mixed goalie capture" } };
      return rpc(name, args);
    };
    const counts = () => Object.fromEntries(["tweet_projection_reports", "tweet_player_events", "line_source_snapshots"]
      .map((table) => [table, database.tables.get(table)?.size ?? 0]));
    await expect(persistTweetProjectionReports(database.db, [fixture.source])).rejects.toThrow(
      /^Goalie capture rejected \(unclassified\) for [0-9a-f]{64}:59:test:goalie: Invalid or mixed goalie capture$/);
    // Partial state, as observed for three of the six tweets: the report and its derivation exist, the observation does not.
    const afterFailure = counts();
    expect(afterFailure).toMatchObject({ tweet_projection_reports: 1, line_source_snapshots: 2 });
    expect(database.children.size).toBe(0);

    reject = false;
    vi.setSystemTime(new Date("2026-10-04T16:08:00Z"));
    // A replay rebuilds the source, so its own interpretedAt differs; the stored report and derivation win.
    await persistTweetProjectionReports(database.db, [structuredClone(fixture.source)]);
    await persistTweetProjectionReports(database.db, [structuredClone(fixture.source)]);
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject([{ available_at: "2026-10-04T15:05:00.000Z", observed_at: "2026-10-04T15:01:00.000Z" }]);
    expect(counts()).toEqual(afterFailure);
    expect(database.children.size).toBe(1);
  });

  // TJ #279: a warmup-only goalie reading is captured as unconfirmed at the persistence boundary; the parser is unchanged.
  function warmupFixture(text: string, number = 1) {
    const fixture = liveProjectionFixture("goalie", number);
    const events = extractTweetPlayerEvents({ text, players: [{ playerId: 2, fullName: "Josh Norris", lastName: "Norris", position: "G" }],
      publishedAt: fixture.source.tweetPostedAt });
    Object.assign(fixture.source, { rawText: text, metadata: { interpretation: { ...fixture.source.metadata.interpretation, events } } });
    Object.assign(fixture.snapshot, { raw_text: text, metadata: fixture.source.metadata });
    return { fixture, events };
  }
  function allowListDatabase(fixtures: ReturnType<typeof liveProjectionFixture>[]) {
    const database = projectionDatabase(fixtures);
    const rpc = database.db.rpc;
    const sent: any[] = [];
    const transient = { failures: 0 };
    database.db.rpc = async (name: string, args: any) => {
      if (name !== "capture_starter_board_goalies") return rpc(name, args);
      sent.push(structuredClone(args.p_observations));
      if (transient.failures > 0) { transient.failures -= 1; return { data: null, error: { code: "55P03", message: "lock timeout" } }; }
      // capture_starter_board_goalies (20260916060521:44) accepts only these statuses.
      if (args.p_observations.some((item: any) => !["confirmed", "likely", "projected", "unconfirmed", "ruled_out"].includes(item.observation_status))) {
        return { data: null, error: { code: "P0001", message: "Invalid or mixed goalie capture" } };
      }
      return rpc(name, args);
    };
    return { ...database, sent, transient };
  }

  it.each([
    ["observed", "Norris leads the team out for warmups"],
    ["unknown", "Norris leads the way out for warmups"],
  ] as const)("captures a warmup-only %s reading as unconfirmed and keeps the parser state in its evidence", async (state, text) => {
    enableLivePublishing();
    const { fixture, events } = warmupFixture(text);
    expect(events).toMatchObject([{ kind: "goalie", observation: "warmup", state }]);
    const database = allowListDatabase([fixture]);
    await persistTweetProjectionReports(database.db, [fixture.source]);
    expect(database.sent).toHaveLength(1);
    expect(database.sent[0]).toHaveLength(1);
    const [observation] = database.sent[0];
    expect(observation.observation_status).toBe("unconfirmed");
    expect(["likely", "confirmed"]).not.toContain(observation.observation_status);
    // The original parser state and provenance stay in the existing evidence record; no new field or text is added.
    expect(observation.metadata.interpretation.events).toMatchObject([{ kind: "goalie", observation: "warmup", state, playerId: 2 }]);
    expect(observation.metadata.projectionReports[0].provenance).toMatchObject({ relayTweetId: fixture.source.tweetId });
    expect(observation.raw_status).toBe(text);
    expect(database.children.size).toBe(1);
    expect([...database.children.values()][0].observation_status).toBe("unconfirmed");
  });

  it("completes a mixed batch of a warmup reading and a starter report, passing the starter's state through", async () => {
    enableLivePublishing();
    const { fixture: warmup } = warmupFixture("Norris leads the team out for warmups", 2);
    const starter = liveProjectionFixture("goalie", 1);
    const starterState = starter.source.metadata.interpretation.events[0].state;
    const database = allowListDatabase([starter, warmup]);
    await persistTweetProjectionReports(database.db, [starter.source, warmup.source]);
    expect(database.sent).toHaveLength(2);
    const byTweet = new Map(database.sent.map((batch: any[]) => [batch[0].metadata.projectionReports[0].provenance.relayTweetId, batch[0]]));
    expect(byTweet.get(warmup.source.tweetId).observation_status).toBe("unconfirmed");
    expect(byTweet.get(starter.source.tweetId).observation_status).toBe(starterState);
    expect(database.tables.get("tweet_projection_reports")!.size).toBe(2);
    expect(database.children.size).toBe(2);
  });

  it("retries and reprocesses a warmup capture with identical inputs and no duplicate output", async () => {
    enableLivePublishing();
    const { fixture } = warmupFixture("Norris leads the team out for warmups");
    const database = allowListDatabase([fixture]);
    database.transient.failures = 1;
    await expect(persistTweetProjectionReports(database.db, [fixture.source])).rejects.toThrow("lock timeout");
    const counts = () => Object.fromEntries(["tweet_projection_reports", "tweet_player_events", "line_source_snapshots"]
      .map((table) => [table, database.tables.get(table)?.size ?? 0]));
    const afterFailure = counts();
    expect(database.children.size).toBe(0);
    vi.setSystemTime(new Date("2026-10-04T16:01:00Z"));
    await persistTweetProjectionReports(database.db, [structuredClone(fixture.source)]);
    vi.setSystemTime(new Date("2026-10-04T16:09:00Z"));
    await persistTweetProjectionReports(database.db, [structuredClone(fixture.source)]);
    expect(database.sent).toHaveLength(3);
    expect(database.sent[1]).toEqual(database.sent[0]);
    expect(database.sent[2]).toEqual(database.sent[0]);
    expect(database.sent[0][0].observation_status).toBe("unconfirmed");
    expect(counts()).toEqual(afterFailure);
    expect(database.children.size).toBe(1);
  });

  it("pairs cross-reporter complementary units atomically", () => {
    const sets = selectProjectedUnitSets([report("a", 1), report("b", 2, { publishedAt: "2026-09-18T16:00:00Z" })]);
    expect(sets).toHaveLength(1);
    expect(sets[0]?.units.map((entry) => entry.number)).toEqual([1, 2]);
    expect(sets[0]?.reports).toHaveLength(2);
  });
  it.each([
    { date: "2026-09-17", publishedAt: "2026-09-17T15:00:00Z" },
    { session: "afternoon practice" },
    { publishedAt: "2026-09-18T16:31:00Z" },
    { publishedAt: null },
    { originalPublishedAt: null },
    { gameId: 10 },
  ])("does not join unrelated occasions: %j", (other) => {
    expect(selectProjectedUnitSets([report("a", 1), report("b", 2, other)])).toEqual([]);
  });
  it("requires explicit session and unit labels; keeps camp groups separate", () => {
    expect(selectProjectedUnitSets([report("a", 1, { session: null }), report("b", 2, { session: null })])).toEqual([]);
    const second = report("b", 2); second.interpretation.units[0]!.group = "b";
    expect(selectProjectedUnitSets([report("a", 1), second])).toEqual([]);
    second.interpretation.units[0]!.group = null; second.interpretation.units[0]!.explicitNumber = false;
    expect(selectProjectedUnitSets([report("a", 1), second])).toEqual([]);
  });
  it("leaves contradictory units in review instead of choosing a convenient pair", () => {
    const conflicting = report("c", 1);
    conflicting.interpretation.units[0]!.players[0]!.playerId = 500;
    expect(selectProjectedUnitSets([report("a", 1), report("b", 2), conflicting])).toEqual([]);
    const reordered = report("reordered", 1, { publishedAt: "2026-09-18T15:30:00Z" });
    reordered.interpretation.units[0]!.players.reverse();
    expect(selectProjectedUnitSets([report("a", 1), report("b", 2), reordered])).toEqual([]);
    expect(selectProjectedUnitSets([reordered, report("b", 2), report("a", 1)])).toEqual([]);
  });
  it("chooses newest complete report, not latest receipt or incomplete first report", () => {
    const older = report("old", 1); older.interpretation.units.push(unit(2));
    const newer = report("new", 1, { publishedAt: "2026-09-18T17:00:00Z" }); newer.interpretation.units.push(unit(2));
    expect(selectProjectedUnitSets([report("partial", 1), newer, older])[0]?.reports[0]?.key).toBe("new");
  });
  it("withholds contradictory complete reports tied at the same publication time", () => {
    const first = report("first", 1, { gameId: 10 }); first.interpretation.units.push(unit(2));
    const second = report("second", 1, { gameId: 10 }); second.interpretation.units.push(unit(2));
    second.interpretation.units[0]!.players[0]!.playerId = 500;
    expect(selectProjectedUnitSets([first, second])).toEqual([]);
    expect(selectProjectedUnitSets([second, first])).toEqual([]);
  });
  it("never passes relay URLs or guesses an original author from a generic URL", () => {
    expect(verifiedOriginalTweetUrl("https://x.com/GameDayLines/status/123")).toBeNull();
    expect(verifiedOriginalTweetUrl("https://twitter.com/i/web/status/123")).toBeNull();
    expect(verifiedOriginalTweetUrl("https://twitter.com/i/web/status/123", "reporter")).toBe("https://x.com/reporter/status/123");
  });
  it("adapts a complete cross-reporter pair to game forecasts and excludes camp", () => {
    const game = { gameId: 2026010001, session: null };
    const first = report("a", 1, game), second = report("b", 2, game);
    first.interpretation.context = second.interpretation.context = "game";
    const rows = projectedSetsToForecastRows(selectProjectedUnitSets([first, second]));
    expect(rows).toHaveLength(1);
    expect(assignmentsFor(rows[0]!).map((assignment) => assignment.unit_number)).toEqual([1, 1, 1, 1, 1, 2, 2, 2, 2, 2]);
    first.interpretation.context = second.interpretation.context = "camp";
    expect(projectedSetsToForecastRows(selectProjectedUnitSets([first, second]))).toEqual([]);
  });
  it("publishes both exact same-text relay reports internally without replacing their lineage", async () => {
    enableLivePublishing();
    const fixtures = [liveProjectionFixture("goalie", 1), liveProjectionFixture("goalie", 2)];
    for (const [index, fixture] of fixtures.entries()) {
      const account = index === 0 ? "GameDayGoalies" : "GameDayNewsNHL";
      const url = `https://x.com/${account}/status/${fixture.source.tweetId}`;
      fixture.source.sourceUrl = url;
      fixture.source.metadata.interpretation.rosterRevision = `retained-${account}`;
      Object.assign(fixture.snapshot, { source_url: url, tweet_url: url, source_key: account.toLowerCase() });
    }
    expect(fixtures[0]!.source.rawText).toBe(fixtures[1]!.source.rawText);
    const reports = fixtures.map(({ source }, index) => ({ ...projectionReportFromSource(source)!,
      interpretedAt: `2026-10-04T15:0${index + 6}:00Z` }));
    expect(new Set(reports.map((candidate) => candidate.key)).size).toBe(2);
    expect(reports.every((candidate) => candidate.originalUrl === null)).toBe(true);
    const database = projectionDatabase(fixtures);
    database.tables.set("tweet_projection_reports", new Map(reports.map((candidate) => [candidate.key, {
      report_key: candidate.key, report_date: candidate.date, team_id: candidate.teamId, game_id: candidate.gameId, payload: candidate,
    }])));
    for (const { source } of fixtures) await persistTweetProjectionReports(database.db, [source]);
    const internal = await fetchTweetProjectionReports(database.db, { gameId: 2026020040, date: "2026-10-04", internal: true });
    expect(internal).toEqual([reports[1], reports[0]]);
    for (const [index, candidate] of reports.entries()) {
      const parent = database.tables.get("line_source_snapshots")!.get(`${candidate.key}:goalie`);
      expect(parent.raw_payload.reports).toEqual([candidate]);
      expect(parent.raw_payload.sources[0].snapshot.tweet_id).toBe(fixtures[index]!.source.tweetId);
      expect(parent.observed_at).toBe(candidate.receivedAt);
      expect(parent.tweet_posted_at).toBe(candidate.publishedAt);
    }
    expect(database.children.size).toBe(2);
    const publicReports = await fetchTweetProjectionReports(database.db, { gameId: 2026020040, date: "2026-10-04" });
    expect(publicReports).toEqual([publicProjectionReport(reports[1]!)]);
    expect(publicReports[0]!.provenance).toBeUndefined();
  });
  it("orders exact retained keys deterministically while preserving public text and original-URL deduplication", async () => {
    enableLivePublishing();
    const shared = { originalUrl: null, text: "Same relay text", interpretedAt: "2026-10-04T15:00:00Z" };
    const reports = [report("b", 1, shared), report("a", 1, shared),
      report("c", 1, { ...shared, text: "Different text", originalUrl: "https://x.com/reporter/status/1" }),
      report("d", 1, { ...shared, text: "Updated text", originalUrl: "https://x.com/reporter/status/1" })];
    const database = projectionDatabase([]);
    for (const ordered of [reports, [...reports].reverse()]) {
      database.tables.set("tweet_projection_reports", new Map(ordered.map((candidate) => [candidate.key,
        { report_key: candidate.key, report_date: candidate.date, payload: candidate }])));
      expect((await fetchTweetProjectionReports(database.db, { date: "2026-09-18", internal: true })).map((candidate) => candidate.key)).toEqual(["a", "b", "c", "d"]);
      expect((await fetchTweetProjectionReports(database.db, { date: "2026-09-18" })).map((candidate) => candidate.key)).toEqual(["a", "c"]);
    }
  });
  it("retains internal exact keys beyond the public 1000-report read bound", async () => {
    enableLivePublishing();
    const rows = Array.from({ length: 1001 }, (_, index) => ({ payload: report(String(index).padStart(4, "0"), 1,
      { text: `Report ${index}`, originalUrl: null, interpretedAt: "2026-10-04T15:00:00Z" }) }));
    const query: any = { select: () => query, eq: () => query, order: () => query,
      range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }) };
    const database = { from: () => query };
    const internal = await fetchTweetProjectionReports(database, { date: "2026-09-18", internal: true });
    expect(internal).toHaveLength(1001);
    expect(internal.find((candidate) => candidate.key === "1000")).toEqual(rows[1000]!.payload);
    expect(await fetchTweetProjectionReports(database, { date: "2026-09-18" })).toHaveLength(1000);
  });
  it("rechecks the opponent on older expected-entry reports without altering the stored originals", async () => {
    enableLivePublishing();
    const database = projectionDatabase([]);
    const date = "2026-11-10", game = { id: 2026020290, date, homeTeamId: 19, awayTeamId: 17 };
    const rows = new Map<string, any>();
    database.tables.set("tweet_projection_reports", rows);
    for (const [opponent, post] of [["Montreal", "2120256072137261302"], ["Detroit", "2120259182544695630"]] as const) {
      const payload = report(post, 1, { date, teamId: 19, teamAbbreviation: "STL", gameId: game.id, originalUrl: null,
        text: `Jonatan Berggren: Line Change: Berggren is expected to draw back into the lineup vs. ${opponent} on Tuesday.`,
        provenance: { relayTweetId: post, originalTweetId: null, attributionStatus: "pending" } });
      payload.interpretation = { ...payload.interpretation, version: "2026-11-23.2", units: [], events: [] };
      rows.set(post, { report_key: post, team_id: 19, game_id: game.id, report_date: date, interpretation_version: payload.interpretation.version, payload });
    }
    const scheduled = { teamId: 19, date, games: [game] };
    expect((await fetchTweetProjectionReports(database.db, { ...scheduled, gameId: game.id })).map(row => row.key)).toEqual(["2120259182544695630"]);
    const dateView = await fetchTweetProjectionReports(database.db, scheduled);
    expect(dateView.find(row => row.key === "2120256072137261302")).toMatchObject({ gameId: null, interpretation: { events: [], units: [] } });
    expect((await fetchTweetProjectionReports(database.db, { teamId: 19, date, gameId: game.id, internal: true }))).toHaveLength(2);
    const carDate = "2026-11-07", key = "2119102582354591806";
    const car = report(key, 1, { date: carDate, teamId: 12, teamAbbreviation: "CAR", gameId: 2026020271, originalUrl: null,
      text: "Kevin Korchinski: Line Change: Korchinski is expected to draw back into the lineup vs. Carolina on Saturday. https://t.co/W2k7VMCCIN" });
    rows.set(key, { report_key: key, team_id: 12, game_id: car.gameId, report_date: carDate, payload: car });
    expect(await fetchTweetProjectionReports(database.db, { teamId: 12, date: carDate })).toEqual([]);
  });
  it("keeps a skater report on its original team until the cross-team correction is stored", async () => {
    enableLivePublishing();
    const database = projectionDatabase([]);
    const date = "2026-11-12", gameId = 2026020309;
    const originalUrl = "https://x.com/SeattleKraken/status/2120922005574922594";
    const archive = (key: string, teamId: number, version: string, stored: string) => {
      const payload = report(key, 1, { date, gameId, originalUrl, teamId, interpretedAt: stored });
      payload.interpretation.version = version;
      return { report_key: key, team_id: teamId, game_id: gameId, report_date: date,
        interpretation_version: version, created_at: stored, payload };
    };
    const before = archive("opponent", 12, "2026-11-06.1", "2026-11-12T16:52:21.368518Z");
    const after = archive("club", 55, "2026-11-22.14", "2026-11-27T16:00:00.000001Z");
    database.tables.set("tweet_projection_reports", new Map([[after.report_key, after], [before.report_key, before]]));
    const keys = async (teamId?: number, internal = false) =>
      (await fetchTweetProjectionReports(database.db, { date, gameId, teamId, internal })).map(row => row.key);
    vi.setSystemTime(new Date("2026-11-27T16:00:00.000Z"));
    expect(await keys(12)).toEqual(["opponent"]);
    expect(await keys(55)).toEqual([]);
    expect(await keys()).toEqual(["opponent"]);
    expect(await keys(55, true)).toEqual(["club"]);
    vi.setSystemTime(new Date("2026-11-27T16:00:00.001Z"));
    expect(await keys(12)).toEqual([]);
    expect(await keys(55)).toEqual(["club"]);
    expect(await keys()).toEqual(["club"]);
  });
  it("selects corrected source versions before team/game scope while keeping both supported sides", async () => {
    enableLivePublishing();
    const database = projectionDatabase([]);
    const originalUrl = "https://x.com/ByMHarrington/status/2119520323309617358";
    const makeReading = (key: string, teamId: number, gameId: number | null, version: string, minute: number) => {
      const value = report(key, 1, { teamId, gameId, originalUrl, interpretedAt: `2026-11-08T20:${minute}:00Z` });
      value.interpretation.version = version;
      return { report_key: key, team_id: teamId, game_id: gameId, report_date: value.date, interpretation_version: version, payload: value };
    };
    const gameId = 2026020278, date = "2026-09-18";
    const versions = [
      makeReading("stale-team", 4, gameId, "2026-11-06.1", 30),
      makeReading("stale-game", 54, gameId, "2026-11-16.2", 29),
      makeReading("unbound", 54, null, "2026-11-16.10", 20),
      makeReading("confirmed-other-side", 7, gameId, "2026-11-16.10", 21),
    ];
    database.tables.set("tweet_projection_reports", new Map(versions.map(row => [row.report_key, row])));
    const keys = async (scope: { teamId?: number; gameId?: number; internal?: boolean; snapshotTeamIds?: number[] }) =>
      (await fetchTweetProjectionReports(database.db, { date, ...scope })).map(value => value.key);
    expect(await keys({ gameId })).toEqual(["confirmed-other-side"]);
    expect(await keys({ teamId: 54 })).toEqual(["unbound"]);
    expect(await keys({ gameId, teamId: 54 })).toEqual([]);
    expect(await keys({ gameId, snapshotTeamIds: [54, 7] })).toEqual(["confirmed-other-side"]);
    expect(await keys({ gameId, snapshotTeamIds: [4] })).toEqual([]);
    expect(await keys({ teamId: 4 })).toEqual([]);
    expect(await keys({ gameId, teamId: 54, internal: true })).toEqual(["stale-game"]);
    const later = makeReading("vgk-current", 54, gameId, "2026-11-16.10", 22);
    database.tables.get("tweet_projection_reports")!.set(later.report_key, later);
    expect(await keys({ gameId })).toEqual(["confirmed-other-side"]);
    const disputed = await fetchTweetProjectionReports(database.db, { date, teamId: 54 });
    expect(disputed[0]).toMatchObject({ gameId: null, originalUrl, interpretation: { context: "unknown", units: [], events: [] } });
    const correctedSides = [makeReading("ellis", 7, gameId, "2026-11-18.1", 10), makeReading("hill", 54, gameId, "2026-11-18.1", 10)];
    for (const row of correctedSides) database.tables.get("tweet_projection_reports")!.set(row.report_key, row);
    expect(await keys({ gameId })).toEqual(["ellis", "hill"]);
    expect(await keys({ gameId, snapshotTeamIds: [54, 7] })).toEqual(["ellis", "hill"]);
  });
  it.each([[101, 0], [1, 501]])("withholds a partial snapshot read with %i team reports and %i other revisions", async (ours, others) => {
    enableLivePublishing();
    const database = projectionDatabase([]);
    const day = "2026-09-18", gameId = 2026020278;
    const rows = Array.from({ length: ours + others }, (_, i) => {
      const teamId = i < ours ? 7 : 4, key = String(i);
      return { report_key: key, team_id: teamId, report_date: day, interpretation_version: "2026-11-19.1",
        payload: report(key, 1, { teamId, gameId, originalUrl: "https://x.com/Reporter/status/2119520323309617358" }) };
    });
    database.tables.set("tweet_projection_reports", new Map(rows.map(row => [row.report_key, row])));
    await expect(fetchTweetProjectionReports(database.db, { date: day, gameId, snapshotTeamIds: [7, 54] })).rejects.toThrow("incomplete");
    expect(database.calls.filter(call => call.startsWith("read:")).length).toBe(others ? 2 : 1);
  });
  it("keeps new game bindings independently addressable and older parser keys stable", () => {
    const { source } = liveProjectionFixture("goalie");
    const key = (version: string, gameId: number | null) => projectionReportFromSource({ ...source, gameId,
      metadata: { interpretation: { ...source.metadata.interpretation, version } } })!.key;
    expect(key("2026-11-18.1", null)).not.toBe(key("2026-11-18.1", source.gameId));
    expect(key("2026-11-18.1", null)).toBe(key("2026-11-18.1", null));
    expect(key("2026-11-16.2", null)).toBe(key("2026-11-16.2", source.gameId));
  });
  it("withholds stored Ontario/COL and Hallander/PHI misbindings and follows a corrected relay without an original URL", async () => {
    enableLivePublishing();
    const database = projectionDatabase([]);
    const date = "2026-11-15";
    const hallander = report("phi", 1, { date, teamId: 4, teamAbbreviation: "PHI", gameId: null, originalUrl: null,
      text: "Filip Hallander: Line Change: Hallander will draw back into the lineup in Philadelphia on Sunday. https://t.co/u65QWG63CX",
      provenance: { relayTweetId: "2122107530822468012", originalTweetId: null, attributionStatus: "pending" } });
    hallander.interpretation = { ...hallander.interpretation, version: "2026-11-06.1", units: [] };
    const ontario = report("col", 1, { date, teamId: 21, teamAbbreviation: "COL", gameId: null,
      originalUrl: "https://x.com/ReignInsider/status/2122130720714088703",
      text: "RT @ReignInsider: Projected Lineup Game #16 vs. COL\nKirsanov-Booth\nHicketts-Brzustewicz\nPerunovich-Millar" });
    ontario.interpretation = { ...ontario.interpretation, version: "2026-11-15.1", units: [] };
    const rows = new Map<string, any>();
    database.tables.set("tweet_projection_reports", rows);
    const add = (p: ProjectionReport) => rows.set(p.key, { report_key: p.key, team_id: p.teamId, game_id: p.gameId, report_date: date, interpretation_version: p.interpretation.version, payload: p });
    add(hallander); add(ontario);
    expect(await fetchTweetProjectionReports(database.db, { date })).toEqual([]);
    const corrected = { ...hallander, key: "edm", teamAbbreviation: "EDM", teamId: 22, gameId: 2026020326,
      interpretation: { ...hallander.interpretation, version: "2026-11-18.1", context: "game" as const } };
    add(corrected);
    expect((await fetchTweetProjectionReports(database.db, { date, teamId: 22 })).map(p => p.key)).toEqual(["edm"]);
    expect(await fetchTweetProjectionReports(database.db, { date, teamId: 4 })).toEqual([]);
    expect(await fetchTweetProjectionReports(database.db, { date, internal: true })).toHaveLength(3);
  });
  it("uses the immutable carrier ID when a new interpretation corrects the original attribution", async () => {
    enableLivePublishing();
    const database = projectionDatabase([]);
    const build = (key: string, teamId: number, id: string, version: string) => {
      const value = report(key, 1, { teamId, originalUrl: `https://x.com/Reporter/status/${id}`,
        provenance: { relayTweetId: "12", originalTweetId: id, attributionStatus: "resolved" } });
      value.interpretation.version = version;
      return { report_key: key, report_date: value.date, team_id: teamId, interpretation_version: version, payload: value };
    };
    const old = build("old", 7, "80", "2026-11-16.2"), corrected = build("new", 54, "81", "2026-11-18.1");
    database.tables.set("tweet_projection_reports", new Map([[old.report_key, old], [corrected.report_key, corrected]]));
    expect(await fetchTweetProjectionReports(database.db, { teamId: 7, date: old.report_date })).toEqual([]);
    expect((await fetchTweetProjectionReports(database.db, { teamId: 54, date: old.report_date })).map(row => row.key)).toEqual(["new"]);
  });
  it("keeps a late worker's old report in the archive while withholding its superseded forecast event", async () => {
    enableLivePublishing();
    const fixture = liveProjectionFixture("goalie");
    fixture.source.metadata.interpretation.version = "2026-11-06.1";
    fixture.snapshot.metadata = fixture.source.metadata;
    const corrected = projectionReportFromSource({ ...fixture.source, gameId: null,
      metadata: { interpretation: { ...fixture.source.metadata.interpretation, version: "2026-11-18.1" } } })!;
    const database = projectionDatabase([fixture]);
    database.tables.set("tweet_projection_reports", new Map([[corrected.key, { report_key: corrected.key, report_date: corrected.date, team_id: corrected.teamId, game_id: null, payload: corrected }]]));
    await persistTweetProjectionReports(database.db, [fixture.source]);
    expect(database.tables.get("tweet_projection_reports")!.size).toBe(2);
    expect(database.children.size).toBe(0);
  });
  it("retains immutable versions, dedupes retries and withholds tentative availability under mocked storage", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const tables = new Map<string, Map<string, any>>();
    const database = { from: (table: string) => ({
      upsert: async (rows: any[], options: any) => {
        expect(options.ignoreDuplicates).toBe(true);
        const stored = tables.get(table) ?? new Map();
        for (const row of rows) if (!stored.has(row[options.onConflict])) stored.set(row[options.onConflict], structuredClone(row));
        tables.set(table, stored); return { error: null };
      },
      select: () => {
        const query: any = { eq: () => query, order: () => query, range: async () => ({ data: [...(tables.get(table)?.values() ?? [])], error: null }) };
        return query;
      },
    }) };
    const text = "Org is hopeful Norris will play this weekend.";
    const interpretation = interpretTweetUnits(text, [{ playerId: 2, fullName: "Josh Norris", lastName: "Norris" }]);
    interpretation.events = extractTweetPlayerEvents({ text, players: [{ playerId: 2, fullName: "Josh Norris", lastName: "Norris" }], publishedAt: "2020-01-01T15:00:00Z" });
    const source = { snapshotDate: "2020-01-01", tweetPostedAt: "2020-01-01T15:00:00Z", team: { id: 9, abbreviation: "OTT" },
      nhlFilterStatus: "accepted", rawText: text, sourceUrl: "https://x.com/reporter/status/123", metadata: { interpretation } } as any;
    await persistTweetProjectionReports(database, [source, source]);
    const first = structuredClone([...tables.get("tweet_projection_reports")!.values()][0]);
    await persistTweetProjectionReports(database, [{ ...source, observedAt: "2020-01-01T18:00:00Z" }]);
    expect(tables.get("tweet_projection_reports")!.size).toBe(1);
    expect(tables.get("tweet_player_events")!.size).toBe(1);
    await persistTweetProjectionReports(database, [{ ...source, metadata: { interpretation: { ...interpretation, version: "replay-version" } } }]);
    expect(tables.get("tweet_projection_reports")!.size).toBe(2);
    expect([...tables.get("tweet_projection_reports")!.values()][0]).toEqual(first);
    expect([...tables.get("tweet_player_events")!.values()].every((row) => row.availability === "uncertain")).toBe(true);
    const selected = await fetchTweetProjectionReports(database, { date: "2020-01-01", internal: true });
    expect(selected).toHaveLength(2);
    expect(await fetchTweetProjectionReports(database, { date: "2020-01-01" })).toHaveLength(1);
    expect(selectProjectedUnitSets(selected)).toEqual([]);
  });
  it("keeps the pre-bump goalie report beside the current version and publicly selects the current one", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const stored = new Map<string, any>();
    const database = { from: (table: string) => ({
      upsert: async (rows: any[], options: any) => {
        if (table === "tweet_projection_reports") for (const row of rows) if (!stored.has(row[options.onConflict])) stored.set(row[options.onConflict], structuredClone(row));
        return { error: null };
      },
      select: () => {
        const query: any = { eq: () => query, order: () => query, range: async () => ({ data: table === "tweet_projection_reports" ? [...stored.values()] : [], error: null }) };
        return query;
      },
    }) };
    const text = "It’s Colten Ellis vs Adin Hill in goal.";
    const players = [{ playerId: 1, fullName: "Colten Ellis", lastName: "Ellis", position: "G", teamId: 7 },
      { playerId: 2, fullName: "Adin Hill", lastName: "Hill", position: "G", teamId: 54 }];
    const current = interpretTweetUnits(text, players);
    current.events = extractTweetPlayerEvents({ text, players, publishedAt: "2026-11-08T19:59:58Z", gameTeamIds: [7, 54] });
    expect(current.version).not.toBe("2026-11-06.1");
    // The retained pre-bump report confirmed Hill only.
    const legacy = { ...current, version: "2026-11-06.1", events: current.events.filter((event) => event.playerId === 2) };
    const source = (interpretation: TweetInterpretation) => ({ snapshotDate: "2026-11-08", tweetPostedAt: "2026-11-08T19:59:58Z", gameId: 2026020278,
      team: { id: 54, abbreviation: "VGK" }, nhlFilterStatus: "accepted", rawText: text,
      sourceUrl: "https://x.com/ByMHarrington/status/2119520323309617358", metadata: { interpretation } }) as any;
    vi.useFakeTimers({ now: new Date("2026-11-09T12:00:00Z") });
    try {
      await persistTweetProjectionReports(database, [source(legacy)]);
      const retained = structuredClone([...stored.values()][0]);
      vi.setSystemTime(new Date("2026-11-15T21:00:00Z"));
      await persistTweetProjectionReports(database, [source(current)]);
      expect([...stored.values()].map((row) => row.interpretation_version)).toEqual(["2026-11-06.1", current.version]);
      expect(new Set(stored.keys()).size).toBe(2);
      expect([...stored.values()][0]).toEqual(retained);
      expect((await fetchTweetProjectionReports(database, { date: "2026-11-08", internal: true })).map((report) => report.interpretation.version))
        .toEqual([current.version, "2026-11-06.1"]);
      const [selected, ...rest] = await fetchTweetProjectionReports(database, { date: "2026-11-08" });
      expect(rest).toEqual([]);
      expect(selected!.interpretation.version).toBe(current.version);
    } finally { vi.useRealTimers(); }
  });
  it("abstains on tied conflicting history instead of choosing health by query order", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const queriedTables: string[] = [];
    const database = { from: (table: string) => {
      queriedTables.push(table);
      const query: any = { select: () => query, eq: () => query, lt: () => query, in: () => query, or: () => query, order: () => query,
        limit: async () => ({ data: [{ availability: "available", published_at: "2020-01-01T12:00:00Z" }, { availability: "out", published_at: "2020-01-01T12:00:00Z" }], error: null }) };
      return query;
    } };
    const interpretation = interpretTweetUnits("Norris injured", []);
    interpretation.events = extractTweetPlayerEvents({ text: "Norris injured", players: [{ playerId: 2, fullName: "Josh Norris", lastName: "Norris" }], publishedAt: "2020-01-01T15:00:00Z" });
    await enrichTweetInjuryHistory(database, [{ tweetPostedAt: "2020-01-01T15:00:00Z", nhlFilterStatus: "accepted", metadata: { interpretation } } as any]);
    expect(interpretation.events).toMatchObject([{ state: "unknown", reviewReason: "conflicting_history" }]);
    expect(queriedTables).toEqual(["tweet_player_events"]);
  });
  it.each([undefined, null, { availabilityScope: "unspecified" }])("filters game-only history before limiting and retains older ongoing history with payload %j", async (payload) => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const rows = [
      { availability: "out", published_at: "2020-01-01T14:00:00Z", payload: { availabilityScope: "game" } },
      { availability: "out", published_at: "2020-01-01T13:00:00Z", payload: { availabilityScope: "game" } },
      { availability: "out", published_at: "2020-01-01T12:00:00Z", payload },
      { availability: "available", published_at: "2020-01-01T11:00:00Z", payload: null },
    ];
    let retained = rows;
    const scopeFilter = vi.fn((filter: string) => {
      expect(filter).toBe("payload->>availabilityScope.is.null,payload->>availabilityScope.neq.game");
      retained = rows.filter((row) => row.payload?.availabilityScope !== "game");
      return query;
    });
    const query: any = { select: () => query, eq: () => query, lt: () => query, in: () => query, order: () => query, or: scopeFilter,
      limit: async (count: number) => ({ data: retained.slice(0, count), error: null }) };
    const database = { from: (table: string) => { expect(table).toBe("tweet_player_events"); return query; } };
    const text = "Norris injured";
    const interpretation = interpretTweetUnits(text, []);
    interpretation.events = extractTweetPlayerEvents({ text, players: [{ playerId: 2, fullName: "Josh Norris", lastName: "Norris" }], publishedAt: "2020-01-01T15:00:00Z" });
    await enrichTweetInjuryHistory(database, [{ tweetPostedAt: "2020-01-01T15:00:00Z", nhlFilterStatus: "accepted", metadata: { interpretation } } as any]);
    expect(scopeFilter).toHaveBeenCalledOnce();
    expect(interpretation.events).toMatchObject([{ state: "ongoing" }]);
  });
  it("marks public evidence offsets as belonging to the unsanitized source", () => {
    const source = report("a", 1);
    source.interpretation.events = extractTweetPlayerEvents({ text: "RT @reporter: Norris will play tonight.", players: [{ playerId: 2, fullName: "Josh Norris", lastName: "Norris" }], publishedAt: null });
    expect(publicProjectionReport(source).interpretation.events![0]!.evidence.offsetBasis).toBe("unsanitized_source");
  });
  it("keeps a legacy goalie warmup on its selected game without assigning a starter or rewriting the saved row", () => {
    const text = "Karel Vejmelka leads the @utahmammoth out for warmups.";
    const source = report("warmup", 1, { text, teamId: 68, gameId: 2026020323, date: "2026-11-14", session: null });
    source.interpretation = { ...source.interpretation, context: "game", units: [], events: [{
      playerId: 8478872, teamId: 68, playerName: "Karel Vejmelka", kind: "goalie", state: "projected", goalieRole: "starter",
      observation: "warmup", modality: "observation", availability: "unknown",
      evidence: { start: 0, end: text.length, text }, timeline: null, timelines: [],
    }] };
    const shown = publicProjectionReport(source);
    expect(shown).toMatchObject({ gameId: 2026020323, interpretation: { events: [{ playerId: 8478872, state: "observed", observation: "warmup" }] } });
    expect(shown.interpretation.events![0]!.goalieRole).toBeUndefined();
    expect(source.interpretation.events![0]!.goalieRole).toBe("starter");
  });
  it("does not let a warmup or hopeful return clear prior injury history", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const lessThan = vi.fn();
    const database = { from: () => { const query: any = { select: () => query, eq: () => query, lt: (...args: any[]) => { lessThan(...args); return query; },
      in: () => query, or: () => query, order: () => query, limit: async () => ({ data: [{ availability: "out" }], error: null }) }; return query; } };
    const text = "Norris remains out. Org is hopeful he will play this weekend.";
    const interpretation = interpretTweetUnits(text, []);
    interpretation.events = extractTweetPlayerEvents({ text, players: [{ playerId: 2, fullName: "Josh Norris", lastName: "Norris" }], publishedAt: "2020-01-01T15:00:00Z" });
    const source = { tweetPostedAt: "2020-01-01T15:00:00Z", nhlFilterStatus: "accepted", metadata: { interpretation } } as any;
    await enrichTweetInjuryHistory(database, [source]);
    expect(lessThan).toHaveBeenCalledWith("published_at", source.tweetPostedAt);
    expect(interpretation.events[0]!.availability).not.toBe("available");
    expect(interpretation.events[0]!.state).not.toBe("confirmed_return");
  });
  it("preserves history without performing forecast writes on historical replay", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const calls: string[] = [];
    const database = { from: (table: string) => { calls.push(table); return { upsert: async () => ({ error: null }) }; } };
    await persistTweetProjectionReports(database, [{ snapshotDate: "2020-01-01", tweetPostedAt: "2020-01-01T15:00:00Z", team: { id: 59, abbreviation: "UTA" }, gameId: 2020010001,
      nhlFilterStatus: "accepted", rawText: "PP1 report", metadata: { interpretation: report("a", 1).interpretation } } as any]);
    expect(calls).toEqual(["tweet_projection_reports"]);
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "false");
    await persistTweetProjectionReports(database, []);
    expect(calls).toHaveLength(1);
  });
  it("keeps deterministic ingestion keys and known source times separate from receipt", () => {
    const source = { snapshotDate: "2026-09-18", tweetPostedAt: "2026-09-18T15:00:00Z", team: { id: 59, abbreviation: "UTA" },
      nhlFilterStatus: "accepted", rawText: "PP1 report", sourceUrl: "https://x.com/GameDayLines/status/123", metadata: { interpretation: report("a", 1).interpretation } } as any;
    const first = projectionReportFromSource(source)!;
    const replay = projectionReportFromSource({ ...source, observedAt: "2026-09-18T20:00:00Z" })!;
    expect(first.key).toBe(replay.key);
    expect(first.originalUrl).toBeNull();
    expect(first.originalPublishedAt).toBeNull();
    expect(replay.publishedAt).toBe(first.publishedAt);
  });
  it("accepts verified retweet references only when the original text matches", () => {
    const candidate = { ...report("a", 1), text: "RT @reporter: Utah PP1 report", provenance: { relayTweetId: "123", originalTweetId: null, attributionStatus: "pending" as const } };
    const payload = { data: { id: "123", referenced_tweets: [{ id: "456", type: "retweeted" }] }, includes: { tweets: [{ id: "456", author_id: "7", text: "Utah PP1 report", created_at: "2026-09-18T14:00:00Z" }], users: [{ id: "7", username: "reporter" }] } };
    expect(verifiedRetweetFromPayload(payload, candidate)).toMatchObject({ url: "https://x.com/reporter/status/456", publishedAt: "2026-09-18T14:00:00Z" });
    payload.data.referenced_tweets[0]!.type = "quoted";
    expect(verifiedRetweetFromPayload(payload, candidate)).toBeNull();
  });
});

describe("declared formation publishing", () => {
  it("publishes a complete 11F/7D set and retains its two-player line and standalone defender", () => {
    let id = 1;
    const make = (situation: TweetUnit["situation"], number: number, count: number): TweetUnit => ({
      situation, number, explicitNumber: false, complete: true, group: null, evidence: [],
      players: Array.from({ length: count }, () => ({ playerId: id++, name: `Player ${id - 1}` })),
    });
    const units = [...[3, 3, 3, 2].map((count, index) => make("es_forward", index + 1, count)),
      ...[2, 2, 2, 1].map((count, index) => make("es_defense", index + 1, count))];
    const source = report("declared", 1, { gameId: 1 });
    source.interpretation = { ...source.interpretation, context: "game", formation: { forwards: 11, defense: 7 }, units };
    const sets = selectProjectedUnitSets([source]);
    expect(sets).toHaveLength(1);
    expect(sets[0]!.units).toEqual(units);
    expect(assignmentsFor({ team_id: source.teamId, metadata: { interpretation: source.interpretation } } as any)).toHaveLength(18);
    expect(selectProjectedUnitSets([{ ...source, interpretation: { ...source.interpretation, formation: undefined } }])).toEqual([]);
    expect(selectProjectedUnitSets([{ ...source, interpretation: { ...source.interpretation, units: units.slice(1) } }])).toEqual([]);
    const newerPowerPlay = { ...source, key: "newer-pp", publishedAt: "2026-09-18T18:00:00Z",
      interpretation: { ...source.interpretation, formation: undefined, units: [unit(1), unit(2)] } };
    const mergedRows = projectedSetsToForecastRows(selectProjectedUnitSets([source, newerPowerPlay]));
    expect(mergedRows).toHaveLength(1);
    expect((mergedRows[0]!.metadata!.interpretation as TweetInterpretation).formation).toEqual(source.interpretation.formation);
    expect(assignmentsFor(mergedRows[0]!).filter((assignment) => ["forward_line", "defense_pair"].includes(assignment.unit_type))).toHaveLength(18);
    expect(mergedRows[0]!.metadata!.projectionReports).toEqual(expect.arrayContaining([source, newerPowerPlay]));
    // An unread row in the newer power-play post is not a gap in the earlier whole lineup.
    for (const number of [2, null]) {
      const partial = { ...newerPowerPlay, interpretation: { ...newerPowerPlay.interpretation, unreadRows: [{ start: 0, end: 9, text: "A - B - C", situation: "es_forward" as const, number, group: null }] } };
      const [merged] = projectedSetsToForecastRows(selectProjectedUnitSets([source, partial]));
      expect(assignmentsFor(merged!).filter((assignment) => ["forward_line", "defense_pair"].includes(assignment.unit_type))).toHaveLength(18);
    }
    const duplicated = structuredClone(units);
    duplicated[7]!.players[0] = duplicated[0]!.players[0]!;
    expect(selectProjectedUnitSets([{ ...source, interpretation: { ...source.interpretation, units: duplicated } }])).toEqual([]);
  });
});

describe("practice depth in the original report", () => {
  // The two last names, original post and publication date are from Benton's Nov 12 morning skate.
  const url = "https://x.com/Benton_Mike/status/2120795699000365220", time = "2026-11-12T08:27:51.777Z";
  const text = "Morning skate:\nMahura-Ottavainen";
  const roster = [{ playerId: 8479372, fullName: "Josh Mahura", lastName: "Mahura", teamId: 55, position: "D" },
    { playerId: 8482866, fullName: "Ville Ottavainen", lastName: "Ottavainen", teamId: 55, position: "D" }];
  const reading = interpretTweetUnits(text, roster);
  const fourth = { ...reading.units[0]!, number: 4 };
  const original = report("practice", 1, { teamId: 55, gameId: null, originalUrl: url, originalPublishedAt: time, receivedAt: "2026-11-12T15:38:23Z", text,
    provenance: { originalTweetId: "2120795699000365220", relayTweetId: "2120800809646752225", attributionStatus: "resolved" },
    interpretation: { ...reading, units: [], excludedUnits: [fourth],
      identityContext: { basis: "publication_roster", sourcePublishedAt: time, eventRosterRevision: reading.rosterRevision! } } });
  it("exposes the verified pair only on its practice report", () => {
    const shown = publicProjectionReport(original);
    expect(shown.reportedPracticeDepth).toMatchObject([{ situation: "es_defense", number: 4, players: roster.map(p => ({ playerId: p.playerId, name: p.fullName })) }]);
    expect(shown.interpretation.units).toEqual([]);
    expect(selectProjectedUnitSets([shown])).toEqual([]);
    expect(original.interpretation.excludedUnits![0]!.evidence.length).toBe(2);
  });
  it("withholds a stale, unresolved, conflicting or differently sourced pair", () => {
    for (const changes of [{ originalPublishedAt: null }, { originalUrl: null }, { provenance: undefined }, { teamId: 3 },
      { receivedAt: "2026-11-12T06:00:00Z" }, { gameId: 2026020309 }, { reviewReason: "conflicting_claims" as const }, { text: text.replace("Morning skate", "Last evening") },
      { text: text.replace("Ottavainen", "McAvoy") }, { text: text + "/Evans" }]) {
      expect(publicProjectionReport({ ...original, ...changes }).reportedPracticeDepth).toBeUndefined();
    }
    for (const changes of [{ units: [{ ...fourth, number: 2 }] }, { excludedUnits: [{ ...fourth, complete: false }] },
      { unresolved: [{ ...fourth.evidence[0]!, situation: fourth.situation, number: 4, reason: "ambiguous" as const, candidates: [] }] },
      { rosterRevision: reading.rosterRevision + "|123:Another Mahura:Mahura:55:D" }]) {
      expect(publicProjectionReport({ ...original, interpretation: { ...original.interpretation, ...changes } }).reportedPracticeDepth).toBeUndefined();
    }
  });
});

describe("numbered power-play observations after a penalty", () => {
  const skaters = ["Carlson", "Point", "O'Reilly", "Kucherov", "Guentzel"].map((name, index) =>
    ({ playerId: index + 1, fullName: name, lastName: name, teamId: 14, position: "C" }));
  const lead = "Hyman to the box for hooking at the 7:17 mark in the first, so #GoBolts will get the first power play of the night.";
  const raw = lead + "\n\nPP1 is Carlson, Point, O'Reilly, Kucherov &amp; Guentzel";
  const url = "https://x.com/EddieInTheYard/status/2123579904235016409";
  const original = report("penalty", 1, { date:"2026-11-19", teamId:14, text: raw, originalUrl:url, publishedAt:"2026-11-20T00:51:18Z",
    session:null, gameId:2026020349, provenance:{originalTweetId:"2123579904235016409",relayTweetId:null,attributionStatus:"resolved"},
    interpretation:{...interpretTweetUnits(raw,skaters),identityContext:{basis:"publication_roster",sourcePublishedAt:"2026-11-20T00:51:18Z",eventRosterRevision:"fixture"}} });
  it("keeps five literal skater spans and requires a credited, timed report for the sidebar", () => {
    const u = original.interpretation.units[0]!;
    expect(u.evidence.map(e => raw.slice(e.start,e.end))).toEqual(skaters.map(s=>s.lastName));
    expect(original.interpretation.lineContext?.phase).toBe("in_game");
    expect(publicProjectionReport(original).reportedInGamePP).toEqual([{number:1,players:u.players}]);
    for (const changes of [{originalPublishedAt:null},{originalPublishedAt:"2026-11-20T00:51:25Z"},
      {reviewReason:"conflicting_claims" as const},{provenance:undefined},
      {interpretation:{...original.interpretation,identityContext:undefined}},
      {interpretation:{...original.interpretation,identityContext:{...original.interpretation.identityContext!,basis:"current_membership" as const}}},
      {interpretation:{...original.interpretation,identityContext:{...original.interpretation.identityContext!,sourcePublishedAt:"2026-11-21T00:51:18Z"}}},
      {interpretation:{...original.interpretation,units:[{...u,explicitNumber:false}]}},
      {interpretation:{...original.interpretation,units:[{...u,number:2}]}},
      {interpretation:{...original.interpretation,units:[{...u,evidence:[...u.evidence].reverse()}]}}]) {
      expect(publicProjectionReport({...original,...changes}).reportedInGamePP).toBeUndefined();
    }
  });
  it("keeps in-game PP out of projections and out of a pregame report's companion unit", () => {
    const companion = report("pregame",2,{date:original.date,teamId:14,session:null,gameId:original.gameId,publishedAt:original.publishedAt});
    expect(selectProjectedUnitSets([original,companion])).toEqual([]);
    const legacy = {...original,interpretation:{...original.interpretation,lineContext:undefined,units:[unit(1),unit(2)]}};
    expect(selectProjectedUnitSets([legacy,companion])).toEqual([]);
  });
  it("requires a complete distinct five for the copula and does not promote a goalie or alternative", () => {
    for (const row of ["PP1 is not Carlson, Point, O'Reilly, Kucherov, Guentzel", "PP1 is Carlson, Point, O'Reilly, Kucherov, Point",
      "PP1 is Carlson, Point, O'Reilly, Kucherov or Guentzel","PP1 is Carlson, Point, O'Reilly, Kucherov, Netminder"]) {
      const result = interpretTweetUnits(lead+"\n"+row,[...skaters,{playerId:6,fullName:"Netminder",lastName:"Netminder",position:"G"}]);
      expect(result.units.filter(u=>u.situation==="pp" && u.complete),row).toEqual([]);
    }
  });
});
