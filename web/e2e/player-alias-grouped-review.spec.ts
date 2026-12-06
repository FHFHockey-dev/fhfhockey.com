import { expect, test, type Page } from "@playwright/test";
import { a4PendingOutage as fixture } from "../__tests__/fixtures/playerAliasGrouped/qualificationOracle";

const api = "/api/v1/db/player-name-aliases";
const player = { id: fixture.proposedRule.playerId, fullName: "Jordan Sample", lastName: "Sample", position: "C", team_id: 6 };
const secondPlayer = { id: player.id + 1, fullName: "Another Player", lastName: "Player", position: "C", team_id: 6 };
const previewId = "fixture-preview-1";
const decisionId = "fixture-decision-1";
const idempotencyKey = "fixture-confirmation-key";
const correctionId = "fixture-correction";
const stale = "Awaiting verification — reader stale";

const mentions = fixture.rows.map((row, index) => {
  const capture = fixture.captures[index];
  return { id: row.id, updated_at: row.revision, created_at: row.revision, raw_name: row.rawName, normalized_name: row.normalizedName,
    status: "pending", resolved_player_id: null, resolved_alias_id: null, tweet_id: capture.carrierStatusId,
    source: capture.captureKey, source_url: null, team_id: row.teamId, team_abbreviation: row.teamId ? "BOS" : null,
    context_text: capture.originalBody, metadata: null, open: true, disposition: "pending", publishedAt: capture.publishedAt,
    originalId: capture.originalStatusId, snapshotRevision: row.revision };
});
const relatedMention = { ...mentions[2], id: "00000000-0000-4000-8000-000000000390", raw_name: "J. Samle", normalized_name: "j. samle",
  context_text: "J. Samle was at practice.", source: "separate-spelling", originalId: (BigInt(mentions[2].originalId) + BigInt(1)).toString(), publishedAt: "2026-12-04T15:00:00.000000Z" };

function evidence(id: string) {
  const related = id === relatedMention.id;
  const index = related ? 2 : fixture.rows.findIndex(row => row.id === id);
  const row = fixture.rows[index];
  const capture = fixture.captures[index];
  return { classification: related ? "unavailable" : row.reportTeamId ? "eligible" : "held", reason: related ? "Separate spelling remains pending." : row.reportTeamId ? "dated team and role match" : "team evidence required",
    teamId: row.reportTeamId, role: "forward", reusable: null, guards: [], players: [player], original: related ? null : {
      family: "general", captureKey: capture.captureKey, author: capture.originalAuthor, role: capture.originalRole === "quoted" ? "quote" : "primary",
      originalId: capture.originalStatusId, carrierId: capture.carrierStatusId, publishedAt: capture.publishedAt,
      receivedAt: capture.receivedAt, revision: capture.captureRevision, body: capture.originalBody, hash: capture.originalBodySha256,
      start: row.span.start, end: row.span.end, literal: row.span.literal, units: "utf16",
    } };
}

