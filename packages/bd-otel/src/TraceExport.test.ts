import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Tracer from "effect/Tracer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as OtlpExporter from "effect/observability/OtlpExporter";

import { makeTraceLog } from "@bdcode/kit/trace/TraceLog";
import type { SpanRecord } from "@bdcode/kit/trace/records";

import {
  followReceiver,
  InvalidTraceReceiverError,
  MAX_BATCH_SIZE,
  makeTraceExport,
  parseReceiver,
  toOtlpTraces,
  TRACE_EXPORT_INVALID,
  TRACE_EXPORT_OFF,
  TRACE_EXPORT_ON,
  tracesUrl,
} from "./TraceExport.ts";
import { readRecords } from "@bdcode/kit/trace/read";

const span: SpanRecord = {
  type: "span",
  time: "2026-12-04T10:00:00.500Z",
  startTime: "2026-12-04T10:00:00.000Z",
  durationMs: 500,
  name: "Thread.run",
  traceId: "a1b2c3d4",
  spanId: "0123456789abcdef",
  parentSpanId: "fedcba9876543210",
  kind: "server",
  exit: "Failure",
  reason: "failed",
  cause: "ProviderError: rate limited (429)\n    at Thread.run (Thread.ts:1:1)",
  attributes: { thread_id: "t1", attempt: 2, retryable: true, nested: { a: 1 } },
  events: [{ name: "retry", time: "2026-12-04T10:00:00.250Z", attributes: { waitMs: 1000 } }],
};

const layerServices = Layer.mergeAll(NodeServices.layer, OtlpExporter.layerFlusher);
const { cause: _unusedCause, ...spanWithoutCause } = span;
const { cause: _cause, events: _events, attributes: _attributes, ...bareSpan } = span;
const slowSpan: SpanRecord = { ...spanWithoutCause, exit: "Success", reason: "slow" };

/** A client that answers 200 and records each request; `arrived` completes on the first. */
const recordingClient = Effect.fn("recordingClient")(function* () {
  const requests: Array<{ readonly url: string; readonly body: string }> = [];
  const arrived = yield* Deferred.make<void>();
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.gen(function* () {
      // Effect's body class keeps the JSON text it was made from.
      const body = request.body;
      requests.push({
        url: request.url,
        body: body._tag === "Uint8Array" ? (body.text ?? new TextDecoder().decode(body.body)) : "",
      });
      yield* Deferred.succeed(arrived, undefined);
      return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
    }),
  );
  return { client, requests, arrived };
});

describe("parseReceiver", () => {
  it("accepts an http or https URL and nothing else", () => {
    assert.deepStrictEqual(parseReceiver("")?.url.toString(), undefined);
    assert.strictEqual(parseReceiver("   "), null);
    assert.strictEqual(parseReceiver(undefined), null);
    assert.strictEqual(parseReceiver("otel.example.invalid:4318"), null);
    assert.strictEqual(parseReceiver("grpc://otel.example.invalid"), null);
    assert.strictEqual(parseReceiver("ftp://otel.example.invalid"), null);
    assert.strictEqual(parseReceiver("https://user:pass@otel.example.invalid"), null);
    assert.strictEqual(
      parseReceiver(" https://otel.example.invalid/ ")?.url.toString(),
      "https://otel.example.invalid/",
    );
    assert.strictEqual(
      parseReceiver("http://127.0.0.1:4318")?.url.toString(),
      "http://127.0.0.1:4318/",
    );
  });

  it("posts to /v1/traces under the receiver, unless the address already ends there", () => {
    const url = (raw: string) => tracesUrl(new URL(raw)).toString();
    assert.strictEqual(
      url("https://otel.example.invalid"),
      "https://otel.example.invalid/v1/traces",
    );
    assert.strictEqual(
      url("https://otel.example.invalid/"),
      "https://otel.example.invalid/v1/traces",
    );
    assert.strictEqual(
      url("https://otel.example.invalid/collector"),
      "https://otel.example.invalid/collector/v1/traces",
    );
    assert.strictEqual(
      url("https://otel.example.invalid/v1/traces"),
      "https://otel.example.invalid/v1/traces",
    );
    assert.strictEqual(url("http://127.0.0.1:4318"), "http://127.0.0.1:4318/v1/traces");
  });
});

