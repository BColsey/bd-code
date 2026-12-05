import { Headers } from "effect/http";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_TRUSTED_PROXIES,
  isForwardedHttps,
  isTrustedProxy,
  markInProcessConnection,
  parseTrustedProxies,
  peerView,
  TRUSTED_PROXIES_ENV,
} from "./trustedProxy.ts";

const headers = (input: Record<string, string>) => Headers.fromInput(input);

describe("trusted proxies", () => {
  it("defaults to loopback and reads the service's list of addresses and CIDR blocks", () => {
    expect(parseTrustedProxies(undefined)).toEqual(DEFAULT_TRUSTED_PROXIES);
    expect(parseTrustedProxies("  ")).toEqual(DEFAULT_TRUSTED_PROXIES);
    expect(parseTrustedProxies("172.18.0.2, 10.0.0.0/8,,fd00::/8")).toEqual([
      "172.18.0.2",
      "10.0.0.0/8",
      "fd00::/8",
    ]);
    expect(TRUSTED_PROXIES_ENV).toBe("BDCODE_TRUSTED_PROXIES");
  });

  it("knows a mapped IPv4 loopback peer as the same proxy", () => {
    expect(isTrustedProxy("127.0.0.1")).toBe(true);
    expect(isTrustedProxy("::ffff:127.0.0.1")).toBe(true);
    expect(isTrustedProxy("::1")).toBe(true);
    expect(isTrustedProxy("192.168.1.20")).toBe(false);
    expect(isTrustedProxy("172.18.0.2")).toBe(false);
    expect(isTrustedProxy("172.18.0.2", ["172.18.0.0/16"])).toBe(true);
    expect(isTrustedProxy("fd00::5", ["fd00::/8"])).toBe(true);
    expect(isTrustedProxy("not-an-address")).toBe(false);
  });

  // The same address arrives in many forms: Node prints a mapped peer as `::ffff:127.0.0.1`, a
  // proxy may write the hex form, a bracketed form or a port, and nobody agrees on case.
  it.each([
    ["127.0.0.1", "127.0.0.1"],
    [" 127.0.0.1 ", "127.0.0.1"],
    ["::ffff:127.0.0.1", "127.0.0.1"],
    ["::FFFF:127.0.0.1", "127.0.0.1"],
    ["::ffff:7f00:1", "127.0.0.1"],
    ["0:0:0:0:0:ffff:127.0.0.1", "127.0.0.1"],
    ["[::ffff:127.0.0.1]", "127.0.0.1"],
    ["[::ffff:127.0.0.1]:8443", "127.0.0.1"],
    ["::ffff:100.72.10.4", "100.72.10.4"],
    ["::1", "::1"],
    ["0:0:0:0:0:0:0:1", "::1"],
    ["[::1]", "::1"],
    ["[::1]:443", "::1"],
    ["127.0.0.1:1234", "127.0.0.1"],
    ["FD00::5", "fd00::5"],
    ["fd7a:115c:a1e0:0:0:0:0:12", "fd7a:115c:a1e0::12"],
    // A zone is not an address to judge, and a name is not an address at all.
    ["::1%lo0", undefined],
    ["fe80::1%eth0", undefined],
    ["localhost", undefined],
    ["127.0.0.1:99999", undefined],
    ["", undefined],
    [undefined, undefined],
    [null, undefined],
  ])("normalises %j to %j", (peer, normalized) => {
    expect(peerView({ remoteAddress: peer, headers: headers({}) }).peer).toBe(normalized);
    expect(isTrustedProxy(peer ?? "")).toBe(normalized === "127.0.0.1" || normalized === "::1");
  });
});