async function offline(page: Page, signedIn: boolean) {
  const supabaseOrigin = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://alias-fixture.invalid");
  expect(supabaseOrigin.hostname.endsWith(".invalid")).toBe(true);
  const user = { id: "00000000-0000-4000-8000-00000000e2e1", aud: "authenticated", role: "authenticated",
    email: "alias-reviewer@example.invalid", app_metadata: {}, user_metadata: {} };
  const session = { user, access_token: "fictional-alias-review-session", refresh_token: "fictional-alias-review-refresh", token_type: "bearer",
    expires_at: Math.floor(Date.now() / 1000) + 86400, expires_in: 86400 };
  if (signedIn) await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [`sb-${supabaseOrigin.hostname.split(".")[0]}-auth-token`, JSON.stringify(session)]);
  await page.context().route("**/*", route => {
    const url = new URL(route.request().url());
    return url.hostname === "127.0.0.1" && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
  });
  await page.route(`${supabaseOrigin.origin}/**`, route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") return route.abort();
    const one = (row: object) => route.fulfill({ json: /vnd\.pgrst\.object/.test(route.request().headers().accept ?? "") ? row : [row] });
    if (url.pathname === "/rest/v1/users") return one({ role: "admin" });
    if (url.pathname === "/rest/v1/user_profiles") return one({ user_id: user.id, display_name: "Fixture Admin", avatar_url: null });
    if (url.pathname === "/rest/v1/user_settings") return one({ user_id: user.id });
    if (url.pathname === "/auth/v1/user") return route.fulfill({ json: user });
    return route.abort();
  });
  const state = { confirmed: false, readerRecovered: false, progressFailed: true, progressOpening: 3, previewMode: "apply", outstandingState: "awaiting",
    preparationRequests: 0, interruptPreparation: false, blockContinuation: null as Promise<void> | null, blockedContinuationReturned: false,
    writesReady: undefined as boolean | undefined, archiveReads: 0,
    requests: [] as string[], posts: [] as Array<Record<string, unknown>> };
  function readyPreview(admin: boolean, targetOffset?: number) {
    const targets = (admin ? mentions : [mentions[1]]).map(row => ({ key: row.id, queueId: row.id, ...evidence(row.id), readers: [] }));
    return {
      id: previewId, idempotencyKey, snapshot: "fixture-queue", expiresAt: "2026-12-05T17:00:00Z", scope: "pending", mode: state.previewMode,
      reusable: null, playerId: player.id, total: targets.length,
      counts: { eligible: admin ? 2 : 1, held: admin ? 1 : 0, unavailable: 0, unchanged: 0 },
      ...(targetOffset === undefined ? { targets } : { targets: targetOffset === 0 ? targets.slice(0, 1) : targets.slice(targetOffset),
        targetOffset, nextTargetOffset: targetOffset === 0 ? 1 : null }),
    };
  }
  await page.route(`**${api}*`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const view = url.searchParams.get("view");
    const rowId = url.searchParams.get("unresolvedId") ?? "";
    const answer = (json: object, status = 200) => route.fulfill({ status, json: { success: status < 400, ...json,
      ...(["groups", "mentions", "mention"].includes(view ?? "") && state.writesReady !== undefined ? { writesReady: state.writesReady } : {}) } });
    const admin = request.headers().authorization === `Bearer ${session.access_token}`;
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      state.posts.push(body);
      if (!admin && (body.reviewToken !== "fictional-row-link" || body.unresolvedId !== mentions[1].id || body.action === "preview" && body.mode !== "mention")) return answer({ message: "Scope denied" }, 403);
      if (admin && body.action === "split" && body.unresolvedId === mentions[1].id && body.expectedUpdatedAt === mentions[1].updated_at) return answer({ message: "Split is awaiting membership review." });
      if (admin && body.action === "retry" && body.targetId === "t2" && body.reason === "Refresh the stale reader") return answer({ retried: true });
      if (body.action === "preview") state.previewMode = body.mode;
      if (body.action === "preview" && admin && body.mode === "apply") {
        state.preparationRequests = 0;
        return answer({ pendingPreview: { id: previewId, total: 3, nextOffset: 1 } });
      }
      if (body.action === "continue_preview") {
        state.preparationRequests++;
        if (state.blockContinuation) {
          await state.blockContinuation;
          await answer({ preview: readyPreview(admin, 0) }).catch(() => {});
          state.blockedContinuationReturned = true;
          return;
        }
        if (state.preparationRequests === 1) return answer({ pendingPreview: { id: previewId, total: 3, nextOffset: 2 } });
        if (state.preparationRequests === 2 && state.interruptPreparation) return answer({ message: "Fixture preparation interrupted." }, 503);
      }
      if (body.action === "preview" && admin && ["save", "replace"].includes(body.mode)) return answer({ preview: {
        id: previewId, idempotencyKey, snapshot: "fixture-queue", expiresAt: "2026-12-05T17:00:00Z", scope: "pending", mode: body.mode,
        reusable: { alias: "J. Sample", playerName: "Jordan Sample", teamId: 6, positionGroup: "F", basis: "Exact spelling witnessed" },
        existingRule: { aliasId: "existing-fixture-rule", teamId: 8, positionGroup: "D", source: "grouped_review", updatedAt: "2026-12-02T17:00:00Z" },
        playerId: player.id, total: 0, counts: { eligible: 0, held: 0, unavailable: 0, unchanged: 0 }, targets: [],
      } });
      if (body.action === "continue_preview" || body.action === "preview") return answer({ preview: readyPreview(admin, body.action === "continue_preview" ? 0 : undefined) });
      if (body.action === "confirm" && body.previewId === previewId && body.idempotencyKey === idempotencyKey) { if (state.previewMode !== "replace") state.confirmed = true; return answer({ decisionId }); }
      return answer({ message: "Invalid fixture action" }, 400);
    }
    state.requests.push(view ?? "legacy");
    if (!admin && (!["mention", "evidence", "decision"].includes(view ?? "") || rowId !== mentions[1].id || url.searchParams.get("reviewToken") !== "fictional-row-link")) return answer({ message: "Scope denied" }, 403);
    const activeReason = state.outstandingState === "conflict" ? "Conflict — reader changed" : stale;
    const current = mentions.map((row, index) => {
      if (!state.confirmed || index === 2) return row;
      const awaiting = index === 1 && !state.readerRecovered;
      return { ...row, status: "resolved", open: awaiting, disposition: awaiting ? "open" : "verified",
        outstanding: awaiting ? { decisionId, state: state.outstandingState, reason: activeReason } : null };
    });
    const verified = current.filter(row => row.disposition === "verified").length;
    const name = url.searchParams.get("name");
    const open = [...current.filter(row => row.open), relatedMention].filter(row => !name || row.normalized_name === name);
    const page = <T>(items: T[], total = items.length, nextOffset: number | null = null) => answer({ items, total, nextOffset, snapshot: "fixture-queue" });
    if (view === "groups") return page([{ spelling: "j. sample", mentions: open.length - 1, posts: open.length - 1, newest: open[2]?.publishedAt },
      { spelling: "j. samle", mentions: 1, posts: 1, newest: relatedMention.publishedAt }]);
    if (view === "related" && url.searchParams.get("snapshot") === "fixture-queue") return answer({ groups: name === "j. sample" ? [{ spelling: "j. samle", mentions: 1, posts: 1, newest: relatedMention.publishedAt }] : [] });
    if (view === "mentions") {
      const original = url.searchParams.get("originalId");
      if (original) return page(open.filter(row => row.originalId === original));
      return url.searchParams.get("offset") ? page(open.slice(1), open.length) : page(open.slice(0, 1), open.length, open.length > 1 ? 1 : null);
    }
    if (view === "history") return page(current.filter(row => !row.open));
    if (!view && admin && rowId === mentions[1].id && !url.searchParams.has("reviewToken")) return answer({ unresolvedNames: [current[1]], players: [player, secondPlayer], membershipReviewEnabled: true });
    if (view === "mention" && current.some(row => row.id === rowId)) return answer({ item: current.find(row => row.id === rowId) });
    if (view === "mention" && rowId === relatedMention.id) return answer({ item: relatedMention });
    if (view === "evidence") return answer({ evidence: evidence(rowId) });
    if (view === "players") return answer({ players: [player] });
    if (view === "preview" && url.searchParams.get("previewId") === previewId && url.searchParams.get("offset") === "1"
      && url.searchParams.get("limit") === "50") return answer({ preview: readyPreview(admin, 1) });
    if (view === "progress") return state.progressFailed ? answer({ message: "Fixture progress outage" }, 503) : answer({ progress: {
      available: true, windowStart: state.progressOpening === 0 ? "2026-12-05T12:00:00Z" : "2026-12-04T12:00:00Z",
      windowEnd: state.progressOpening === 0 ? "2026-12-06T12:00:00Z" : "2026-12-05T12:00:00Z",
      asOf: state.progressOpening === 0 ? "2026-12-05T12:05:00Z" : "2026-12-04T18:00:00Z",
      opening: state.progressOpening, closed: state.progressOpening === 0 ? 0 : verified, cleared: state.progressOpening === 0 ? 0 : verified,
      ignored: 0, liveMentions: open.length, liveGroups: new Set(open.map(row => row.normalized_name)).size,
      arrivals: state.progressOpening === 0 ? open.length : 0, reopens: 0,
      decisions: state.progressOpening > 0 && verified ? 1 : 0, mentions: state.progressOpening === 0 ? 0 : verified,
    } });
    if (view === "discovery") {
      state.archiveReads++;
      return answer({ message: "Archive discovery and corrections are unavailable in this pending-queue release." }, 409);
    }
    if (view === "decision" && state.previewMode === "replace") return answer({ decision: { id: decisionId, mode: "replace", created_at: "2026-12-04T18:00:00Z" }, targets: [], events: [{ kind: "rule_replaced", at: "2026-12-04T18:00:00Z" }] });
    if (view === "decision") return answer({ decision: { id: decisionId, mode: "apply", created_at: "2026-12-04T18:00:00Z" },
      targets: [...(admin ? [{ id: "t1", queue_id: mentions[0].id, state: "verified", reason: "Verified clear" }] : []), { id: "t2", queue_id: mentions[1].id,
        state: state.readerRecovered ? "verified" : state.outstandingState, reason: state.readerRecovered ? "Verified clear" : activeReason, correction_id: correctionId }],
      events: [{ kind: "original_reprocessed", at: "2026-12-04T18:00:01Z" }, { kind: "awaiting", target_id: "t2", at: "2026-12-04T18:00:02Z",
        data: { readers: [{ surface: "news", state: "stale", revision: "old-reader-edition", reason: "The News reader has no lineage to this correction.", correctionId, changes: 0 }] } },
        ...(state.readerRecovered ? [{ kind: "verified", target_id: "t2", at: "2026-12-04T18:00:03Z", data: {
          readers: [{ surface: "news", state: "verified", revision: correctionId, reason: "The News reader serves the corrected edition.", correctionId, changes: 1 }],
        } }] : [])] });
    return answer({ message: "Unknown fixture request" }, 404);
  });
  return state;
}

