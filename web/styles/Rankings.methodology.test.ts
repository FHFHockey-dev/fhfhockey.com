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
  expect(rules.filter(rule => rule !== position).every(rule => !/(?:^|;)\s*top:/.test(rule))).toBe(true);
});

it("reserves the actual handset navigation, safe area and equal phone clearance only below the handset breakpoint", () => {
  const vars = readFileSync("styles/vars.scss", "utf8");
  const px = (name: string) => Number(vars.match(new RegExp(String.raw`\$` + name + String.raw`: (\d+)px;`))?.[1]);
  const headerCss = compileString(readFileSync("components/Layout/Header/Header.module.scss", "utf8"), { loadPaths: [".", "styles"] }).css;
  const header = headerCss.match(/\.mobileHeader\s*\{([^}]*min-height:[^}]+)\}/)?.[1];
  const nav = headerCss.match(/\.bottomNav\s*\{([^}]+)\}/)?.[1];
  const button = headerCss.match(/\.bottomNavButton\s*\{([^}]+)\}/)?.[1];
  expect(header).toContain("min-height: 56px;");
  expect(button).toContain("min-height: 56px;");
  expect(nav).toContain("border-top: 1px solid");
  expect(nav).toContain("padding: 4px max(4px, env(safe-area-inset-right)) max(4px, env(safe-area-inset-bottom))");
  const top = px("site-header-offset") + px("space-sm");
  const total = top + (top - 56) + 56 + 4 + 1;
  const css = compileString(readFileSync("styles/Rankings.module.scss", "utf8"), { loadPaths: [".", "styles"] }).css;
  const rule = css.match(new RegExp(`@media \\(max-width: ${px("screen-small-max")}px\\) \\{\\s*\\.methodologyPopover\\s*\\{([^}]+)\\}`))?.[1];
  expect(rule).toContain(`max-height: calc(100vh - ${total}px - max(4px, env(safe-area-inset-bottom, 0px)));`);
  expect(rule).toContain(`max-height: calc(100dvh - ${total}px - max(4px, env(safe-area-inset-bottom, 0px)));`);
  const otherOverrides = [...css.matchAll(/\.methodologyPopover\s*\{([^}]+)\}/g)].map(match => match[1]).filter(body => body.includes("max-height:") && !body.includes("position: fixed;"));
  expect(otherOverrides).toEqual([rule]);
});
