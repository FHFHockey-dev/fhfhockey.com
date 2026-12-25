import { describe, expect, it } from "vitest";
import { compileFile } from "./contrast";

// The preview is the only child of this grid and arranges its own panels.
const css = compileFile("pages/game/GamePage.module.scss");

describe("the preview of a game to come", () => {
  it("has one column over the whole width at every screen size", () => {
    const rules = [...css.matchAll(/^\s*\.previewWorkspace \{([^}]*)\}/gm)].map((match) => match[1]);
    const columns = rules.flatMap((body) => [...body.matchAll(/grid-template-columns: ([^;]+);/g)].map((match) => match[1]));
    expect(columns).toEqual(["1fr"]);
  });
});