test("admin reviews both views, continues a bounded preview and reloads partial evidence during outages", async ({ page }, testInfo) => {
  const state = await offline(page, true);
  state.interruptPreparation = true;
  await page.goto("/db/player-aliases");
  await expect(page.getByRole("button", { name: "By name" })).toHaveAttribute("aria-pressed", "true");
  const progress = page.getByRole("region", { name: "Review progress" });
  const tally = progress.locator("p").filter({ hasText: "Your verified work" });
  const meter = progress.getByRole("progressbar", { name: "Opening mentions closed" });
  await expect(progress.getByText("Progress unavailable")).toBeVisible();
  await expect(tally).toHaveCount(0);
  await page.getByRole("button", { name: "Load more mentions" }).click();
  await page.getByRole("button", { name: /pending-older/ }).click();
  const evidencePanel = page.getByRole("article", { name: "Selected mention evidence" });
  await expect(evidencePanel.getByLabel("Selected unresolved occurrence")).toHaveText("J. Sample");
  await expect(evidencePanel.getByRole("link", { name: "Carrier post" })).toBeVisible();
  await page.getByRole("button", { name: "Split or verify membership" }).click();
  const advanced = page.getByRole("region", { name: "Advanced review for this mention" });
  await expect(advanced.getByRole("button", { name: "Look up NHL ID" })).toBeVisible();
  await expect(advanced.getByRole("button", { name: "Save alias", exact: true })).toHaveCount(0);
  await advanced.getByRole("button", { name: "Assign two players" }).click();
  await advanced.getByLabel("Printed name 1").fill("Sample");
  await advanced.getByLabel("Printed name 2").fill("Player");
  await advanced.getByLabel("Player 1").selectOption(String(player.id));
  await advanced.getByLabel("Player 2").selectOption(String(secondPlayer.id));
  await advanced.getByRole("button", { name: "Record two split mentions" }).click();
  await expect(page.getByText("Split is awaiting membership review.")).toBeVisible();
  expect(state.posts[0]).toMatchObject({ action: "split", unresolvedId: mentions[1].id, expectedUpdatedAt: mentions[1].updated_at });
  await page.getByLabel("Match player").selectOption(String(player.id));
  await expect(page.getByText("Older archive posts have not been checked in this pending-queue release.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Find older corrections" })).toHaveCount(0);
  expect(state.archiveReads).toBe(0);
  await page.getByRole("button", { name: "Apply to eligible pending mentions", exact: true }).click();
  await expect(page.getByText("Fixture preparation interrupted.")).toBeVisible();
  await expect(page.getByText(/Preview paused · 2 of 3 mentions checked/)).toBeVisible();
  expect(state.preparationRequests).toBe(2);
  await page.getByRole("button", { name: "Continue preparing preview" }).click();
  const preview = page.getByRole("region", { name: "Frozen decision preview" });
  const confirm = preview.getByRole("button", { name: "Apply to 2 eligible pending mentions" });
  const loadMore = preview.getByRole("button", { name: "Load more preview mentions" });
  await expect(preview.getByText("1 of 3 mentions shown")).toBeVisible();
  expect(state.preparationRequests).toBe(3);
  await expect(preview.getByText(/3 mentions evaluated · 2 eligible · 1 held/)).toBeVisible();
  await expect(preview.getByText(mentions[0].originalId, { exact: true })).toBeVisible();
  await expect(preview.getByText(mentions[1].originalId, { exact: true })).toHaveCount(0);
  await expect(confirm).toBeEnabled();
  await loadMore.click();
  await expect(preview.getByText("3 of 3 mentions shown")).toBeVisible();
  for (const row of mentions) await expect(preview.getByText(row.originalId, { exact: true })).toHaveCount(1);
  await expect(loadMore).toHaveCount(0);
  await expect(preview.getByText(/3 mentions evaluated · 2 eligible · 1 held/)).toBeVisible();
  await confirm.click();
  const decision = page.getByRole("region", { name: "Decision readback" });
  const queue = page.getByRole("complementary", { name: "Open queue" });
  const outstanding = queue.getByRole("button", { name: new RegExp(mentions[1].id) });
  await expect(decision.getByText(stale)).toBeVisible();
  await expect(decision.getByText("Partially verified · 1 of 2")).toBeVisible();
  await expect(outstanding).toContainText(stale);
  expect(state.posts.at(-1)).toMatchObject({ action: "confirm", previewId, idempotencyKey });
  await expect(page).toHaveURL(new RegExp(`decisionId=${decisionId}`));
  await page.reload();
  await expect(page.getByRole("button", { name: "By name" })).toHaveAttribute("aria-pressed", "true");
  await expect(outstanding).toContainText(stale);
  await page.getByRole("button", { name: "By tweet" }).click();
  await expect(page.getByRole("heading", { name: "Posts" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "By tweet" })).toHaveAttribute("aria-pressed", "true");
  await expect(outstanding).toContainText(stale);
  await expect(evidencePanel.getByText(stale)).toBeVisible();
  const correction = decision.getByText(`Correction ${correctionId}`, { exact: true });
  await expect(correction).toBeVisible();
  await expect(decision.getByText("Observed edition old-reader-edition")).toBeVisible();
  await expect(decision.getByText(/News · Stale · 0 reader changes/)).toBeVisible();
  await expect(page.getByRole("button", { name: "This mention only" })).toHaveCount(0);
  state.progressFailed = false;
  await progress.getByRole("button", { name: "Retry progress" }).click();
  await expect(tally).toContainText("1 decision · 1 mention");
  await expect(meter).toHaveAttribute("value", "1");
  await page.getByLabel(/Reason for ignore, leave open, retry/).fill("Refresh the stale reader");
  await page.getByRole("button", { name: "Retry reader verification" }).click();
  await expect(page.getByText("Verification queued for the existing target.")).toBeVisible();
  expect(state.posts.at(-1)).toMatchObject({ action: "retry", targetId: "t2" });
  await expect(correction).toBeVisible();
  await expect(decision.getByText(/News · Stale · 0 reader changes/)).toBeVisible();
  await expect(tally).toContainText("1 decision · 1 mention");
  await expect(meter).toHaveAttribute("value", "1");
  const screenshot = testInfo.outputPath("partial-decision.png");
  await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach("partial-decision", { path: screenshot, contentType: "image/png" });

  const refreshDecision = decision.getByRole("button", { name: "Refresh decision and queue" });
  state.progressFailed = true;
  await refreshDecision.click();
  await expect(progress.getByText("Progress unavailable")).toBeVisible();
  await expect(progress.getByText(/Previous values as of/).locator("time")).toHaveAttribute("datetime", "2026-12-04T18:00:00Z");
  await expect(outstanding).toContainText(stale);

  state.progressFailed = false;
  state.readerRecovered = true;
  await refreshDecision.click();
  await expect(decision.getByText(/News · Verified · 1 reader change/)).toBeVisible();
  await expect(correction).toBeVisible();
  await expect(decision.getByText(`Observed edition ${correctionId}`)).toBeVisible();
  await expect(outstanding).toHaveCount(0);
  await expect(tally).toContainText("1 decision · 2 mentions");
  await expect(meter).toHaveAttribute("value", "2");
  await expect(decision.getByRole("button", { name: "Retry reader verification" })).toHaveCount(0);
  await refreshDecision.click();
  await expect(tally).toContainText("1 decision · 2 mentions");
  expect(state.posts.filter(post => post.action === "confirm")).toHaveLength(1);
  expect(state.posts.filter(post => post.action === "retry")).toHaveLength(1);

  state.progressOpening = 0;
  await page.getByRole("button", { name: "Refresh queue", exact: true }).click();
  await expect(progress.getByText(/No mentions open at 7/)).toBeVisible();
  await expect(tally).toContainText("0 decisions · 0 mentions");
  await expect(progress.getByText(/Window opened/).locator("time")).toHaveAttribute("datetime", "2026-12-05T12:00:00Z");
  await expect(meter).toHaveCount(0);
  await expect(queue.getByText("2 open mentions", { exact: true })).toBeVisible();

  state.writesReady = false;
  await page.getByRole("button", { name: "Refresh queue", exact: true }).click();
  await expect(page.getByText("Review is read-only while the replay worker is paused.")).toBeVisible();
  await expect(tally).toContainText("0 decisions · 0 mentions");
  await expect(correction).toBeVisible();
  await expect(decision.getByRole("button", { name: "Preview undo" })).toBeDisabled();
  await queue.getByRole("button", { name: new RegExp(mentions[2].id) }).click();
  await page.getByLabel("Match player").selectOption(String(player.id));
  await expect(page.getByRole("button", { name: "Apply to eligible pending mentions", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Split or verify membership" })).toBeDisabled();
});

test("groups similar wording without merging originals and opens a separate spelling without an identity", async ({ page }) => {
  const state = await offline(page, true);
  await page.goto("/db/player-aliases");
  await page.getByRole("button", { name: "Load more mentions" }).click();
  const group = page.getByText("Similar wording · 2 posts · 2 receipts", { exact: true });
  await expect(group).toBeVisible();
  await group.click();
  await expect(page.getByRole("button", { name: /pending-older/ })).toBeHidden();
  await expect(page.getByRole("button", { name: /pending-held/ })).toBeVisible();
  await page.getByRole("button", { name: "Expand all receipts" }).click();
  await expect(page.getByRole("button", { name: /pending-current/ })).toContainText(mentions[0].originalId);
  await expect(page.getByRole("button", { name: /pending-older/ })).toContainText(mentions[1].originalId);
  await page.getByRole("button", { name: /pending-older/ }).click();
  await expect(page.getByRole("article", { name: "Selected mention evidence" }).getByText(mentions[1].id)).toBeVisible();
  await page.getByLabel("Match player").selectOption(String(player.id));
  await page.getByText("Related spellings", { exact: true }).click();
  const suggestion = page.getByRole("link", { name: "j. samle" });
  await expect(suggestion).toHaveAttribute("href", "?reviewView=name&name=j.+samle");
  let releaseContinuation = () => {};
  state.blockContinuation = new Promise<void>(resolve => { releaseContinuation = () => resolve(); });
  await page.getByRole("button", { name: "Apply to eligible pending mentions", exact: true }).click();
  await expect.poll(() => state.preparationRequests).toBe(1);
  await suggestion.click();
  await expect(page.getByRole("article", { name: "Selected mention evidence" }).getByText(relatedMention.id)).toBeVisible();
  await expect(page.getByLabel("Match player")).toHaveValue("");
  releaseContinuation();
  await expect.poll(() => state.blockedContinuationReturned).toBe(true);
  await expect(page.getByRole("region", { name: "Frozen decision preview" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue preparing preview" })).toHaveCount(0);
  expect(state.posts.map(post => post.action)).toEqual(["preview", "continue_preview"]);
});

test("requires separate future-scope approval and a reason to preview a conflicting mention again", async ({ page }) => {
  const state = await offline(page, true);
  await page.goto("/db/player-aliases");
  await page.getByLabel("Match player").selectOption(String(player.id));
  await page.getByRole("button", { name: "Save for future posts only" }).click();
  const preview = page.getByRole("region", { name: "Frozen decision preview" });
  await expect(preview.getByText(/Existing scope NHL team 8 · D/)).toBeVisible();
  await expect(preview.getByText(/NHL team 6 · F/)).toBeVisible();
  await expect(preview.getByRole("button", { name: "Save for future posts only" })).toBeDisabled();
  await preview.getByRole("button", { name: "Preview replacement for future posts" }).click();
  await expect(page.getByText("Enter a reason before previewing the scope replacement.")).toBeVisible();
  await page.getByLabel(/Reason for ignore, leave open, retry/).fill("Dated club and role changed");
  await preview.getByRole("button", { name: "Preview replacement for future posts" }).click();
  await expect.poll(() => state.posts.at(-1)).toMatchObject({ action: "preview", mode: "replace", playerId: player.id, queueId: mentions[0].id, reason: "Dated club and role changed" });
  state.writesReady = false;
  await page.getByRole("button", { name: "Refresh queue", exact: true }).click();
  await expect(page.getByText("Review is read-only while the replay worker is paused.")).toBeVisible();
  await expect(preview.getByRole("button", { name: "Replace alias for future posts" })).toBeDisabled();
  await expect(preview.getByRole("button", { name: "Close preview" })).toBeEnabled();
  state.writesReady = true;
  await page.getByRole("button", { name: "Refresh queue", exact: true }).click();
  await preview.getByRole("button", { name: "Replace alias for future posts" }).click();
  await expect(page.getByRole("region", { name: "Decision readback" })).toBeVisible();
  expect(state.confirmed).toBe(false);

  state.previewMode = "apply";
  state.confirmed = true;
  state.outstandingState = "conflict";
  await page.goto(`/db/player-aliases?unresolvedId=${mentions[1].id}`);
  await expect(page.getByRole("article", { name: "Selected mention evidence" }).getByText("Conflict — reader changed")).toBeVisible();
  await page.getByLabel("Match player").selectOption(String(player.id));
  const newReview = page.getByRole("button", { name: "This mention only" });
  await expect(newReview).toBeDisabled();
  await page.getByLabel(/Reason for ignore, leave open, retry/).fill("Reviewed changed reader evidence");
  await newReview.click();
  await expect.poll(() => state.posts.at(-1)).toMatchObject({ action: "preview", mode: "mention", queueId: mentions[1].id, reason: "Reviewed changed reader evidence" });
});

test("old bound link selects an exact receipt on mobile and exposes only single-row actions", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await offline(page, false);
  await page.goto(`/db/player-aliases?unresolvedId=${mentions[1].id}&reviewToken=fictional-row-link`);
  const evidencePanel = page.getByRole("article", { name: "Selected mention evidence" });
  const actions = page.getByRole("region", { name: "Review actions" });
  await expect(evidencePanel.getByLabel("Selected unresolved occurrence")).toHaveText("J. Sample");
  await expect(evidencePanel.getByText(mentions[1].id)).toBeVisible();
  await expect(page.getByRole("button", { name: "By name" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Split or verify membership" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Review progress" })).toHaveCount(0);
  const evidenceBounds = await evidencePanel.boundingBox();
  const actionBounds = await actions.boundingBox();
  expect(evidenceBounds && actionBounds && evidenceBounds.y < actionBounds.y).toBe(true);
  await actions.getByLabel("Match player").selectOption(String(player.id));
  await actions.getByRole("button", { name: "This mention only" }).click();
  await actions.getByRole("region", { name: "Frozen decision preview" }).getByRole("button", { name: "This mention only" }).click();
  await expect(evidencePanel.getByText(stale)).toBeVisible();
  await expect(actions.getByRole("region", { name: "Decision readback" }).getByText(stale)).toBeVisible();
  await expect(actions.getByRole("button", { name: "Retry reader verification" })).toHaveCount(0);
  expect(new Set(state.requests)).toEqual(new Set(["mention", "evidence", "decision"]));
  expect(state.posts).toHaveLength(2);
  expect(state.posts[0]).toMatchObject({ action: "preview", mode: "mention", unresolvedId: mentions[1].id });
  const screenshot = testInfo.outputPath("scoped-mobile.png");
  await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach("scoped-mobile", { path: screenshot, contentType: "image/png" });
  await page.goto("/db/player-aliases?reviewToken=fictional-old-broad-link");
  await expect(page.getByRole("button", { name: "Sign in to continue" })).toBeVisible();
  expect(new Set(state.requests)).toEqual(new Set(["mention", "evidence", "decision"]));
});
