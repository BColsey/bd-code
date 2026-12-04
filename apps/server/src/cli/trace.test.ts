// @effect-diagnostics nodeBuiltinImport:off -- the tests write a home with a trace log; the tail test follows it from a child process.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Command } from "effect/cli";
import * as TestConsole from "effect/testing/TestConsole";

import {
  decodeRecord,
  encodeRecord,
  lifecycleRecord,
  type TraceRecord,
} from "@bdcode/kit/trace/records";

import { cli } from "../binCli.ts";
import { redactHome } from "./trace.ts";

const cliPath = NodeURL.fileURLToPath(new URL("../bin.ts", import.meta.url));

const oldest: TraceRecord = { type: "lifecycle", time: "2026-12-04T09:00:00.000Z", event: "a" };
const old: TraceRecord = { type: "lifecycle", time: "2026-12-04T09:00:01.000Z", event: "b" };
const warning: TraceRecord = {
  type: "log",
  time: "2026-12-04T10:00:00.000Z",
  level: "Warning",
  fiber: 7,
  message: "provider slow",
  cause: "Error: timeout token=abc\n    at run (run.ts:1:1)",
};
const failed: TraceRecord = {
  type: "span",
  time: "2026-12-04T10:00:01.000Z",
  startTime: "2026-12-04T10:00:00.500Z",
  durationMs: 500,
  name: "Thread.run",
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  kind: "server",
  exit: "Failure",
  reason: "failed",
  cause: "Error: refused",
  attributes: { thread_id: "t1" },
};

/**
 * A home whose trace log has one rotated file and a current file that ends with a foreign line and
 * a torn one.
 */
const fixture = Effect.fn("fixture")(function* () {
  const root = yield* Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bdcode-trace-cli-")),
  );
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
  );
  const logs = NodePath.join(root, "userdata", "logs");
  yield* Effect.promise(() => NodeFSP.mkdir(logs, { recursive: true }));
  yield* Effect.promise(() =>
    NodeFSP.writeFile(
      NodePath.join(logs, "trace.log.1"),
      `${encodeRecord(oldest)}${encodeRecord(old)}`,
    ),
  );
  yield* Effect.promise(() =>
    NodeFSP.writeFile(
      NodePath.join(logs, "trace.log"),
      `${encodeRecord(warning)}${encodeRecord(failed)}not a record\n{"type":"lifecy`,
    ),
  );
  return { root, logs, current: NodePath.join(logs, "trace.log") };
});

const layerCli = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  TestConsole.layer,
);

const runCli = (args: ReadonlyArray<string>) =>
  Command.runWith(cli, { version: "0.0.0" })(args).pipe(Effect.provide(layerCli));

const logLines = Effect.map(TestConsole.logLines, (lines) => lines.map(String));
const errorLines = Effect.map(TestConsole.errorLines, (lines) => lines.map(String));

