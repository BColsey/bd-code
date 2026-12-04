/**
 * The two things both senders need from Effect's HTTP client.
 *
 * A push request URL ends in the device token and its headers carry the provider token, so the
 * client's own span and error messages must not reach telemetry or logs.
 */
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";

export const withoutClientSpan = Effect.provideService(HttpClient.TracerDisabledWhen, () => true);

/** The underlying failure without the request: no URL and no header survives. */
export const causeWithoutRequest = (cause: unknown): unknown =>
  HttpClientError.isHttpClientError(cause)
    ? new Error(cause.reason._tag, {
        cause: "cause" in cause.reason ? cause.reason.cause : undefined,
      })
    : cause;
