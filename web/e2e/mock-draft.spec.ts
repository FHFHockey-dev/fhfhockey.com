import { expect, test, type Locator, type Page } from "@playwright/test";
import { installDraftProAuthenticatedFixtures, installDraftProFreeFixtures } from "./draft-pro-fixtures";

/** Everything saved for the person's own draft, in the tab and on the device, exactly as stored. */
const ownDraft = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [sessionStorage, localStorage].flatMap((store) =>
        Object.keys(store)
          .filter((key) => /^(draft\.snapshot|draftDashboard\.session)/.test(key))
          .map((key) => [key, store.getItem(key)]),
      ),
    ),
  );
const savedPicks = async (page: Page) =>
  Object.values(await ownDraft(page)).map(
    (saved) => JSON.parse(saved || "{}").draftedPlayers?.length,
  );
/** The made-up league has one center spot and no bench, so only a center fits it. */
const draftPlayer = async (page: Page, name: string) => {
  await page
    .locator("#mobile-draft-panel-players tbody tr", { hasText: name })
    .first()
    .getByRole("button", { name: "Draft", exact: true })
    .click();
  await expect.poll(() => savedPicks(page), { timeout: 20_000 }).toEqual([1, 1]);
};

/** The mock refuses a player who cannot fit, so the pick must be a center or the pick clock makes it 30 seconds later. */
const pickInMock = async (mock: Locator) => {
  await expect(mock.getByText("Pick 1 · Your turn", { exact: true })).toBeVisible();
  await mock
    .getByRole("row", { name: /Fixture Center AAA/ })
    .getByRole("button", { name: "Draft", exact: true })
    .click();
  await expect(mock.getByText("Pick 1 · Your turn", { exact: true })).toBeHidden({ timeout: 3_000 });
  await expect(mock.getByRole("alert")).toHaveCount(0);
};

