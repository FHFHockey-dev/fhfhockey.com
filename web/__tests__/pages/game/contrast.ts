import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

/** Colour arithmetic for the game page's contrast tests (WCAG: 4.5 to 1 for text). */
export type Rgb = number[];
const { compileString } = createRequire(import.meta.url)("sass");
const compile = (source: string): string => compileString(source, { loadPaths: [process.cwd()], silenceDeprecations: ["import"] }).css;
export const compileFile = (path: string) => compile(readFileSync(path, "utf8"));
export const rgb = (value: string): Rgb => value === "white" ? [255, 255, 255] : value.startsWith("#") ? [0, 1, 2].map((i) => parseInt(value.length === 4 ? value[i + 1].repeat(2) : value.slice(1 + i * 2, 3 + i * 2), 16)) : value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
/** The value of a Sass expression, with the site's variables as `v`. */
export const colour = (expression: string): Rgb => rgb(/b: ([^;]+);/.exec(compile(`@use "sass:color"; @use "styles/vars" as v; a { b: ${expression}; }`))![1]);
const light = (c: Rgb) => { const [r, g, b] = c.map((v) => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: Rgb, b: Rgb) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
export const over = (top: Rgb, alpha: number, under: Rgb): Rgb => top.map((v, i) => v * alpha + under[i] * (1 - alpha));
/** The declarations of one rule in compiled CSS; empty if there is no such rule. */
export const rule = (css: string, selector: string) => new RegExp(`(?:^|\\n)${selector.replace(/\./g, "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
export const textColour = (declarations: string) => /(?:^|\s)color: ([^;]+);/.exec(declarations)?.[1];