describe("toOtlpTraces", () => {
  it("writes OTLP/JSON with the resource, the span, its status and exception", () => {
    const payload = toOtlpTraces(
      [span],
      { serviceName: "bdcode", serviceVersion: "1.2.3" },
      "1.2.3",
    );
    const json = JSON.parse(JSON.stringify(payload)) as ReturnType<typeof toOtlpTraces>;
    const resourceSpans = (json.resourceSpans as Array<Record<string, unknown>>)[0]!;
    const resource = resourceSpans.resource as {
      attributes: Array<{ key: string; value: { stringValue: string } }>;
    };
    assert.deepStrictEqual(
      resource.attributes.map((attribute) => [attribute.key, attribute.value.stringValue]),
      [
        ["service.name", "bdcode"],
        ["service.version", "1.2.3"],
        ["process.runtime.name", "nodejs"],
        ["process.runtime.version", process.versions.node],
      ],
    );
    const scopeSpans = (resourceSpans.scopeSpans as Array<Record<string, unknown>>)[0]!;
    assert.deepStrictEqual(scopeSpans.scope, { name: "bdcode", version: "1.2.3" });
    const written = (scopeSpans.spans as Array<Record<string, unknown>>)[0]!;
    assert.strictEqual(written.traceId, "a1b2c3d4".padStart(32, "0"));
    assert.strictEqual(written.spanId, "0123456789abcdef");
    assert.strictEqual(written.parentSpanId, "fedcba9876543210");
    assert.strictEqual(written.kind, 2);
    assert.strictEqual(
      written.startTimeUnixNano,
      `${BigInt(Date.parse("2026-12-04T10:00:00.000Z")) * 1_000_000n}`,
    );
    assert.strictEqual(
      written.endTimeUnixNano,
      `${BigInt(Date.parse("2026-12-04T10:00:00.500Z")) * 1_000_000n}`,
    );
    assert.deepStrictEqual(written.status, { code: 2, message: "rate limited (429)" });
    const events = written.events as Array<Record<string, unknown>>;
    assert.strictEqual(events[0]?.name, "retry");
    assert.strictEqual(events[1]?.name, "exception");
    assert.deepStrictEqual(
      (events[1]!.attributes as Array<{ key: string; value: { stringValue: string } }>).map((a) => [
        a.key,
        a.value.stringValue,
      ]),
      [
        ["exception.type", "ProviderError"],
        ["exception.message", "rate limited (429)"],
        ["exception.stacktrace", "    at Thread.run (Thread.ts:1:1)"],
      ],
    );
    const attributes = written.attributes as Array<{ key: string; value: Record<string, unknown> }>;
    assert.deepStrictEqual(attributes[0], { key: "thread_id", value: { stringValue: "t1" } });
    assert.deepStrictEqual(attributes[1], { key: "attempt", value: { intValue: 2 } });
    assert.deepStrictEqual(attributes[2], { key: "retryable", value: { boolValue: true } });
    assert.deepStrictEqual(attributes[3], { key: "nested", value: { stringValue: '{"a":1}' } });
  });

  it("marks an interruption and leaves a success unset", () => {
    const [interrupted] = (
      toOtlpTraces([{ ...bareSpan, exit: "Interrupted", reason: "slow" }], {}, "dev")
        .resourceSpans as Array<{ scopeSpans: Array<{ spans: Array<Record<string, unknown>> }> }>
    )[0]!.scopeSpans[0]!.spans;
    assert.deepStrictEqual(interrupted?.status, { code: 0 });
    assert.deepStrictEqual(interrupted?.attributes, [
      { key: "effect.fiber.interrupted", value: { boolValue: true } },
    ]);
    const [ok] = (
      toOtlpTraces([slowSpan], {}, "dev").resourceSpans as Array<{
        scopeSpans: Array<{ spans: Array<Record<string, unknown>> }>;
      }>
    )[0]!.scopeSpans[0]!.spans;
    assert.isDefined(ok);
    assert.strictEqual((ok.attributes as unknown[]).length, 4);
    assert.strictEqual((ok.events as unknown[]).length, 1);
    assert.deepStrictEqual(ok.status, { code: 0 });
    assert.strictEqual(ok.parentSpanId, "fedcba9876543210");
  });
});

