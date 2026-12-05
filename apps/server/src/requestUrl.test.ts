import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import { describe, expect, it } from "@effect/vitest";

import { requestUrl } from "./requestUrl.ts";

const request = (input: {
  readonly host: string;
  readonly path?: string;
  readonly remoteAddress?: string;
  readonly headers?: Record<string, string>;
}) => {
  const web = HttpServerRequest.fromWeb(
    new Request(`http://127.0.0.1${input.path ?? "/oauth/mcp/authorize"}`, {
      headers: { host: input.host, ...input.headers },
    }),
  );
  // A server request carries the transport peer; the web handler's has none, and is no proxy.
  return input.remoteAddress === undefined
    ? web
    : web.modify({ remoteAddress: Option.some(input.remoteAddress) });
};

const origin = (input: Parameters<typeof request>[0]) =>
  Option.getOrUndefined(requestUrl(request(input)))?.origin;

describe("requestUrl", () => {
  it("names the host the client reached, as https when a loopback proxy says it terminated TLS", () => {
    expect(
      origin({
        host: "env.example.invalid",
        remoteAddress: "127.0.0.1",
        headers: { "x-forwarded-proto": "https" },
      }),
    ).toBe("https://env.example.invalid");
    expect(
      origin({
        host: "env.example.invalid:8443",
        remoteAddress: "::ffff:127.0.0.1",
        headers: { "x-forwarded-proto": "https" },
      }),
    ).toBe("https://env.example.invalid:8443");
    expect(origin({ host: "env.example.invalid", remoteAddress: "127.0.0.1" })).toBe(
      "http://env.example.invalid",
    );
  });

  it("ignores the forwarded scheme from a peer that is not a configured proxy, or that names no address", () => {
    for (const remoteAddress of ["192.168.1.20", "203.0.113.9", "100.72.10.4", "not-an-address"]) {
      expect(
        origin({
          host: "env.example.invalid",
          remoteAddress,
          headers: { "x-forwarded-proto": "https" },
        }),
        remoteAddress,
      ).toBe("http://env.example.invalid");
    }
    expect(
      origin({
        host: "env.example.invalid",
        headers: { "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https" },
      }),
    ).toBe("http://env.example.invalid");
    expect(
      origin({
        host: "env.example.invalid",
        remoteAddress: "not-an-address",
        headers: { "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https" },
      }),
    ).toBe("http://env.example.invalid");
  });

  it("keeps the path and query the client asked for", () => {
    const url = Option.getOrUndefined(
      requestUrl(
        request({
          host: "env.example.invalid",
          path: "/oauth/mcp/authorize?client_id=abc&state=1",
          remoteAddress: "127.0.0.1",
          headers: { "x-forwarded-proto": "https" },
        }),
      ),
    );
    expect(url?.toString()).toBe(
      "https://env.example.invalid/oauth/mcp/authorize?client_id=abc&state=1",
    );
  });
});
