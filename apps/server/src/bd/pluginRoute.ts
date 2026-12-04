// Mounted by server.ts in place of ../m3PluginRoute.ts (bd/specs/plugin-host-v2.md). Port any
// upstream change to that file here.
import { AuthEnvironmentMaintainScope, AuthTerminalOperateScope } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { BdPluginHost } from "../../../../bd/plugin-host/BdPluginHost.ts";
import {
  handleBdPluginFrameRequest,
  handleBdPluginHttpRequest,
} from "../../../../bd/plugin-host/httpHandler.ts";
import type {
  M3PluginHttpRequest,
  M3PluginHttpResponse,
} from "../../../../m3/plugin-host/server/httpHandler.ts";
import { authenticateMediaRequest } from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import { requestUrl } from "../requestUrl.ts";

const PLUGIN_MAX_BODY_BYTES = 1024 * 1024;

const toResponse = (response: M3PluginHttpResponse) => {
  const options = { status: response.status, headers: response.headers };
  return typeof response.body === "string"
    ? HttpServerResponse.text(response.body, options)
    : HttpServerResponse.uint8Array(response.body, options);
};

/** The body is read only when a handler asks for it, so a refused request never buffers one. */
const pluginRequest = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const body = request.arrayBuffer.pipe(
    Effect.map((buffer) => new Uint8Array(buffer)),
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(PLUGIN_MAX_BODY_BYTES)),
  );
  let read: Promise<Uint8Array<ArrayBuffer>> | undefined;
  const readBytes = () => (read ??= runPromise(body));
  const adapted: M3PluginHttpRequest = {
    method: request.method,
    url: request.url,
    headers: request.headers,
    readBytes,
    readText: async () => new TextDecoder().decode(await readBytes()),
  };
  return adapted;
});

const refuseMediaTicket = HttpServerResponse.text(
  JSON.stringify({ ok: false, error: "Plugin routes take a session, not a media ticket." }),
  { status: 400, contentType: "application/json; charset=utf-8" },
);

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const host = new BdPluginHost({ homeDir: config.baseDir });

    const handler = Effect.fn("BdPluginRoute.handle")(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      // A media ticket carries every scope of its session and sits in URLs; installs run code.
      if (new URL(request.url, "http://localhost").searchParams.has("wsTicket")) {
        return refuseMediaTicket;
      }
      const session = yield* authenticateMediaRequest(AuthEnvironmentMaintainScope);
      const adapted = yield* pluginRequest();
      const canRunPrograms = session.scopes.includes(AuthTerminalOperateScope);
      return toResponse(
        yield* Effect.promise(() => handleBdPluginHttpRequest(host, adapted, { canRunPrograms })),
      );
    });

    // No session: a sandboxed frame has none, and the plugin's frame token is the credential.
    const frameHandler = Effect.fn("BdPluginRoute.frame")(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const origin = Option.getOrUndefined(requestUrl(request))?.origin;
      const adapted = yield* pluginRequest();
      return toResponse(
        yield* Effect.promise(() => handleBdPluginFrameRequest(host, adapted, origin)),
      );
    });

    const shutdownLayer = Layer.effectDiscard(
      Effect.addFinalizer(() => Effect.promise(() => host.shutdown())),
    );

    return Layer.mergeAll(
      HttpRouter.add("GET", "/api/m3-plugins", handler()),
      HttpRouter.add("*", "/api/m3-plugins/*", handler()),
      HttpRouter.add("GET", "/api/bd-plugins", handler()),
      HttpRouter.add("*", "/api/bd-plugins/*", handler()),
      HttpRouter.add("*", "/api/bd-plugin-frames/*", frameHandler()),
      shutdownLayer,
    );
  }),
);
