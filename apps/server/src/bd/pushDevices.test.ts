import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { captureTelemetry } from "@bdcode/kit/push/testing";
import * as PushDevices from "@bdcode/kit/push/devices";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import Migration143 from "../persistence/Migrations/143_PushDevices.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

const BUNDLE_ID = "io.github.bcolsey.bdcode";
const IOS_TOKEN = "af0e1c2d3b4a5f6e7d8c9b0a1f2e3d4c5b6a7f8e9d0c1b2a3f4e5d6c7b8a9d0c";
const OTHER_IOS_TOKEN = "0c1b2a3f4e5d6c7b8a9d0c1b2a3f4e5d6c7b8a9d0c1b2a3f4e5d6c7b8a9d0c1b";
const ANDROID_TOKEN = "dQw4w9WgXcQ:APA91bH-unregister-test-token";

const ios = (deviceToken: string, apnsEnvironment: "sandbox" | "production" = "production") => ({
  platform: "ios" as const,
  deviceToken,
  bundleId: BUNDLE_ID,
  apnsEnvironment,
});
const android = (deviceToken: string) => ({
  platform: "android" as const,
  deviceToken,
  bundleId: BUNDLE_ID,
});

/** The real migrations on an in-memory database, with real sessions to register against. */
const layerEnv = () =>
  Layer.mergeAll(PushDevices.layer, SessionStore.layer).pipe(
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("push-devices-test")),
      }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-push-devices-test-" })),
  );

const phone = (subject: string) => ({
  subject,
  client: { label: `Phone ${subject}`, deviceType: "mobile" as const },
});

type IdSuffix = readonly [AuthSessionId, string];
const bySessionId = (left: IdSuffix, right: IdSuffix) => left[0].localeCompare(right[0]);
const sorted = (pairs: ReadonlyArray<IdSuffix>) => pairs.toSorted(bySessionId);

