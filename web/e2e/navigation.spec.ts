import { expect, test, type Page } from "@playwright/test";

import { items } from "./fixtures/home-news/data";
import { serveSiteFonts, siteFontsReady } from "./fixtures/site-fonts";

/**
 * Opens the homepage with made-up server data. The page's data comes from getServerSideProps, so this arrives from
 * another page and answers the request Next makes for those props. Nothing outside the test server is read.
 */
async function openHomepageWithMadeUpNews(page: Page) {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  const news = items.map((item) => ({ ...item, source_posted_at: item.published_at }));
  const injury = { ...news.at(-1)!, id: "injury", category: "INJURY", headline: "Fixture Skater is day-to-day",
    players: [{ player_id: 8478402, player_name: "Fixture Skater", player_role: null }] };
  const pageProps = {
    initialGames: [], initialInjuries: [], initialStandings: [], nextGameDate: "2026-10-20", isOffseason: false,
    playoffsActive: false, playoffBracket: null, playoffSeasonYear: null, playoffWeekGames: [],
    homepageSnapshotGeneratedAt: "2026-10-20T12:00:00.000Z", standingsLoadError: null, injuriesLoadError: null,
    latestNews: news, recentTransactions: [], recentInjuryNews: [injury], homepagePlayerCount: 0,
    homepagePulsePoints: [], homepageAccuracyPoints: [], openingNightDate: null, openingNightStartTime: null,
    draftRankerHomepageEnabled: false,
  };
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (/^\/_next\/data\/[^/]+\/index\.json$/.test(url.pathname)) return route.fulfill({ json: { pageProps, __N_SSP: true } });
    return url.pathname.startsWith("/api/") ? route.fulfill({ json: [] }) : route.continue();
  });
  await page.goto("/404");
  // A development server reloads the page when it first compiles the homepage, which drops the navigation: try again.
  await expect(async () => {
    await page.waitForFunction(() => (window as any).next?.router?.isReady);
    await page.evaluate(() => { void (window as any).next.router.push("/"); });
    await expect(page).toHaveURL(`${origin}/`, { timeout: 5_000 });
  }).toPass({ timeout: 40_000 });
}