describe("makeTraceExport", () => {
  it.effect("refuses a receiver that is not an http(s) URL", () =>
    Effect.gen(function* () {
      const recording = yield* recordingClient();
      const result = yield* Effect.exit(
        makeTraceExport({ receiver: "otel.example.invalid" }).pipe(
          Effect.provideService(HttpClient.HttpClient, recording.client),
        ),
      );
      assert.isTrue(Exit.isFailure(result));
      assert.deepStrictEqual(
        result._tag === "Failure"
          ? Option.getOrUndefined(Cause.findErrorOption(result.cause))
          : undefined,
        new InvalidTraceReceiverError({ receiver: "otel.example.invalid" }),
      );
    }).pipe(Effect.provide(layerServices)),
  );

  it.live("posts the span records as OTLP/JSON to the receiver's traces endpoint", () =>
    Effect.gen(function* () {
      const recording = yield* recordingClient();
      const traceExport = yield* makeTraceExport({
        receiver: "https://otel.example.invalid/collector",
        resource: { serviceVersion: "1.2.3" },
      }).pipe(Effect.provideService(HttpClient.HttpClient, recording.client));
      assert.strictEqual(traceExport.receiver, "https://otel.example.invalid/collector");
      // A full batch leaves at once; a small one waits for the interval or for close.
      traceExport.push(Array.from({ length: MAX_BATCH_SIZE }, () => span));
      yield* Deferred.await(recording.arrived);
      assert.strictEqual(recording.requests.length, 1);
      assert.strictEqual(
        recording.requests[0]?.url,
        "https://otel.example.invalid/collector/v1/traces",
      );
      const payload = JSON.parse(recording.requests[0]?.body ?? "{}") as ReturnType<
        typeof toOtlpTraces
      >;
      const resourceSpans = (payload.resourceSpans as Array<Record<string, unknown>>)[0]!;
      const scopeSpans = (resourceSpans.scopeSpans as Array<{ spans: unknown[] }>)[0]!;
      assert.strictEqual(scopeSpans.spans.length, MAX_BATCH_SIZE);
    }).pipe(Effect.provide(layerServices)),
  );

  it.live("flushes what was buffered when the export closes", () =>
    Effect.gen(function* () {
      const recording = yield* recordingClient();
      yield* Effect.gen(function* () {
        const traceExport = yield* makeTraceExport({ receiver: "http://127.0.0.1:4318" }).pipe(
          Effect.provideService(HttpClient.HttpClient, recording.client),
        );
        traceExport.push([span, slowSpan]);
        assert.strictEqual(recording.requests.length, 0);
      }).pipe(Effect.scoped);
      yield* Deferred.await(recording.arrived);
      assert.strictEqual(recording.requests.length, 1);
      assert.strictEqual(recording.requests[0]?.url, "http://127.0.0.1:4318/v1/traces");
      const payload = JSON.parse(recording.requests[0]?.body ?? "{}") as ReturnType<
        typeof toOtlpTraces
      >;
      const scopeSpans = (
        payload.resourceSpans as Array<{ scopeSpans: Array<{ spans: unknown[] }> }>
      )[0]!;
      assert.strictEqual(scopeSpans.scopeSpans[0]?.spans.length, 2);
    }).pipe(Effect.provide(layerServices)),
  );

  it.live("a consumer of the trace log receives the records the export turns into a post", () =>
    Effect.gen(function* () {
      const recording = yield* recordingClient();
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bdcode-otel-" });
      const traceLog = yield* makeTraceLog({ filePath: `${dir}/trace.log`, batchWindowMs: 10 });
      yield* Effect.addFinalizer(() => traceLog.flush);
      // The export is a consumer of the log for the lifetime of its scope; closing flushes it.
      yield* Effect.gen(function* () {
        const traceExport = yield* makeTraceExport({
          receiver: "https://otel.example.invalid",
        }).pipe(Effect.provideService(HttpClient.HttpClient, recording.client));
        yield* traceLog.addConsumer(traceExport.push);
        yield* Effect.die("boom token=abc").pipe(
          Effect.withSpan("Failing.op"),
          Effect.exit,
          Effect.provideService(Tracer.Tracer, traceLog.tracer),
        );
        yield* traceLog.flush;
        assert.strictEqual(recording.requests.length, 0);
      }).pipe(Effect.scoped);
      yield* Deferred.await(recording.arrived);
      assert.strictEqual(recording.requests[0]?.url, "https://otel.example.invalid/v1/traces");
      const payload = JSON.parse(recording.requests[0]?.body ?? "{}") as {
        resourceSpans: Array<{
          resource: { attributes: Array<{ key: string }> };
          scopeSpans: Array<{
            spans: Array<{
              name: string;
              status: { code: number; message: string };
              attributes: Array<{ key: string }>;
            }>;
          }>;
        }>;
      };
      const resource = payload.resourceSpans[0]!.resource;
      const posted = payload.resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
      assert.strictEqual(posted.name, "Failing.op");
      assert.deepStrictEqual(posted.status, { code: 2, message: "boom token=<redacted>" });
      // The resource is the sender's name and runtime, and the span carries only its own attributes.
      assert.deepStrictEqual(
        resource.attributes.map((attribute) => attribute.key),
        ["service.name", "service.version", "process.runtime.name", "process.runtime.version"],
      );
      assert.isUndefined(posted.attributes.find((attribute) => attribute.key === "service.name"));
    }).pipe(Effect.provide(layerServices)),
  );
});

