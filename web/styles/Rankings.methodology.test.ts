import { readFileSync } from "node:fs";
import { compileString } from "sass";
import { expect, it } from "vitest";

it("keeps the methodology panel below the shared site header and within the remaining viewport", () => {
  const vars = readFileSync("styles/vars.scss", "utf8");
  const px = (name: string) => Number(vars.match(new RegExp(String.raw`\$` + name + String.raw`: (\d+)px;`))?.[1]);
  const top = px("site-header-offset") + px("space-sm");
  const css = compileString(readFileSync("styles/Rankings.module.scss", "utf8"), { loadPaths: [".", "styles"] }).css;
  const rules = [...css.matchAll(/\.methodologyPopover\s*\{([^}]+)\}/g)].map(match => match[1]);
  const position = rules.find(rule => rule.includes("position: fixed;"));
  expect(position).toContain(`top: ${top}px;`);
  expect(position).toContain(`max-height: calc(100vh - ${top + 16}px);`);
  expect(position).toContain(`max-height: calc(100dvh - ${top + 16}px);`);
  expect(position).toContain("overflow: auto;");
  expect(rules.filter(rule => rule !== position).every(rule => !/(?:^|;)\s*(?:top|max-height):/.test(rule))).toBe(true);
});
