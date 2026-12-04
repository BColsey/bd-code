// bd/specs/trace.md: the server's local trace log. A Logger for Warning and above, and a Tracer
// that keeps failed and slow spans, both written as records to one rotating file.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Tracer from "effect/Tracer";

import { makeAsyncRotatingFileSink } from "@t3tools/shared/logging";

import {
  encodeRecord,
  lifecycleRecord,
  logRecord,
  spanRecord,
  type LifecycleRecord,
  type SpanRecord,
  type TraceRecord,
} from "./records.ts";

export const TRACE_LOG_FILE = "trace.log";
/** 5 MiB a file; the current file and two rotated ones, 15 MiB at the most. */
export const DEFAULT_TRACE_LOG_BYTES = 5 * 1024 * 1024;
export const DEFAULT_TRACE_LOG_FILES = 2;
/** How long a record waits in memory before it is written. */
export const DEFAULT_BATCH_WINDOW_MS = 1_000;
/** Batches past this many records are written at once, whatever the window. */
const BATCH_RECORDS = 256;
/** The buffer never holds more than this; past it, records are dropped and the fact is logged. */
const MAX_BUFFERED_RECORDS = 10_000;

export interface TraceLogOptions {
  readonly filePath: string;
  readonly maxBytes?: number;
  readonly maxFiles?: number;
  readonly batchWindowMs?: number;
  /** A span that took at least this long is recorded; the default is the spec's 250 ms. */
  readonly slowSpanMs?: number;
}

/** A second reader of the span records, such as the OTLP export in `@bdcode/otel`. */
export type TraceConsumer = (records: ReadonlyArray<SpanRecord>) => void;

export interface TraceLog {
  readonly filePath: string;
  /** Log lines at Warning and above, as records. */
  readonly logger: Logger.Logger<unknown, void>;
  /** Spans that failed or were slow, as records. */
  readonly tracer: Tracer.Tracer;
  /** Adds a consumer for the lifetime of the current scope. It must not throw; a throw is ignored. */
  readonly addConsumer: (consumer: TraceConsumer) => Effect.Effect<void, never, Scope.Scope>;
  /** Writes a lifecycle record: the log opened, the export turned on or off. */
  readonly lifecycle: (event: string, detail?: string) => Effect.Effect<void>;
  /** Writes what is buffered now. */
  readonly flush: Effect.Effect<void>;
}

/** The span of the trace log: the native span plus a record when it ends failed or slow. */
class RecordedSpan extends Tracer.NativeSpan {
  private readonly push: (record: TraceRecord) => void;
  private readonly slowSpanMs: number | undefined;

  constructor(
    options: ConstructorParameters<typeof Tracer.NativeSpan>[0],
    push: (record: TraceRecord) => void,
    slowSpanMs: number | undefined,
  ) {
    super(options);
    this.push = push;
    this.slowSpanMs = slowSpanMs;
  }

  override end(endTime: bigint, exit: Parameters<Tracer.Span["end"]>[1]): void {
    super.end(endTime, exit);
    if (!this.sampled) return;
    const record = spanRecord({
      name: this.name,
      traceId: this.traceId,
      spanId: this.spanId,
      parent: this.parent,
      kind: this.kind,
      startTime: this.status._tag === "Ended" ? this.status.startTime : 0n,
      endTime,
      exit,
      attributes: this.attributes,
      events: this.events,
      slowSpanMs: this.slowSpanMs,
    });
    if (record !== null) this.push(record);
  }
}

// A consumer is a guest of the log: a throw is ignored, never written, never thrown on.
const callConsumer = (consumer: TraceConsumer, records: ReadonlyArray<SpanRecord>): void => {
  try {
    consumer(records);
  } catch {
    // Ignored on purpose.
  }
};

export const makeTraceLog = Effect.fn("trace.makeTraceLog")(function* (options: TraceLogOptions) {
  const sink = yield* makeAsyncRotatingFileSink({
    filePath: options.filePath,
    maxBytes: options.maxBytes ?? DEFAULT_TRACE_LOG_BYTES,
    maxFiles: options.maxFiles ?? DEFAULT_TRACE_LOG_FILES,
  });
  const writeSemaphore = yield* Semaphore.make(1);
  const flushRequests = yield* Queue.sliding<void>(1);
  const consumers = new Set<TraceConsumer>();

  let buffer: Array<TraceRecord> = [];
  let dropped = 0;
  let failureReported = false;

  const writeBuffered = Effect.gen(function* () {
    if (buffer.length === 0) return;
    const records = buffer;
    buffer = [];
    const spans = records.filter((record): record is SpanRecord => record.type === "span");
    for (const consumer of consumers) callConsumer(consumer, spans);
    const written = yield* sink.write(records.map(encodeRecord).join("")).pipe(Effect.result);
    if (written._tag === "Success") {
      if (failureReported) {
        failureReported = false;
        yield* Effect.logInfo("Trace log writes recovered.", {
          filePath: options.filePath,
          dropped,
        });
        dropped = 0;
      }
      return;
    }
    // Drop the batch rather than retry it into a growing backlog on a full disk.
    dropped += records.length;
    if (!failureReported) {
      failureReported = true;
      yield* Effect.logWarning(
        "Trace log could not be written; dropping records until it recovers.",
        {
          filePath: options.filePath,
          reason: String(written.failure),
        },
      );
    }
  });

  const flush = writeSemaphore
    .withPermits(1)(writeBuffered)
    .pipe(Effect.uninterruptible, Effect.withTracerEnabled(false));

  yield* Effect.addFinalizer(() => flush.pipe(Effect.ignore));
  yield* Effect.forkScoped(
    Queue.take(flushRequests).pipe(
      Effect.timeoutOption(`${options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS} millis`),
      Effect.andThen(flush),
      Effect.forever,
      Effect.withTracerEnabled(false),
    ),
  );

  const push = (record: TraceRecord): void => {
    if (buffer.length >= MAX_BUFFERED_RECORDS) {
      dropped += 1;
      return;
    }
    buffer.push(record);
    if (buffer.length >= BATCH_RECORDS) Queue.offerUnsafe(flushRequests, undefined);
    else if (buffer.length === 1) Queue.offerUnsafe(flushRequests, undefined);
  };

  const logger = Logger.make((options: Logger.Options<unknown>) => {
    const record = logRecord(options);
    if (record !== null) push(record);
  });
  const tracer = Tracer.make({
    span: (spanOptions) => new RecordedSpan(spanOptions, push, options.slowSpanMs),
  });

  return {
    filePath: options.filePath,
    logger,
    tracer,
    addConsumer: (consumer) =>
      Effect.acquireRelease(
        Effect.sync(() => consumers.add(consumer)),
        () => Effect.sync(() => consumers.delete(consumer)),
      ).pipe(Effect.asVoid),
    lifecycle: (event: string, detail?: string) =>
      Effect.sync(() => {
        const record: LifecycleRecord = lifecycleRecord(event, detail);
        push(record);
        Queue.offerUnsafe(flushRequests, undefined);
      }),
    flush,
  } satisfies TraceLog;
});

/** The log as a layer: the tracer replaces the native one, the logger joins the existing ones. */
export const layerTraceLog = (options: TraceLogOptions) =>
  Layer.unwrap(Effect.map(makeTraceLog(options), layerFromTraceLog));

/** The tracer and logger of a log that is already made, for a caller that keeps the handle. */
export const layerFromTraceLog = (traceLog: TraceLog) =>
  Layer.mergeAll(
    Layer.succeed(Tracer.Tracer, traceLog.tracer),
    Logger.layer([traceLog.logger], { mergeWithExisting: true }),
  );
