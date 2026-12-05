import { Headers } from "effect/http";
import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_TRUSTED_PROXIES,
  isTrustedProxy,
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

  it("has no peer to judge for an in-process request", () => {
    expect(peerView({ remoteAddress: undefined, headers: headers({}) })).toEqual({
      peer: undefined,
      trusted: true,
      client: undefined,
    });
    expect(peerView({ remoteAddress: "::ffff:127.0.0.1", headers: headers({}) }).peer).toBe(
      "127.0.0.1",
    );
  });
});
