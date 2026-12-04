/**
 * Push registrations on the environment (bd/specs/relay-and-mobile.md, J6), one per signed-in session
 * and private to it. The device token is a secret: it is read only for the senders (`activeRegistrations`),
 * never into a client response, a log line or a span attribute.
 */
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import {
  AuthSessionId,
  PushDeviceError,
  PushDeviceRegisterInput,
  type PushApnsEnvironment,
  type PushDevicePlatform,
  type PushDeviceRegistration,
} from "@t3tools/contracts";

/** A registration whose session is live, token included, for the senders. On Android `bundleId` is the package name. */
export type ActivePushRegistration =
  | {
      readonly sessionId: AuthSessionId;
      readonly platform: "ios";
      readonly deviceToken: string;
      readonly bundleId: string;
      readonly apnsEnvironment: PushApnsEnvironment;
    }
  | {
      readonly sessionId: AuthSessionId;
      readonly platform: "android";
      readonly deviceToken: string;
      readonly bundleId: string;
    };

export class PushDevices extends Context.Service<
  PushDevices,
  {
    /** Replaces this session's registration. Registering again keeps `registeredAt` and moves `updatedAt`. */
    readonly register: (
      sessionId: AuthSessionId,
      input: PushDeviceRegisterInput,
    ) => Effect.Effect<PushDeviceRegistration, PushDeviceError>;
    /** Removes this session's registration, whether or not there is one. */
    readonly unregister: (sessionId: AuthSessionId) => Effect.Effect<void, PushDeviceError>;
    /** This session's registration, without its token. Empty when it has none. */
    readonly list: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<ReadonlyArray<PushDeviceRegistration>, PushDeviceError>;
    /**
     * Every registration whose session is live now, tokens included: what the senders may use.
     * Prunes the rest first. A session is live while it is neither revoked nor expired, even if
     * its socket is still open.
     */
    readonly activeRegistrations: () => Effect.Effect<
      ReadonlyArray<ActivePushRegistration>,
      PushDeviceError
    >;
    /** Removes every registration holding a token a sender reported dead, whichever session made it. */
    readonly deleteDeadToken: (token: {
      readonly platform: PushDevicePlatform;
      readonly deviceToken: string;
    }) => Effect.Effect<number, PushDeviceError>;
    /** Removes the registrations whose session is revoked, expired or gone; returns how many. */
    readonly prune: () => Effect.Effect<number, PushDeviceError>;
  }
>()("@bdcode/kit/push/devices/PushDevices") {}

const Platform = Schema.Literals(["ios", "android"]);
const ApnsEnvironment = Schema.Literals(["sandbox", "production"]);
const SessionKey = Schema.Struct({ sessionId: AuthSessionId });
const Now = Schema.Struct({ now: Schema.DateTimeUtcFromString });
const DeadToken = Schema.Struct({ platform: Platform, deviceToken: Schema.String });
const Removed = Schema.Struct({ sessionId: AuthSessionId });

const Timestamps = {
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
};

/** A stored row without its token. */
const SummaryRow = Schema.Union([
  Schema.Struct({
    sessionId: AuthSessionId,
    platform: Schema.Literal("ios"),
    bundleId: Schema.String,
    apnsEnvironment: ApnsEnvironment,
    ...Timestamps,
  }),
  Schema.Struct({
    sessionId: AuthSessionId,
    platform: Schema.Literal("android"),
    bundleId: Schema.String,
    ...Timestamps,
  }),
]);

/** A stored row with its token, for the senders only. */
const FullRow = Schema.Union([
  Schema.Struct({
    sessionId: AuthSessionId,
    platform: Schema.Literal("ios"),
    deviceToken: Schema.String,
    bundleId: Schema.String,
    apnsEnvironment: ApnsEnvironment,
    ...Timestamps,
  }),
  Schema.Struct({
    sessionId: AuthSessionId,
    platform: Schema.Literal("android"),
    deviceToken: Schema.String,
    bundleId: Schema.String,
    ...Timestamps,
  }),
]);

const UpsertInput = Schema.Struct({
  sessionId: AuthSessionId,
  platform: Platform,
  deviceToken: Schema.String,
  bundleId: Schema.String,
  apnsEnvironment: Schema.NullOr(ApnsEnvironment),
  now: Schema.DateTimeUtcFromString,
});

const toRegistration = (row: typeof SummaryRow.Type): PushDeviceRegistration =>
  row.platform === "ios"
    ? {
        platform: "ios",
        bundleId: row.bundleId,
        apnsEnvironment: row.apnsEnvironment,
        registeredAt: row.createdAt,
        updatedAt: row.updatedAt,
      }
    : {
        platform: "android",
        bundleId: row.bundleId,
        registeredAt: row.createdAt,
        updatedAt: row.updatedAt,
      };

