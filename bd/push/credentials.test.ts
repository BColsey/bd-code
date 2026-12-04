// @effect-diagnostics nodeBuiltinImport:off -- The fixtures are throwaway keys from node:crypto; no real credential is used.
import * as NodeCrypto from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as Credentials from "./credentials.ts";
import { captureTelemetry } from "./testing.ts";

const TEAM_ID = "A1B2C3D4E5";
const KEY_ID = "ABC123DEFG";

const pem = (key: NodeCrypto.KeyObject): string =>
  key.export({ type: "pkcs8", format: "pem" }).toString();
const p256 = pem(NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey);
const p384 = pem(NodeCrypto.generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey);
const rsa = pem(NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey);
/** The base64 body of each PEM, which must never reach an error, a log or a span. */
const body = (key: string): string => key.split("\n")[1]!;
const KEY_BYTES = [body(p256), body(p384), body(rsa)];

/** A service-account file as Google writes it, with fields the sender does not need. */
const serviceAccountJson = (privateKey: string) =>
  JSON.stringify({
    type: "service_account",
    project_id: "my-project",
    private_key_id: "0123456789abcdef0123",
    private_key: privateKey,
    client_email: "sender@my-project.iam.gserviceaccount.com",
    client_id: "117000000000000000000",
    token_uri: "https://oauth2.googleapis.com/token",
  });

type Service = Credentials.PushCredentials["Service"];

/** The service over an in-memory store, as the server builds it: once, then read and written. */
const harness = Effect.gen(function* () {
  const stored = yield* Ref.make<ReadonlyMap<Credentials.PushProvider, Uint8Array>>(new Map());
  const layerStore = Layer.succeed(
    Credentials.PushCredentialStore,
    Credentials.PushCredentialStore.of({
      read: (provider) =>
        Effect.map(Ref.get(stored), (secrets) => Option.fromUndefinedOr(secrets.get(provider))),
      write: (provider, bytes) =>
        Ref.update(stored, (secrets) => new Map(secrets).set(provider, bytes)),
      remove: (provider) =>
        Ref.update(stored, (secrets) => {
          const next = new Map(secrets);
          next.delete(provider);
          return next;
        }),
    }),
  );
  const credentials = yield* Credentials.PushCredentials.pipe(
    Effect.provide(Credentials.layer.pipe(Layer.provide(layerStore))),
  );
  return { credentials, stored };
});

const apnsInput = { teamId: TEAM_ID, keyId: KEY_ID, keyPem: p256 };
const isInvalid = Schema.is(Credentials.PushCredentialInvalidError);

const refusedCases: ReadonlyArray<{
  readonly name: string;
  readonly provider: Credentials.PushProvider;
  readonly problem: Credentials.PushCredentialInvalidError["problem"];
  readonly run: (
    credentials: Service,
  ) => Effect.Effect<
    void,
    Credentials.PushCredentialError | Credentials.PushCredentialInvalidError
  >;
}> = [
  {
    name: "a key id that is not Apple's shape",
    provider: "apns",
    problem: "keyId",
    run: (credentials) => credentials.setApns({ ...apnsInput, keyId: "abc" }),
  },
  {
    name: "a team id that is not Apple's shape",
    provider: "apns",
    problem: "teamId",
    run: (credentials) => credentials.setApns({ ...apnsInput, teamId: "A1B2C3D4E5X" }),
  },
  {
    name: "an RSA key where the P-256 key should be",
    provider: "apns",
    problem: "key",
    run: (credentials) => credentials.setApns({ ...apnsInput, keyPem: rsa }),
  },
  {
    name: "a P-384 key",
    provider: "apns",
    problem: "key",
    run: (credentials) => credentials.setApns({ ...apnsInput, keyPem: p384 }),
  },
  {
    name: "a file that is not a key",
    provider: "apns",
    problem: "key",
    run: (credentials) => credentials.setApns({ ...apnsInput, keyPem: "not a key" }),
  },
  {
    name: "a service-account file without client_email",
    provider: "fcm",
    problem: "serviceAccount",
    run: (credentials) =>
      credentials.setFcm(JSON.stringify({ project_id: "my-project", private_key: rsa })),
  },
  {
    name: "a file that is not JSON",
    provider: "fcm",
    problem: "serviceAccount",
    run: (credentials) => credentials.setFcm(rsa),
  },
  {
    name: "a service account whose private_key is an EC key",
    provider: "fcm",
    problem: "key",
    run: (credentials) => credentials.setFcm(serviceAccountJson(p256)),
  },
];

