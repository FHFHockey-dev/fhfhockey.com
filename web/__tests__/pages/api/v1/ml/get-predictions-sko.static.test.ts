// @vitest-environment node
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Source-text only: never import these modules, resolve environment variables,
// read a dotenv file or print source/credentials in test output.
const route = readFileSync(new URL("../../../../../pages/api/v1/ml/get-predictions-sko.ts", import.meta.url), "utf8");
const client = readFileSync(new URL("../../../../../lib/supabase/serverReadonly.ts", import.meta.url), "utf8");
const publicFlag = "PREDICTIONS_SKO_READ_API_ENABLED";

function nodes(source: string): ts.Node[] {
  const file = ts.createSourceFile("scan.ts", source, ts.ScriptTarget.Latest, true);
  const output: ts.Node[] = [];
  const collect = (node: ts.Node) => {
    output.push(node);
    ts.forEachChild(node, collect);
  };
  collect(file);
  return output;
}

function routeViolations(source: string): string[] {
  const list = nodes(source);
  const issues = new Set<string>();
  const imports = list.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.getText());
  // There must be exactly the existing public readonly Supabase import.
  if (imports.filter(specifier => specifier.includes("supabase/")).join() !== '"lib/supabase/serverReadonly"')
    issues.add("public-readonly-import");
  // The route may receive process.env as the gate default and reference only
  // its single public enable flag; no other environment/property access.
  const processEnv = list.filter(node => ts.isPropertyAccessExpression(node) && node.getText() === "process.env");
  if (processEnv.length !== 1 || !ts.isParameter(processEnv[0].parent) ||
      processEnv[0].parent.name.getText() !== "env")
    issues.add("environment-access");
  const envIdentifiers = list.filter(node => ts.isIdentifier(node) && node.text === "env");
  if (envIdentifiers.length !== 3 ||
      list.filter(node => ts.isPropertyAccessExpression(node) && node.getText() === "env." + publicFlag).length !== 1)
    issues.add("environment-access");
  // Named secret/JWT references, including bracket-access literal names, must
  // never enter the route. Do not report matching text itself.
  for (const node of list) {
    if ((ts.isIdentifier(node) || ts.isStringLiteral(node)) &&
        /SUPABASE.*(?:KEY|SERVICE_ROLE)|(?:SUPABASE|SERVICE)[_-]?ROLE|jwt(?:Decode|_decode)|decodeJwt|supabaseKey|credentialSource/i.test(node.text))
      issues.add("credential-reference");
  }
  // Bound the two current log call shapes, not the console implementation.
  // This rejects an added logger or a new payload in either allowed call.
  const calls = list.filter(ts.isCallExpression)
    .filter(node => node.expression.getText().startsWith("console.") || node.expression.getText().startsWith("console["));
  const safe = [
    'console.log:1:`[get-predictions-sko] success rows=${data?.length ?? 0} totalMs=${totalMs} queryMs=${phase.query_ms}`',
    'console.error:2:"get-predictions-sko dependency error"|dependencyError',
  ];
  const actual = calls.map(node => node.expression.getText() + ":" + node.arguments.length + ":" +
    node.arguments.map(arg => arg.getText()).join("|"));
  if (actual.length !== safe.length || safe.some(call => !actual.includes(call)))
    issues.add("log-payload");
  // Direct console aliasing also changes the identifier inventory.
  if (list.filter(node => ts.isIdentifier(node) && node.text === "console").length !== 2)
    issues.add("log-payload");
  return [...issues].sort();
}

function publicClientViolations(source: string): string[] {
  const list = nodes(source);
  const issues = new Set<string>();
  const properties = list.filter(ts.isPropertyAccessExpression)
    .filter(node => node.expression.getText() === "process.env").map(node => node.name.text).sort();
  if (properties.join() !== ["NEXT_PUBLIC_SUPABASE_PUBLIC_KEY", "NEXT_PUBLIC_SUPABASE_URL"].sort().join() ||
      list.filter(node => ts.isPropertyAccessExpression(node) && node.getText() === "process.env").length !== 2)
    issues.add("public-only-env");
  const keyRefs = list.filter(node => ts.isIdentifier(node) && node.text === "supabaseKey");
  const calls = list.filter(ts.isCallExpression);
  if (keyRefs.length !== 2 || calls.length !== 1 || calls[0].expression.getText() !== "createClient" ||
      calls[0].arguments[0]?.getText() !== "supabaseUrl" || calls[0].arguments[1]?.getText() !== "supabaseKey" ||
      !keyRefs.some(node => ts.isVariableDeclaration(node.parent) && node.parent.name === node) ||
      !keyRefs.some(node => node === calls[0].arguments[1]))
    issues.add("key-only-client-init");
  return [...issues].sort();
}

describe("CW10609 bounded sKO reader source scan", () => {
  it("uses only the public reader, existing enable flag and approved log payloads", () => {
    expect(routeViolations(route)).toEqual([]);
    expect(publicClientViolations(client)).toEqual([]);
  });

  it("detects AVC's key-prefix logger mutation without reading any key", () => {
    const anchor = "const admin = serverReadonlyClient;";
    expect(route.includes(anchor)).toBe(true);
    const mutation = route.replace(anchor, anchor + " console.warn(String(process.env.NEXT_PUBLIC_SUPABASE_PUBLIC_KEY).slice(0, 8));");
    expect(routeViolations(mutation)).toEqual(expect.arrayContaining(["credential-reference", "environment-access", "log-payload"]));
    expect(routeViolations(route)).toEqual([]);
  });

  it("detects raw dependency-error logging and service-role reader substitution", () => {
    expect(routeViolations(route.replace("dependency error\", dependencyError", "dependency error\", err"))).toContain("log-payload");
    expect(routeViolations(route.replace('lib/supabase/serverReadonly"', 'lib/supabase/server"'))).toContain("public-readonly-import");
  });

  it("detects a public key prefix logged by the readonly client, and a service role substitution", () => {
    expect(publicClientViolations(client.replace("export default", "console.warn(supabaseKey.slice(0, 8));\nexport default"))).toContain("key-only-client-init");
    expect(publicClientViolations(client.replace("NEXT_PUBLIC_SUPABASE_PUBLIC_KEY", "SUPABASE_SERVICE_ROLE_KEY"))).toContain("public-only-env");
  });
});
