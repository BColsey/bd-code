import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Result from "effect/Result";
import * as Tracer from "effect/Tracer";
import { assert, describe, it } from "@effect/vitest";

import {
  decodeRecord,
  describeCause,
  encodeRecord,
  exitKind,
  logRecord,
  normalizeAttributes,
  normalizeValue,
  redactText,
  SLOW_SPAN_MS,
  spanReason,
  spanRecord,
  type SpanRecord,
} from "./records.ts";

const ms = 1_000_000n;
const start = 1_700_000_000_000n * ms;

const span = (overrides: Partial<Parameters<typeof spanRecord>[0]> = {}) =>
  spanRecord({
    name: "Service.operation",
    traceId: "a".repeat(32),
    spanId: "b".repeat(16),
    parent: Option.none(),
    kind: "internal",
    startTime: start,
    endTime: start + 10n * ms,
    exit: Exit.void,
    attributes: new Map(),
    events: [],
    ...overrides,
  });

const failure = (message: string) => Exit.failCause(Cause.die(new Error(message)));

describe("redactText", () => {
  it("removes URL userinfo, secret-looking query values and bearer credentials", () => {
    assert.strictEqual(
      redactText("GET https://alice:s3cret@example.com/v1/traces?token=abc&x=1&api_key=k&sig=s"),
      "GET https://<redacted>@example.com/v1/traces?token=<redacted>&x=1&api_key=<redacted>&sig=<redacted>",
    );
    assert.strictEqual(
      redactText("Authorization: Bearer eyJhbGciOi.abc"),
      "Authorization: Bearer <redacted>",
    );
    assert.strictEqual(redactText("Basic dXNlcjpwYXNz"), "Basic <redacted>");
    assert.strictEqual(
      redactText("request refused: token=abc def password=hunter2, monkey=1"),
      "request refused: token=<redacted> def password=<redacted>, monkey=1",
    );
  });

  it("leaves other text alone and cuts long strings", () => {
    assert.strictEqual(
      redactText("https://example.com/a?b=1&c=2."),
      "https://example.com/a?b=1&c=2.",
    );
    assert.strictEqual(redactText("x".repeat(2000)).length, 1025);
    assert.strictEqual(redactText("short", 3), "sho…");
  });

  it("redacts URLs in causes and keeps the path", () => {
    const cause = describeCause(
      Cause.die(new Error("fetch https://u:p@host/x?access_token=1 failed")),
    );
    assert.include(cause ?? "", "https://<redacted>@host/x?access_token=<redacted>");
    assert.notInclude(cause ?? "", "p@host");
  });
});

describe("normalizeAttributes", () => {
  it("keeps primitives, bounds size and depth, and removes secrets by key", () => {
    const value = normalizeAttributes({
      path: "/home/me/project",
      count: 3,
      ok: true,
      Authorization: "Bearer x",
      api_key: "k",
      "nested.token": "t",
      list: Array.from({ length: 40 }, (_, i) => i),
      deep: { a: { b: { c: { d: { e: "bottom" } } } } },
      error: new Error("boom https://a:b@c/?token=1"),
    });
    assert.strictEqual(value.path, "/home/me/project");
    assert.strictEqual(value.count, 3);
    assert.strictEqual(value.ok, true);
    assert.strictEqual(value.Authorization, "<redacted>");
    assert.strictEqual(value.api_key, "<redacted>");
    assert.strictEqual(value["nested.token"], "<redacted>");
    assert.strictEqual((value.list as ReadonlyArray<unknown>).length, 32);
    assert.deepStrictEqual(value.deep, { a: { b: { c: "[Object]" } } });
    const error = value.error as { name: string; message: string; stack: string };
    assert.strictEqual(error.name, "Error");
    assert.strictEqual(error.message, "boom https://<redacted>@c/?token=<redacted>");
    assert.include(error.stack, "records.test.ts");
  });

  it("wraps a non-object and caps keys", () => {
    assert.deepStrictEqual(normalizeAttributes("text"), { value: "text" });
    const wide = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, i]));
    assert.strictEqual(Object.keys(normalizeAttributes(wide)).length, 64);
    assert.strictEqual(normalizeValue(undefined), null);
    assert.strictEqual(normalizeValue(10n), "10");
    assert.strictEqual(
      normalizeValue(() => 1),
      "[Function]",
    );
  });
});

