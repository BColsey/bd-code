// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- the egress proof runs a child Node process under the real hook.
import * as NodeChildProcess from "node:child_process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assert, describe, it } from "@effect/vitest";
import type { TraceRecord } from "@bdcode/kit/trace/records";
import { readRecords } from "@bdcode/kit/trace/read";
import * as Effect from "effect/Effect";

import { load } from "../../../bd/egress-test/analyze.ts";
import { ALLOWED_VARIABLE, LOG_VARIABLE } from "../../../bd/egress-test/hook.mjs";

/**
 * bd/specs/trace.md, rule 1: with no receiver set the server opens no connection for traces; with
 * a receiver, every attempt goes to that host. The child runs the real trace log and the real
 * `followReceiver`, under the egress hook, which refuses and records every off-loopback attempt.
 */
const here = NodeURL.fileURLToPath(new URL(".", import.meta.url));
const hook = NodePath.resolve(here, "../../../bd/egress-test/hook.mjs");
const program = NodePath.resolve(here, "../test/exportProgram.ts");
const RECEIVER = {
  host: "otel.example.invalid",
  url: "https://otel.example.invalid:4318",
  port: 4318,
};

interface Run {
  readonly dir: string;
  readonly hookLog: string;
  readonly traceLog: string;
  readonly output: string;
  readonly code: number | null;
  readonly done: string;
}

/** Starts the fixture under the hook and waits for it to exit. */
async function run(receiver: string | undefined): Promise<Run> {
  const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bdcode-otel-egress-"));
  const hookLog = NodePath.join(dir, "hook.jsonl");
  const traceLog = NodePath.join(dir, "trace.log");
  const done = NodePath.join(dir, "done");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    [LOG_VARIABLE]: hookLog,
    [ALLOWED_VARIABLE]: "",
    BD_TEST_TRACE_LOG: traceLog,
    BD_TEST_DONE: done,
    ...(receiver === undefined ? {} : { BD_TEST_RECEIVER: receiver }),
    NODE_OPTIONS: `--import=${hook}`,
  };
  const child = NodeChildProcess.spawn(process.execPath, [program], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (data) => (output += String(data)));
  child.stderr.on("data", (data) => (output += String(data)));
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return {
    dir,
    hookLog,
    traceLog,
    output,
    code,
    done: NodeFS.existsSync(done) ? NodeFS.readFileSync(done, "utf8") : "missing",
  };
}

/** The run's hook log as the egress analyzer reads it, and the trace log the fixture wrote. */
const inspect = Effect.fn("inspect")(function* (run: Run) {
  const analysis = yield* load({
    hook: run.hookLog,
    proxy: `${run.hookLog}.proxy`,
    setting: "off",
  });
  const { records } = yield* readRecords([run.traceLog]);
  return { analysis, records };
});

const nameOf = (record: TraceRecord) =>
  "name" in record ? record.name : "message" in record ? record.message : record.event;

describe("the egress hook over the trace export", () => {
  it.live("with no receiver set, the trace log is written and nothing leaves the machine", () =>
    Effect.gen(function* () {
      const run_ = yield* Effect.promise(() => run(undefined));
      try {
        assert.strictEqual(run_.done, "ok", run_.output);
        assert.strictEqual(run_.code, 0, run_.output);
        const { analysis, records } = yield* inspect(run_);
        // The hook reached the child (its start record is there) and saw no connection or lookup.
        assert.isAtLeast(analysis.processes.length, 1);
        assert.deepStrictEqual(analysis.attempts, []);
        const names = records.map(nameOf);
        assert.include(names, "Failing.op");
        assert.include(names, "BD_TEST_WARNING token=<redacted>");
        assert.notInclude(names, "trace.export.on");
      } finally {
        NodeFS.rmSync(run_.dir, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("with a receiver set, the export attempts that host and no other", () =>
    Effect.gen(function* () {
      const run_ = yield* Effect.promise(() => run(RECEIVER.url));
      try {
        assert.strictEqual(run_.done, "ok", run_.output);
        assert.strictEqual(run_.code, 0, run_.output);
        const { analysis, records } = yield* inspect(run_);
        assert.isAtLeast(analysis.processes.length, 1);
        assert.isAtLeast(analysis.attempts.length, 1);
        for (const attempt of analysis.attempts) {
          assert.strictEqual(attempt.host, RECEIVER.host);
          assert.strictEqual(attempt.port, RECEIVER.port);
        }
        const lifecycle = records.flatMap((record) =>
          record.type === "lifecycle" ? [`${record.event} ${record.detail ?? ""}`] : [],
        );
        assert.deepStrictEqual(lifecycle, [
          `trace.export.on ${RECEIVER.host}:${String(RECEIVER.port)}`,
        ]);
      } finally {
        NodeFS.rmSync(run_.dir, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
