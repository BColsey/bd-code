/**
 * A phone's push registration on the environment (bd/specs/relay-and-mobile.md, J6).
 *
 * The phone registers its native token over its signed-in session, and the registration belongs to
 * that session: only that session reads or changes it, it ends with the session, and the token
 * never leaves the server again. `PushDeviceRegistration` is what a session sees of its own.
 */
import * as Schema from "effect/Schema";

export const PushDevicePlatform = Schema.Literals(["ios", "android"]);
export type PushDevicePlatform = typeof PushDevicePlatform.Type;

/** APNs issues a different token for each environment, and the server sends to the matching host. */
export const PushApnsEnvironment = Schema.Literals(["sandbox", "production"]);
export type PushApnsEnvironment = typeof PushApnsEnvironment.Type;

/** APNs and FCM tokens are short strings without whitespace. The bound keeps a corrupt client from storing a blob. */
export const PushDeviceToken = Schema.String.check(
  Schema.isBetweenLength(1, 512),
  Schema.isPattern(/^\S+$/),
);

/** Reverse-DNS: the iOS bundle id, which is also the APNs topic, or the Android package name. */
export const PushAppIdentifier = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/),
);

export const PushDeviceRegisterInput = Schema.Union([
  Schema.Struct({
    platform: Schema.Literal("ios"),
    deviceToken: PushDeviceToken,
    bundleId: PushAppIdentifier,
    /** Development-signed builds receive sandbox tokens, so the server must send to the sandbox host. */
    apnsEnvironment: PushApnsEnvironment,
  }),
  Schema.Struct({
    platform: Schema.Literal("android"),
    deviceToken: PushDeviceToken,
    /** The Android package name, which narrows FCM delivery to this app. */
    bundleId: PushAppIdentifier,
  }),
]);
export type PushDeviceRegisterInput = typeof PushDeviceRegisterInput.Type;

const RegistrationFields = {
  bundleId: Schema.String,
  registeredAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
};

/** What a session sees of its registration. There is no token in it. */
export const PushDeviceRegistration = Schema.Union([
  Schema.Struct({
    platform: Schema.Literal("ios"),
    ...RegistrationFields,
    apnsEnvironment: PushApnsEnvironment,
  }),
  Schema.Struct({
    platform: Schema.Literal("android"),
    ...RegistrationFields,
  }),
]);
export type PushDeviceRegistration = typeof PushDeviceRegistration.Type;

export const PushDeviceListOutput = Schema.Struct({
  registrations: Schema.Array(PushDeviceRegistration),
});
export type PushDeviceListOutput = typeof PushDeviceListOutput.Type;

export class PushDeviceError extends Schema.TaggedError<PushDeviceError>()("PushDeviceError", {
  operation: Schema.Literals([
    "register",
    "unregister",
    "list",
    "listActive",
    "prune",
    "deleteDeadToken",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Failed to ${this.operation} a push registration.`;
  }
}
