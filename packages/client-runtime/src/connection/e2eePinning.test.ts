import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Socket from "effect/socket/Socket";

import {
  encodeIdentityKey,
  E2eeIdentityMismatchError,
  generateIdentityKeypair,
  identityFingerprint,
  layerE2eeCrypto,
} from "@t3tools/shared/socketE2ee";

import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./catalog.ts";
import { BearerConnectionTarget } from "./model.ts";
import {
  e2eeIdentityRefusal,
  pinnedKeyFingerprint,
  routeServerIdentityKey,
  savedServerIdentityKey,
} from "./e2eePinning.ts";

const ENVIRONMENT_ID = "environment-1" as never;

const entry = (serverIdentityKey?: string): ConnectionCatalogEntry => {
  const target = new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    connectionId: "bearer:environment-1",
    label: "Paired environment",
  });
  return {
    target,
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: "bearer:environment-1",
        environmentId: ENVIRONMENT_ID,
        label: "Paired environment",
        httpBaseUrl: "https://remote.example.test/",
        wsBaseUrl: "wss://remote.example.test/",
        ...(serverIdentityKey ? { serverIdentityKey } : {}),
      }),
    ),
    enabled: true,
  };
};

/** What the RPC protocol fails a pending request with when the E2EE handshake closes the socket. */
const socketClosedBy = (cause: unknown) => ({
  _tag: "RpcClientError" as const,
  reason: new Socket.SocketReadError({ cause }),
});

describe("E2EE pinning", () => {
  it.effect("shows a pinned key as the fingerprint the host's Settings show", () =>
    Effect.gen(function* () {
      const keypair = yield* generateIdentityKeypair();
      expect(pinnedKeyFingerprint(encodeIdentityKey(keypair.publicKey))).toBe(
        identityFingerprint(keypair.publicKey),
      );
      expect(pinnedKeyFingerprint("not-a-key")).toBeNull();
    }).pipe(Effect.provide(layerE2eeCrypto)),
  );

  it("finds the key a saved environment pins, on any of its routes", () => {
    expect(savedServerIdentityKey(undefined)).toBeUndefined();
    expect(savedServerIdentityKey(entry())).toBeUndefined();
    expect(savedServerIdentityKey(entry("saved-key"))).toBe("saved-key");
    const pinned = entry("saved-key");
    expect(
      savedServerIdentityKey({
        ...entry(),
        alternateRoutes: [{ target: pinned.target, profile: pinned.profile }],
      }),
    ).toBe("saved-key");
  });

  it("reads the key of the route in use, and falls back to the preferred route", () => {
    const first = entry("first-key");
    const second = entry();
    const twoRoutes = {
      ...first,
      alternateRoutes: [
        {
          target: new BearerConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            connectionId: "bearer:environment-1:lan",
            label: "Paired environment",
          }),
          profile: Option.some(
            new BearerConnectionProfile({
              ...(second.profile as Option.Some<BearerConnectionProfile>).value,
              connectionId: "bearer:environment-1:lan",
            }),
          ),
        },
      ],
    };
    expect(routeServerIdentityKey(twoRoutes, null)).toBe("first-key");
    expect(
      routeServerIdentityKey(twoRoutes, twoRoutes.alternateRoutes![0]!.target),
    ).toBeUndefined();
    expect(routeServerIdentityKey(twoRoutes, first.target)).toBe("first-key");
    expect(routeServerIdentityKey(undefined, null)).toBeUndefined();
  });

  it("refuses only the handshake's identity mismatch, naming both keys", () => {
    const refusal = e2eeIdentityRefusal(
      socketClosedBy(
        new E2eeIdentityMismatchError({
          pinnedFingerprint: "AAAA-1111",
          receivedFingerprint: "BBBB-2222",
        }),
      ),
      "Mac",
    );
    expect(refusal).toMatchObject({ _tag: "ConnectionBlockedError", reason: "configuration" });
    expect(refusal?.detail).toContain("Mac presented a different encryption key");
    expect(refusal?.detail).toContain("Expected key AAAA-1111; received BBBB-2222.");

    // Anything else that closes the socket stays the transport failure it was.
    expect(e2eeIdentityRefusal(socketClosedBy(new Error("timeout")), "Mac")).toBeNull();
    expect(
      e2eeIdentityRefusal(
        {
          _tag: "RpcClientError",
          reason: new Socket.SocketOpenError({ kind: "Unknown", cause: new Error("refused") }),
        },
        "Mac",
      ),
    ).toBeNull();
    // The text alone, without the typed cause, is not a refusal.
    expect(
      e2eeIdentityRefusal(socketClosedBy(new Error("E2EE_IDENTITY_MISMATCH: fake")), "Mac"),
    ).toBeNull();
  });
});