test("mock is isolated, completes, and resumes paused without changing the manual draft", async ({
  page,
}) => {
  await installDraftProFreeFixtures(page, { skaterCount: 12 });
  page.on("dialog", (dialog) => dialog.accept());
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/draft-dashboard");
  await expect(
    page.locator("#mobile-draft-panel-players tbody tr").first(),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByRole("button", { name: "Practice / Mock Draft" }),
  ).toBeVisible();
  await draftPlayer(page, "Fixture Center");
  const before = await ownDraft(page);
  await page.getByRole("button", { name: "Practice / Mock Draft" }).click();
  const mock = page.getByRole("dialog", { name: "Practice Mock Draft" });
  await expect(
    mock.getByRole("button", { name: "Start mock draft" }),
  ).toBeEnabled();
  await expect(mock.locator('option[value="pro"]')).toHaveAttribute(
    "disabled",
    "",
  );
  await mock.getByRole("button", { name: "Start mock draft" }).click();
  await expect(
    mock.getByText("Pick 1 · Your turn", { exact: true }),
  ).toBeVisible();
  await mock.focus();
  await page.keyboard.press("u");
  expect(await ownDraft(page)).toEqual(before);
  await mock.getByRole("button", { name: "Pause", exact: true }).click();
  await mock.getByRole("button", { name: "Exit practice" }).click();
  await page.getByRole("button", { name: "Practice / Mock Draft" }).click();
  await mock.getByRole("button", { name: "Take over in this tab" }).click();
  await expect(
    mock.getByRole("button", { name: "Resume", exact: true }),
  ).toBeVisible();
  await mock.getByRole("button", { name: "Resume", exact: true }).click();
  await pickInMock(mock);
  await mock.getByRole("button", { name: "Fast-forward to my turn" }).click();
  await expect(
    mock.getByText("Draft complete", { exact: true }).first(),
  ).toBeVisible();
  await mock
    .getByRole("button", { name: "Draft summary", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Close Draft Summary" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close Draft Summary" }).click();
  await mock.getByRole("button", { name: "Exit practice" }).click();
  expect(await ownDraft(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test("a pick that does not fit the roster opens Settings, and practice opens once it is closed", async ({
  page,
}) => {
  await installDraftProFreeFixtures(page, { skaterCount: 12 });
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/draft-dashboard");
  await draftPlayer(page, "Fixture Goalie");
  const settings = page.locator("main[data-settings-open]");
  await expect(settings).toHaveAttribute("data-settings-open", "true");
  await expect(
    page.getByText(/Team 1's drafted positions exceed the available slots and bench/).first(),
  ).toBeVisible();
  const before = await ownDraft(page);
  await page.getByRole("button", { name: /^close/i }).first().click();
  await expect(settings).toHaveAttribute("data-settings-open", "false");
  await page.getByRole("button", { name: "Practice / Mock Draft" }).click();
  await expect(
    page.getByRole("dialog", { name: "Practice Mock Draft" }),
  ).toBeVisible();
  expect(await ownDraft(page)).toEqual(before);
});

test("a signed-in person's own draft is untouched by a whole mock draft", async ({
  page,
}) => {
  await installDraftProAuthenticatedFixtures(page, () => ({
    access: {
      eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null,
      reason: "no_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false },
    },
  }) as never);
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/draft-dashboard");
  await draftPlayer(page, "Fixture Center");
  const before = await ownDraft(page);
  expect(Object.keys(before).every((key) => key.includes(":user:"))).toBe(true);
  await page.getByRole("button", { name: "Practice / Mock Draft" }).click();
  const mock = page.getByRole("dialog", { name: "Practice Mock Draft" });
  await mock.getByRole("button", { name: "Start mock draft" }).click();
  await pickInMock(mock);
  await mock.getByRole("button", { name: "Fast-forward to my turn" }).click();
  await expect(
    mock.getByText("Draft complete", { exact: true }).first(),
  ).toBeVisible();
  await mock.getByRole("button", { name: "Exit practice" }).click();
  expect(await ownDraft(page)).toEqual(before);
});

test("reloading restores a paused mock and a second tab must take over", async ({
  page,
  context,
}) => {
  await installDraftProFreeFixtures(page, { skaterCount: 12 });
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/draft-dashboard");
  await page.getByRole("button", { name: "Practice / Mock Draft" }).click();
  const mock = page.getByRole("dialog", { name: "Practice Mock Draft" });
  await mock.getByRole("button", { name: "Start mock draft" }).click();
  await expect(
    mock.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  await mock.getByRole("button", { name: "Pause", exact: true }).click();
  await page.reload();
  await page.getByRole("button", { name: "Practice / Mock Draft" }).click();
  await mock.getByRole("button", { name: "Take over in this tab" }).click();
  await expect(
    mock.getByRole("button", { name: "Resume", exact: true }),
  ).toBeVisible();
  const second = await context.newPage();
  await installDraftProFreeFixtures(second);
  second.on("dialog", (dialog) => dialog.accept());
  await second.goto("/draft-dashboard");
  await second.getByRole("button", { name: "Practice / Mock Draft" }).click();
  const other = second.getByRole("dialog", { name: "Practice Mock Draft" });
  await expect(
    other.getByRole("button", { name: "Resume", exact: true }),
  ).toBeDisabled();
  await other.getByRole("button", { name: "Take over in this tab" }).click();
  await expect(
    mock.getByRole("button", { name: "Resume", exact: true }),
  ).toBeDisabled();
  await expect(
    other.getByRole("button", { name: "Resume", exact: true }),
  ).toBeEnabled();
});

test("public ADP is accessible to guests and displays insufficient samples", async ({
  page,
}) => {
  await installDraftProFreeFixtures(page);
  page.on("dialog", (dialog) => dialog.accept());
  await page.route("**/api/v1/mock-draft/adp?**", (route) =>
    route.fulfill({
      json: {
        data: {
          total: 1,
          cohorts: [],
          rows: [
            {
              playerId: "1001",
              name: "Fixture Center",
              position: "C",
              adp: null,
              median: null,
              low: null,
              high: null,
              selections: 3,
              contributors: 3,
              lastObserved: "2026-09-17T00:00:00Z",
            },
          ],
        },
      },
    }),
  );
  await page.goto("/draft-dashboard");
  await page.getByRole("button", { name: "Practice / Mock Draft" }).click();
  await page
    .getByRole("button", { name: "Human Mock ADP", exact: true })
    .click();
  await expect(
    page.getByRole("cell", { name: "Insufficient sample" }),
  ).toBeVisible();
});
