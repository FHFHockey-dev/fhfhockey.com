import { test, expect, type Locator, type Page } from "@playwright/test";
import { installDraftProAuthenticatedFixtures, installDraftProFreeFixtures } from "./draft-pro-fixtures";

const USER = "00000000-0000-4000-8000-000000000001";
const access = { eligible: true, grantingSources: ["purchase" as const], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "eligible" as const, capabilities: ["god_view" as const], providerReadiness: { stripe: false, patreon: false, yahoo: false } };

/** A 12-team league, 11 picks in, with enough skaters that every player has a value. */
async function openSignedInDraft(page: Page) {
  page.on("dialog", (dialog) => dialog.accept());
  await page.route("**/api/**", (route) => route.fulfill({ json: route.request().url().endsWith("/season") ? { seasonId: 20262027 } : [] }));
  await installDraftProAuthenticatedFixtures(page, () => ({ access }));
  await installDraftProFreeFixtures(page, { seedSnapshot: false, skaterCount: 600, skaterPositions: ["C,LW", "LW", "RW", "D", "C", "D"] });
  await page.route("**/api/v1/account/espn/**", (route) => route.fulfill({ json: { enabled: false, leagues: [], sessions: [] } }));
  await page.route("**/api/v1/account/draft-pro", (route) => route.fulfill({ json: { data: { access } } }));
  const sessionKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "http://127.0.0.1").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(({ key, user }) => {
    const session = localStorage.getItem("sb-127-auth-token");
    if (session) localStorage.setItem(key, session);
    localStorage.setItem("draft.god-view.open", "false");
    const teams = Array.from({ length: 12 }, (_, i) => `Team ${i + 1}`);
    sessionStorage.setItem(`draft.snapshot.v2:user:${user}`, JSON.stringify({
      v: 2, configured: true, currentPick: 12, isSnakeDraft: true, myTeamId: "Team 12", customTeamNames: {},
      draftedPlayers: teams.slice(0, 11).map((teamId, i) => ({ playerId: String(1001 + i), teamId, pickNumber: i + 1, round: 1, pickInRound: i + 1 })),
      draftSettings: { teamCount: 12, draftOrder: teams, draftOrderMode: "snake", rosterConfig: { C: 2, LW: 2, RW: 2, D: 4, G: 2, utility: 1, bench: 4 } },
    }));
  }, { key: sessionKey, user: USER });
  await page.goto("/draft-dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#mobile-draft-panel-players tbody tr").first()).toBeVisible({ timeout: 60_000 });
  const done = page.getByRole("button", { name: "Done", exact: true });
  if (await done.isVisible()) await done.click();
}

/** Tabs onto the control, as a person would, from the one before it or after it. */
async function focusByKeyboard(page: Page, control: Locator) {
  await control.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(control).toBeFocused();
}

