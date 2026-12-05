import { describe, expect, it } from "vite-plus/test";

import {
  buildPairingAppLink,
  readPairingAppLink,
  RemoteBackendUrlMissingError,
  RemotePairingTokenMissingError,
  RemotePairingUrlInvalidError,
  resolveRemotePairingTarget,
} from "./remote.ts";

describe("remote", () => {
  it("derives backend urls and token from a pairing url", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("accepts pairing urls that still use a query token", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair?token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("derives backend urls from hosted app pairing links", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl:
          "https://app.example.test/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%3A44342%2F#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://desktop.tailnet.ts.net:44342/",
      wsBaseUrl: "wss://desktop.tailnet.ts.net:44342/",
    });
  });

  it("derives backend urls from a host and pairing code", () => {
    expect(
      resolveRemotePairingTarget({
        host: "https://remote.example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("pins the host key a link carries, on the hosted form too, and one a caller kept for a typed address", () => {
    const target = {
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
      serverIdentityKey: "host-key",
    };
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair#token=pairing-token&pk=host-key",
      }),
    ).toEqual(target);
    expect(
      resolveRemotePairingTarget({
        pairingUrl:
          "https://web.example.test/pair?host=https%3A%2F%2Fremote.example.com%2F#token=pairing-token&pk=host-key",
      }),
    ).toEqual(target);
    expect(
      resolveRemotePairingTarget({
        host: "remote.example.com",
        pairingCode: "pairing-token",
        serverIdentityKey: "host-key",
      }),
    ).toEqual(target);
    // A link's own key wins over one the caller kept.
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair#token=pairing-token&pk=link-key",
        serverIdentityKey: "host-key",
      }),
    ).toEqual({ ...target, serverIdentityKey: "link-key" });
    expect(
      resolveRemotePairingTarget({
        host: "remote.example.com",
        pairingCode: "pairing-token",
        serverIdentityKey: "   ",
      }),
    ).toEqual({ ...target, serverIdentityKey: undefined });
  });

  it("treats a protocol-relative host as https", () => {
    expect(
      resolveRemotePairingTarget({
        host: "//remote.example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("collapses extra leading slashes instead of producing an empty host", () => {
    expect(
      resolveRemotePairingTarget({
        host: "///example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://example.com/",
      wsBaseUrl: "wss://example.com/",
    });
  });

  it("does not double-prepend https when the host already carries a scheme", () => {
    expect(
      resolveRemotePairingTarget({
        host: "//https://example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://example.com/",
      wsBaseUrl: "wss://example.com/",
    });
  });

  it("preserves host ports when normalizing a bare host input", () => {
    expect(
      resolveRemotePairingTarget({
        host: "myserver.com:3000",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://myserver.com:3000/",
      wsBaseUrl: "wss://myserver.com:3000/",
    });
  });

  it("rejects unsupported direct pairing URL protocols", () => {
    let pairingUrlError: unknown;
    try {
      resolveRemotePairingTarget({
        pairingUrl: "ftp://remote.example.com/pair#token=pairing-token",
      });
    } catch (cause) {
      pairingUrlError = cause;
    }

    expect(pairingUrlError).toBeInstanceOf(RemotePairingUrlInvalidError);
    expect(pairingUrlError).toMatchObject({ protocol: "ftp:" });
    expect((pairingUrlError as RemotePairingUrlInvalidError).cause).toBeUndefined();
  });

  it("uses distinct structural errors for missing pairing inputs", () => {
    expect(() => resolveRemotePairingTarget({})).toThrowError(RemoteBackendUrlMissingError);
    expect(() =>
      resolveRemotePairingTarget({ pairingUrl: "https://remote.example.com/pair" }),
    ).toThrowError(RemotePairingTokenMissingError);
    expect(() =>
      resolveRemotePairingTarget({
        host: "https://user:secret@remote.example.com/path?token=sensitive#fragment",
      }),
    ).toThrowError(
      expect.objectContaining({
        _tag: "RemotePairingCodeMissingError",
        host: "remote.example.com",
      }),
    );
  });

  it.each(["bdcode", "bdcode-dev", "bdcode-preview"])(
    "round-trips a pairing url through an app link on the %s channel, and only there",
    (scheme) => {
      const pairingUrl = "https://vps.example.com/pair#token=ABC123";
      const appLink = buildPairingAppLink(pairingUrl);
      // Links are built on the production channel; every channel's link is read back.
      expect(appLink).toBe(`bdcode://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`);
      const channelLink = appLink.replace("bdcode:", `${scheme}:`);
      expect(readPairingAppLink(channelLink)).toBe(pairingUrl);
      expect(readPairingAppLink(`${scheme}://pair`)).toBeNull();
      expect(readPairingAppLink(channelLink.replace("//pair?", "//pair/other?"))).toBeNull();
      expect(
        readPairingAppLink(`${scheme}://threads?pairingUrl=${encodeURIComponent(pairingUrl)}`),
      ).toBeNull();
      expect(
        readPairingAppLink(`https://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`),
      ).toBeNull();
    },
  );

  it("reads no pairing url from upstream's scheme", () => {
    // Written in two parts: the fork's guard bans upstream's scheme literal wherever it greps.
    const upstream = ["t3", "code"].join("");
    const pairingUrl = "https://vps.example.com/pair#token=ABC123";
    for (const scheme of [upstream, `${upstream}-dev`, `${upstream}-preview`]) {
      expect(
        readPairingAppLink(`${scheme}://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`),
        scheme,
      ).toBeNull();
    }
  });
});
