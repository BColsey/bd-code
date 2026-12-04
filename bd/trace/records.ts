// bd/specs/trace.md: the records of the local trace log, one JSON object a line.
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";

/** A span is recorded when it failed, or took at least this long. */
export const SLOW_SPAN_MS = 250;
/** Strings in a record are cut here; causes keep more, since a stack is the point. */
const MAX_TEXT = 1024;
const MAX_CAUSE = 8192;
const MAX_DEPTH = 4;
const MAX_KEYS = 64;
const MAX_ITEMS = 32;

export const TraceAttributes = Schema.Record(Schema.String, Schema.Unknown);
export type TraceAttributes = typeof TraceAttributes.Type;

export const SpanRecord = Schema.Struct({
  type: Schema.Literal("span"),
  /** When the span ended. */
  time: Schema.String,
  startTime: Schema.String,
  durationMs: Schema.Number,
  name: Schema.String,
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.optionalKey(Schema.String),
  kind: Schema.Literals(["internal", "server", "client", "producer", "consumer"]),
  exit: Schema.Literals(["Success", "Failure", "Interrupted"]),
  /** Why the record exists: it failed, or it was slow. */
  reason: Schema.Literals(["failed", "slow"]),
  cause: Schema.optionalKey(Schema.String),
  attributes: Schema.optionalKey(TraceAttributes),
  events: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        time: Schema.String,
        attributes: Schema.optionalKey(TraceAttributes),
      }),
    ),
  ),
});
export type SpanRecord = typeof SpanRecord.Type;

export const LogRecord = Schema.Struct({
  type: Schema.Literal("log"),
  time: Schema.String,
  level: Schema.String,
  fiber: Schema.Number,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.String),
  attributes: Schema.optionalKey(TraceAttributes),
  /** The span the line was written in. */
  span: Schema.optionalKey(
    Schema.Struct({
      name: Schema.String,
      traceId: Schema.String,
      spanId: Schema.String,
    }),
  ),
});
export type LogRecord = typeof LogRecord.Type;

export const LifecycleRecord = Schema.Struct({
  type: Schema.Literal("lifecycle"),
  time: Schema.String,
  event: Schema.String,
  detail: Schema.optionalKey(Schema.String),
});
export type LifecycleRecord = typeof LifecycleRecord.Type;

export const TraceRecord = Schema.Union([SpanRecord, LogRecord, LifecycleRecord]);
export type TraceRecord = typeof TraceRecord.Type;

const SECRET_KEY =
  /authorization|token|secret|password|passwd|api[-_]?key|cookie|session|credential|private[-_]?key|signature/i;
/** A secret-looking `key=value` in free text or in a query string; the value ends at a delimiter. */
const SECRET_ASSIGNMENT =
  /\b(access_token|token|api_key|apikey|key|secret|password|signature|sig)=([^\s&"'<>,;)]+)/gi;
const USERINFO = /:\/\/[^\s/@:]+:[^\s/@]+@/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/=]+/g;

/**
 * Credentials that can sit in text: URL userinfo, secret-looking `key=value` pairs, and bearer or
 * basic credentials. Everything else is left as written.
 */
export const redactText = (text: string, max = MAX_TEXT): string => {
  const redacted = text
    .replace(USERINFO, "://<redacted>@")
    .replace(SECRET_ASSIGNMENT, "$1=<redacted>");
  const trimmed = redacted.length > max ? `${redacted.slice(0, max)}…` : redacted;
  return trimmed.replace(BEARER, "$1 <redacted>");
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Attributes as they are written: primitives, bounded in size and depth, secrets removed. */
export const normalizeValue = (value: unknown, depth = 0): unknown => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return redactText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  if (value instanceof Error)
    return {
      name: value.name,
      message: redactText(value.message),
      stack: redactText(value.stack ?? "", MAX_CAUSE),
    };
  if (typeof value === "function") return "[Function]";
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? `[Array(${value.length})]` : "[Object]";
  if (Array.isArray(value))
    return value.slice(0, MAX_ITEMS).map((item) => normalizeValue(item, depth + 1));
  if (isPlainObject(value)) return normalizeObject(value, depth);
  return redactText(String(value));
};

const normalizeObject = (value: Record<string, unknown>, depth = 0): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, MAX_KEYS)) {
    out[redactText(key, 128)] = SECRET_KEY.test(key)
      ? "<redacted>"
      : normalizeValue(item, depth + 1);
  }
  return out;
};

export const normalizeAttributes = (value: unknown): TraceAttributes =>
  isPlainObject(value) ? normalizeObject(value) : { value: normalizeValue(value) };