describe("the span filter", () => {
  it("records a failure always, a slow span always, and a fast success or interruption never", () => {
    assert.strictEqual(spanReason(0, "Failure"), "failed");
    assert.strictEqual(spanReason(SLOW_SPAN_MS, "Success"), "slow");
    assert.strictEqual(spanReason(SLOW_SPAN_MS - 0.001, "Success"), null);
    assert.strictEqual(spanReason(1, "Interrupted"), null);
    assert.strictEqual(spanReason(SLOW_SPAN_MS, "Interrupted"), "slow");
    assert.isNull(span());
    assert.isNotNull(span({ endTime: start + BigInt(SLOW_SPAN_MS) * ms, exit: Exit.interrupt() }));
  });

  it("describes the exit", () => {
    assert.strictEqual(exitKind(Exit.void), "Success");
    assert.strictEqual(exitKind(Exit.interrupt()), "Interrupted");
    assert.strictEqual(exitKind(failure("x")), "Failure");
  });

  it("builds a failed span record with its parent, attributes, events and cause", () => {
    const record = span({
      name: "Thread.run https://u:p@h/?token=1",
      parent: Option.some(
        new Tracer.NativeSpan({
          name: "p",
          parent: Option.none(),
          annotations: Context.empty(),
          links: [],
          startTime: start,
          kind: "internal",
          sampled: true,
        }),
      ),
      kind: "server",
      endTime: start + 1500n * ms,
      exit: failure("provider refused Authorization: Bearer abc"),
      attributes: new Map([
        ["thread_id", "t1"],
        ["api_key", "k"],
      ]),
      events: [["retry", start + 100n * ms, { attempt: 1 }]],
    });
    assert.isNotNull(record);
    const kept = record as SpanRecord;
    assert.strictEqual(kept.type, "span");
    assert.strictEqual(kept.reason, "failed");
    assert.strictEqual(kept.durationMs, 1500);
    assert.match(kept.parentSpanId ?? "", /^[0-9a-f]{16}$/);
    assert.strictEqual(kept.kind, "server");
    assert.deepStrictEqual(kept.attributes, { thread_id: "t1", api_key: "<redacted>" });
    assert.deepStrictEqual(kept.events?.[0]?.attributes, { attempt: 1 });
    assert.include(kept.cause ?? "", "provider refused Authorization: Bearer <redacted>");
    assert.strictEqual(kept.name, "Thread.run https://<redacted>@h/?token=<redacted>");
  });
});

describe("logRecord", () => {
  const parent = new Tracer.NativeSpan({
    name: "Parent",
    parent: Option.none(),
    annotations: Context.empty(),
    links: [],
    startTime: start,
    kind: "internal",
    sampled: true,
  });
  const context = Context.make(References.CurrentLogAnnotations, {
    thread_id: "t9",
    token: "z",
  }).pipe(Context.add(Tracer.ParentSpan, parent as Tracer.AnySpan));
  const fiber = {
    id: 42,
    context,
    getRef: <A>(ref: Context.Reference<A>) => Context.get(context, ref),
  } as never;
  const date = DateTime.toDateUtc(DateTime.makeUnsafe(Date.parse("2026-12-04T10:00:00.000Z")));
  const options = (message: unknown, logLevel: string, cause: Cause.Cause<unknown> = Cause.empty) =>
    ({ message, logLevel, cause, fiber, date }) as never;

  it("is null below Warning", () => {
    assert.isNull(logRecord(options("fine", "Info")));
    assert.isNull(logRecord(options("fine", "Debug")));
    assert.isNull(logRecord(options("fine", "Trace")));
  });

  it("records a warning with its span, annotations and cause", () => {
    const record = logRecord(
      options("Provider failed", "Warning", Cause.die(new Error("429 https://k:x@h/?key=1"))),
    );
    assert.isNotNull(record);
    assert.strictEqual(record.type, "log");
    assert.strictEqual(record.level, "Warning");
    assert.strictEqual(record.fiber, 42);
    assert.strictEqual(record.time, "2026-12-04T10:00:00.000Z");
    assert.deepStrictEqual(record.span, {
      name: "Parent",
      traceId: parent.traceId,
      spanId: parent.spanId,
    });
    assert.deepStrictEqual(record.attributes, { thread_id: "t9", token: "<redacted>" });
    assert.include(record.cause ?? "", "429 https://<redacted>@h/?key=<redacted>");
  });

  it("stringifies a structured message", () => {
    const record = logRecord(options({ code: 500, password: "p" }, "Error"));
    assert.isNotNull(record);
    assert.strictEqual(record.message, '{\n  "code": 500,\n  "password": "<redacted>"\n}');
  });
});

const runSync = Effect.runSync;

describe("records on the wire", () => {
  it("round-trip through a line and reject a torn line", () => {
    const record = span({ endTime: start + 300n * ms, exit: failure("x") });
    assert.isNotNull(record);
    const line = encodeRecord(record);
    assert.isTrue(line.endsWith("\n"));
    const decoded = Result.getOrThrow(runSync(Effect.result(decodeRecord(line.trim()))));
    assert.deepStrictEqual(decoded, record);
    assert.isTrue(Result.isFailure(runSync(Effect.result(decodeRecord('{"type":"spa')))));
  });
});
