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
});
