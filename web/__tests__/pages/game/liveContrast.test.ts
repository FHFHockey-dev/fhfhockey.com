import { describe, expect, it } from "vitest";
import { teamsInfo } from "lib/teamsInfo";
import { colour, compileFile, contrast, over, rgb, rule, textColour } from "./contrast";

// The numbers of a running game must be readable for every team, whatever its colour.
const own = compileFile("components/GamePage/LiveGameComparison.module.scss"), clubs = Object.values(teamsInfo);
const panel = colour("color.adjust(v.$background-medium, $lightness: -1%)"), row = over(colour("v.$background-dark"), 0.68, panel);

describe("the live comparison's colours", () => {
  it("draws the numbers in one readable colour that no team changes", () => {
    const text = textColour(rule(own, ".value.value"))!;
    expect(text).not.toMatch(/var\(|color-mix/); expect(contrast(rgb(text), row)).toBeGreaterThanOrEqual(4.5);
  });
  it("gives the team's mark a square, light edge, because most team colours are too dark to be seen alone", () => {
    expect(clubs.some((club) => contrast(rgb(club.primaryColor), row) < 3)).toBe(true);
    const mark = rule(own, ".mark"); expect(mark).toMatch(/border-radius: 0;/); expect(contrast(rgb(/border: 1px solid ([^;]+);/.exec(mark)![1]), row)).toBeGreaterThanOrEqual(3);
  });
  it("keeps the team names in the coloured header readable for all 32 clubs", () => {
    expect(new Set(clubs.map((club) => club.abbrev)).size).toBe(32);
    // color-mix(in srgb, team 38%, rgba(0, 0, 0, .75)), as in .statTableHeader
    const text = colour("v.$text-primary"), alpha = 0.38 + 0.62 * 0.75;
    for (const club of clubs) expect(contrast(text, over(rgb(club.primaryColor).map((v) => (v * 0.38) / alpha), alpha, panel)), club.abbrev).toBeGreaterThanOrEqual(4.5);
  });
});
