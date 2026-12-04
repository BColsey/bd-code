// bd/specs/trace.md: the optional OTLP export. It has no endpoint of its own: the server passes
// the receiver the user typed in Settings, or builds nothing. The records are the span records of
// the local trace log, so what leaves the machine is what `bdcode trace show` prints.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpBody from "effect/http/HttpBody";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as OtlpExporter from "effect/observability/OtlpExporter";

import type { TraceLog } from "@bdcode/kit/trace/TraceLog";
import type { SpanRecord } from "@bdcode/kit/trace/records";

export const OTLP_TRACES_PATH = "/v1/traces";
/** How often buffered spans leave, and how many wait at the most. */
export const EXPORT_INTERVAL = "5 seconds";
export const MAX_BATCH_SIZE = 256;
export const SHUTDOWN_TIMEOUT = "3 seconds";

export class InvalidTraceReceiverError extends Schema.TaggedError<InvalidTraceReceiverError>()(
  "InvalidTraceReceiverError",
  { receiver: Schema.String },
) {
  override get message(): string {
    return "The trace export receiver must be an http or https URL.";
  }
}

const httpUrl = (raw: string): URL | null => {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
};

/** The receiver address as the setting holds it: blank, unusable, or an http(s) URL. */
export const parseReceiver = (raw: string | undefined): { readonly url: URL } | null => {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return null;
  const url = httpUrl(trimmed);
  if (url === null || url.username !== "" || url.password !== "") return null;
  return { url };
};

/** The address spans are posted to: the receiver's, with `/v1/traces` unless it already ends there. */
export const tracesUrl = (receiver: URL): URL => {
  const url = new URL(receiver.toString());
  if (!url.pathname.endsWith(OTLP_TRACES_PATH))
    url.pathname = `${url.pathname.replace(/\/$/, "")}${OTLP_TRACES_PATH}`;
  return url;
};

/** What the receiver is told about the sender: no user, no machine name, no environment id. */
export interface TraceResource {
  readonly serviceName?: string | undefined;
  readonly serviceVersion?: string | undefined;
}

const toEpochNanos = (iso: string): string => `${BigInt(Math.trunc(Date.parse(iso))) * 1_000_000n}`;

const KIND: Record<SpanRecord["kind"], number> = {
  internal: 1,
  server: 2,
  client: 3,
  producer: 4,
  consumer: 5,
};

const attributeValue = (value: unknown): Record<string, unknown> => {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number")
    return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
  return { stringValue: JSON.stringify(value) };
};

const attributes = (values: Readonly<Record<string, unknown>> | undefined) =>
  Object.entries(values ?? {}).map(([key, value]) => ({ key, value: attributeValue(value) }));

/** The first line is `Type: message`; the rest is the stack, when there is one. */
const describeCause = (
  cause: string | undefined,
): { readonly type: string; readonly message: string; readonly stack: string } => {
  if (cause === undefined) return { type: "Unknown", message: "", stack: "" };
  const [first = "", ...rest] = cause.split("\n");
  const separator = first.indexOf(": ");
  const type = separator === -1 ? "Error" : first.slice(0, separator);
  const message = separator === -1 ? first : first.slice(separator + 2);
  return { type, message, stack: rest.join("\n") };
};

const pad = (id: string, length: number) => id.padStart(length, "0");

/** One span record as OTLP/JSON, as `effect/observability` writes it for a live span. */
export const toOtlpSpan = (record: SpanRecord): Record<string, unknown> => {
  const events = (record.events ?? []).map((event) => ({
    name: event.name,
    timeUnixNano: toEpochNanos(event.time),
    attributes: attributes(event.attributes),
    droppedAttributesCount: 0,
  }));
  let status: Record<string, unknown> = { code: 0 };
  const attributes_ = attributes(record.attributes);
  if (record.exit === "Failure") {
    const cause = describeCause(record.cause);
    status = { code: 2, message: cause.message || cause.type };
    events.push({
      name: "exception",
      timeUnixNano: toEpochNanos(record.time),
      droppedAttributesCount: 0,
      attributes: [
        { key: "exception.type", value: { stringValue: cause.type } },
        { key: "exception.message", value: { stringValue: cause.message } },
        { key: "exception.stacktrace", value: { stringValue: cause.stack } },
      ],
    });
  } else if (record.exit === "Interrupted") {
    attributes_.push({ key: "effect.fiber.interrupted", value: { boolValue: true } });
  }
  return {
    traceId: pad(record.traceId, 32),
    spanId: pad(record.spanId, 16),
    ...(record.parentSpanId === undefined ? {} : { parentSpanId: pad(record.parentSpanId, 16) }),
    name: record.name,
    kind: KIND[record.kind],
    startTimeUnixNano: toEpochNanos(record.startTime),
    endTimeUnixNano: toEpochNanos(record.time),
    attributes: attributes_,
    droppedAttributesCount: 0,
    events,
    droppedEventsCount: 0,
    status,
    links: [],
    droppedLinksCount: 0,
  };
};