/** Active registrations in a stable order, with each token's suffix so a mix-up would be visible. */
const activeIds = (devices: PushDevices.PushDevices["Service"]) =>
  Effect.map(devices.activeRegistrations(), (rows) =>
    rows.map((row): IdSuffix => [row.sessionId, row.deviceToken.slice(-4)]).toSorted(bySessionId),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("PushDevices", (it) => {
  it.effect("registers, replaces, lists and unregisters a session's phone", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const devices = yield* PushDevices.PushDevices;
      const { sessionId } = yield* sessions.issue(phone("one"));

      const first = yield* devices.register(sessionId, ios(IOS_TOKEN));
      expect(first).toEqual({
        platform: "ios",
        bundleId: BUNDLE_ID,
        apnsEnvironment: "production",
        registeredAt: first.registeredAt,
        updatedAt: first.registeredAt,
      });
      expect(Object.keys(first)).not.toContain("deviceToken");
      expect(yield* devices.list(sessionId)).toEqual([first]);
      expect(yield* activeIds(devices)).toEqual([[sessionId, "9d0c"]]);

      // A new token or environment replaces the registration instead of adding one.
      yield* TestClock.adjust(Duration.minutes(5));
      const replaced = yield* devices.register(sessionId, ios(OTHER_IOS_TOKEN, "sandbox"));
      expect(replaced.registeredAt).toEqual(first.registeredAt);
      expect(replaced.updatedAt.epochMilliseconds).toBe(
        first.updatedAt.epochMilliseconds + 300_000,
      );
      expect(yield* devices.list(sessionId)).toEqual([replaced]);
      expect(yield* activeIds(devices)).toEqual([[sessionId, "0c1b"]]);

      yield* devices.unregister(sessionId);
      expect(yield* devices.list(sessionId)).toEqual([]);
      expect(yield* activeIds(devices)).toEqual([]);
      // Turning notifications off must work when nothing is registered.
      yield* devices.unregister(sessionId);
    }).pipe(Effect.provide(layerEnv())),
  );

  it.effect("keeps a registration private to the session that made it", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const devices = yield* PushDevices.PushDevices;
      const first = yield* sessions.issue(phone("first"));
      const second = yield* sessions.issue(phone("second"));

      const registered = yield* devices.register(first.sessionId, ios(IOS_TOKEN));
      expect(yield* devices.list(second.sessionId)).toEqual([]);
      // Removing another session's registration removes nothing.
      yield* devices.unregister(second.sessionId);
      expect(yield* activeIds(devices)).toEqual([[first.sessionId, "9d0c"]]);
      // Registering from another session neither reads nor replaces the first.
      yield* devices.register(second.sessionId, android(ANDROID_TOKEN));
      expect(yield* devices.list(first.sessionId)).toEqual([registered]);
      expect(yield* devices.list(second.sessionId)).toMatchObject([{ platform: "android" }]);
      expect(yield* activeIds(devices)).toEqual(
        sorted([
          [first.sessionId, "9d0c"],
          [second.sessionId, "oken"],
        ]),
      );
    }).pipe(Effect.provide(layerEnv())),
  );

  it.effect.each(["revoke", "revokeAllExcept", "replace"] as const)(
    "drops a %s session's registration from the send list and prunes it",
    (operation) =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const devices = yield* PushDevices.PushDevices;
        const phoneSession = yield* sessions.issue(phone("revoked"));
        const owner = yield* sessions.issue(phone("owner"));
        yield* devices.register(phoneSession.sessionId, ios(IOS_TOKEN));
        yield* devices.register(owner.sessionId, android(ANDROID_TOKEN));

        if (operation === "revoke") yield* sessions.revoke(phoneSession.sessionId);
        else if (operation === "revokeAllExcept") yield* sessions.revokeAllExcept(owner.sessionId);
        else {
          yield* sessions.issue({
            ...phone("successor"),
            replaceSessionId: phoneSession.sessionId,
          });
        }

        expect(yield* activeIds(devices)).toEqual([[owner.sessionId, "oken"]]);
        // Pruned, not just hidden: the owner's own session no longer has it.
        expect(yield* devices.list(phoneSession.sessionId)).toEqual([]);
        expect(yield* devices.prune()).toBe(0);
      }).pipe(Effect.provide(layerEnv())),
  );

  it.effect("never uses an expired session's registration, even while its socket is open", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const devices = yield* PushDevices.PushDevices;
      const { sessionId } = yield* sessions.issue({ ...phone("expired"), ttl: Duration.hours(1) });
      yield* devices.register(sessionId, ios(IOS_TOKEN));
      // The socket outlives the token until renewal; push does not follow it.
      yield* sessions.markConnected(sessionId);

      yield* TestClock.adjust(Duration.minutes(59));
      expect(yield* activeIds(devices)).toEqual([[sessionId, "9d0c"]]);
      yield* TestClock.adjust(Duration.minutes(1));
      expect(yield* activeIds(devices)).toEqual([]);
      expect(yield* devices.list(sessionId)).toEqual([]);
    }).pipe(Effect.provide(layerEnv())),
  );

  it.effect("a dead token ends every registration that holds it and no other", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const devices = yield* PushDevices.PushDevices;
      // One phone, paired twice: both live sessions hold the same token.
      const paired = yield* sessions.issue(phone("paired"));
      const pairedAgain = yield* sessions.issue(phone("paired again"));
      const tablet = yield* sessions.issue(phone("tablet"));
      const watch = yield* sessions.issue(phone("watch"));
      yield* devices.register(paired.sessionId, ios(IOS_TOKEN));
      yield* devices.register(pairedAgain.sessionId, ios(IOS_TOKEN));
      yield* devices.register(tablet.sessionId, android(ANDROID_TOKEN));
      yield* devices.register(watch.sessionId, android(IOS_TOKEN));

      expect(yield* devices.deleteDeadToken({ platform: "ios", deviceToken: IOS_TOKEN })).toBe(2);
      expect(yield* activeIds(devices)).toEqual(
        sorted([
          [tablet.sessionId, "oken"],
          [watch.sessionId, "9d0c"],
        ]),
      );
      expect(yield* devices.deleteDeadToken({ platform: "ios", deviceToken: IOS_TOKEN })).toBe(0);
      // The same bytes under another platform are another device.
      expect(yield* devices.deleteDeadToken({ platform: "android", deviceToken: IOS_TOKEN })).toBe(
        1,
      );
    }).pipe(Effect.provide(layerEnv())),
  );

  it.effect("never puts a device token in a log line, a span or an error", () => {
    const telemetry = captureTelemetry();
    return Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const devices = yield* PushDevices.PushDevices;
      const { sessionId } = yield* sessions.issue(phone("quiet"));
      yield* devices.register(sessionId, ios(IOS_TOKEN));
      yield* devices.list(sessionId);
      yield* devices.activeRegistrations();
      yield* devices.deleteDeadToken({ platform: "ios", deviceToken: OTHER_IOS_TOKEN });
      yield* devices.unregister(sessionId);
      yield* devices.prune();
      // A failing write: no session has this id, so the foreign key refuses the row.
      const refused = yield* devices
        .register(AuthSessionId.make("no-such-session"), ios(OTHER_IOS_TOKEN))
        .pipe(Effect.exit);
      expect(Exit.isFailure(refused)).toBe(true);
      if (Exit.isFailure(refused)) {
        expect(Cause.pretty(refused.cause)).not.toContain(OTHER_IOS_TOKEN);
      }
      const recorded = telemetry.recorded();
      expect(recorded).not.toContain(IOS_TOKEN);
      expect(recorded).not.toContain(OTHER_IOS_TOKEN);
      // The queries themselves are traced, so a token in one would have been seen above.
      expect(recorded).toContain("INSERT INTO push_devices");
      expect(recorded).toContain("device_token");
    }).pipe(Effect.provide(telemetry.layer), Effect.provide(layerEnv()));
  });

  it.effect("migration 143 runs again on a migrated database and changes nothing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sessions = yield* SessionStore.SessionStore;
      const devices = yield* PushDevices.PushDevices;
      yield* Migration143;
      const columns = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info('push_devices') ORDER BY name
      `;
      expect(columns.map((column) => column.name)).toEqual([
        "apns_environment",
        "bundle_id",
        "created_at",
        "device_token",
        "platform",
        "session_id",
        "updated_at",
      ]);
      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'push_devices'
      `;
      expect(indexes.map((index) => index.name)).toEqual(["idx_push_devices_token"]);
      const { sessionId } = yield* sessions.issue(phone("again"));
      yield* devices.register(sessionId, android(ANDROID_TOKEN));
      expect(yield* activeIds(devices)).toEqual([[sessionId, "oken"]]);
    }).pipe(Effect.provide(layerEnv())),
  );
});
