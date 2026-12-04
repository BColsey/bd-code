// bd/specs/trace.md: the program the egress proof runs under the egress hook (bd/egress-test/
// hook.mjs). It writes a trace log exactly as the server does, follows the receiver setting from
// BD_TEST_RECEIVER through the same function the server uses, records a warning and a failed span,
// flushes, and exits. With no receiver, nothing is built; with one, the export tries to post.
import * as NodeFS from "node:fs";
import { FetchHttpClient } from "effect/http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeTraceLog } from "@bdcode/kit/trace/TraceLog";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";

import { followReceiver, layerFlusher, TRACE_EXPORT_ON } from "../src/TraceExport.ts";

const traceLogPath = process.env.BD_TEST_TRACE_LOG!;
const receiver = process.env.BD_TEST_RECEIVER ?? "";
const done = process.env.BD_TEST_DONE!;

const TraceLog = Context.Reference<ReturnType<typeof makeTraceLog>["Type"]>("fixture/TraceLog");

/** The server's composition: the log's tracer and logger for the program, and a handle to both. */
const layerTrace = Layer.unwrap(
  Effect.gen(function* () {
    const traceLog = yield* makeTraceLog({ filePath: traceLogPath, batchWindowMs: 10 });
    yield* Effect.addFinalizer(() => traceLog.flush);
    return Layer.mergeAll(
      Layer.succeed(TraceLog, traceLog),
      Layer.succeed(Tracer.Tracer, traceLog.tracer),
      Logger.layer([traceLog.logger], { mergeWithExisting: true }),
    );
  }),
).pipe(Layer.provide(NodeServices.layer));

const program = Effect.gen(function* () {
  const traceLog = yield* TraceLog;
  // As in the server: the follower runs beside the program, and the setting has one value. The
  // records are written once the export is on, as a running server would after the user saves.
  const ready = yield* Deferred.make<void>();
  yield* Effect.forkScoped(
    followReceiver({
      receivers: Stream.make(receiver).pipe(Stream.concat(Stream.fromEffect(Effect.never))),
      traceLog: {
        addConsumer: traceLog.addConsumer,
        lifecycle: (event, detail) =>
          traceLog
            .lifecycle(event, detail)
            .pipe(
              Effect.andThen(
                event === TRACE_EXPORT_ON ? Deferred.succeed(ready, undefined) : Effect.void,
              ),
            ),
      },
    }),
  );
  if (receiver.trim() !== "") yield* Deferred.await(ready);
  yield* Effect.logWarning("BD_TEST_WARNING token=abc");
  yield* Effect.die("boom token=abc").pipe(Effect.withSpan("Failing.op"), Effect.exit);
  yield* traceLog.flush;
}).pipe(
  Effect.provide(layerTrace),
  Effect.provide(Layer.mergeAll(FetchHttpClient.layer, layerFlusher)),
  Effect.scoped,
);

Effect.runPromise(program).then(
  () => NodeFS.writeFileSync(done, "ok"),
  (error: unknown) => {
    NodeFS.writeFileSync(done, `error: ${String(error)}`);
    process.exitCode = 1;
  },
);
