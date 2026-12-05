/**
 * Sends alerts with FCM HTTP v1, authorising with a service-account access token that is cached
 * until it expires. The alert rule (J8), credentials (J9) and registrations (J6) live elsewhere:
 * this module only sends to Google's hosts and reports the outcome.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- RS256 needs Node's crypto: Effect's Crypto cannot import a PKCS#8 RSA key.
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
import {
  ANDROID_ALERT_CHANNEL_ID,
  PushSendError,
  type PushNotification,
  type SendResult,
} from "./payload.ts";

/** The fields of the service-account file a sender needs. J9 decodes the file with this. */
export const ServiceAccount = Schema.Struct({
  project_id: Schema.NonEmptyString,
  client_email: Schema.NonEmptyString,
  private_key: Schema.NonEmptyString,
});
export type ServiceAccount = typeof ServiceAccount.Type;

export interface FcmCredentials {
  readonly projectId: string;
  readonly clientEmail: string;
  /** The service account's RSA key, PEM encoded. */
  readonly privateKey: Redacted.Redacted<string>;
}

const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const FCM_ENDPOINT = "https://fcm.googleapis.com";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const ASSERTION_LIFETIME_SECONDS = 3600;
// Google's access tokens last an hour; drop one early so a slow request cannot outlive it.
const TOKEN_EXPIRY_MARGIN_MS = 60 * 1000;
const REQUEST_TIMEOUT = "10 seconds";

