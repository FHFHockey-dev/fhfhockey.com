import { join } from "node:path";
import { compile } from "sass";
import { describe, expect, it } from "vitest";

const css = (file: string) => compile(join(__dirname, file), { loadPaths: [process.cwd()] }).css;
/** Every width a selector gets inside a `min-width: 1101px` block. */
const desktopWidths = (source: string, selector: string) => [...source.matchAll(/@media \(min-width: 1101px\) \{\n([\s\S]*?)\n\}/g)]
  .flatMap(([, block]) => [...block.matchAll(/^ {2}(\S[^{]*) \{([^}]*)\}/gm)])
  .filter(([, name]) => name === selector).flatMap(([, , body]) => [...body.matchAll(/(?:^|[;\s])(width|margin-inline): ([^;]+);/g)].map(match => `${match[1]}: ${match[2]}`));

describe("RSO page width (TJ #501)", () => {
  it.each([["the workspace", "RosterScheduleOptimizer.module.scss", ".workspace"], ["its loading page", "RsoLoading.module.scss", ".loading"]])("centres %s at 97% on desktop, with no floor that fills a narrow window", (_name, file, selector) => {
    expect(desktopWidths(css(file), selector)).toEqual(["width: 97%", "margin-inline: auto"]);
  });
  it("leaves every other page's 90% alone", () => {
    expect(css("../../styles/TeamStatsPage.module.scss")).toContain("max-width: 90%");
  });
});
