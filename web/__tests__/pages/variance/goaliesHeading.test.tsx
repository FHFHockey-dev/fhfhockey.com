// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Literal JSX source only; do not import the JS page or change project test settings.
const source = readFileSync(new URL("../../../pages/goalies.js", import.meta.url), "utf8");
describe("CW12869/12870/12893 Variance goalie ownership", () => {
  it("names the existing Variance route and links to the hub without changing the page destination", () => {
    expect(source).toContain("<title>Variance Goalies | FHFHockey</title>");
    expect(source).toMatch(/<meta name="description" content="Goalie variance[^"]*"\s*\/>/);
    expect(source).toMatch(/<h1 className=\{styles\.pageTitle\}>\s*Variance <span className=\{styles\.spanColorBlue\}>Goalies<\/span>\s*<\/h1>/);
    expect(source).toContain('import varianceStyles from "./variance/variance.module.scss";');
    expect(source).toContain('<Link className={varianceStyles.backLink} href="/variance"');
    expect(source).toContain('flexDirection: "column"');
    expect(source).toMatch(/<\/h1>\s*<Link[^>]+href="\/variance"[^>]*>Back to Variance<\/Link>/);
  });
});
