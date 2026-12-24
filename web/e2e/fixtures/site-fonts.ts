import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

const FONTS = [
  ["Train One", "TrainOne-Regular.ttf", "400"],
  ["Martian Mono", "MartianMono-Variable.ttf", "100 800"],
  ["Roboto Condensed", "RobotoCondensed-Variable.ttf", "100 900"],
] as const;

/**
 * Answers what every page asks the outside world for: its fonts, from the repository, and the header's Support button
 * picture and the two Vercel measuring scripts of a development server, which do nothing here. Layout checks then measure what visitors see, with or without a network. Call it before the page opens.
 * Plain Roboto isn't in the repository and falls back.
 */
export async function serveSiteFonts(page: Page) {
  await page.route((url) => url.hostname === "fonts.googleapis.com", (route) => route.fulfill({
    contentType: "text/css",
    body: FONTS.map(([family, file, weight]) =>
      `@font-face{font-family:"${family}";src:url(https://fonts.gstatic.com/${file});font-weight:${weight}}`).join("\n"),
  }));
  await page.route((url) => url.hostname === "fonts.gstatic.com", (route) => {
    const file = path.basename(new URL(route.request().url()).pathname);
    if (!FONTS.some(([, name]) => name === file)) return route.abort();
    return route.fulfill({ contentType: "font/ttf", headers: { "access-control-allow-origin": "*" },
      body: readFileSync(path.join(process.cwd(), "public/fonts/social-share", file)) });
  });
  await page.route((url) => url.hostname === "img.buymeacoffee.com", (route) => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="217" height="60"/>',
  }));
  await page.route((url) => ["va.vercel-scripts.com", "cdn.vercel-insights.com"].includes(url.hostname),
    (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
}

/** Waits until the fonts above are the ones being drawn; a layout check before that measures a stand-in. */
export async function siteFontsReady(page: Page) {
  await page.waitForFunction(() => document.fonts.status === "loaded" &&
    [...document.fonts].some((font) => font.family.replace(/"/g, "") === "Roboto Condensed" && font.status === "loaded"));
}