/** The OTLP/JSON traces payload for a batch of span records. */
export const toOtlpTraces = (
  records: ReadonlyArray<SpanRecord>,
  resource: TraceResource,
  scopeVersion: string,
): Record<string, unknown> => ({
  resourceSpans: [
    {
      resource: {
        attributes: [
          { key: "service.name", value: { stringValue: resource.serviceName ?? "bdcode" } },
          { key: "service.version", value: { stringValue: resource.serviceVersion ?? "dev" } },
          { key: "process.runtime.name", value: { stringValue: "nodejs" } },
          { key: "process.runtime.version", value: { stringValue: process.versions.node } },
        ],
      },
      scopeSpans: [
        {
          scope: { name: "bdcode", version: scopeVersion },
          spans: records.map(toOtlpSpan),
        },
      ],
    },
  ],
});

export interface TraceExport {
  /** The receiver as it was given, for the lifecycle record and the indicator. */
  readonly receiver: string;
  /** Receives every record of the trace log; the span records are what leaves. */
  readonly push: (records: ReadonlyArray<SpanRecord>) => void;
}

export interface TraceExportOptions {
  readonly receiver: string;
  readonly resource?: TraceResource | undefined;
}

/**
 * Batches span records and posts them as OTLP/JSON to the receiver's traces endpoint, every
 * five seconds and on close. A receiver that is refused disables the export for a minute rather
 * than retrying a failing host, as `OtlpExporter` does.
 */
export const makeTraceExport = Effect.fn("bdcode.otel.makeTraceExport")(function* (
  options: TraceExportOptions,
) {
  const parsed = parseReceiver(options.receiver);
  if (parsed === null) return yield* new InvalidTraceReceiverError({ receiver: options.receiver });
  const url = tracesUrl(parsed.url);
  const version = options.resource?.serviceVersion ?? "dev";
  const exporter = yield* OtlpExporter.make({
    url: url.toString(),
    headers: undefined,
    label: "bdcode-otlp-traces",
    exportInterval: EXPORT_INTERVAL,
    maxBatchSize: MAX_BATCH_SIZE,
    shutdownTimeout: SHUTDOWN_TIMEOUT,
    body: (records: ReadonlyArray<SpanRecord>) => [
      HttpBody.jsonUnsafe(toOtlpTraces(records, options.resource ?? {}, version)),
      Effect.void,
    ],
  });
  return {
    receiver: options.receiver.trim(),
    push: (records) => {
      for (const record of records) exporter.push(record);
    },
  } satisfies TraceExport;
});

/** The shared flusher registry the exporter registers on; provide it once per process. */
export const layerFlusher = OtlpExporter.layerFlusher;

export const TRACE_EXPORT_ON = "trace.export.on";
export const TRACE_EXPORT_OFF = "trace.export.off";
export const TRACE_EXPORT_INVALID = "trace.export.invalid";

/**
 * Follows the receiver setting while the server runs: an export exists exactly while the setting
 * is an http(s) URL, is released (and flushed) when the setting is cleared or changed, and is
 * never built for a blank or unusable value. Each change is a lifecycle record in the trace log.
 * The export lives in a child of the caller's scope, so a shutdown flushes it too.
 */
/** What the follower settled on after a value of the setting. */
export interface TraceExportState {
  /** The setting as written, or null while it is blank or unusable. */
  readonly receiver: string | null;
  /** The address spans go to, or null. */
  readonly url: string | null;
}

export const followReceiver = Effect.fn("bdcode.otel.followReceiver")(function* (options: {
  /** The setting's values, oldest first. */
  readonly receivers: Stream.Stream<string>;
  readonly traceLog: Pick<TraceLog, "addConsumer" | "lifecycle">;
  readonly resource?: TraceResource | undefined;
  /** Called after each value of the setting is applied, with what is in force now. */
  readonly onSettled?: ((state: TraceExportState) => Effect.Effect<void>) | undefined;
}) {
  const parent = yield* Scope.Scope;
  // A holder, so the stream's callback and the end of the stream see the same current export.
  const state: {
    current:
      | { readonly url: string; readonly receiver: string; readonly scope: Scope.Closeable }
      | undefined;
  } = { current: undefined };
  yield* Stream.runForEach(options.receivers, (raw) =>
    Effect.gen(function* () {
      const parsed = parseReceiver(raw);
      const nextUrl = parsed === null ? null : parsed.url.toString();
      if (nextUrl === (state.current?.url ?? null)) return;
      if (state.current !== undefined) {
        const previous = state.current;
        state.current = undefined;
        yield* Scope.close(previous.scope, Exit.void);
        yield* options.traceLog.lifecycle(TRACE_EXPORT_OFF, previous.receiver);
      }
      if (parsed === null) {
        if (raw.trim() !== "") yield* options.traceLog.lifecycle(TRACE_EXPORT_INVALID, raw);
        if (options.onSettled) yield* options.onSettled({ receiver: null, url: null });
        return;
      }
      const scope = yield* Scope.fork(parent, "sequential");
      const traceExport = yield* makeTraceExport({
        receiver: raw,
        ...(options.resource === undefined ? {} : { resource: options.resource }),
      }).pipe(Effect.provideService(Scope.Scope, scope));
      yield* options.traceLog
        .addConsumer(traceExport.push)
        .pipe(Effect.provideService(Scope.Scope, scope));
      state.current = { url: nextUrl!, receiver: traceExport.receiver, scope };
      yield* options.traceLog.lifecycle(TRACE_EXPORT_ON, parsed.url.host);
      if (options.onSettled)
        yield* options.onSettled({ receiver: traceExport.receiver, url: nextUrl! });
    }),
  );
  if (state.current !== undefined) yield* Scope.close(state.current.scope, Exit.void);
});
