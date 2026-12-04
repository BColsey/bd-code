// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- real files and real time: the log is written by background fibers.
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";

import { lastRecords, readRecords, traceFiles } from "./read.ts";
import type { SpanRecord, TraceRecord } from "./records.ts";
import { layerTraceLog, makeTraceLog } from "./TraceLog.ts";

const layerTest = NodeServices.layer;
const tempLogFile = Effect.fn("tempLogFile")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bdcode-trace-" });
  return `${dir}/trace.log`;
});

describe("makeTraceLog", () => {
  it.live("rotates at the size limit and keeps only the files asked for", () =>
    Effect.gen(function* () {
      const filePath = yield* tempLogFile();
      const traceLog = yield* makeTraceLog({
        filePath,
        maxBytes: 2048,
        maxFiles: 2,
        batchWindowMs: 10,
      });
      for (let index = 0; index < 120; index += 1) {
        yield* traceLog.lifecycle(`event-${index}`, "x".repeat(96));
        if (index % 8 === 7) yield* traceLog.flush;
      }
      yield* traceLog.flush;
      const files = yield* traceFiles({ filePath, maxFiles: 2 });
      assert.deepStrictEqual(files, [`${filePath}.2`, `${filePath}.1`, filePath]);
      assert.isFalse(
        yield* FileSystem.FileSystem.pipe(Effect.flatMap((fs) => fs.exists(`${filePath}.3`))),
      );
      const { records, skipped } = yield* readRecords(files);
      assert.strictEqual(skipped, 0);
      // Only the newest files remain: the records left are consecutive and end at the last one.
      const indexes = records.map((record) =>
        record.type === "lifecycle" ? Number(eventOf(record).slice("event-".length)) : -1,
      );
      assert.isAbove(indexes[0] ?? 0, 0);
      assert.strictEqual(indexes.at(-1), 119);
      assert.deepStrictEqual(
        indexes,
        Array.from({ length: indexes.length }, (_, i) => (indexes[0] ?? 0) + i),
      );
      assert.isAtLeast(indexes.length, 16);
    }).pipe(Effect.provide(layerTest)),
  );

  it.live(
    "writes Warning logs, failed spans and, past the threshold, slow spans; nothing else",
    () =>
      Effect.gen(function* () {
        const filePath = yield* tempLogFile();
        const program = Effect.gen(function* () {
          yield* Effect.logInfo("not recorded: info");
          yield* Effect.logWarning("recorded: warning");
          yield* Effect.void.pipe(Effect.withSpan("Fast.op"));
          yield* Effect.die(new Error("boom token=abc")).pipe(
            Effect.withSpan("Failing.op"),
            Effect.exit,
          );
          yield* Effect.interrupt.pipe(Effect.withSpan("Interrupted.op"), Effect.exit);
        });
        yield* program.pipe(
          Effect.provide(layerTraceLog({ filePath, maxBytes: 1 << 20, batchWindowMs: 10 })),
          Effect.scoped,
        );
        // A success is "slow" from a lower threshold on: that is what `slow` records look like.
        yield* Effect.void.pipe(
          Effect.withSpan("Fast.op"),
          Effect.provide(
            layerTraceLog({ filePath, maxBytes: 1 << 20, batchWindowMs: 10, slowSpanMs: 0 }),
          ),
          Effect.scoped,
        );
        const { records } = yield* readRecords([filePath]);
        const names = records.map((record) =>
          record.type === "span" ? record.name : record.type === "log" ? record.message : "",
        );
        assert.notInclude(names, "Interrupted.op");
        assert.notInclude(names, "not recorded: info");
        assert.strictEqual(names.filter((name) => name === "Fast.op").length, 1);
        const warning = records.find((record) => record.type === "log");
        assert.isDefined(warning);
        assert.strictEqual(warning.message, "recorded: warning");
        const failed = records.find(
          (record): record is SpanRecord => record.type === "span" && record.name === "Failing.op",
        );
        assert.isDefined(failed);
        assert.strictEqual(failed.reason, "failed");
        assert.strictEqual(failed.exit, "Failure");
        assert.include(failed.cause ?? "", "boom token=<redacted>");
        const slow = records.find(
          (record): record is SpanRecord => record.type === "span" && record.name === "Fast.op",
        );
        assert.isDefined(slow);
        assert.strictEqual(slow.reason, "slow");
        assert.strictEqual(slow.exit, "Success");
        assert.isTrue(slow.durationMs >= 0);
        assert.match(slow.traceId, /^[0-9a-f]{32}$/);
      }).pipe(Effect.provide(layerTest)),
  );

  it.live("hands span records to a consumer until its scope closes", () =>
    Effect.gen(function* () {
      const filePath = yield* tempLogFile();
      const traceLog = yield* makeTraceLog({ filePath, maxBytes: 1 << 20, batchWindowMs: 10 });
      yield* Effect.addFinalizer(() => traceLog.flush);
      const received: Array<ReadonlyArray<SpanRecord>> = [];
      const tracer = Layer.succeed(Tracer.Tracer, traceLog.tracer);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* traceLog.addConsumer((spans) => {
            received.push(spans);
          });
          yield* Effect.die("x").pipe(Effect.withSpan("Inside.op"), Effect.exit);
          yield* traceLog.flush;
        }).pipe(Effect.provide(tracer)),
      );
      yield* Effect.die("y").pipe(
        Effect.withSpan("Outside.op"),
        Effect.exit,
        Effect.provide(tracer),
      );
      yield* traceLog.flush;
      assert.deepStrictEqual(
        received.flat().map((span) => span.name),
        ["Inside.op"],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.live.skipIf(process.getuid?.() === 0)(
    "a failing write drops the batch without failing the flush, and the log recovers",
    () =>
      Effect.gen(function* () {
        const filePath = yield* tempLogFile();
        const traceLog = yield* makeTraceLog({ filePath, maxBytes: 1 << 20, batchWindowMs: 10 });
        yield* traceLog.lifecycle("before");
        yield* traceLog.flush;
        NodeFS.chmodSync(filePath, 0o400);
        try {
          yield* traceLog.lifecycle("lost-1");
          yield* traceLog.flush;
          yield* traceLog.lifecycle("lost-2");
          yield* traceLog.flush;
        } finally {
          NodeFS.chmodSync(filePath, 0o600);
        }
        yield* traceLog.lifecycle("after");
        yield* traceLog.flush;
        const { records } = yield* readRecords([filePath]);
        assert.deepStrictEqual(
          records.map((record) => (record.type === "lifecycle" ? record.event : record.type)),
          ["before", "after"],
        );
      }).pipe(Effect.provide(layerTest)),
  );
});

const eventOf = (record: TraceRecord) => (record as { type: "lifecycle"; event: string }).event;

describe("lastRecords", () => {
  it("takes the last n, or all for a negative n", () => {
    const records = Array.from({ length: 5 }, (_, index) => ({
      type: "lifecycle" as const,
      time: "",
      event: String(index),
    }));
    assert.deepStrictEqual(lastRecords(records, 2).map(eventOf), ["3", "4"]);
    assert.strictEqual(lastRecords(records, -1).length, 5);
  });
});