const encodeHeader = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({ alg: Schema.Literal("RS256"), typ: Schema.Literal("JWT") }),
  ),
);
const encodeClaims = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      iss: Schema.String,
      scope: Schema.String,
      aud: Schema.String,
      iat: Schema.Number,
      exp: Schema.Number,
    }),
  ),
);
const TokenResponse = Schema.Struct({
  access_token: Schema.NonEmptyString,
  expires_in: Schema.Number,
});
const decodeTokenResponse = Schema.decodeUnknownEffect(TokenResponse);
const ErrorBody = Schema.Struct({
  error: Schema.Struct({
    status: Schema.optional(Schema.String),
    details: Schema.optional(
      Schema.Array(
        Schema.Struct({
          "@type": Schema.optional(Schema.String),
          errorCode: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
});
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

export class FcmSender extends Context.Service<
  FcmSender,
  {
    readonly send: (input: {
      readonly credentials: FcmCredentials;
      readonly deviceToken: string;
      readonly notification: PushNotification;
      /** The Android app's package name, when the registration carries it. */
      readonly packageName?: string | undefined;
    }) => Effect.Effect<SendResult, PushSendError>;
  }
>()("@bdcode/kit/push/fcm/FcmSender") {}

const signAssertion = Effect.fn("bd.push.fcm.sign_assertion")(function* (
  credentials: FcmCredentials,
  issuedAtSeconds: number,
) {
  const signingInput = `${Base64Url.encode(encodeHeader({ alg: "RS256", typ: "JWT" }))}.${Base64Url.encode(
    encodeClaims({
      iss: credentials.clientEmail,
      scope: FCM_SCOPE,
      aud: TOKEN_ENDPOINT,
      iat: issuedAtSeconds,
      exp: issuedAtSeconds + ASSERTION_LIFETIME_SECONDS,
    }),
  )}`;
  return yield* Effect.try({
    try: () => {
      const key = NodeCrypto.createPrivateKey(
        Redacted.value(credentials.privateKey).replaceAll("\\n", "\n"),
      );
      // RS256 is RSASSA-PKCS1-v1_5 over SHA-256.
      const signature = NodeCrypto.sign("RSA-SHA256", Buffer.from(signingInput), {
        key,
        padding: NodeCrypto.constants.RSA_PKCS1_PADDING,
      });
      return `${signingInput}.${Base64Url.encode(new Uint8Array(signature))}`;
    },
    catch: (cause) => new PushSendError({ provider: "fcm", stage: "sign", status: null, cause }),
  });
});

interface GrantedToken {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

/** Keys the cache by what the token is made of, so a rotated key never reuses the old token. */
const cacheKey = (credentials: FcmCredentials): string =>
  `${credentials.projectId}:${credentials.clientEmail}:${NodeCrypto.createHash("sha256")
    .update(Redacted.value(credentials.privateKey))
    .digest("hex")
    .slice(0, 16)}`;

const authorize = Effect.fn("bd.push.fcm.authorize")(function* (
  httpClient: HttpClient.HttpClient,
  credentials: FcmCredentials,
) {
  const issuedAtSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  const assertion = yield* signAssertion(credentials, issuedAtSeconds);
  const response = yield* HttpClientRequest.post(TOKEN_ENDPOINT).pipe(
    HttpClientRequest.bodyUrlParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    httpClient.execute,
    withoutClientSpan,
    Effect.timeout(REQUEST_TIMEOUT),
    Effect.mapError(
      (cause) =>
        new PushSendError({
          provider: "fcm",
          stage: "authorize",
          status: null,
          cause: causeWithoutRequest(cause),
        }),
    ),
  );
  if (response.status !== 200) {
    return yield* new PushSendError({
      provider: "fcm",
      stage: "authorize",
      status: response.status,
    });
  }
  // A decode failure keeps nothing of the body, which may hold a token.
  return yield* response.json.pipe(
    Effect.timeout(REQUEST_TIMEOUT),
    Effect.flatMap(decodeTokenResponse),
    Effect.mapError(
      () => new PushSendError({ provider: "fcm", stage: "authorize", status: response.status }),
    ),
    Effect.flatMap((granted) =>
      Effect.map(Clock.currentTimeMillis, (nowMs): GrantedToken => ({
        accessToken: granted.access_token,
        expiresAtMs: nowMs + granted.expires_in * 1000,
      })),
    ),
  );
});

const accessToken = Effect.fn("bd.push.fcm.access_token")(function* (
  httpClient: HttpClient.HttpClient,
  cache: Ref.Ref<ReadonlyMap<string, GrantedToken>>,
  credentials: FcmCredentials,
) {
  const nowMs = yield* Clock.currentTimeMillis;
  const key = cacheKey(credentials);
  const cached = (yield* Ref.get(cache)).get(key);
  if (cached !== undefined && nowMs < cached.expiresAtMs - TOKEN_EXPIRY_MARGIN_MS) {
    return cached.accessToken;
  }
  const granted = yield* authorize(httpClient, credentials);
  yield* Ref.update(cache, (tokens) => new Map(tokens).set(key, granted));
  return granted.accessToken;
});

const invalidate = (
  cache: Ref.Ref<ReadonlyMap<string, GrantedToken>>,
  credentials: FcmCredentials,
) =>
  Ref.update(cache, (tokens) => {
    const next = new Map(tokens);
    next.delete(cacheKey(credentials));
    return next;
  });

const fcmBody = (input: {
  readonly deviceToken: string;
  readonly notification: PushNotification;
  readonly packageName?: string | undefined;
}) => ({
  message: {
    token: input.deviceToken,
    notification: { title: input.notification.title, body: input.notification.body },
    data: input.notification.data,
    android: {
      priority: "HIGH",
      ttl: "300s",
      // Without a channel, Android 8+ shows the alert in the FCM SDK's fallback channel.
      notification: { channel_id: ANDROID_ALERT_CHANNEL_ID },
      ...(input.packageName ? { restricted_package_name: input.packageName } : {}),
    },
  },
});

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const tokens = yield* Ref.make<ReadonlyMap<string, GrantedToken>>(new Map());

  const send: FcmSender["Service"]["send"] = Effect.fn("bd.push.fcm.send")(function* (input) {
    const token = yield* accessToken(httpClient, tokens, input.credentials);
    const response = yield* HttpClientRequest.post(
      `${FCM_ENDPOINT}/v1/projects/${encodeURIComponent(input.credentials.projectId)}/messages:send`,
    ).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyJsonUnsafe(fcmBody(input)),
      httpClient.execute,
      withoutClientSpan,
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError(
        (cause) =>
          new PushSendError({
            provider: "fcm",
            stage: "send",
            status: null,
            cause: causeWithoutRequest(cause),
          }),
      ),
    );
    if (response.status >= 200 && response.status < 300) return { _tag: "sent" } as const;
    // A refused token is dropped here, so the next send authorises again.
    if (response.status === 401) yield* invalidate(tokens, input.credentials);
    const body = yield* response.json.pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError(
        (cause) =>
          new PushSendError({
            provider: "fcm",
            stage: "read-response",
            status: response.status,
            cause: causeWithoutRequest(cause),
          }),
      ),
    );
    const parsed = decodeErrorBody(body);
    const errorStatus = Option.isSome(parsed) ? (parsed.value.error.status ?? null) : null;
    if (response.status === 404 || errorStatus === "UNREGISTERED") {
      return { _tag: "deadToken", reason: errorStatus } as const;
    }
    return { _tag: "rejected", status: response.status, reason: errorStatus } as const;
  });

  return FcmSender.of({ send });
});

export const layer = Layer.effect(FcmSender, make).pipe(
  Layer.provide(NodeHttpClient.layerUndiciOptions({ allowH2: true })),
);
