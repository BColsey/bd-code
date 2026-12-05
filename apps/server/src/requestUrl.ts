import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";

import { isForwardedHttps } from "./auth/trustedProxy.ts";

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https`. Effect 4.1
 * stopped reading it, but TLS-terminating proxies in front of the server
 * (Tailscale Serve, tunnels) rely on it for OAuth, DPoP and pairing URLs.
 * The header counts from a configured proxy only (`trustedProxy.ts`).
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  HttpServerRequest.toURL(
    isForwardedHttps({
      remoteAddress: Option.getOrUndefined(request.remoteAddress),
      headers: request.headers,
      source: request.source,
    }) && request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  );
