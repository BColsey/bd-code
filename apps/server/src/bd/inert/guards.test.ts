// @effect-diagnostics nodeBuiltinImport:off -- The guards patch Node's builtins; the test calls them as the server's dependencies would, and every path is inside a temporary home or beside it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { LEDGER_FILE, readLedgerFile } from "@bdcode/kit/inert/shared";
import * as Ledger from "./ledger.ts";
import { installNetworkGuard, selfTestNetworkGuard } from "./networkGuard.ts";
import { installProcessGuard, REFUSED_CODE, selfTestProcessGuard } from "./processGuard.ts";
import { installFileGuard, removeUnguarded, selfTestFileGuard } from "./fileGuard.ts";

const withHome = async <A>(use: (home: string, outside: string) => A | Promise<A>): Promise<A> => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-inert-guards-"));
  const home = NodePath.join(root, "home");
  const outside = NodePath.join(root, "outside");
  NodeFS.mkdirSync(home);
  NodeFS.mkdirSync(outside);
  try {
    return await use(home, outside);
  } finally {
    // The root is outside the home, so once the guards are installed only the unguarded remove works.
    removeUnguarded(root);
  }
};

/** Every guard installed in one process stays installed; the suite runs once, in this order. */
const installAll = (home: string) => {
  Ledger.open(NodePath.join(home, "userdata", "logs", LEDGER_FILE));
  installFileGuard(home);
  installProcessGuard();
  installNetworkGuard(home);
};

const errorCode = (error: unknown): unknown => (error as { code?: unknown } | undefined)?.code;