describe("PushCredentials", () => {
  it.effect(
    "reads nothing until a key is stored, and reads afresh each time, so a running server needs no restart",
    () =>
      Effect.gen(function* () {
        const { credentials } = yield* harness;
        assert.isNull(yield* credentials.apns);
        assert.isNull(yield* credentials.fcm);

        yield* credentials.setApns(apnsInput);
        assert.deepStrictEqual(yield* credentials.apns, {
          teamId: TEAM_ID,
          keyId: KEY_ID,
          privateKey: Redacted.make(p256),
        });
        yield* credentials.setFcm(serviceAccountJson(rsa));
        const account = yield* credentials.fcm;
        assert.strictEqual(account?.projectId, "my-project");
        assert.strictEqual(account?.clientEmail, "sender@my-project.iam.gserviceaccount.com");
        assert.strictEqual(Redacted.value(account?.privateKey ?? Redacted.make("")), rsa);

        yield* credentials.clearApns();
        assert.isNull(yield* credentials.apns);
        assert.isNotNull(yield* credentials.fcm);
        yield* credentials.clearFcm();
        assert.isNull(yield* credentials.fcm);
      }),
  );

  it.effect(
    "stores the key as it was parsed and only the fields the senders need, not the rest of the file",
    () =>
      Effect.gen(function* () {
        const { credentials, stored } = yield* harness;
        yield* credentials.setApns(apnsInput);
        yield* credentials.setFcm(serviceAccountJson(rsa));
        const secrets = yield* Ref.get(stored);
        const storedKeys = (provider: Credentials.PushProvider) =>
          Object.keys(JSON.parse(new TextDecoder().decode(secrets.get(provider)))).toSorted();
        assert.deepStrictEqual(storedKeys("apns"), ["keyId", "privateKey", "teamId"]);
        assert.deepStrictEqual(storedKeys("fcm"), ["clientEmail", "privateKey", "projectId"]);
      }),
  );

  it.effect.each(refusedCases)(
    "refuses $name: stores nothing and names the problem without the key",
    (refused) =>
      Effect.gen(function* () {
        const { credentials, stored } = yield* harness;
        const error = yield* refused.run(credentials).pipe(Effect.flip);
        assert.isTrue(isInvalid(error));
        if (!isInvalid(error)) return;
        assert.strictEqual(error.provider, refused.provider);
        assert.strictEqual(error.problem, refused.problem);
        assert.strictEqual((yield* Ref.get(stored)).size, 0);
        for (const bytes of KEY_BYTES) assert.notInclude(error.message, bytes);
      }),
  );

  it.effect(
    "keeps key bytes out of logs and spans through set, a refused set, read and clear",
    () => {
      const telemetry = captureTelemetry();
      return Effect.gen(function* () {
        const { credentials } = yield* harness;
        yield* credentials.setApns(apnsInput);
        yield* credentials.apns;
        yield* credentials.setFcm(serviceAccountJson(rsa));
        yield* credentials.fcm;
        yield* credentials.setApns({ ...apnsInput, keyPem: p384 }).pipe(Effect.ignore);
        yield* credentials.clearApns();
        yield* credentials.clearFcm();
        for (const bytes of KEY_BYTES) assert.notInclude(telemetry.recorded(), bytes);
      }).pipe(Effect.provide(telemetry.layer));
    },
  );
});