describe("bdcode trace", () => {
  it.effect("show prints the latest records of the current and rotated files, oldest first", () =>
    Effect.gen(function* () {
      const setup = yield* fixture();
      yield* runCli(["trace", "show", "--base-dir", setup.root, "--lines", "3"]);
      assert.strictEqual(
        (yield* logLines).join("\n"),
        [
          "2026-12-04T09:00:01.000Z EVENT  b",
          "2026-12-04T10:00:00.000Z WARNING provider slow",
          "      Error: timeout token=abc",
          "          at run (run.ts:1:1)",
          "2026-12-04T10:00:01.000Z SPAN Thread.run 500ms Failure (failed)",
          '      {"thread_id":"t1"}',
          "      Error: refused",
        ].join("\n"),
      );
      assert.deepStrictEqual(yield* errorLines, ["(1 unreadable line(s) skipped)"]);
    }),
  );

  it.effect("show --lines -1 prints the rotated records first, as stored with --json", () =>
    Effect.gen(function* () {
      const setup = yield* fixture();
      yield* runCli(["trace", "show", "--base-dir", setup.root, "--json", "--lines", "-1"]);
      const lines = yield* logLines;
      assert.strictEqual(lines.length, 4);
      assert.deepStrictEqual(
        yield* Effect.forEach(lines, (line) =>
          Effect.map(decodeRecord(line), (record) => record.type),
        ),
        ["lifecycle", "lifecycle", "log", "span"],
      );
      assert.deepStrictEqual(yield* decodeRecord(lines[2]!), warning);
    }),
  );

  it.effect("show says so when there is no log yet", () =>
    Effect.gen(function* () {
      const setup = yield* fixture();
      yield* runCli(["trace", "show", "--base-dir", NodePath.join(setup.root, "elsewhere")]);
      assert.deepStrictEqual(yield* logLines, [
        `No trace log at ${setup.root}/elsewhere/userdata/logs/trace.log. BD Code writes it while the server runs.`,
      ]);
    }),
  );

  it.effect("export writes every record, oldest first, under a header", () =>
    Effect.gen(function* () {
      const setup = yield* fixture();
      const out = NodePath.join(setup.root, "share.ndjson");
      yield* runCli(["trace", "export", "--base-dir", setup.root, "--out", out]);
      const lines = (yield* Effect.promise(() => NodeFSP.readFile(out, "utf8"))).trim().split("\n");
      const header = JSON.parse(lines[0]!) as { type: string; records: number; source: string };
      assert.strictEqual(header.type, "bdcode-trace-export");
      assert.strictEqual(header.records, 4);
      assert.strictEqual(header.source, `${setup.logs}/trace.log`);
      assert.deepStrictEqual(
        yield* Effect.forEach(lines.slice(1), (line) =>
          Effect.map(decodeRecord(line), (record) => record.type),
        ),
        ["lifecycle", "lifecycle", "log", "span"],
      );
      assert.include((yield* logLines).join("\n"), "Wrote 4 record(s)");
    }),
  );

  it("redactHome replaces the home folder and nothing else", () => {
    const redact = redactHome("/home/ben");
    assert.strictEqual(
      redact("/home/ben/.bdcode/userdata/logs/trace.log"),
      "~/.bdcode/userdata/logs/trace.log",
    );
    assert.strictEqual(redact("/home/benedict/x"), "/home/benedict/x");
    assert.strictEqual(redact("/home/ben"), "~");
    assert.strictEqual(redactHome("C:\\Users\\ben")("C:\\Users\\ben\\.bdcode"), "~\\.bdcode");
    assert.strictEqual(redactHome("")("/home/ben"), "/home/ben");
  });

  it.live("tail prints the latest records, then new ones as they are written, until Ctrl-C", () =>
    Effect.gen(function* () {
      const setup = yield* fixture();
      const child = NodeChildProcess.spawn(
        process.execPath,
        [cliPath, "trace", "tail", "--base-dir", setup.root, "--lines", "1"],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      let closed: Promise<number | null> | undefined;
      const close = () =>
        (closed ??= new Promise<number | null>((resolve) => child.once("close", resolve)));
      const waitFor = (predicate: () => boolean) =>
        Effect.callback<void>((resume) => {
          const check = () => {
            if (predicate()) resume(Effect.void);
          };
          child.stdout.on("data", (data) => {
            stdout += String(data);
            check();
          });
          child.stderr.on("data", (data) => {
            stderr += String(data);
            check();
          });
          child.once("close", (code) =>
            resume(Effect.die(new Error(`exited early with ${String(code)}: ${stdout}${stderr}`))),
          );
          check();
        });
      yield* waitFor(() => stdout.includes("SPAN Thread.run 500ms Failure (failed)"));
      assert.notInclude(stdout, "provider slow");
      yield* waitFor(() => stderr.includes("Following "));
      yield* Effect.promise(() =>
        NodeFSP.appendFile(setup.current, encodeRecord(lifecycleRecord("written-later"))),
      );
      yield* waitFor(() => stdout.includes("EVENT  written-later"));
      child.kill("SIGINT");
      const code = yield* Effect.promise(() => close());
      assert.isTrue(code === 130 || code === null);
      assert.notInclude(stdout, "EVENT  a\n");
    }),
  );
});