test("homepage update provenance remains reachable with keyboard across viewport sizes", async ({ page }) => {
  test.setTimeout(120_000);
  for (const [width, height] of [[1180, 757], [1024, 768], [768, 1024], [390, 844], [320, 844]]) {
    await page.setViewportSize({ width, height });
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await openHomepageWithMadeUpNews(page);
    const news = page.locator('section[aria-label="League news and trends"] article').first();
    // The times are shown in two places. Each is checked in its own place, so neither can stand in for the other.
    await expect(news.getByText(/Published .+ · Observed \S/)).toBeVisible();
    await expect(news.locator("time", { hasText: /^Observed \S/ })).toBeVisible();
    if (width <= 768) {
      const disclosure = news.getByRole("button", { name: /^Expand .* news:/ });
      const control = news.locator(`button[aria-controls="${await disclosure.getAttribute("aria-controls")}"]`);
      await control.focus();
      await page.keyboard.press("Enter");
      await expect(control).toHaveAttribute("aria-expanded", "true");
      await expect(control).toHaveAccessibleName(/^Collapse .* news:/);
      await expect(news).toContainText("Published");
      await expect(news).toContainText("Observed");
      const source = news.getByRole("link", { name: /^View original post for/ });
      await expect(source).toBeVisible();
      await expect(source).toHaveAttribute("href", /^https:\/\//);
      await source.focus();
      await expect(source).toBeFocused();
      await expect(source).toHaveCSS("outline-style", "solid");
      await expect(source).toHaveCSS("outline-width", "2px");
      await control.focus();
      await page.keyboard.press("Space");
      await expect(control).toHaveAttribute("aria-expanded", "false");
      await expect(control).toHaveAccessibleName(/^Expand .* news:/);
    }
    const update = page.getByRole("button", { name: /^Expand update for/ }).first();
    if (await update.isVisible()) {
      const control = page.locator(`button[aria-controls="${await update.getAttribute("aria-controls")}"]`);
      await control.focus();
      await page.keyboard.press("Enter");
      await expect(control).toHaveAttribute("aria-expanded", "true");
      const opened = page.locator(`[id="${await control.getAttribute("aria-controls")}"]`);
      await expect(opened.getByText(/Published .+ · Observed \S/)).toBeVisible();
      await page.keyboard.press("Space");
      await expect(control).toHaveAttribute("aria-expanded", "false");
    } else {
      expect(width).toBeGreaterThan(768);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  }
});

// Exercise the shared shell without page-specific hockey data dependencies.
test.beforeEach(async ({ page }) => {
  await serveSiteFonts(page);
  await page.goto("/404");
});

test("desktop standalone links, dropdowns and keyboard dismissal", async ({
  page,
}) => {
  await siteFontsReady(page);
  for (const width of [1440, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    const nav = page.getByRole("navigation", {
      name: "Primary navigation",
      exact: true,
    });
    for (const name of ["Game Grid", "Blog", "Underlying Stats"]) {
      const link = nav.getByRole("link", { name: new RegExp(`^${name}$`, "i") });
      await expect(link).toBeVisible();
      const box = await link.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    const community = nav.getByRole("button", { name: /^community$/i });
    await expect(community).toHaveCSS("text-transform", "uppercase");
    await community.hover();
    const panel = page.locator(`[id="${await community.getAttribute("aria-controls")}"]`);
    await expect(panel).toBeVisible();
    const triggerBox = (await community.boundingBox())!;
    const panelBox = (await panel.boundingBox())!;
    expect(Math.abs(panelBox.x - triggerBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(panelBox.y - triggerBox.y - triggerBox.height)).toBeLessThanOrEqual(1);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(width);
    await panel.getByRole("link", { name: /podcast/i }).hover();
    await expect(panel).toBeVisible();
    await community.focus();
    await page.keyboard.press("Escape");
    await expect(panel).not.toBeVisible();
    const coffee = page.getByRole("link", { name: "Buy me a coffee", exact: true });
    await expect(coffee).toBeVisible();
    await expect(coffee).toHaveAttribute("href", "https://www.buymeacoffee.com/tjsusername");
    await expect(page.locator("header").first()).toHaveCSS("border-bottom-style", "double");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const nav = page.getByRole("navigation", {
    name: "Primary navigation",
    exact: true,
  });
  const tools = nav.getByRole("button", { name: /^tools$/i });
  await tools.click();
  await expect(tools).toHaveAttribute("aria-expanded", "true");
  await nav.getByRole("link", { name: /start chart/i }).focus();
  await page.keyboard.press("Escape");
  await expect(tools).toHaveAttribute("aria-expanded", "false");
  await expect(tools).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(tools).toHaveAttribute("aria-expanded", "true");
  await page.locator("footer").click({ position: { x: 5, y: 5 } });
  await expect(tools).toHaveAttribute("aria-expanded", "false");
  await page
    .getByRole("button", { name: "Search players", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Player search" }),
  ).toBeVisible();
  await expect(
    page.getByRole("searchbox", { name: "Search players" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Search players", exact: true }),
  ).toBeFocused();
});

test("mobile modal has one scroll area, all destinations and focus restoration", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole("button", { name: "Open menu", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Site menu" });
  await expect(
    dialog.getByRole("button", { name: "Close menu" }),
  ).toBeFocused();
  await expect(page.locator("body")).toHaveCSS("overflow", "hidden");
  for (const group of ["Analytics", "Tools", "Community"]) {
    const button = dialog.getByRole("button", {
      name: new RegExp(`^${group}`),
    });
    if ((await button.getAttribute("aria-expanded")) !== "true")
      await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
  }
  await expect(
    dialog.getByRole("link", { name: "Blog", exact: true }),
  ).toBeVisible();
  // Fantasy Front Office is listed only in development; production hides it.
  expect(
    await dialog
      .locator('nav[aria-label="All destinations"] a[href^="/"]:not([href="/roster-autopsy"])')
      .count(),
  ).toBe(19);
  expect(
    await dialog.evaluate(
      (element) =>
        Array.from(element.querySelectorAll("*")).filter((node) =>
          ["auto", "scroll"].includes(getComputedStyle(node).overflowY),
        ).length,
    ),
  ).toBe(1);
  await dialog.getByRole("link", { name: "Support FHFH" }).focus();
  await page.keyboard.press("Tab");
  expect(
    await dialog.evaluate((element) =>
      element.contains(document.activeElement),
    ),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
  await page
    .getByRole("navigation", { name: "Primary mobile navigation" })
    .getByRole("button", { name: "Tools" })
    .click();
  await expect(
    dialog.getByRole("button", { name: /^Tools/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    dialog.getByRole("link", { name: "Draft Dashboard", exact: true }),
  ).toBeVisible();
});

test("Skater Form opens from the Analytics menu on a computer and on a phone", async ({ page }) => {
  // A development server reloads the 404 page when it first compiles another page, which drops the click. Ask once before.
  await page.request.get("/skater-form");
  await page.goto("/404");
  await page.setViewportSize({ width: 1440, height: 900 });
  const nav = page.getByRole("navigation", { name: "Primary navigation", exact: true });
  await nav.getByRole("button", { name: /^analytics$/i }).click();
  await nav.getByRole("link", { name: /^Skater Form/ }).click();
  await expect(page).toHaveURL(/\/skater-form$/);
  await expect(page.getByRole("heading", { level: 1, name: "Skater Form" })).toBeVisible();
  // As wide before a search as after it, so the title stays in its place.
  expect((await page.getByRole("main").boundingBox())!.width).toBeCloseTo(0.9 * 1440, 0);

  await page.goto("/404");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open menu", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Site menu" });
  await dialog.getByRole("link", { name: "Skater Form", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page).toHaveURL(/\/skater-form$/);
  await expect(page.getByRole("heading", { level: 1, name: "Skater Form" })).toBeVisible();
});

test("sign-in dialog keeps the keyboard inside, shows where it is and gives it back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const opener = page.getByRole("button", { name: "Sign In / Sign Up" });
  const dialog = page.getByRole("dialog", { name: "Authentication" });
  const close = dialog.getByRole("button", { name: "Close authentication modal" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(close).toBeFocused();

  // An email and a password switch the submit button on, so every control takes part in the round.
  await dialog.getByLabel("Email").fill("fixture@example.com");
  await dialog.getByLabel("Password").fill("made-up");
  await expect(dialog.getByRole("button", { name: "Sign In", exact: true })).toBeEnabled();
  await close.focus();
  const controls = await dialog.locator("a[href], button:enabled, input:enabled").count();
  for (let step = 0; step < controls; step += 1) {
    const focused = dialog.locator(":focus");
    await expect(focused).toHaveCount(1);
    await expect(focused, `control ${step + 1}`).toHaveCSS("outline", "rgb(20, 162, 210) solid 2px");
    await page.keyboard.press("Tab");
  }
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused();

  // A wrong password: the fields are switched off during the request and lose the focus. The keyboard goes on from the password field.
  await page.route("**/auth/v1/**", (route) =>
    route.fulfill({
      status: route.request().url().includes("/token") ? 400 : 204,
      headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
      ...(route.request().url().includes("/token")
        ? { json: { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" } }
        : {}),
    }),
  );
  for (const [key, next] of [
    ["Tab", dialog.getByRole("button", { name: "Sign In", exact: true })],
    ["Shift+Tab", dialog.getByLabel("Email")],
  ] as const) {
    await dialog.getByLabel("Password").focus();
    const answer = page.waitForResponse((response) => response.url().includes("/token"));
    await page.keyboard.press("Enter");
    await answer;
    await expect(dialog.getByRole("button", { name: "Working..." })).toHaveCount(0);
    await expect(dialog.getByRole("alert")).toContainText("did not match an active account");
    await expect(dialog.locator(":focus")).toHaveCount(0);
    await page.keyboard.press(key);
    await expect(next).toBeFocused();
  }

  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(opener).toBeFocused();

  // On a phone the button sits in the menu, which closes: the focus goes back to the button that opened the menu.
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole("button", { name: "Open menu", exact: true });
  await menu.focus();
  await page.keyboard.press("Enter");
  const signIn = page.getByRole("dialog", { name: "Site menu" }).getByRole("button", { name: /sign.?in/i });
  await signIn.focus();
  await page.keyboard.press("Enter");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(menu).toBeFocused();
});

test("search ignores stale responses and recovers from errors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let fail = false;
  await page.route("**/rest/v1/players?**", async (route) => {
    const old = route.request().url().includes("Old");
    if (old) await new Promise((resolve) => setTimeout(resolve, 800));
    await route.fulfill({
      status: fail ? 500 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        fail
          ? { message: "Unavailable" }
          : [
              {
                id: 1,
                fullName: old ? "Old Result" : "Connor Test",
                image_url: null,
              },
            ],
      ),
    });
  });
  await page
    .getByRole("button", { name: "Search players", exact: true })
    .click();
  const input = page.getByRole("searchbox", { name: "Search players" });
  const requested = page.waitForRequest(
    (request) =>
      request.url().includes("/rest/v1/players") &&
      request.url().includes("Old"),
  );
  await input.fill("Old");
  await requested;
  await input.fill("Connor");
  await expect(page.getByRole("link", { name: /Connor Test/ })).toBeVisible();
  await page.waitForTimeout(900);
  await expect(page.getByRole("link", { name: /Old Result/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Clear player search" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Enter at least two characters",
  );
  fail = true;
  await input.fill("Error");
  await expect(page.getByRole("status")).toContainText("Unable to search");
  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("link", { name: /Connor Test/ })).toBeVisible();
});

test("bottom bar follows scroll direction and clears normal-flow footer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Supply a long content area independently of remote page data.
  await page.locator("footer").evaluate((footer) => {
    const content = document.createElement("div");
    content.style.height = "1800px";
    content.textContent = "Long content";
    footer.before(content);
  });
  const bar = page.getByRole("navigation", {
    name: "Primary mobile navigation",
  });
  await expect(bar).toBeVisible();
  await page.evaluate(() => scrollTo(0, 700));
  await expect(bar).not.toBeVisible();
  await page.evaluate(() => scrollTo(0, 600));
  await expect(bar).toBeVisible();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(bar).not.toBeVisible();
  await page.evaluate(() => scrollBy(0, -10));
  await expect(bar).toBeVisible();
  await expect(page.locator("footer")).toHaveCSS("position", "static");
  const footerBox = await page.locator("footer").boundingBox();
  const barBox = await bar.boundingBox();
  expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(barBox!.y);
});

test("menu reflows at 320px and in short landscape", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const viewport of [
    { width: 320, height: 568 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Site menu" });
    await dialog.getByRole("button", { name: /^Tools/ }).click();
    const optimizer = dialog.getByRole("link", {
      name: "Roster Schedule Optimizer",
    });
    await optimizer.scrollIntoViewIfNeeded();
    await expect(optimizer).toBeVisible();
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    const box = await optimizer.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    await page.keyboard.press("Escape");
  }
});
