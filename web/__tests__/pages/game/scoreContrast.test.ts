import { describe, expect, it } from "vitest";
import { teamsInfo } from "lib/teamsInfo";
import { colour, compileFile, contrast, over, rgb, rule, textColour } from "./contrast";

const css = compileFile("pages/game/GamePage.module.scss"), clubs = Object.values(teamsInfo);
const base = colour("v.$background-light"), white = [255, 255, 255];
// The lightest background the score can get: both teams' glows at full strength on the lightest panel, then the card's light corner.
const lightest = (home: string, away: string) => over(white, 0.04, over(over(rgb(home), 0.45, over(rgb(away), 0.4, base)), 0.8, base));

describe("the score in the page's header", () => {
  it("has one colour of its own that no team changes", () => {
    expect(textColour(rule(css, ".scoreValue"))).not.toMatch(/var\(|color-mix/);
    for (const side of ["home", "away"]) expect(textColour(rule(css, `.scoreValue--${side}`))).toBeUndefined();
  });
  it("is readable for all 32 clubs, at home against every other club and away", () => {
    expect(new Set(clubs.map((club) => club.abbrev)).size).toBe(32);
    const text = rgb(textColour(rule(css, ".scoreValue"))!);
    for (const home of clubs) for (const away of clubs) expect(contrast(text, lightest(home.primaryColor, away.primaryColor)), `${home.abbrev} against ${away.abbrev}`).toBeGreaterThanOrEqual(4.5);
  });
});