const toActive = (row: typeof FullRow.Type): ActivePushRegistration =>
  row.platform === "ios"
    ? {
        sessionId: row.sessionId,
        platform: "ios",
        deviceToken: row.deviceToken,
        bundleId: row.bundleId,
        apnsEnvironment: row.apnsEnvironment,
      }
    : {
        sessionId: row.sessionId,
        platform: "android",
        deviceToken: row.deviceToken,
        bundleId: row.bundleId,
      };

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Returns no token: the caller already has it.
  const upsertRow = SqlSchema.findOne({
    Request: UpsertInput,
    Result: SummaryRow,
    execute: ({ sessionId, platform, deviceToken, bundleId, apnsEnvironment, now }) => sql`
      INSERT INTO push_devices (
        session_id, platform, device_token, bundle_id, apns_environment, created_at, updated_at
      )
      VALUES (${sessionId}, ${platform}, ${deviceToken}, ${bundleId}, ${apnsEnvironment}, ${now}, ${now})
      ON CONFLICT (session_id) DO UPDATE SET
        platform = excluded.platform,
        device_token = excluded.device_token,
        bundle_id = excluded.bundle_id,
        apns_environment = excluded.apns_environment,
        updated_at = excluded.updated_at
      RETURNING
        session_id AS "sessionId", platform, bundle_id AS "bundleId",
        apns_environment AS "apnsEnvironment", created_at AS "createdAt", updated_at AS "updatedAt"
    `,
  });

  const deleteBySession = SqlSchema.findAll({
    Request: SessionKey,
    Result: Removed,
    execute: ({ sessionId }) => sql`
      DELETE FROM push_devices WHERE session_id = ${sessionId} RETURNING session_id AS "sessionId"
    `,
  });

  const listBySession = SqlSchema.findAll({
    Request: SessionKey,
    Result: SummaryRow,
    execute: ({ sessionId }) => sql`
      SELECT
        session_id AS "sessionId", platform, bundle_id AS "bundleId",
        apns_environment AS "apnsEnvironment", created_at AS "createdAt", updated_at AS "updatedAt"
      FROM push_devices
      WHERE session_id = ${sessionId}
    `,
  });

  const pruneRows = SqlSchema.findAll({
    Request: Now,
    Result: Removed,
    execute: ({ now }) => sql`
      DELETE FROM push_devices
      WHERE session_id IN (
        SELECT devices.session_id
        FROM push_devices AS devices
        LEFT JOIN auth_sessions AS sessions ON sessions.session_id = devices.session_id
        WHERE sessions.session_id IS NULL
          OR sessions.revoked_at IS NOT NULL
          OR sessions.expires_at <= ${now}
      )
      RETURNING session_id AS "sessionId"
    `,
  });

  const listActiveRows = SqlSchema.findAll({
    Request: Now,
    Result: FullRow,
    execute: ({ now }) => sql`
      SELECT
        devices.session_id AS "sessionId", devices.platform, devices.device_token AS "deviceToken",
        devices.bundle_id AS "bundleId", devices.apns_environment AS "apnsEnvironment",
        devices.created_at AS "createdAt", devices.updated_at AS "updatedAt"
      FROM push_devices AS devices
      JOIN auth_sessions AS sessions ON sessions.session_id = devices.session_id
      WHERE sessions.revoked_at IS NULL AND sessions.expires_at > ${now}
    `,
  });

  const deleteTokenRows = SqlSchema.findAll({
    Request: DeadToken,
    Result: Removed,
    execute: ({ platform, deviceToken }) => sql`
      DELETE FROM push_devices
      WHERE platform = ${platform} AND device_token = ${deviceToken}
      RETURNING session_id AS "sessionId"
    `,
  });

  const nowInput = DateTime.now.pipe(Effect.map((now) => ({ now })));

  const prune: PushDevices["Service"]["prune"] = Effect.fn("bd.push.devices.prune")(function* () {
    const removed = yield* pruneRows(yield* nowInput).pipe(
      Effect.mapError((cause) => new PushDeviceError({ operation: "prune", cause })),
    );
    return removed.length;
  });

  const register: PushDevices["Service"]["register"] = Effect.fn("bd.push.devices.register")(
    function* (sessionId, input) {
      const row = yield* upsertRow({
        sessionId,
        platform: input.platform,
        deviceToken: input.deviceToken,
        bundleId: input.bundleId,
        apnsEnvironment: input.platform === "ios" ? input.apnsEnvironment : null,
        now: yield* DateTime.now,
      }).pipe(Effect.mapError((cause) => new PushDeviceError({ operation: "register", cause })));
      return toRegistration(row);
    },
  );

  const unregister: PushDevices["Service"]["unregister"] = Effect.fn("bd.push.devices.unregister")(
    (sessionId) =>
      deleteBySession({ sessionId }).pipe(
        Effect.asVoid,
        Effect.mapError((cause) => new PushDeviceError({ operation: "unregister", cause })),
      ),
  );

  const list: PushDevices["Service"]["list"] = Effect.fn("bd.push.devices.list")((sessionId) =>
    listBySession({ sessionId }).pipe(
      Effect.map((rows) => rows.map(toRegistration)),
      Effect.mapError((cause) => new PushDeviceError({ operation: "list", cause })),
    ),
  );

  const activeRegistrations: PushDevices["Service"]["activeRegistrations"] = Effect.fn(
    "bd.push.devices.active_registrations",
  )(function* () {
    // The select below is correct on its own; pruning here is what removes a dead row in practice.
    yield* prune();
    const rows = yield* listActiveRows(yield* nowInput).pipe(
      Effect.mapError((cause) => new PushDeviceError({ operation: "listActive", cause })),
    );
    return rows.map(toActive);
  });

  const deleteDeadToken: PushDevices["Service"]["deleteDeadToken"] = Effect.fn(
    "bd.push.devices.delete_dead_token",
  )((token) =>
    deleteTokenRows(token).pipe(
      Effect.map((removed) => removed.length),
      Effect.mapError((cause) => new PushDeviceError({ operation: "deleteDeadToken", cause })),
    ),
  );

  return PushDevices.of({
    register,
    unregister,
    list,
    activeRegistrations,
    deleteDeadToken,
    prune,
  });
});

export const layer = Layer.effect(PushDevices, make);
