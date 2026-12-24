// @vitest-environment node
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The profile promises that a command run under it can reach this computer and nothing else.
const PROFILE = resolve(__dirname, "../../../docs/repository-audit/tools/disposable-local-only.sb");
const SANDBOX = "/usr/bin/sandbox-exec";

/** Why the profile can't be tried here, or null. */
function cannotTry() {
  if (!existsSync(SANDBOX)) return "this computer has no sandbox-exec (it is part of macOS)";
  const tried = spawnSync(SANDBOX, ["-p", "(version 1)(allow default)", "/usr/bin/true"], { encoding: "utf8" });
  return tried.status === 0 ? null : `sandbox-exec can't start here, as when the tests already run inside a sandbox: ${tried.stderr.trim()}`;
}
const skipped = cannotTry();
if (skipped) console.warn(`SKIPPED, the network profile was not tried: ${skipped}`);

/** Runs inside the profile. 192.0.2.1 and 2001:db8::1 are reserved for documentation: they belong to nobody. */
const INSIDE = String.raw`
const net = require("net"), dgram = require("dgram"), dns = require("dns"), http = require("http"), fs = require("fs");
const [port, port6, writable, elsewhere] = process.argv.slice(1);
const timed = async (work) => { const at = Date.now(), result = await work; return { result, ms: Date.now() - at }; };
const connect = (to) => new Promise((done) => { const socket = net.connect(to); const end = (result) => { socket.destroy(); done(result); }; socket.setTimeout(2000, () => end("no answer")); socket.on("connect", () => end("connected")).on("error", (error) => end(error.code)); });
const datagram = (type, host) => new Promise((done) => { const socket = dgram.createSocket(type); socket.on("error", (error) => done(error.code)); socket.send("x", 9, host, (error) => done(error ? error.code : "sent")); });
const read = (host, at) => new Promise((done) => http.get({ host, port: at }, (answer) => { let text = ""; answer.on("data", (part) => { text += part; }).on("end", () => done(text)); }).on("error", (error) => done(error.code)));
const serve = (host) => new Promise((done) => { const server = http.createServer((_request, answer) => answer.end("inside")); server.on("error", (error) => done(error.code)).listen(0, host, async () => { const text = await read(host, server.address().port); server.close(); done(text); }); });
const echo = (type, host) => new Promise((done) => { const socket = dgram.createSocket(type); socket.on("error", (error) => done(error.code)).on("message", () => done("received")).bind(0, host, () => socket.send("x", socket.address().port, host)); setTimeout(() => done("no answer"), 2000); });
const write = (file) => { try { fs.writeFileSync(file, "x"); return "written"; } catch (error) { return error.code; } };
(async () => {
  const resolver = new dns.Resolver({ timeout: 1000, tries: 1 }); resolver.setServers(["192.0.2.1"]);
  const found = {
    tcp4: await timed(connect({ host: "192.0.2.1", port: 443 })), tcp6: await timed(connect({ host: "2001:db8::1", port: 443 })),
    udp4: await timed(datagram("udp4", "192.0.2.1")), udp6: await timed(datagram("udp6", "2001:db8::1")),
    nameServer: await timed(new Promise((done) => resolver.resolve4("name.invalid", (error) => done(error ? error.code : "resolved")))),
    nameService: await timed(connect({ path: "/var/run/mDNSResponder" })), name: await timed(new Promise((done) => dns.lookup("name.invalid", (error) => done(error ? error.code : "resolved")))),
    localhost: await new Promise((done) => dns.lookup("localhost", (error) => done(error ? error.code : "resolved"))),
    outside4: await read("127.0.0.1", port), outside6: await read("::1", port6), own4: await serve("127.0.0.1"), own6: await serve("::1"), echo4: await echo("udp4", "127.0.0.1"), echo6: await echo("udp6", "::1"),
    writable: write(writable), elsewhere: write(elsewhere),
  };
  process.stdout.write(JSON.stringify(found), () => process.exit(0));
})();`;

it("names this computer in every network rule", () => {
  const rules = readFileSync(PROFILE, "utf8").replace(/;.*$/gm, "").match(/\((?:allow|deny) (?:default|network\S*)(?:\s*\([^()]*\))*\s*\)/g)?.map((rule) => rule.replace(/\s+/g, " "));
  expect(rules).toEqual(["(allow default)", "(deny network*)", '(allow network-bind (local ip "localhost:*"))', '(allow network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))']);
});

describe(`a command run under the profile${skipped ? ` [SKIPPED: ${skipped}]` : ""}`, () => {
  let folder: string; let servers: Server[] = []; let found: Record<string, any>;
  beforeAll(async () => {
    if (skipped) return;
    folder = realpathSync(mkdtempSync(join(tmpdir(), "local-only-"))); for (const name of ["write", "tmp", "elsewhere"]) mkdirSync(join(folder, name));
    servers = await Promise.all(["127.0.0.1", "::1"].map((host) => new Promise<Server>((done, failed) => { const server = createServer((_request, answer) => answer.end("outside")); server.on("error", failed).listen(0, host, () => done(server)); })));
    const ports = servers.map((server) => String((server.address() as AddressInfo).port));
    const output = await new Promise<string>((done, failed) => execFile(SANDBOX, ["-D", `WRITE_ROOT=${folder}/write`, "-D", `TMP_ROOT=${folder}/tmp`, "-f", PROFILE, process.execPath, "-e", INSIDE, ...ports, `${folder}/write/file`, `${folder}/elsewhere/file`], { timeout: 20_000 }, (error, stdout, stderr) => error ? failed(new Error(`${error.message}\n${stderr}`)) : done(stdout)));
    found = JSON.parse(output);
  }, 30_000);
  afterAll(() => { servers.forEach((server) => server.close()); if (folder) rmSync(folder, { recursive: true, force: true }); });

  it.skipIf(skipped).each([["TCP over IPv4", "tcp4", "EPERM"], ["TCP over IPv6", "tcp6", "EPERM"], ["UDP over IPv4", "udp4", "EPERM"], ["UDP over IPv6", "udp6", "EPERM"], ["asking a name server", "nameServer", "ECONNREFUSED"], ["asking the system's name service", "nameService", "EPERM"]])("is refused at once: %s", (_label, key, code) => {
    expect(found[key].result).toBe(code); expect(found[key].ms).toBeLessThan(500);
  });
  it.skipIf(skipped)("finds no outside name, but knows localhost", () => { expect(found.name.result).toBe("ENOTFOUND"); expect(found.name.ms).toBeLessThan(500); expect(found.localhost).toBe("resolved"); });
  it.skipIf(skipped)("reaches a local server, and can be one, over IPv4 and IPv6", () => { expect(found).toMatchObject({ outside4: "outside", outside6: "outside", own4: "inside", own6: "inside", echo4: "received", echo6: "received" }); });
  it.skipIf(skipped)("still writes only where it may", () => { expect(found).toMatchObject({ writable: "written", elsewhere: "EPERM" }); });
});
