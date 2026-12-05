/**
 * The server's secret store as the push credentials use it (bd/specs/relay-and-mobile.md, J9):
 * one secret per provider under userdata/secrets, written with the store's owner-only permissions
 * and atomic rename, from the server and from `bdcode push` alike.
 */
import * as Credentials from "@bdcode/kit/push/credentials";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const SECRET_NAMES: Record<Credentials.PushProvider, string> = {
  apns: "push-apns-key",
  fcm: "push-fcm-service-account",
};

export const layer = Layer.effect(
  Credentials.PushCredentialStore,
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const failure =
      (provider: Credentials.PushProvider, operation: "read" | "write" | "remove") =>
      (cause: ServerSecretStore.SecretStoreError) =>
        new Credentials.PushCredentialError({ provider, operation, cause });
    // Untraced: each call is one store operation, which the store spans itself.
    return Credentials.PushCredentialStore.of({
      read: Effect.fnUntraced(function* (provider: Credentials.PushProvider) {
        return yield* secrets
          .get(SECRET_NAMES[provider])
          .pipe(Effect.mapError(failure(provider, "read")));
      }),
      write: Effect.fnUntraced(function* (provider: Credentials.PushProvider, value: Uint8Array) {
        yield* secrets
          .set(SECRET_NAMES[provider], value)
          .pipe(Effect.mapError(failure(provider, "write")));
      }),
      remove: Effect.fnUntraced(function* (provider: Credentials.PushProvider) {
        yield* secrets
          .remove(SECRET_NAMES[provider])
          .pipe(Effect.mapError(failure(provider, "remove")));
      }),
    });
  }),
);
