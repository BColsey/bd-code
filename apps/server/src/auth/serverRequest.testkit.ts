import { HttpServerRequest } from "effect/http";
import * as Context from "effect/Context";
import * as Option from "effect/Option";

import { markInProcessConnection } from "./trustedProxy.ts";

/**
 * A server request as complete as the Node listener makes one, so the auth code can read its URL,
 * cookies, headers and peer. `remoteAddress` is the address the connection came from; it defaults
 * to a LAN client that is no proxy, so a forwarded header in a test counts for nothing unless the
 * test names a proxy as the peer.
 */
export const serverRequest = (input: {
  readonly url: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly cookies?: Record<string, string>;
  readonly remoteAddress?: string;
}): HttpServerRequest.HttpServerRequest =>
  HttpServerRequest.fromWeb(
    new Request(`http://${input.headers?.host ?? "127.0.0.1"}${input.url}`, {
      method: input.method ?? "GET",
      headers: {
        ...(input.cookies && Object.keys(input.cookies).length > 0
          ? {
              cookie: Object.entries(input.cookies)
                .map(([name, value]) => `${name}=${value}`)
                .join("; "),
            }
          : {}),
        ...input.headers,
      },
    }),
  ).modify({ remoteAddress: Option.some(input.remoteAddress ?? "192.168.1.23") });

/**
 * A web handler whose requests are this process's own. `HttpRouter.toWebHandler` has no
 * connection behind it, so its requests would be judged as a stranger's and their
 * `X-Forwarded-Proto: https` ignored (`trustedProxy.ts`). The handler passes the very `Request` it
 * receives to the routes as the request's connection, so marking that object is the mark.
 */
export const inProcessWebHandler = <R>(web: {
  readonly handler: (request: Request, context: Context.Context<R>) => Promise<Response>;
  readonly dispose: () => Promise<void>;
}): ((typeof web)) => ({
  handler: (request, context) => {
    markInProcessConnection(request);
    return web.handler(request, context);
  },
  dispose: () => web.dispose(),
});
