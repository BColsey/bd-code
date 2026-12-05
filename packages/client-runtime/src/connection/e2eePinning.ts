import { msg } from "gt-i18n";
import { decodeIdentityKey, identityFingerprint } from "@t3tools/shared/socketE2ee";
import * as Option from "effect/Option";

import { translatableDetail } from "../errors/translatable.ts";
import type { ConnectionCatalogEntry } from "./catalog.ts";
import { ConnectionBlockedError, type ConnectionTarget } from "./model.ts";
import { connectionRouteId, connectionRoutes } from "./routes.ts";

const bearerKey = (entry: ConnectionCatalogEntry, routeIndex: number): string | undefined => {
  const route = connectionRoutes(entry)[routeIndex];
  const profile = route === undefined ? undefined : Option.getOrUndefined(route.profile);
  return profile?._tag === "BearerConnectionProfile" ? profile.serverIdentityKey : undefined;
};

/**
 * The server's E2EE identity key a saved environment already pins, from the first route that has
 * one. A route added or re-paired without a key inherits it, so an environment never falls back to
 * a plaintext session because a later link carried less than the first.
 */
export function savedServerIdentityKey(
  entry: ConnectionCatalogEntry | undefined,
): string | undefined {
  if (entry === undefined) return undefined;
  const routes = connectionRoutes(entry);
  for (let index = 0; index < routes.length; index += 1) {
    const key = bearerKey(entry, index);
    if (key !== undefined) return key;
  }
  return undefined;
}

/** The key pinned for the route in use, or the preferred one while disconnected. */
export function routeServerIdentityKey(
  entry: ConnectionCatalogEntry | undefined,
  connectedTarget: ConnectionTarget | null,
): string | undefined {
  if (entry === undefined) return undefined;
  const routes = connectionRoutes(entry);
  const index =
    connectedTarget === null
      ? 0
      : Math.max(
          0,
          routes.findIndex(
            (route) => connectionRouteId(route.target) === connectionRouteId(connectedTarget),
          ),
        );
  return bearerKey(entry, index);
}

/** `XXXX-XXXX-…` over a pinned key, for a person to compare with the host's Settings. */
export function pinnedKeyFingerprint(serverIdentityKey: string | undefined): string | null {
  const publicKey =
    serverIdentityKey === undefined ? undefined : decodeIdentityKey(serverIdentityKey);
  return publicKey === undefined ? null : identityFingerprint(publicKey);
}

interface E2eeIdentityMismatch {
  readonly _tag: "E2eeIdentityMismatchError";
  readonly pinnedFingerprint: string;
  readonly receivedFingerprint: string;
}

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && name in value
    ? (value as Record<string, unknown>)[name]
    : undefined;

const isIdentityMismatch = (cause: unknown): cause is E2eeIdentityMismatch =>
  field(cause, "_tag") === "E2eeIdentityMismatchError";

/**
 * The refusal for a host that presented another key than the pinned one: the socket closed during
 * the E2EE handshake with `E2eeIdentityMismatchError`. Blocked, so it is shown and not retried:
 * retrying would only ask the same host for the same key again.
 */
export function e2eeIdentityRefusal(error: unknown, label: string): ConnectionBlockedError | null {
  // An `RpcClientError` carries the socket error as its `reason`; the handshake error is its cause.
  const mismatch = field(field(error, "reason"), "cause");
  if (!isIdentityMismatch(mismatch)) return null;
  return new ConnectionBlockedError({
    reason: "configuration",
    ...translatableDetail(
      msg(
        "{host} presented a different encryption key than the one saved for it, so the connection was refused. It is not the machine you paired with, or its key was replaced. Remove it and pair again with a new link.",
        { host: label },
      ),
      msg("Expected key {expected}; received {received}.", {
        expected: mismatch.pinnedFingerprint,
        received: mismatch.receivedFingerprint,
      }),
    ),
  });
}
