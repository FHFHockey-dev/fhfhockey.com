import path from "node:path";
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { serveSiteFonts, siteFontsReady } from "./site-fonts";

export const WIDTHS = [1440, 390] as const;

/** Made-up answers only: an API or database request without one gets an empty 404, and nothing leaves this computer. */
export async function serveMadeUpData(page: Page, answers: Record<string, unknown>) {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/rest/v1/")) {
      const key = Object.keys(answers).find((prefix) => url.pathname.startsWith(prefix));
      const answer = key ? answers[key] : undefined;
      return answer === undefined
        ? route.fulfill({ status: 404, json: {} })
        : route.fulfill({ json: typeof answer === "function" ? answer(url) : answer });
    }
    return ["127.0.0.1", "localhost"].includes(url.hostname) || url.protocol === "data:" ? route.continue() : route.abort();
  });
  await serveSiteFonts(page);
}

/** SHOT_DIR collects the pictures of one run in one folder. */
export async function picture(target: Page | Locator, testInfo: TestInfo, name: string) {
  const file = process.env.SHOT_DIR ? path.join(process.env.SHOT_DIR, `${name}.png`) : testInfo.outputPath(`${name}.png`);
  await siteFontsReady("page" in target ? target.page() : target);
  await target.screenshot({ path: file });
}

export async function expectNoSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
