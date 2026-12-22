// @vitest-environment node
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
function resolve(from: string, name: string) {
  const base = name.startsWith(".") ? path.resolve(path.dirname(from), name) : path.join(root, name);
  return ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map(end => base + end).find(file => existsSync(file) && statSync(file).isFile()) ?? null;
}
/** Every project file the entry can put in a browser bundle: static, re-exported and dynamic imports, type-only ones left out. */
function reachable(entry: string) {
  const seen = new Set<string>(), visit = (file: string) => {
    if (seen.has(file) || !/\.tsx?$/.test(file)) return;
    seen.add(file);
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const follow = (node: ts.Node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = ts.isImportDeclaration(node) ? node.importClause : undefined, named = clause?.namedBindings;
        const typeOnly = ts.isExportDeclaration(node) ? node.isTypeOnly : !!clause && (clause.isTypeOnly || !clause.name && !!named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every(row => row.isTypeOnly));
        const next = typeOnly ? null : resolve(file, node.moduleSpecifier.text);
        if (next) visit(next);
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(node.arguments[0])) {
        const next = resolve(file, node.arguments[0].text);
        if (next) visit(next);
      }
      ts.forEachChild(node, follow);
    };
    follow(source);
  };
  visit(path.join(root, entry));
  return [...seen].map(file => path.relative(root, file));
}
const frontOffice = (files: string[]) => files.filter(file => /front-?office/i.test(file)).sort();

it("keeps the shared engine and its read free of Front Office", () => {
  for (const entry of ["lib/tradeImpact/impact.ts", "lib/tradeImpact/match.ts", "lib/tradeImpact/window.ts", "lib/tradeImpact/read.ts"]) {
    const files = reachable(entry);
    expect(files.length).toBeGreaterThan(1);
    expect(frontOffice(files)).toEqual([]);
    expect(files.filter(file => /^(pages|components|contexts|hooks)\//.test(file))).toEqual([]);
  }
});
it("adds nothing of Front Office's route, menu, pages or saved rosters to the public page", () => {
  // Both were live before roster impact: the receiver for a scenario opened from Front Office, and the schema Roster Autopsy shares.
  expect(frontOffice(reachable("pages/trade-analyzer.tsx"))).toEqual(["lib/frontOffice/tradeHandoff.ts", "lib/frontOffice/workspace.ts"]);
});