/** The error messages and stacks of a cause, redacted; empty for an interrupt-only cause. */
export const describeCause = (cause: Cause.Cause<unknown>): string | undefined => {
  if (Cause.hasInterruptsOnly(cause)) return undefined;
  const errors = Cause.prettyErrors(cause).slice(0, 8);
  if (errors.length === 0) return undefined;
  return redactText(
    errors
      .map((error) => `${error.name}: ${error.message}\n${error.stack ?? ""}`.trim())
      .join("\n"),
    MAX_CAUSE,
  );
};

export const exitKind = (exit: Exit.Exit<unknown, unknown>): SpanRecord["exit"] =>
  Exit.isSuccess(exit)
    ? "Success"
    : Cause.hasInterruptsOnly(exit.cause)
      ? "Interrupted"
      : "Failure";

/** What the spec says: a failure always, a slow span always, an interruption only when slow. */
export const spanReason = (
  durationMs: number,
  exit: SpanRecord["exit"],
  slowSpanMs = SLOW_SPAN_MS,
): SpanRecord["reason"] | null =>
  exit === "Failure" ? "failed" : durationMs >= slowSpanMs ? "slow" : null;

const toIso = (nanos: bigint): string =>
  DateTime.formatIso(DateTime.makeUnsafe(Number(nanos / 1_000_000n)));

export const spanRecord = (input: {
  readonly name: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parent: Option.Option<Tracer.AnySpan>;
  readonly kind: Tracer.SpanKind;
  readonly startTime: bigint;
  readonly endTime: bigint;
  readonly exit: Exit.Exit<unknown, unknown>;
  readonly attributes: ReadonlyMap<string, unknown>;
  readonly events: ReadonlyArray<readonly [string, bigint, Record<string, unknown> | undefined]>;
  readonly slowSpanMs?: number | undefined;
}): SpanRecord | null => {
  const durationMs = Number(input.endTime - input.startTime) / 1_000_000;
  const exit = exitKind(input.exit);
  const reason = spanReason(durationMs, exit, input.slowSpanMs);
  if (reason === null) return null;
  const attributes = normalizeAttributes(Object.fromEntries(input.attributes));
  const events = input.events.map(([name, time, eventAttributes]) => ({
    name: redactText(name, 256),
    time: toIso(time),
    ...(eventAttributes === undefined ? {} : { attributes: normalizeAttributes(eventAttributes) }),
  }));
  const cause = describeCause(input.exit._tag === "Failure" ? input.exit.cause : Cause.empty);
  return {
    type: "span",
    time: toIso(input.endTime),
    startTime: toIso(input.startTime),
    durationMs: Math.round(durationMs * 1000) / 1000,
    name: redactText(input.name, 256),
    traceId: input.traceId,
    spanId: input.spanId,
    ...(Option.isSome(input.parent) ? { parentSpanId: input.parent.value.spanId } : {}),
    kind: input.kind,
    exit,
    reason,
    ...(cause === undefined ? {} : { cause }),
    ...(Object.keys(attributes).length === 0 ? {} : { attributes }),
    ...(events.length === 0 ? {} : { events }),
  };
};

/** The log line as recorded; `null` below Warning. */
export const logRecord = (options: Logger.Options<unknown>): LogRecord | null => {
  const level = options.logLevel.toLowerCase();
  if (level === "trace" || level === "debug" || level === "info" || level === "all") return null;
  // Effect passes several arguments to a log call as an array of message parts.
  const message = Array.isArray(options.message)
    ? options.message
        .map((part) => (typeof part === "string" ? part : JSON.stringify(normalizeValue(part))))
        .join(" ")
    : typeof options.message === "string"
      ? options.message
      : JSON.stringify(normalizeValue(options.message), null, 2);
  const cause = describeCause(options.cause);
  const annotations = options.fiber.getRef(References.CurrentLogAnnotations);
  const span = Context.getOrUndefined(options.fiber.context, Tracer.ParentSpan);
  return {
    type: "log",
    time: options.date.toISOString(),
    level: options.logLevel,
    fiber: options.fiber.id,
    message: redactText(message, MAX_CAUSE),
    ...(cause === undefined ? {} : { cause }),
    ...(Object.keys(annotations).length > 0
      ? { attributes: normalizeAttributes(annotations) }
      : {}),
    ...(span && span._tag === "Span"
      ? { span: { name: redactText(span.name, 256), traceId: span.traceId, spanId: span.spanId } }
      : {}),
  };
};

export const lifecycleRecord = (event: string, detail?: string): LifecycleRecord => ({
  type: "lifecycle",
  time: DateTime.formatIso(DateTime.nowUnsafe()),
  event,
  ...(detail === undefined ? {} : { detail: redactText(detail) }),
});

export const encodeRecord = (record: TraceRecord): string => `${JSON.stringify(record)}\n`;

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(TraceRecord));
/** A line of the log; a torn or foreign line fails rather than ending the read. */
export const decodeRecord = (line: string): Effect.Effect<TraceRecord, Schema.SchemaError> =>
  decode(line);
