// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- the integration tests run the real hook in a child Node process.
import { assert, describe, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { decide, isLoopback, ipv6Groups, parseAllowed } from "./hook.mjs";

const allowed = parseAllowed("registry.npmjs.org, Releases.OpenAI.com");
const options = (extra: Record<string, unknown> = {}) => [
  { host: "example.com", port: 443, ...extra },
];

describe("hook", () => {
  describe("decides each argument shape", () => {
    it("reads the normalised list net.connect() hands over", () => {
      assert.deepStrictEqual(decide([[{ host: "example.com", port: 443 }, () => {}]], allowed), {
        kind: "refused",
        host: "example.com",
        port: 443,
      });
    });

    it("treats path: null as a network destination, as the https agent passes it", () => {
      assert.deepStrictEqual(decide(options({ path: null }), allowed), {
        kind: "refused",
        host: "example.com",
        port: 443,
      });
    });

    it("reads a positional port and host", () => {
      assert.deepStrictEqual(decide([443, "1.1.1.1"], allowed), {
        kind: "refused",
        host: "1.1.1.1",
        port: 443,
      });
    });

    it("lets a Unix socket path through, as a string path only", () => {
      assert.deepStrictEqual(decide(["/tmp/none.sock"], allowed), { kind: "pipe" });
      assert.deepStrictEqual(decide([{ path: "/tmp/none.sock" }], allowed), { kind: "pipe" });
    });

    it("lets IPv6 loopback through", () => {
      assert.deepStrictEqual(decide(options({ host: "::1" }), allowed), { kind: "loopback" });
      assert.deepStrictEqual(decide(options({ host: "::ffff:127.0.0.1" }), allowed), {
        kind: "loopback",
      });
      assert.deepStrictEqual(decide([443, "::1"], allowed), { kind: "loopback" });
    });

    it("refuses a name that is not loopback, and allows one on the list", () => {
      assert.deepStrictEqual(decide(options({ host: "localhost" }), allowed), { kind: "loopback" });
      assert.deepStrictEqual(decide(options({ host: "db.localhost" }), allowed), {
        kind: "loopback",
      });
      assert.deepStrictEqual(decide(options({ host: "example.localhost.evil.net" }), allowed), {
        kind: "refused",
        host: "example.localhost.evil.net",
        port: 443,
      });
      // parseAllowed lower-cases, as host names are.
      assert.deepStrictEqual(decide(options({ host: "releases.openai.com" }), allowed), {
        kind: "allowed",
        host: "releases.openai.com",
        port: 443,
      });
      assert.deepStrictEqual(decide(options({ host: "registry.npmjs.org" }), parseAllowed("")), {
        kind: "refused",
        host: "registry.npmjs.org",
        port: 443,
      });
      assert.deepStrictEqual(decide(options({ host: "example.com" }), allowed), {
        kind: "refused",
        host: "example.com",
        port: 443,
      });
      assert.deepStrictEqual(decide(options({ host: undefined }), allowed), { kind: "loopback" });
    });
  });

  describe("loopback", () => {
    it("is 127.0.0.0/8, ::1, IPv4-mapped loopback and the localhost names", () => {
      for (const host of [
        "127.0.0.1",
        "127.255.255.254",
        "::1",
        "0:0:0:0:0:0:0:1",
        "::ffff:127.0.0.1",
        "::ffff:7f00:1",
        "localhost",
        "LOCALHOST.",
        "a.b.localhost",
        "[::1]",
      ])
        assert.isTrue(isLoopback(host), host);
      for (const host of [
        "1.1.1.1",
        "::ffff:1.1.1.1",
        "::ffff:8.8.8.8",
        "2001:db8::1",
        "example.com",
        "example.localhost.evil.net",
        "localhost.evil.net",
        "fe80::1",
        "0.0.0.1",
      ])
        assert.isFalse(isLoopback(host), host);
    });

    it("parses IPv6 groups with :: and an embedded IPv4 address", () => {
      assert.deepStrictEqual(ipv6Groups("::1"), [0, 0, 0, 0, 0, 0, 0, 1]);
      assert.deepStrictEqual(ipv6Groups("::ffff:127.0.0.1"), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
      assert.deepStrictEqual(ipv6Groups("2001:db8::1"), [0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
      assert.strictEqual(ipv6Groups("1.1.1.1"), null);
    });
  });

  it("does not wrap net when imported without the log variable, so the tests run unwrapped", () => {
    assert.isUndefined(process.env.BD_EGRESS_LOG);
  });

  it("blocks every connection off loopback in a child process, allow-listed or not, and records host, port and stack", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-egress-hook-"));
    const log = NodePath.join(dir, "hook.jsonl");
    const script = NodePath.join(dir, "try.mjs");
    NodeFS.writeFileSync(
      script,
      [
        'import * as http from "node:http";',
        'import * as https from "node:https";',
        'import * as net from "node:net";',
        'import dns from "node:dns";',
        'const fail = (p) => p.then(() => "ok", (e) => e.code);',
        "const get = (client, url) => new Promise((resolve, reject) => {",
        '  const r = client.get(url, (x) => { x.resume(); resolve("ok"); });',
        '  r.on("error", reject);',
        "});",
        "const positional = () => new Promise((resolve, reject) => {",
        '  const s = net.connect(443, "1.1.1.1");',
        '  s.on("connect", () => resolve("ok"));',
        '  s.on("error", reject);',
        "});",
        'const lookup = (host) => new Promise((resolve) => dns.lookup(host, (e) => resolve(e?.code ?? "ok")));',
        "console.log(JSON.stringify({",
        '  https: await fail(get(https, "https://example.com/")),',
        "  positional: await fail(positional()),",
        '  lookup: await lookup("example.com"),',
        '  promisedLookup: await dns.promises.lookup("example.com").then(() => "ok", (e) => e.code),',
        '  permitted: await fail(get(https, "https://example.invalid/")),',
        '  permittedLookup: await lookup("example.invalid"),',
        '  loopbackLookup: await lookup("localhost"),',
        '  loopback: await fail(get(http, "http://127.0.0.1:9/")).then((code) => code === "ECONNREFUSED" ? "refused by the OS" : code),',
        "}));",
      ].join("\n"),
    );
    try {
      const child = NodeChildProcess.spawnSync(
        process.execPath,
        [`--import=${new URL("./hook.mjs", import.meta.url).pathname}`, script],
        {
          env: { PATH: process.env.PATH, BD_EGRESS_LOG: log, BD_EGRESS_ALLOWED: "example.invalid" },
          encoding: "utf8",
          timeout: 20_000,
        },
      );
      assert.strictEqual(child.status, 0, child.stderr);
      assert.deepStrictEqual(JSON.parse(child.stdout.trim()), {
        https: "ECONNREFUSED",
        positional: "ECONNREFUSED",
        lookup: "ENOTFOUND",
        promisedLookup: "ENOTFOUND",
        permitted: "ECONNREFUSED",
        permittedLookup: "ENOTFOUND",
        loopbackLookup: "ok",
        loopback: "refused by the OS",
      });
      const records = NodeFS.readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepStrictEqual(
        records.map((record) => [record.kind, record.host ?? null, record.port ?? null]),
        [
          ["start", null, null],
          ["connect", "example.com", 443],
          ["connect", "1.1.1.1", 443],
          ["lookup", "example.com", null],
          ["lookup", "example.com", null],
          ["connect", "example.invalid", 443],
          ["lookup", "example.invalid", null],
        ],
      );
      const [start, https, positional, lookup, promised, permitted, permittedLookup] = records;
      assert.strictEqual(start.entry, script);
      assert.deepStrictEqual(start.allowed, ["example.invalid"]);
      assert.isTrue(https.refused);
      assert.isFalse(https.permitted);
      assert.isTrue(https.stack.some((frame: string) => frame.includes("try.mjs")));
      assert.isTrue(positional.refused);
      assert.isTrue(positional.stack.some((frame: string) => frame.includes("try.mjs")));
      assert.isTrue(lookup.refused);
      assert.isTrue(lookup.stack.some((frame: string) => frame.includes("try.mjs")));
      assert.isTrue(promised.stack.some((frame: string) => frame.includes("try.mjs")));
      // An allow-listed host is a permitted attempt, not a connection the test makes.
      assert.isTrue(permitted.refused);
      assert.isTrue(permitted.permitted);
      assert.isTrue(permittedLookup.permitted);
      assert.strictEqual(new Set(records.map((record) => record.pid)).size, 1);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
