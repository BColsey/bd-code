/**
 * The credentials the push senders need (bd/specs/relay-and-mobile.md, J8).
 *
 * The sink reads them only when Push notifications is on and a registered phone needs them. J9
 * (`bdcode push apns set` / `fcm set`) fills the server secret store and replaces `layer` with an
 * implementation that reads it; until then both are absent, so the sink sends nothing.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { ApnsCredentials } from "./apns.ts";
import type { FcmCredentials } from "./fcm.ts";

/**
 * The stored half of the APNs credentials: the key and its ids. The bundle id, which is the APNs
 * topic, and the environment come from each phone's registration, because one key serves every
 * build of the app.
 */
export type ApnsKeyCredentials = Omit<ApnsCredentials, "bundleId" | "environment">;

export class PushCredentialError extends Schema.TaggedError<PushCredentialError>()(
  "PushCredentialError",
  {
    provider: Schema.Literals(["apns", "fcm"]),
    operation: Schema.Literal("read"),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read the ${this.provider} push credentials.`;
  }
}

export class PushCredentials extends Context.Service<
  PushCredentials,
  {
    /** The APNs key, or none: nothing is sent to iPhones then. */
    readonly apns: Effect.Effect<ApnsKeyCredentials | null, PushCredentialError>;
    /** The FCM service account, or none: nothing is sent to Android phones then. */
    readonly fcm: Effect.Effect<FcmCredentials | null, PushCredentialError>;
  }
>()("@bdcode/kit/push/credentials/PushCredentials") {}

/** Nothing stored, nothing sent: what J8 ships with and what a test without credentials wants. */
export const layerNone: Layer.Layer<PushCredentials> = Layer.succeed(PushCredentials, {
  apns: Effect.succeed(null),
  fcm: Effect.succeed(null),
});

/** J9 replaces this with the implementation that reads the secret store. */
export const layer: Layer.Layer<PushCredentials> = layerNone;
