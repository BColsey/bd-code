import { Headers, HttpServerResponse } from "effect/http";
import * as Option from "effect/Option";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  classifyRequestTransport,
  isPrivateTransport,
  transportAllowedByPolicy,
  transportPolicyRefusal,
} from "./transportSecurity.ts";

const request = (headers: Record<string, string>, remoteAddress?: string) => ({
  headers: Headers.fromInput(headers),
  remoteAddress: remoteAddress === undefined ? Option.none() : Option.some(remoteAddress),
  source: {},
});

describe("classifyRequestTransport", () => {
  it("loopback peers without forwarding headers are loopback", () => {
    expect(classifyRequestTransport(request({}, "127.0.0.1"))).toBe("loopback");
    expect(classifyRequestTransport(request({}, "::1"))).toBe("loopback");
    // SSH port forwards present as loopback traffic and count as loopback, in the long,
    // lower-case and bracketed IPv6 forms too.
    expect(classifyRequestTransport(request({}, "::ffff:127.0.0.1"))).toBe("loopback");
    expect(classifyRequestTransport(request({}, "::FFFF:7F00:1"))).toBe("loopback");
    expect(classifyRequestTransport(request({}, "0:0:0:0:0:0:0:1"))).toBe("loopback");
    // A zone is not an address to judge.
    expect(classifyRequestTransport(request({}, "::1%lo0"))).toBe("lan-or-proxy");
  });

  it("Tailscale peers are tailnet, whether IPv4 CGNAT or the ULA prefix", () => {
    expect(classifyRequestTransport(request({}, "100.72.10.4"))).toBe("tailscale");
    expect(classifyRequestTransport(request({}, "fd7a:115c:a1e0::12"))).toBe("tailscale");
    // Shared-address-space addresses alone could be any CGNAT VPN; the ULA
    // prefix and .ts.net names are what identify Tailscale. Both pass the
    // private-transport gate, so a misclassification never locks anyone out.
    expect(isPrivateTransport(classifyRequestTransport(request({}, "100.100.2.3")))).toBe(true);
  });

  it("Cloudflare tunnel headers mark a tunnel even from a loopback peer", () => {
    expect(
      classifyRequestTransport(request({ "cf-connecting-ip": "203.0.113.9" }, "127.0.0.1")),
    ).toBe("tunnel");
    expect(classifyRequestTransport(request({ "cf-ray": "8f1b" }, "127.0.0.1"))).toBe("tunnel");
  });

  it("a loopback proxy is judged by the client it forwards for", () => {
    expect(
      classifyRequestTransport(request({ "x-forwarded-for": "100.72.10.4" }, "127.0.0.1")),
    ).toBe("tailscale");
    expect(
      classifyRequestTransport(request({ "x-forwarded-for": "203.0.113.9" }, "127.0.0.1")),
    ).toBe("lan-or-proxy");
    // Entries count in every form a proxy may write them.
    expect(
      classifyRequestTransport(
        request({ "x-forwarded-for": "[::ffff:100.72.10.4]:8443" }, "127.0.0.1"),
      ),
    ).toBe("tailscale");
    expect(
      classifyRequestTransport(request({ "x-forwarded-for": "FD7A:115C:A1E0::12" }, "127.0.0.1")),
    ).toBe("tailscale");
    expect(
      classifyRequestTransport(request({ "x-forwarded-for": "[::1]:8443" }, "127.0.0.1")),
    ).toBe("loopback");
    // A proxy that names something that is not an address vouches for nobody.
    expect(
      classifyRequestTransport(request({ "x-forwarded-for": "unknown, 127.0.0.1" }, "127.0.0.1")),
    ).toBe("lan-or-proxy");
  });

  it("a spoofed header from a peer that is not a proxy changes nothing", () => {
    // A LAN or public client claiming to be this machine, a tailnet client, or a tunnel.
    for (const peer of ["192.168.1.20", "203.0.113.9", "::ffff:192.168.1.20"]) {
      expect(
        classifyRequestTransport(
          request(
            {
              "x-forwarded-for": "127.0.0.1",
              "x-forwarded-proto": "https",
              "cf-connecting-ip": "127.0.0.1",
              "cf-ray": "8f1b",
            },
            peer,
          ),
        ),
        peer,
      ).toBe("lan-or-proxy");
    }
    expect(
      classifyRequestTransport(request({ "x-forwarded-for": "127.0.0.1" }, "100.72.10.4")),
    ).toBe("tailscale");
  });

  it("public traffic a loopback proxy or tunnel delivers is never this machine, even when the client sent its own header and the proxy appended", () => {
    const proxied = (forwardedFor: string) =>
      classifyRequestTransport(request({ "x-forwarded-for": forwardedFor }, "127.0.0.1"));
    expect(proxied("203.0.113.9")).toBe("lan-or-proxy");
    expect(proxied("127.0.0.1, 203.0.113.9")).toBe("lan-or-proxy");
    expect(proxied("192.168.1.20")).toBe("lan-or-proxy");
    // Private transports only refuses it, and lets a local request through a local proxy by.
    expect(transportAllowedByPolicy(proxied("127.0.0.1, 203.0.113.9"), "private-e2ee-only")).toBe(
      false,
    );
    expect(transportAllowedByPolicy(proxied("127.0.0.1"), "private-e2ee-only")).toBe(true);
    expect(
      transportAllowedByPolicy(
        classifyRequestTransport(request({}, "127.0.0.1")),
        "private-e2ee-only",
      ),
    ).toBe(true);
    expect(transportAllowedByPolicy(proxied("100.72.10.4"), "private-e2ee-only")).toBe(true);
  });

  it("everything else is LAN or proxy", () => {
    expect(classifyRequestTransport(request({}, "192.168.1.20"))).toBe("lan-or-proxy");
    expect(classifyRequestTransport(request({}, "203.0.113.9"))).toBe("lan-or-proxy");
    expect(classifyRequestTransport(request({}))).toBe("lan-or-proxy");
  });

  // A socket closed before its address was read, or a listener without addresses, names no peer.
  // That is not this machine, and nothing the request says about itself makes it one.
  it("a request that names no peer is remote, whatever it claims, and Private transports only refuses it", () => {
    const unknown = request({
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-proto": "https",
      "cf-connecting-ip": "127.0.0.1",
      "cf-ray": "8f1b",
    });
    expect(classifyRequestTransport(unknown)).toBe("lan-or-proxy");
    expect(transportAllowedByPolicy(classifyRequestTransport(unknown), "private-e2ee-only")).toBe(
      false,
    );
    expect(
      transportPolicyRefusal(classifyRequestTransport(unknown), "private-e2ee-only")?.status,
    ).toBe(403);
    expect(
      classifyRequestTransport(request({ "x-forwarded-for": "100.72.10.4" }, "not-an-address")),
    ).toBe("lan-or-proxy");
  });

  it("private transports are loopback and Tailscale only", () => {
    expect(isPrivateTransport("loopback")).toBe(true);
    expect(isPrivateTransport("tailscale")).toBe(true);
    expect(isPrivateTransport("tunnel")).toBe(false);
    expect(isPrivateTransport("lan-or-proxy")).toBe(false);
  });

  it.effect(
    "Private transports only answers a proxied public request with 403 and lets a local one by",
    () =>
      Effect.gen(function* () {
        const proxied = request({ "x-forwarded-for": "127.0.0.1, 203.0.113.9" }, "127.0.0.1");
        const refusal = transportPolicyRefusal(
          classifyRequestTransport(proxied),
          "private-e2ee-only",
        );
        expect(refusal?.status).toBe(403);
        const body = yield* Effect.promise(() => HttpServerResponse.toWeb(refusal!).json());
        expect(body).toMatchObject({
          code: "REMOTE_TRANSPORT_NOT_ALLOWED",
          transport: "lan-or-proxy",
        });
        expect(
          transportPolicyRefusal(
            classifyRequestTransport(request({ "x-forwarded-for": "127.0.0.1" }, "127.0.0.1")),
            "private-e2ee-only",
          ),
        ).toBeNull();
        expect(
          transportPolicyRefusal(
            classifyRequestTransport(request({}, "127.0.0.1")),
            "private-e2ee-only",
          ),
        ).toBeNull();
        expect(
          transportPolicyRefusal(
            classifyRequestTransport(request({ "x-forwarded-for": "100.72.10.4" }, "127.0.0.1")),
            "private-e2ee-only",
          ),
        ).toBeNull();
        // A spoofing LAN client is refused too, as any proxy is, and the policy off lets it by.
        expect(
          transportPolicyRefusal(
            classifyRequestTransport(request({ "x-forwarded-for": "127.0.0.1" }, "192.168.1.20")),
            "private-e2ee-only",
          )?.status,
        ).toBe(403);
        expect(transportPolicyRefusal(classifyRequestTransport(proxied), "any")).toBeNull();
      }),
  );
});