describe("followReceiver", () => {
  it.live("exports exactly while the setting is an http(s) URL, and records each change", () =>
    Effect.gen(function* () {
      const recording = yield* recordingClient();
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bdcode-otel-" });
      const traceLog = yield* makeTraceLog({ filePath: `${dir}/trace.log`, batchWindowMs: 10 });
      yield* Effect.addFinalizer(() => traceLog.flush);
      // Each value arrives after a failed span named after it was written to the log.
      const receivers = Stream.fromIterable([
        "",
        "https://a.invalid",
        "https://a.invalid",
        "junk",
        "http://127.0.0.1:4318",
      ]).pipe(
        Stream.mapEffect((raw) =>
          Effect.gen(function* () {
            yield* Effect.die("x").pipe(
              Effect.withSpan(`span:${raw}`),
              Effect.exit,
              Effect.provideService(Tracer.Tracer, traceLog.tracer),
            );
            yield* traceLog.flush;
            return raw;
          }),
        ),
      );
      yield* followReceiver({ receivers, traceLog }).pipe(
        Effect.provideService(HttpClient.HttpClient, recording.client),
      );
      yield* traceLog.flush;
      const { records } = yield* readRecords([`${dir}/trace.log`]);
      const lifecycle = records.flatMap((record) =>
        record.type === "lifecycle" ? [`${record.event} ${record.detail ?? ""}`] : [],
      );
      assert.deepStrictEqual(lifecycle, [
        `${TRACE_EXPORT_ON} a.invalid`,
        `${TRACE_EXPORT_OFF} https://a.invalid`,
        `${TRACE_EXPORT_INVALID} junk`,
        `${TRACE_EXPORT_ON} 127.0.0.1:4318`,
      ]);
      // Only the export that was current while spans were written posted anything.
      assert.strictEqual(recording.requests.length, 1);
      assert.strictEqual(recording.requests[0]?.url, "https://a.invalid/v1/traces");
      const payload = JSON.parse(recording.requests[0]?.body ?? "{}") as {
        resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ name: string }> }> }>;
      };
      assert.deepStrictEqual(
        payload.resourceSpans[0]?.scopeSpans[0]?.spans.map((span) => span.name),
        ["span:https://a.invalid", "span:junk"],
      );
    }).pipe(Effect.provide(layerServices)),
  );
});
