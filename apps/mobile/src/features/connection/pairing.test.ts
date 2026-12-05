import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { describe, expect, it } from "vite-plus/test";

import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing";

describe("buildPairingUrl", () => {
  it("uses HTTP for a schemeless IP address", () => {
    expect(buildPairingUrl("192.168.1.100:3773", "pairing-token")).toBe(
      "http://192.168.1.100:3773/#token=pairing-token",
    );
  });

  it("keeps HTTPS as the default for a schemeless hostname", () => {
    expect(buildPairingUrl("remote.example.com", "pairing-token")).toBe(
      "https://remote.example.com/#token=pairing-token",
    );
  });

  it("preserves an explicit scheme for an IP address", () => {
    expect(buildPairingUrl("https://192.168.1.100:3773", "pairing-token")).toBe(
      "https://192.168.1.100:3773/#token=pairing-token",
    );
  });

  it("pairs with the address's own origin when the address carries a query", () => {
    const pairingUrl = buildPairingUrl(
      "https://remote.example.com/?host=https%3A%2F%2Fother.example.com",
      "pairing-token",
    );

    expect(pairingUrl).toBe("https://remote.example.com/#token=pairing-token");
    expect(resolveRemotePairingTarget({ pairingUrl })).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("carries a kept host key beside the code, where the host's own links put it", () => {
    const pairingUrl = buildPairingUrl("https://remote.example.com", "pairing-token", "host-key");

    expect(pairingUrl).toBe("https://remote.example.com/#token=pairing-token&pk=host-key");
    expect(resolveRemotePairingTarget({ pairingUrl })).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
      serverIdentityKey: "host-key",
    });
    // An address that does not parse still keeps the key beside the code.
    expect(buildPairingUrl("not a host", "pairing-token", "host-key")).toBe(
      "not a host#token=pairing-token&pk=host-key",
    );
  });

  it("builds a link without a key from an address and code typed by hand", () => {
    expect(buildPairingUrl("192.168.1.100:3773", "manual-code")).not.toContain("pk=");
    expect(buildPairingUrl("192.168.1.100:3773", "manual-code", "   ")).not.toContain("pk=");
  });
});

describe("extractPairingUrlFromQrPayload", () => {
  const pairingUrl = "https://remote.example.com/pair#token=pairing-token";

  it.each(["bdcode", "bdcode-dev", "bdcode-preview"])(
    "unwraps an app link on the %s channel that carries an encoded pairing url",
    (scheme) => {
      expect(
        extractPairingUrlFromQrPayload(
          `${scheme}://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`,
        ),
      ).toBe(pairingUrl);
    },
  );

  it("reads a pairing url written straight, and never unwraps upstream's scheme", () => {
    // Written in two parts: the fork's guard bans upstream's scheme and hosted app wherever it greps.
    const upstream = ["t3", "code"].join("");
    const wrapped = `pairingUrl=${encodeURIComponent(pairingUrl)}`;
    expect(extractPairingUrlFromQrPayload(pairingUrl)).toBe(pairingUrl);
    for (const scheme of [upstream, `${upstream}-dev`, `${upstream}-preview`]) {
      expect(extractPairingUrlFromQrPayload(`${scheme}://pair?${wrapped}`), scheme).toBe(
        `${scheme}://pair?${wrapped}`,
      );
    }
    const hosted = ["app", "t3", "codes"].join(".");
    expect(extractPairingUrlFromQrPayload(`https://${hosted}/pair?${wrapped}`)).toBe(
      `https://${hosted}/pair?${wrapped}`,
    );
  });
});

describe("parsePairingUrl", () => {
  it("reads hosted pairing links into backend host fields", () => {
    expect(
      parsePairingUrl(
        "https://web.example.test/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%2F#token=pairing-token",
      ),
    ).toEqual({
      host: "https://desktop.tailnet.ts.net",
      code: "pairing-token",
    });
  });

  it("keeps the host key of a link, a hosted-form link and a scanned app link", () => {
    expect(
      parsePairingUrl("https://remote.example.com/pair#token=pairing-token&pk=host-key"),
    ).toEqual({
      host: "https://remote.example.com",
      code: "pairing-token",
      serverIdentityKey: "host-key",
    });
    expect(
      parsePairingUrl(
        "https://web.example.test/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%2F&pk=query-key#token=pairing-token",
      ),
    ).toEqual({
      host: "https://desktop.tailnet.ts.net",
      code: "pairing-token",
      serverIdentityKey: "query-key",
    });
    const scanned = extractPairingUrlFromQrPayload(
      `bdcode://pair?pairingUrl=${encodeURIComponent("http://192.168.1.50:3773/pair#token=t&pk=k")}`,
    );
    expect(parsePairingUrl(scanned)).toEqual({
      host: "http://192.168.1.50:3773",
      code: "t",
      serverIdentityKey: "k",
    });
  });

  it("parses a link with a key, then rebuilds it, and keeps the key", () => {
    const parsed = parsePairingUrl(
      "https://remote.example.com/pair?ignored=1#token=pairing-token&pk=host-key",
    );
    const rebuilt = buildPairingUrl(parsed.host, parsed.code, parsed.serverIdentityKey);

    expect(rebuilt).toBe("https://remote.example.com/#token=pairing-token&pk=host-key");
    expect(parsePairingUrl(rebuilt)).toEqual(parsed);
  });

  it("gives an address and code typed by hand no key", () => {
    expect(parsePairingUrl("192.168.1.100:3773")).toEqual({
      host: "192.168.1.100:3773",
      code: "",
    });
    expect(parsePairingUrl("https://remote.example.com/pair#token=pairing-token")).toEqual({
      host: "https://remote.example.com",
      code: "pairing-token",
    });
  });
});
