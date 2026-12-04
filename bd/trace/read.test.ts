// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- the follow reads a file another fiber appends to, in real time.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as FileSystem from "effect/FileSystem";

import { followTraceLog, lastRecords, readRecords, renderRecord, traceFiles } from "./read.ts";
import { encodeRecord, lifecycleRecord, type TraceRecord } from "./records.ts";

const layerTest = NodeServices.layer;
const line = (event: string) => encodeRecord(lifecycleRecord(event));
const eventOf = (record: TraceRecord) => (record as { type: "lifecycle"; event: string }).event;

describe("reading the trace log", () => {
  it.live("lists the rotated files oldest first and skips a torn last line", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bdcode-trace-read-" });
      const filePath = `${dir}/trace.log`;
      yield* fs.writeFileString(`${filePath}.1`, `${line("a")}${line("b")}`);
      yield* fs.writeFileString(filePath, `${line("c")}{"type":"lifecy`);
      const files = yield* traceFiles({ filePath, maxFiles: 2 });
      assert.deepStrictEqual(files, [`${filePath}.1`, filePath]);
      const { records, skipped } = yield* readRecords(files);
      assert.deepStrictEqual(
        records.map((record) => (record.type === "lifecycle" ? eventOf(record) : "")),
        ["a", "b", "c"],
      );
      assert.strictEqual(skipped, 0);
      assert.deepStrictEqual(
        lastRecords(records, 2).map((record) =>
          record.type === "lifecycle" ? eventOf(record) : "",
        ),
        ["b", "c"],
      );
      const third = records[2];
      assert.isDefined(third);
      assert.match(renderRecord(third), /^\S+ EVENT  c$/);
    }).pipe(Effect.provide(layerTest)),
  );

  it.live("tail follows the file through a rotation until interrupted", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bdcode-trace-tail-" });
      const filePath = `${dir}/trace.log`;
      yield* fs.writeFileString(filePath, line("before"));
      const opened = yield* Deferred.make<void>();
      const seen = yield* Queue.unbounded<string>();
      const follow = yield* Effect.forkScoped(
        followTraceLog({
          filePath,
          from: "end",
          pollMs: 20,
          onOpen: () => Deferred.succeed(opened, undefined).pipe(Effect.asVoid),
          onRecords: (records) =>
            Effect.forEach(records, (record) =>
              Queue.offer(seen, record.type === "lifecycle" ? eventOf(record) : "?"),
            ),
        }),
      );
      yield* Deferred.await(opened);
      // A complete line, then half of another: the torn line waits for its end.
      yield* fs.writeFileString(filePath, `${line("one")}${line("two").slice(0, -2)}`, {
        flag: "a",
      });
      assert.strictEqual(yield* Queue.take(seen), "one");
      assert.strictEqual(yield* Queue.size(seen), 0);
      // The rest of the torn line, then a rotation: the old file moves aside and a new one starts.
      yield* fs.writeFileString(filePath, line("two").slice(-2), { flag: "a" });
      assert.strictEqual(yield* Queue.take(seen), "two");
      yield* fs.rename(filePath, `${filePath}.1`);
      yield* fs.writeFileString(filePath, line("after-rotation"));
      assert.strictEqual(yield* Queue.take(seen), "after-rotation");
      yield* Fiber.interrupt(follow).pipe(Effect.exit);
      yield* fs.writeFileString(filePath, line("never-seen"), { flag: "a" });
      assert.strictEqual(yield* Queue.size(seen), 0);
    }).pipe(Effect.provide(layerTest)),
  );
});
