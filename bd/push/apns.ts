/**
 * Sends alerts to APNs over HTTP/2 with an ES256 provider token. The alert rule (J8), credentials
 * (J9) and registrations (J6) live elsewhere: this module only sends to Apple's hosts and reports
 * the outcome.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- ES256 needs Node's crypto: Effect's Crypto cannot import a PKCS#8 key or write an ieee-p1363 signature.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Clock from "effect/Clock";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";

import { causeWithoutRequest, withoutClientSpan } from "./http.ts";
import { PushSendError, type PushNotification, type SendResult } from "./payload.ts";

export interface ApnsCredentials {
  readonly teamId: string;
  readonly keyId: string;
  /** The `.p8` key, PEM encoded. */
  readonly privateKey: Redacted.Redacted<string>;
  /** The app's bundle id, which is also the APNs topic. */
  readonly bundleId: string;
  readonly environment: "production" | "sandbox";
}

const HOSTS = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
} as const;

// Apple accepts a provider token for an hour and rejects frequent updates: renew inside 20 to 60 minutes.
const PROVIDER_TOKEN_REUSE_MS = 45 * 60 * 1000;
const REQUEST_TIMEOUT = "10 seconds";
const DEAD_TOKEN_REASONS = new Set(["Unregistered", "BadDeviceToken"]);

const encodeHeader = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ alg: Schema.Literal("ES256"), kid: Schema.String })),
);
const encodeClaims = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ iss: Schema.String, iat: Schema.Number })),
);
const decodeErrorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ reason: Schema.optional(Schema.String) })),
);

export class ApnsSender extends Context.Service<
  ApnsSender,
  {
    readonly send: (input: {
      readonly credentials: ApnsCredentials;
      readonly deviceToken: string;
      readonly notification: PushNotification;
    }) => Effect.Effect<SendResult, PushSendError>;
  }
>()("@bdcode/kit/push/apns/ApnsSender") {}

const signProviderToken = Effect.fn("bd.push.apns.sign_provider_token")(function* (
  credentials: ApnsCredentials,
  issuedAtSeconds: number,
) {
  const signingInput = `${Base64Url.encode(encodeHeader({ alg: "ES256", kid: credentials.keyId }))}.${Base64Url.encode(encodeClaims({ iss: credentials.teamId, iat: issuedAtSeconds }))}`;
  return yield* Effect.try({
    try: () => {
      const key = NodeCrypto.createPrivateKey(
        Redacted.value(credentials.privateKey).replaceAll("\\n", "\n"),
      );
      if (key.export({ format: "jwk" }).crv !== "P-256") {
        throw new Error("The APNs signing key is not a P-256 key.");
      }
      // ES256 is the raw r‖s pair, which Node writes only with ieee-p1363.
      const signature = NodeCrypto.sign("sha256", Buffer.from(signingInput), {
        key,
        dsaEncoding: "ieee-p1363",
      });
      return `${signingInput}.${Base64Url.encode(new Uint8Array(signature))}`;
    },
    catch: (cause) => new PushSendError({ provider: "apns", stage: "sign", status: null, cause }),
  });
});

interface CachedProviderToken {
  readonly jwt: string;
  readonly issuedAtMs: number;
}

/** Keys the cache by what the token is made of, so a rotated key never reuses the old token. */
const cacheKey = (credentials: ApnsCredentials): string =>
  `${credentials.teamId}:${credentials.keyId}:${NodeCrypto.createHash("sha256")
    .update(Redacted.value(credentials.privateKey))
    .digest("hex")
    .slice(0, 16)}`;

const providerToken = Effect.fn("bd.push.apns.provider_token")(function* (
  cache: Ref.Ref<ReadonlyMap<string, CachedProviderToken>>,
  credentials: ApnsCredentials,
) {
  const nowMs = yield* Clock.currentTimeMillis;
  const key = cacheKey(credentials);
  const cached = (yield* Ref.get(cache)).get(key);
  if (cached !== undefined && nowMs - cached.issuedAtMs < PROVIDER_TOKEN_REUSE_MS) {
    return cached.jwt;
  }
  const jwt = yield* signProviderToken(credentials, Math.floor(nowMs / 1000));
  yield* Ref.update(cache, (tokens) => new Map(tokens).set(key, { jwt, issuedAtMs: nowMs }));
  return jwt;
});

// Expo on iOS reads a remote push's userInfo["body"] as notification.request.content.data.
const apnsBody = (notification: PushNotification) => ({
  aps: {
    alert: { title: notification.title, body: notification.body },
    sound: "default",
    "thread-id": `${notification.data.environmentId}/${notification.data.threadId}`,
  },
  body: notification.data,
});

const resultFor = (status: number, reason: string | null): SendResult => {
  if (status >= 200 && status < 300) return { _tag: "sent" };
  if (status === 410 || (reason !== null && DEAD_TOKEN_REASONS.has(reason))) {
    return { _tag: "deadToken", reason };
  }
  return { _tag: "rejected", status, reason };
};

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const tokens = yield* Ref.make<ReadonlyMap<string, CachedProviderToken>>(new Map());

  const send: ApnsSender["Service"]["send"] = Effect.fn("bd.push.apns.send")(function* (input) {
    const jwt = yield* providerToken(tokens, input.credentials);
    const response = yield* HttpClientRequest.post(
      `${HOSTS[input.credentials.environment]}/3/device/${input.deviceToken}`,
    ).pipe(
      HttpClientRequest.setHeaders({
        authorization: `bearer ${jwt}`,
        "apns-topic": input.credentials.bundleId,
        "apns-push-type": "alert",
        "apns-priority": "10",
      }),
      HttpClientRequest.bodyJsonUnsafe(apnsBody(input.notification)),
      httpClient.execute,
      withoutClientSpan,
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError(
        (cause) =>
          new PushSendError({
            provider: "apns",
            stage: "send",
            status: null,
            cause: causeWithoutRequest(cause),
          }),
      ),
    );
    const text = yield* response.text.pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError(
        (cause) =>
          new PushSendError({
            provider: "apns",
            stage: "read-response",
            status: response.status,
            cause: causeWithoutRequest(cause),
          }),
      ),
    );
    const parsed = decodeErrorBody(text);
    return resultFor(response.status, Option.isSome(parsed) ? (parsed.value.reason ?? null) : null);
  });

  return ApnsSender.of({ send });
});

/**
 * APNs speaks HTTP/2 only. undici offers `h2` in the TLS handshake when `allowH2` is set, so
 * Effect's HTTP client reaches it without `node:http2` (bd/specs/relay-and-mobile.md, R1).
 */
export const layer = Layer.effect(ApnsSender, make).pipe(
  Layer.provide(NodeHttpClient.layerUndiciOptions({ allowH2: true })),
);