describe("the inert mode's guards", () => {
  it("prove themselves on this runtime, and record their own refusals", () => async () =>
    withHome((home) =>
      Effect.gen(function* () {
        installAll(home);
        yield* Effect.promise(() => selfTestProcessGuard());
        yield* Effect.promise(() => selfTestFileGuard(home));
        yield* Effect.promise(() => selfTestNetworkGuard());
        const entries = Ledger.ledger().entries();
        assert.isTrue(
          entries.length > 20,
          `expected the self-tests to record, got ${entries.length}`,
        );
        assert.isTrue(entries.every((entry) => entry.phase === "self-test"));
        assert.includeDeepMembers(
          [...new Set(entries.map((entry) => entry.kind))],
          ["process", "filesystem", "network"],
        );
        // The self-test's own targets outside the home are gone, and nothing was left inside either.
        const outside = NodePath.dirname(home);
        assert.deepEqual(
          NodeFS.readdirSync(outside).filter((name) => name.startsWith("bd-inert-selftest-")),
          [],
        );
        assert.deepEqual(
          NodeFS.readdirSync(NodePath.join(home, "userdata", "logs")).filter((name) =>
            name.startsWith(".bd-inert-selftest"),
          ),
          [],
        );
        // The ledger file is inside the home and holds every entry.
        const written = readLedgerFile(
          NodeFS.readFileSync(NodePath.join(home, "userdata", "logs", LEDGER_FILE), "utf8"),
        );
        assert.strictEqual(written.length, entries.length);
      }).pipe(Effect.runPromise),
    ));

  it("refuse a process start in every form, and a file written or removed outside the home", () =>
    async () =>
      withHome((home, outside) => {
        installAll(home);
        Ledger.ledger().setPhase("run");
        const before = Ledger.ledger().entries().length;
        const target = NodePath.join(outside, "target.txt");
        NodeFS.writeFileSync(target, "keep");
        assert.strictEqual(NodeFS.readFileSync(target, "utf8"), "keep");

        const thrown = (attempt: () => void): unknown => {
          try {
            attempt();
            return undefined;
          } catch (error) {
            return error;
          }
        };
        const child = NodeChildProcess.spawnSync("true", [], { stdio: "ignore" });
        assert.isNotNull(child.error);
        assert.strictEqual(errorCode(child.error), "EACCES");
        assert.strictEqual(
          errorCode(thrown(() => NodeChildProcess.execFileSync("true", [], { stdio: "ignore" }))),
          "EACCES",
        );
        const refusalCode = (attempt: () => void) => errorCode(thrown(attempt));
        assert.strictEqual(
          refusalCode(() => NodeFS.writeFileSync(target, "changed")),
          REFUSED_CODE,
        );
        assert.strictEqual(
          refusalCode(() => NodeFS.rmSync(outside, { recursive: true })),
          REFUSED_CODE,
        );
        assert.strictEqual(
          refusalCode(() => NodeFS.renameSync(target, NodePath.join(outside, "moved.txt"))),
          REFUSED_CODE,
        );
        assert.strictEqual(NodeFS.readFileSync(target, "utf8"), "keep");

        const inside = NodePath.join(home, "userdata", "inside.txt");
        NodeFS.writeFileSync(inside, "allowed");
        assert.strictEqual(NodeFS.readFileSync(inside, "utf8"), "allowed");

        const recorded = Ledger.ledger().entries().slice(before);
        const kinds = new Set(recorded.map((entry) => entry.kind));
        assert.includeDeepMembers([...kinds], ["process", "filesystem"]);
        assert.isTrue(recorded.every((entry) => entry.phase === "run"));
        assert.isTrue(
          recorded.some((entry) => entry.kind === "process" && entry.target === "true"),
        );
        assert.isTrue(
          recorded.some((entry) => entry.kind === "filesystem" && entry.target === target),
        );
      }));

  it("refuse a connection off loopback and a Unix socket outside the home, and pass loopback through", () =>
    async () =>
      withHome((home, outside) => {
        installAll(home);
        Ledger.ledger().setPhase("run");
        const before = Ledger.ledger().entries().length;

        const refused = (connect: () => Promise<unknown>) =>
          connect().then(
            (error) => {
              assert.strictEqual(errorCode(error), "ECONNREFUSED");
              return undefined;
            },
            (error: unknown) => assert.strictEqual(errorCode(error), "ECONNREFUSED"),
          );
        const refusedLookup = () =>
          new Promise<unknown>((resolve) =>
            NodeNet.connect({ port: 443, host: "example.com" }).once("error", resolve),
          );

        return (async () => {
          await refused(() => refusedLookup());
          await refused(
            () =>
              new Promise((resolve) => {
                NodeNet.connect({ port: 9, host: "203.0.113.1" }).once("error", resolve);
              }),
          );
          await refused(
            () =>
              new Promise((resolve) => {
                NodeNet.connect(NodePath.join(outside, "some.sock")).once("error", resolve);
              }),
          );

          // Loopback stays open: a listener on it is reached and nothing is recorded.
          const port = await new Promise<number>((resolve) => {
            const server = NodeNet.createServer();
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              resolve(typeof address === "object" && address !== null ? address.port : 0);
            });
          });
          await new Promise<void>((resolve, reject) => {
            const socket = NodeNet.connect({ port, host: "127.0.0.1" });
            socket.once("connect", () => {
              socket.destroy();
              resolve();
            });
            socket.once("error", reject);
          });

          const recorded = Ledger.ledger().entries().slice(before);
          assert.isTrue(
            recorded.every((entry) => entry.kind === "network" && entry.phase === "run"),
          );
          assert.deepStrictEqual(
            recorded.map((entry) => entry.target).sort(),
            ["203.0.113.1:9", "example.com:443", NodePath.join(outside, "some.sock")].sort(),
          );
        })();
      }));

  it("keep the guards installed once, however many times install runs", () => async () =>
    withHome((home) => {
      installAll(home);
      const prototype = NodeChildProcess.ChildProcess.prototype as unknown as Record<
        PropertyKey,
        unknown
      >;
      const spawn = prototype.spawn;
      installProcessGuard();
      assert.strictEqual(prototype.spawn, spawn);
    }));
});
