/**
 * The credentials the push senders need (bd/specs/relay-and-mobile.md, J8), stored in the
 * environment's secret store by `bdcode push apns set` and `bdcode push fcm set` (J9). The sink
 * reads them only when Push notifications is on and a registered phone needs them, and reads
 * afresh every time, so a key stored or cleared under a running server is used or dropped at once.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Key validation needs Node's crypto: Effect's Crypto cannot import a PKCS#8 key.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { ApnsCredentials } from "./apns.ts";
import { ServiceAccount, type FcmCredentials } from "./fcm.ts";

/**
 * The stored half of the APNs credentials: the key and its ids. The bundle id, which is the APNs
 * topic, and the environment come from each phone's registration, because one key serves every
 * build of the app.
 */
export type ApnsKeyCredentials = Omit<ApnsCredentials, "bundleId" | "environment">;

export type PushProvider = "apns" | "fcm";

export class PushCredentialError extends Schema.TaggedError<PushCredentialError>()(
  "PushCredentialError",
  {
    provider: Schema.Literals(["apns", "fcm"]),
    operation: Schema.Literals(["read", "write", "remove"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} the ${this.provider} push credentials.`;
  }
}

/** The input was refused, so nothing was stored. The message names the problem, never the key. */
export class PushCredentialInvalidError extends Schema.TaggedError<PushCredentialInvalidError>()(
  "PushCredentialInvalidError",
  {
    provider: Schema.Literals(["apns", "fcm"]),
    problem: Schema.Literals(["key", "keyId", "teamId", "serviceAccount"]),
  },
) {
  override get message(): string {
    switch (this.problem) {
      case "key":
        return this.provider === "apns"
          ? "The key file is not an APNs signing key: it must hold an EC P-256 private key, as the .p8 file Apple issued does."
          : "The service account's private_key is not an RSA key. Use a key file Google generated.";
      case "keyId":
        return "The APNs key id must be 10 upper-case letters and digits, as Apple shows it.";
      case "teamId":
        return "The APNs team id must be 10 upper-case letters and digits, as Apple shows it.";
      case "serviceAccount":
        return "The file is not a Google service-account key file: it needs project_id, client_email and private_key.";
    }
  }
}

/**
 * Where the credentials live: the environment's secret store, one secret per provider. The server
 * adapts its own store to this (`apps/server/src/bd/pushCredentialStore.ts`), so the store's
 * owner-only permissions and atomic writes apply from the server and from the CLI alike.
 */
export class PushCredentialStore extends Context.Service<
  PushCredentialStore,
  {
    readonly read: (
      provider: PushProvider,
    ) => Effect.Effect<Option.Option<Uint8Array>, PushCredentialError>;
    readonly write: (
      provider: PushProvider,
      value: Uint8Array,
    ) => Effect.Effect<void, PushCredentialError>;
    /** Removes the credential, whether or not there is one. */
    readonly remove: (provider: PushProvider) => Effect.Effect<void, PushCredentialError>;
  }
>()("@bdcode/kit/push/credentials/PushCredentialStore") {}

export class PushCredentials extends Context.Service<
  PushCredentials,
  {
    /** The APNs key, or none: nothing is sent to iPhones then. Read afresh each time. */
    readonly apns: Effect.Effect<ApnsKeyCredentials | null, PushCredentialError>;
    /** The FCM service account, or none: nothing is sent to Android phones then. Read afresh each time. */
    readonly fcm: Effect.Effect<FcmCredentials | null, PushCredentialError>;
    /** Checks the ids and the .p8 text, then replaces the stored APNs key. A refused input stores nothing. */
    readonly setApns: (input: {
      readonly teamId: string;
      readonly keyId: string;
      /** The text of the .p8 file. */
      readonly keyPem: string;
    }) => Effect.Effect<void, PushCredentialError | PushCredentialInvalidError>;
    readonly clearApns: () => Effect.Effect<void, PushCredentialError>;
    /** Checks the service-account file's text, then replaces the stored one. A refused input stores nothing. */
    readonly setFcm: (
      serviceAccountJson: string,
    ) => Effect.Effect<void, PushCredentialError | PushCredentialInvalidError>;
    readonly clearFcm: () => Effect.Effect<void, PushCredentialError>;
  }
>()("@bdcode/kit/push/credentials/PushCredentials") {}

/** Apple's team ids and key ids are ten upper-case letters and digits. */
const APPLE_ID = /^[A-Z0-9]{10}$/;

/**
 * The key re-encoded as PKCS#8 PEM, so the store holds the key and nothing else the file carried;
 * null unless it is the kind of key named.
 */
const canonicalPem = (
  pem: string,
  isKind: (key: NodeCrypto.KeyObject) => boolean,
): string | null => {
  try {
    const key = NodeCrypto.createPrivateKey(pem);
    return isKind(key) ? key.export({ type: "pkcs8", format: "pem" }).toString() : null;
  } catch {
    return null;
  }
};

const isEcP256 = (key: NodeCrypto.KeyObject): boolean =>
  key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
const isRsa = (key: NodeCrypto.KeyObject): boolean => key.asymmetricKeyType === "rsa";

/** What the store holds for each provider, as JSON: the key and what names it. */
const StoredApns = Schema.fromJsonString(
  Schema.Struct({ teamId: Schema.String, keyId: Schema.String, privateKey: Schema.String }),
);
const StoredFcm = Schema.fromJsonString(
  Schema.Struct({
    projectId: Schema.String,
    clientEmail: Schema.String,
    privateKey: Schema.String,
  }),
);
const decodeStoredApns = Schema.decodeUnknownEffect(StoredApns);
const decodeStoredFcm = Schema.decodeUnknownEffect(StoredFcm);
const decodeServiceAccount = Schema.decodeUnknownEffect(Schema.fromJsonString(ServiceAccount));
const encodeStoredApns = Schema.encodeSync(StoredApns);
const encodeStoredFcm = Schema.encodeSync(StoredFcm);

const utf8 = new TextEncoder();
const decodeText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const make = Effect.gen(function* () {
  const store = yield* PushCredentialStore;

  const readApns = Effect.fn("bd.push.credentials.read_apns")(function* () {
    const stored = yield* store.read("apns");
    if (Option.isNone(stored)) return null;
    const decoded = yield* decodeStoredApns(decodeText(stored.value)).pipe(
      Effect.mapError(
        (cause) => new PushCredentialError({ provider: "apns", operation: "read", cause }),
      ),
    );
    return {
      teamId: decoded.teamId,
      keyId: decoded.keyId,
      privateKey: Redacted.make(decoded.privateKey),
    };
  });

  const readFcm = Effect.fn("bd.push.credentials.read_fcm")(function* () {
    const stored = yield* store.read("fcm");
    if (Option.isNone(stored)) return null;
    const decoded = yield* decodeStoredFcm(decodeText(stored.value)).pipe(
      Effect.mapError(
        (cause) => new PushCredentialError({ provider: "fcm", operation: "read", cause }),
      ),
    );
    return {
      projectId: decoded.projectId,
      clientEmail: decoded.clientEmail,
      privateKey: Redacted.make(decoded.privateKey),
    };
  });

  const setApns: PushCredentials["Service"]["setApns"] = Effect.fn("bd.push.credentials.set_apns")(
    function* (input) {
      if (!APPLE_ID.test(input.keyId)) {
        return yield* new PushCredentialInvalidError({ provider: "apns", problem: "keyId" });
      }
      if (!APPLE_ID.test(input.teamId)) {
        return yield* new PushCredentialInvalidError({ provider: "apns", problem: "teamId" });
      }
      const privateKey = canonicalPem(input.keyPem, isEcP256);
      if (privateKey === null) {
        return yield* new PushCredentialInvalidError({ provider: "apns", problem: "key" });
      }
      yield* store.write(
        "apns",
        utf8.encode(encodeStoredApns({ teamId: input.teamId, keyId: input.keyId, privateKey })),
      );
    },
  );

  const clearApns: PushCredentials["Service"]["clearApns"] = Effect.fn(
    "bd.push.credentials.clear_apns",
  )(() => store.remove("apns"));

  const setFcm: PushCredentials["Service"]["setFcm"] = Effect.fn("bd.push.credentials.set_fcm")(
    function* (serviceAccountJson) {
      const account = yield* decodeServiceAccount(serviceAccountJson).pipe(
        Effect.mapError(
          () => new PushCredentialInvalidError({ provider: "fcm", problem: "serviceAccount" }),
        ),
      );
      const privateKey = canonicalPem(account.private_key.replaceAll("\\n", "\n"), isRsa);
      if (privateKey === null) {
        return yield* new PushCredentialInvalidError({ provider: "fcm", problem: "key" });
      }
      yield* store.write(
        "fcm",
        utf8.encode(
          encodeStoredFcm({
            projectId: account.project_id,
            clientEmail: account.client_email,
            privateKey,
          }),
        ),
      );
    },
  );

  const clearFcm: PushCredentials["Service"]["clearFcm"] = Effect.fn(
    "bd.push.credentials.clear_fcm",
  )(() => store.remove("fcm"));

  return PushCredentials.of({
    apns: readApns(),
    fcm: readFcm(),
    setApns,
    clearApns,
    setFcm,
    clearFcm,
  });
});

export const layer: Layer.Layer<PushCredentials, never, PushCredentialStore> = Layer.effect(
  PushCredentials,
  make,
);