describe("peerView", () => {
  it("ignores what a client that is not a proxy says about itself", () => {
    const view = peerView({
      remoteAddress: "192.168.1.20",
      headers: headers({ "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https" }),
    });
    expect(view).toEqual({ peer: "192.168.1.20", trusted: false, client: "192.168.1.20" });
    const public_ = peerView({
      remoteAddress: "203.0.113.9",
      headers: headers({ "x-forwarded-for": "127.0.0.1" }),
    });
    expect(public_.client).toBe("203.0.113.9");
  });

  it("judges a loopback proxy by the client it forwards for", () => {
    expect(
      peerView({
        remoteAddress: "127.0.0.1",
        headers: headers({ "x-forwarded-for": "203.0.113.9" }),
      }).client,
    ).toBe("203.0.113.9");
    expect(
      peerView({
        remoteAddress: "127.0.0.1",
        headers: headers({ "x-forwarded-for": "100.72.10.4" }),
      }).client,
    ).toBe("100.72.10.4");
    // A proxy that appends, with a client claiming to be this machine: the proxy's entry wins.
    expect(
      peerView({
        remoteAddress: "127.0.0.1",
        headers: headers({ "x-forwarded-for": "127.0.0.1, 203.0.113.9" }),
      }).client,
    ).toBe("203.0.113.9");
    // A chain of trusted proxies is walked to the first address that is not one.
    expect(
      peerView({
        remoteAddress: "127.0.0.1",
        trusted: ["127.0.0.0/8", "10.0.0.0/8"],
        headers: headers({ "x-forwarded-for": "127.0.0.1, 203.0.113.9, 10.0.0.2" }),
      }).client,
    ).toBe("203.0.113.9");
    // Only proxies in the list: a local request through a local proxy is loopback.
    expect(
      peerView({ remoteAddress: "127.0.0.1", headers: headers({ "x-forwarded-for": "127.0.0.1" }) })
        .client,
    ).toBe("127.0.0.1");
    expect(peerView({ remoteAddress: "127.0.0.1", headers: headers({}) }).client).toBe("127.0.0.1");
  });

  it("counts a proxy elsewhere only once it is configured", () => {
    const headers_ = headers({ "x-forwarded-for": "100.72.10.4" });
    expect(peerView({ remoteAddress: "172.18.0.2", headers: headers_ })).toEqual({
      peer: "172.18.0.2",
      trusted: false,
      client: "172.18.0.2",
    });
    expect(
      peerView({ remoteAddress: "172.18.0.2", headers: headers_, trusted: ["172.18.0.0/16"] })
        .client,
    ).toBe("100.72.10.4");
  });

  it("reads forwarded entries in the same forms, and a proxy that names a non-address is believed about none", () => {
    const forwarded = (
      entries: string,
      remoteAddress = "127.0.0.1",
      trusted?: ReadonlyArray<string>,
    ) =>
      peerView({
        remoteAddress,
        headers: headers({ "x-forwarded-for": entries }),
        ...(trusted ? { trusted } : {}),
      });
    expect(forwarded("203.0.113.9:41234").client).toBe("203.0.113.9");
    expect(forwarded("[::1]:8443").client).toBe("::1");
    expect(forwarded("[::ffff:100.72.10.4]:8443").client).toBe("100.72.10.4");
    expect(forwarded("::FFFF:7F00:1").client).toBe("127.0.0.1");
    // The bracketed, ported entry parsed as this machine, a trusted hop, so the walk reaches on.
    expect(forwarded("203.0.113.9, [::1]:8443").client).toBe("203.0.113.9");
    // A proxy that names an entry that is not an address is believed about none, and its own
    // address does not stand in for the client: a LAN proxy forwarding garbage must not pass a
    // loopback entry as the client, and a loopback one forwarding garbage is no local request.
    expect(forwarded("unknown, 127.0.0.1", "10.0.0.2", ["10.0.0.0/8"])).toEqual({
      peer: "10.0.0.2",
      trusted: true,
      client: undefined,
    });
    expect(forwarded("127.0.0.1, 203.0.113.9:,")).toEqual({
      peer: "127.0.0.1",
      trusted: true,
      client: undefined,
    });
    // A proxy that forwards no header is itself the client.
    expect(forwarded("").client).toBe("127.0.0.1");
  });

  it("refuses a request that names no peer, whatever its headers say", () => {
    for (const remoteAddress of [undefined, null, "", "  ", "not-an-address", "localhost"]) {
      const input = {
        remoteAddress,
        headers: headers({ "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https" }),
      };
      expect(peerView(input)).toEqual({ peer: undefined, trusted: false, client: undefined });
      expect(isForwardedHttps(input)).toBe(false);
    }
    expect(peerView({ remoteAddress: "::ffff:127.0.0.1", headers: headers({}) }).peer).toBe(
      "127.0.0.1",
    );
  });

  it("believes only a request this process marked as its own, and no header can make one", () => {
    const own = headers({ "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https" });
    const request = HttpServerRequest.fromWeb(new Request("http://127.0.0.1/", { headers: own }));
    const view = (of: HttpServerRequest.HttpServerRequest): Parameters<typeof peerView>[0] => ({
      remoteAddress: Option.getOrUndefined(of.remoteAddress),
      headers: of.headers,
      source: of.source,
    });
    expect(peerView(view(request))).toEqual({ peer: undefined, trusted: false, client: undefined });
    expect(isForwardedHttps(view(request))).toBe(false);

    markInProcessConnection(request.source);
    // The mark rides on the connection, which a modified request keeps.
    const marked = view(request.modify({ url: "/other" }));
    // Still no loopback connection: no client to judge, but its own word on the scheme.
    expect(peerView(marked)).toEqual({ peer: undefined, trusted: true, client: undefined });
    expect(isForwardedHttps(marked)).toBe(true);
    // Only that connection: another request this process did not mark is a stranger's.
    expect(
      peerView(view(HttpServerRequest.fromWeb(new Request("http://127.0.0.1/", { headers: own })))),
    ).toEqual({
      peer: undefined,
      trusted: false,
      client: undefined,
    });

    // Nothing a client writes is the mark: a stranger's request with every header stays a stranger's.
    const claiming = HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1/", {
        headers: { ...own, "x-in-process": "true", "x-bdcode-in-process": "1" },
      }),
    );
    expect(peerView(view(claiming))).toEqual({
      peer: undefined,
      trusted: false,
      client: undefined,
    });
    expect(isForwardedHttps(view(claiming))).toBe(false);
  });
});
