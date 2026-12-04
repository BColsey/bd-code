// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- real files: the log is written under the server's own paths.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type { TraceRecord } from "@bdcode/kit/trace/records";
import { readRecords } from "@bdcode/kit/trace/read";
import { MAX_BATCH_SIZE, type TraceExportState } from "@bdcode/otel";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { layerTrace, TRACE_LOG_OPENED, TraceLog } from "./trace.ts";

/** Settings in memory whose changes stream, as the database-backed one does. */
const layerSettingsHub = Layer.effect(
  ServerSettingsService,
  Effect.gen(function* () {
    const hub = yield* PubSub.unbounded<ServerSettings>();
    let current: ServerSettings = DEFAULT_SERVER_SETTINGS;
    const publish = (next: ServerSettings) => {
      current = next;
      PubSub.publishUnsafe(hub, next);
      return next;
    };
    return {
      start: Effect.void,
      ready: Effect.void,
      getSettings: Effect.sync(() => current),
      updateSettings: (patch: ServerSettingsPatch) =>
        Effect.sync(() => publish({ ...current, ...patch } as ServerSettings)),
      updateProviderInstance: () => Effect.die("not in this test"),
      withSettingsSnapshot: (use) => use(current),
      streamChanges: Stream.fromPubSub(hub),
      subscribeChanges: Effect.succeed(Stream.fromPubSub(hub)),
    } satisfies ServerSettingsService["Service"];
  }),
);

/** A client that answers 200 and records each request; `arrived` completes on the first. */
const recordingClient = Effect.fn("recordingClient")(function* () {
  const requests: Array<{ readonly url: string; readonly body: string }> = [];
  const arrived = yield* Deferred.make<void>();
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.gen(function* () {
      const body = request.body;
      requests.push({
        url: request.url,
        body: body._tag === "Uint8Array" ? (body.text ?? "") : "",
      });
      yield* Deferred.succeed(arrived, undefined);
      return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
    }),
  );
  return { client, requests, arrived };
});

/** One entry per follower settlement, in order. */
const settleSignal = Effect.fn("settleSignal")(function* () {
  const queue = yield* Queue.unbounded<TraceExportState>();
  return {
    onSettled: (state: TraceExportState) => Queue.offer(queue, state),
    next: Queue.take(queue),
  };
});

const fail = (name: string) =>
  Effect.die(`${name} token=abc`).pipe(Effect.withSpan(name), Effect.exit);

const nameOf = (record: TraceRecord) =>
  "name" in record ? record.name : "message" in record ? record.message : record.event;

describe("the server's trace log", () => {
  it.live(
    "writes warnings and failed spans under userdata/logs, and exports only to a receiver",
    () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const filePath = `${config.logsDir}/trace.log`;
        const recording = yield* recordingClient();
        const settled = yield* settleSignal();
        yield* Effect.gen(function* () {
          const traceLog = yield* TraceLog;
          assert.strictEqual(traceLog.filePath, filePath);
          yield* Effect.logWarning("recorded warning");
          yield* fail("Failing.op");
          yield* traceLog.flush;
          const { records } = yield* readRecords([filePath]);
          assert.deepStrictEqual(records.map(nameOf), [
            TRACE_LOG_OPENED,
            "recorded warning",
            "Failing.op",
          ]);
          assert.deepStrictEqual(recording.requests, []);

          // A receiver set while the server runs turns the export on; the span recorded before it
          // was on did not leave, and a full batch leaves at once.
          const settings = yield* ServerSettingsService;
          yield* settings.updateSettings({ traceExportReceiver: "https://otel.example.invalid" });
          assert.deepStrictEqual(yield* settled.next, {
            receiver: "https://otel.example.invalid",
            url: "https://otel.example.invalid/",
          });
          yield* Effect.forEach(
            Array.from({ length: MAX_BATCH_SIZE }, (_, index) => fail(`Batch.${index}`)),
            Effect.exit,
          );
          yield* traceLog.flush;
          yield* Deferred.await(recording.arrived);
          assert.deepStrictEqual(
            recording.requests.map((request) => request.url),
            ["https://otel.example.invalid/v1/traces"],
          );
          const posted = JSON.parse(recording.requests[0]?.body ?? "{}") as {
            resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ name: string }> }> }>;
          };
          const postedNames =
            posted.resourceSpans[0]?.scopeSpans[0]?.spans.map((span) => span.name) ?? [];
          assert.strictEqual(postedNames.length, MAX_BATCH_SIZE);
          assert.notInclude(postedNames, "Failing.op");

          // Clearing the receiver turns it off; nothing leaves afterwards.
          yield* settings.updateSettings({ traceExportReceiver: "" });
          assert.deepStrictEqual(yield* settled.next, { receiver: null, url: null });
          yield* Effect.forEach(
            Array.from({ length: MAX_BATCH_SIZE }, (_, index) => fail(`Later.${index}`)),
            Effect.exit,
          );
          yield* traceLog.flush;
          yield* Deferred.await(recording.arrived);
          assert.strictEqual(recording.requests.length, 1);
          const after = yield* readRecords([filePath]);
          assert.include(
            after.records.flatMap((record) => (record.type === "lifecycle" ? [record.event] : [])),
            "trace.export.off",
          );
        }).pipe(
          Effect.provide(
            layerTrace(settled.onSettled).pipe(
              Layer.provideMerge(layerSettingsHub),
              Layer.provide(Layer.succeed(HttpClient.HttpClient, recording.client)),
            ),
          ),
          Effect.scoped,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ServerConfig.layerTest(process.cwd(), { prefix: "bdcode-trace-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
            NodeServices.layer,
          ),
        ),
      ),
  );
});
