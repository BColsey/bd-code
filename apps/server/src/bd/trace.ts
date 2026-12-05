// bd/specs/trace.md: the server's trace log and its optional export, wired to the server's own
// paths and settings. BD Code code; the hookup in server.ts is one line.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { RotatingFileSinkConfigurationError, RotatingFileSinkError } from "@t3tools/shared/logging";

import {
  makeTraceLog,
  layerFromTraceLog,
  TRACE_LOG_FILE,
  type TraceLog as TraceLogHandle,
} from "@bdcode/kit/trace/TraceLog";
import { followReceiver, layerFlusher, type TraceExportState } from "@bdcode/otel";
import * as Scope from "effect/Scope";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as InertMode from "./inert/InertMode.ts";
import * as ServerSettings from "../serverSettings.ts";

/** The running server's trace log, for the export follower and anything else that records into it. */
export class TraceLog extends Context.Service<TraceLog, TraceLogHandle>()("t3/bd/trace/TraceLog") {}

export const TRACE_LOG_OPENED = "trace.log.opened";

const layerTraceLog: Layer.Layer<
  TraceLog,
  RotatingFileSinkConfigurationError | RotatingFileSinkError,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
> = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const filePath = `${config.logsDir}/${TRACE_LOG_FILE}`;
    return Layer.effect(
      TraceLog,
      Effect.gen(function* () {
        const traceLog = yield* makeTraceLog({ filePath });
        yield* traceLog.lifecycle(TRACE_LOG_OPENED, filePath);
        return traceLog;
      }),
    );
  }),
);

/** The tracer and logger of the log, for every fiber of the server. */
const layerTracing: Layer.Layer<never, never, TraceLog | Scope.Scope> = Layer.unwrap(
  Effect.map(TraceLog, layerFromTraceLog),
);

type TraceExportSettled = (state: TraceExportState) => Effect.Effect<void>;

/** Follows the receiver setting: an export exists while a receiver is set, and never otherwise. */
const layerExport = (
  onSettled: TraceExportSettled | undefined,
): Layer.Layer<
  never,
  never,
  TraceLog | HttpClient.HttpClient | ServerSettings.ServerSettingsService
> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const traceLog = yield* TraceLog;
      const changes = yield* settings.subscribeChanges;
      const receivers = Stream.concat(
        Stream.fromEffect(settings.getSettings.pipe(Effect.orDie)),
        changes,
      ).pipe(Stream.map((current) => current.traceExportReceiver));
      // The inert server mode exports nothing, whatever the copy's settings say (bd/inert/InertMode.ts).
      if ((yield* InertMode.InertMode).enabled) return;
      yield* Effect.forkScoped(
        followReceiver({
          receivers,
          traceLog,
          resource: { serviceVersion: packageJson.version },
          ...(onSettled === undefined ? {} : { onSettled }),
        }),
      );
    }),
  ).pipe(Layer.provide(layerFlusher));

/** The trace log and the export follower. `onSettled` hears each change of what is in force. */
export const layerTrace = (
  onSettled?: TraceExportSettled | undefined,
): Layer.Layer<
  TraceLog,
  RotatingFileSinkConfigurationError | RotatingFileSinkError,
  | HttpClient.HttpClient
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService
> => Layer.mergeAll(layerTracing, layerExport(onSettled)).pipe(Layer.provideMerge(layerTraceLog));