test("Stats view: every heading and number reads in full on desktops, by scroll and by keyboard", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSignedInDraft(page);
  const panel = page.locator("#mobile-draft-panel-players");
  const viewport = panel.locator('[class*="tableContainer"]');
  await panel.getByRole("button", { name: "Toggle stat columns" }).click();
  for (const width of [1280, 1440, 1728, 1920, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    await viewport.evaluate((el) => { el.scrollLeft = 0; });
    const problems = await viewport.evaluate((box) => {
      // Where the letters are, not the button or cell around them.
      const letters = (el: Element) => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), at = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
        while (walk.nextNode()) {
          // The next-pick label lies over the row on purpose.
          if (!walk.currentNode.textContent?.trim() || walk.currentNode.parentElement?.closest('[class*="pickLabel"]')) continue;
          const range = document.createRange();
          range.selectNodeContents(walk.currentNode);
          for (const rect of range.getClientRects()) { at.left = Math.min(at.left, rect.left); at.right = Math.max(at.right, rect.right); at.top = Math.min(at.top, rect.top); at.bottom = Math.max(at.bottom, rect.bottom); }
        }
        return at;
      };
      const found: string[] = [];
      // Up and down: the letters must fit in every box around them that cuts, up to the table.
      for (const el of box.querySelectorAll('th button, tbody tr:nth-child(-n+3) :is([class*="fullName"], [class*="statCol"], [class*="valueNumeric"], [class*="inlineGoalieStat"])')) {
        if (el.children.length || !el.textContent?.trim() || el.closest('[class*="pickLabel"]')) continue;
        const text = letters(el), size = parseFloat(getComputedStyle(el).fontSize);
        for (let around: Element | null = el; around && around.tagName !== "TR"; around = around.parentElement) {
          const edge = around.getBoundingClientRect();
          // Digits and capitals fill about the middle 0.72 of the font size; the space above and below may be cut.
          if (getComputedStyle(around).overflowY !== "visible" && Math.min(text.bottom, edge.bottom) - Math.max(text.top, edge.top) < Math.min(text.bottom - text.top, size * 1.0) - 0.6) found.push(`${el.textContent.trim()} is cut above or below`);
        }
      }
      for (const cell of box.querySelectorAll("th, tbody td")) {
        if (cell.querySelector("input")) continue;
        const inside = letters(cell), edge = cell.getBoundingClientRect();
        if (inside.left < edge.left - 0.6 || inside.right > edge.right + 0.6) found.push(`${cell.textContent?.trim()} is cut`);
      }
      const stats = [...box.querySelectorAll('[class*="inlineGoalieStat"] > [class*="inlineGoalieStat"]')].filter((el) => !el.children.length);
      stats.forEach((el, index) => { const next = stats[index + 1]; if (next && next.closest("tr") === el.closest("tr") && letters(el).right > letters(next).left) found.push(`goalie ${el.textContent} runs into ${next.textContent}`); });
      const sizes = [...box.querySelectorAll('th button:not([class*="stacked"]), td [class*="fullName"], [class*="statCol"]')].map((el) => parseFloat(getComputedStyle(el).fontSize));
      if (Math.min(...sizes) < 11) found.push(`text as small as ${Math.min(...sizes)}px`);
      return { found, goalieStats: stats.length, page: document.documentElement.scrollWidth - innerWidth };
    });
    expect(problems, `at ${width}`).toEqual({ found: [], goalieStats: expect.any(Number), page: 0 });
    expect(problems.goalieStats, "the slate must include a goalie among skaters").toBeGreaterThan(0);
    // At either end of the scroll the player's name and the Draft button are on top and usable.
    for (const end of [0, 1e5]) {
      await viewport.evaluate((el, left) => { el.scrollLeft = left; }, end);
      expect(await panel.locator("tbody tr").nth(1).evaluate((row) => [row.querySelector('[class*="fullName"]')!, row.querySelector('[class*="draftButton"]')!].map((el) => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.left + 4, box.top + box.height / 2));
      }))).toEqual([true, true]);
    }
  }
  // Nothing shows through the two fixed columns, in the heading or in a row.
  expect(await panel.locator("thead th:is([class*=colName], [class*=colAction]), tbody td:is([class*=playerName], [class*=colAction])").evaluateAll((cells) =>
    cells.filter((cell) => { const color = getComputedStyle(cell).backgroundColor; return color === "transparent" || /rgba\(.*, 0?\.?\d*\)|\/ 0?\./.test(color); }).map((cell) => cell.textContent))).toEqual([]);

  // An opened row's details stay in the visible part of the panel, in the narrow panel too.
  await panel.locator("tbody button[aria-expanded]").first().click();
  const details = panel.locator('tr[class*="expandRow"] > td > div').first();
  await expect(details).toBeVisible();
  for (const width of [1280, 1340, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const left of [0, 150, 1e5]) {
      await viewport.evaluate((el, to) => { el.scrollLeft = to; }, left);
      expect(await details.evaluate((el) => {
        const box = el.closest('[class*="tableContainer"]')!.getBoundingClientRect(), at = el.getBoundingClientRect();
        return at.left >= box.left - 1 && at.right <= box.right + 1;
      }), `opened row at ${width}, scrolled ${left}`).toBe(true);
    }
  }
  await panel.locator('tbody button[aria-expanded="true"]').first().click();

  // A mouse click must not move the table between press and release: 4px from the Draft column, on a half-hidden heading.
  await page.setViewportSize({ width: 1280, height: 900 });
  const vorp = panel.getByRole("columnheader").filter({ has: page.getByRole("button", { name: "VORP", exact: true }) });
  const point = await vorp.evaluate((el) => {
    const box = el.closest<HTMLElement>('[class*="tableContainer"]')!, action = el.parentElement!.querySelector('[class*="colAction"]')!;
    box.scrollLeft = 0;
    box.scrollLeft = el.getBoundingClientRect().left + 22 - action.getBoundingClientRect().left;
    const at = el.getBoundingClientRect();
    return { x: action.getBoundingClientRect().left - 4, y: at.top + at.height / 2, shown: Math.round(action.getBoundingClientRect().left - at.left) };
  });
  expect(point.shown, "VORP is half hidden").toBe(22);
  const sortedBefore = await vorp.getAttribute("aria-sort");
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.up();
  await expect.poll(() => vorp.getAttribute("aria-sort")).not.toBe(sortedBefore);

  // The same for a star that is partly under the panel's left edge.
  const star = panel.getByRole("button", { name: /^Favorite / }).first();
  const starred = await star.getAttribute("aria-label");
  const edge = await star.evaluate((el) => {
    const box = el.closest<HTMLElement>('[class*="tableContainer"]')!;
    box.scrollLeft = 0;
    box.scrollLeft = el.getBoundingClientRect().left + 12 - box.getBoundingClientRect().left;
    const at = el.getBoundingClientRect();
    return { x: box.getBoundingClientRect().left + 3, y: at.top + at.height / 2 };
  });
  await page.mouse.move(edge.x, edge.y);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.up();
  await expect(panel.getByRole("button", { name: `Unfavorite ${starred!.replace(/^Favorite /, "")}`, exact: true })).toBeVisible();

  // A ticked row is one color from end to end while the pointer is on it.
  await panel.locator("tbody input[type=checkbox]:enabled").nth(1).check();
  const ticked = panel.locator('tbody tr[data-selected="true"]').first();
  await ticked.hover();
  await expect.poll(() => ticked.evaluate((row) => {
    const color = getComputedStyle(row).backgroundColor;
    return ['[class*="playerName"]', '[class*="colAction"]'].map((cell) => getComputedStyle(row.querySelector(`td${cell}`)!).backgroundColor === color);
  })).toEqual([true, true]);

  // By keyboard: each heading scrolls clear of the two fixed columns, and Enter sorts by it.
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const name of ["SOG", "VORP", "VONA", "VBD", "Value Δ", "ADP", "AVL%", "Player", "VONA", "G"]) {
    const heading = panel.getByRole("columnheader").filter({ has: page.getByRole("button", { name: name === "Value Δ" ? /^Value/ : name, exact: true }) });
    const button = heading.getByRole("button");
    await focusByKeyboard(page, button);
    await expect.poll(() => button.evaluate((el) => {
      const box = el.getBoundingClientRect(), y = box.top + box.height / 2;
      return [box.left + 2, box.right - 2].every((x) => el.contains(document.elementFromPoint(x, y)));
    }), { message: `${name} in full view` }).toBe(true);
    await page.keyboard.press("Enter");
    await expect(heading).toHaveAttribute("aria-sort", /ascending|descending/);
  }
  // The star sits left of the player's name and the comparison box right of Draft; both come into view too.
  for (const control of [panel.locator("tbody input[type=checkbox]").first(), panel.getByRole("button", { name: /^Favorite / }).first()]) {
    await focusByKeyboard(page, control);
    await expect.poll(() => control.evaluate((el) => { const box = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)); })).toBe(true);
  }
  await panel.screenshot({ path: testInfo.outputPath("stats-view.png") });
});
