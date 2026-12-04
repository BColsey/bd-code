import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type EnvironmentId as EnvironmentIdType,
  type PushDeviceRegisterInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import {
  makePushRegistrationDriver,
  PUSH_REGISTRATION_OFF,
  type PushRegistrationDriver,
  type PushRegistrationStatus,
} from "./pushDevices.ts";

const ENVIRONMENT_A = EnvironmentId.make("push-a");
const ENVIRONMENT_B = EnvironmentId.make("push-b");
const ENVIRONMENT_C = EnvironmentId.make("push-c");

const IOS_INPUT: PushDeviceRegisterInput = {
  platform: "ios",
  deviceToken: "secret-token-one",
  bundleId: "io.github.bcolsey.bdcode",
  apnsEnvironment: "sandbox",
};
const ROTATED_INPUT: PushDeviceRegisterInput = { ...IOS_INPUT, deviceToken: "secret-token-two" };

interface Entry {
  readonly environmentId: EnvironmentIdType;
  readonly enabled?: boolean;
  readonly unsupportedReason?: string;
  readonly connected?: boolean;
}

interface Harness {
  readonly driver: PushRegistrationDriver;
  readonly registers: Queue.Queue<[EnvironmentIdType, PushDeviceRegisterInput]>;
  readonly unregisters: Queue.Queue<EnvironmentIdType>;
  /** Each refused register, as it happens. */
  readonly refused: Queue.Queue<EnvironmentIdType>;
  /** A new connection: a new session object, as the supervisor issues on each reconnect. */
  readonly connect: (environmentId: EnvironmentIdType) => Effect.Effect<void>;
  readonly disconnect: (environmentId: EnvironmentIdType) => Effect.Effect<void>;
  readonly remove: (environmentId: EnvironmentIdType) => Effect.Effect<void>;
  readonly failNextRegisterFor: (environmentId: EnvironmentIdType) => Effect.Effect<void>;
  readonly statuses: Effect.Effect<ReadonlyMap<EnvironmentIdType, PushRegistrationStatus>>;
}

const makeHarness = Effect.fn("TestPushRegistration.makeHarness")(function* (
  entries: ReadonlyArray<Entry>,
  logs?: unknown[],
): Effect.fn.Return<Harness, never, Scope.Scope> {
  const catalog = yield* SubscriptionRef.make(
    new Map<EnvironmentIdType, { readonly enabled: boolean; readonly unsupportedReason?: string }>(
      entries.map((entry) => [
        entry.environmentId,
        {
          enabled: entry.enabled ?? true,
          ...(entry.unsupportedReason === undefined
            ? {}
            : { unsupportedReason: entry.unsupportedReason }),
        },
      ]),
    ),
  );
  const sessions = new Map<EnvironmentIdType, SubscriptionRef.SubscriptionRef<Option.Option<{}>>>();
  for (const entry of entries) {
    sessions.set(
      entry.environmentId,
      yield* SubscriptionRef.make(entry.connected ? Option.some({}) : Option.none()),
    );
  }
  const registry = EnvironmentRegistry.EnvironmentRegistry.of({
    entries: catalog,
    followStream: (
      environmentId: EnvironmentIdType,
      stream: Stream.Stream<unknown, unknown, unknown>,
    ) =>
      Stream.provideService(
        stream,
        EnvironmentSupervisor.EnvironmentSupervisor,
        // Only `session` is read here.
        {
          session: sessions.get(environmentId)!,
        } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"],
      ),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

  const registers = yield* Queue.make<[EnvironmentIdType, PushDeviceRegisterInput]>();
  const unregisters = yield* Queue.make<EnvironmentIdType>();
  const refused = yield* Queue.make<EnvironmentIdType>();
  // Refusals are counted per environment, so concurrent environments do not consume each other's.
  const refusalsLeft = yield* Ref.make<ReadonlyMap<EnvironmentIdType, number>>(new Map());
  const driver = yield* makePushRegistrationDriver({
    register: (environmentId, input) =>
      Effect.gen(function* () {
        const refuse = yield* Ref.modify(refusalsLeft, (current) => {
          const left = current.get(environmentId) ?? 0;
          return [
            left > 0,
            left > 0 ? new Map(current).set(environmentId, left - 1) : current,
          ] as const;
        });
        if (refuse) {
          yield* Queue.offer(refused, environmentId);
          return Exit.die("registration refused");
        }
        yield* Queue.offer(registers, [environmentId, input]);
        return Exit.succeed(undefined);
      }),
    unregister: (environmentId) =>
      Effect.map(Queue.offer(unregisters, environmentId), () => Exit.succeed(undefined)),
  });
  yield* Effect.forkScoped(
    driver.run.pipe(
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provide(
        logs === undefined
          ? Layer.empty
          : Logger.layer([Logger.make((options) => logs.push(options.message))], {
              mergeWithExisting: false,
            }),
      ),
    ),
  );

  const harness: Harness = {
    driver,
    registers,
    unregisters,
    refused,
    connect: (environmentId) => SubscriptionRef.set(sessions.get(environmentId)!, Option.some({})),
    disconnect: (environmentId) => SubscriptionRef.set(sessions.get(environmentId)!, Option.none()),
    remove: (environmentId) =>
      SubscriptionRef.update(catalog, (current) => {
        const next = new Map(current);
        next.delete(environmentId);
        return next;
      }),
    failNextRegisterFor: (environmentId) =>
      Ref.update(refusalsLeft, (current) => new Map(current).set(environmentId, 1)),
    statuses: SubscriptionRef.get(driver.statuses),
  };
  return harness;
});

/** Whatever is queued right now, without waiting for more: what the driver has settled so far. */
const drain = <A>(queue: Queue.Queue<A>): Array<A> => {
  const taken: Array<A> = [];
  for (let next = Queue.takeUnsafe(queue); next !== undefined; next = Queue.takeUnsafe(queue)) {
    if (Exit.isSuccess(next)) taken.push(next.value);
  }
  return taken;
};

/** The registrations the driver has sent so far, in the order the requests arrived. */
const takeRegisters = (harness: Harness, count: number) =>
  Effect.gen(function* () {
    const taken: Array<[EnvironmentIdType, PushDeviceRegisterInput]> = [];
    for (let index = 0; index < count; index++) taken.push(yield* Queue.take(harness.registers));
    return taken;
  });

describe("push registration driver", () => {
  it.effect(
    "registers with every connected environment once the settings ask for it, and again when the token rotates",
    () =>
      Effect.gen(function* () {
        const harness: Harness = yield* makeHarness([
          { environmentId: ENVIRONMENT_A, connected: true },
          { environmentId: ENVIRONMENT_B, connected: true },
          { environmentId: ENVIRONMENT_C, connected: false },
        ]);

        yield* harness.driver.setSettings({ input: IOS_INPUT });
        const first = yield* takeRegisters(harness, 2);
        expect(first.map(([environmentId]) => environmentId).sort()).toEqual([
          ENVIRONMENT_A,
          ENVIRONMENT_B,
        ]);
        expect(first.every(([, input]) => input === IOS_INPUT)).toBe(true);
        expect(yield* harness.statuses).toEqual(
          new Map([
            [ENVIRONMENT_A, "registered"],
            [ENVIRONMENT_B, "registered"],
          ]),
        );

        yield* harness.driver.setSettings({ input: ROTATED_INPUT });
        const rotated = yield* takeRegisters(harness, 2);
        expect(rotated.map(([environmentId]) => environmentId).sort()).toEqual([
          ENVIRONMENT_A,
          ENVIRONMENT_B,
        ]);
        expect(rotated.every(([, input]) => input.deviceToken === "secret-token-two")).toBe(true);

        // The third environment had no session; it registers on its first connection with the current token.
        yield* harness.connect(ENVIRONMENT_C);
        const late = yield* takeRegisters(harness, 1);
        expect(late).toEqual([[ENVIRONMENT_C, ROTATED_INPUT]]);
      }),
  );

  it.effect("turning it off unregisters every environment it had registered", () =>
    Effect.gen(function* () {
      const harness: Harness = yield* makeHarness([
        { environmentId: ENVIRONMENT_A, connected: true },
        { environmentId: ENVIRONMENT_B, connected: true },
      ]);
      yield* harness.driver.setSettings({ input: IOS_INPUT });
      yield* takeRegisters(harness, 2);

      yield* harness.driver.setSettings(PUSH_REGISTRATION_OFF);
      const unregistered: Array<EnvironmentIdType> = [
        yield* Queue.take(harness.unregisters),
        yield* Queue.take(harness.unregisters),
      ];
      expect(unregistered.sort()).toEqual([ENVIRONMENT_A, ENVIRONMENT_B]);
      expect(yield* harness.statuses).toEqual(
        new Map([
          [ENVIRONMENT_A, "unregistered"],
          [ENVIRONMENT_B, "unregistered"],
        ]),
      );
    }),
  );

  it.effect(
    "a failure on one environment does not stop the others, and waits for that environment's next connection",
    () =>
      Effect.gen(function* () {
        const harness: Harness = yield* makeHarness([
          { environmentId: ENVIRONMENT_A, connected: true },
          { environmentId: ENVIRONMENT_B, connected: true },
        ]);
        yield* harness.failNextRegisterFor(ENVIRONMENT_A);

        yield* harness.driver.setSettings({ input: IOS_INPUT });
        expect(yield* Queue.take(harness.refused)).toBe(ENVIRONMENT_A);
        expect(yield* takeRegisters(harness, 1)).toEqual([[ENVIRONMENT_B, IOS_INPUT]]);
        yield* Effect.yieldNow;
        expect(drain(harness.registers)).toEqual([]);
        expect(yield* harness.statuses).toEqual(
          new Map([
            [ENVIRONMENT_A, "failed"],
            [ENVIRONMENT_B, "registered"],
          ]),
        );

        // Not retried while the connection stays up: only its next connection tries again.
        yield* harness.disconnect(ENVIRONMENT_A);
        yield* harness.connect(ENVIRONMENT_A);
        expect(yield* takeRegisters(harness, 1)).toEqual([[ENVIRONMENT_A, IOS_INPUT]]);
        expect((yield* harness.statuses).get(ENVIRONMENT_A)).toBe("registered");
      }),
  );

  it.effect("registers on each fresh connection and never without one", () =>
    Effect.gen(function* () {
      const harness: Harness = yield* makeHarness([
        { environmentId: ENVIRONMENT_A, connected: false },
      ]);
      yield* harness.driver.setSettings({ input: IOS_INPUT });
      // No session yet: nothing is sent, and nothing is retried until a connection succeeds.
      yield* harness.connect(ENVIRONMENT_A);
      yield* harness.disconnect(ENVIRONMENT_A);
      expect(drain(harness.registers)).toEqual([]);

      yield* harness.connect(ENVIRONMENT_A);
      expect(yield* takeRegisters(harness, 1)).toEqual([[ENVIRONMENT_A, IOS_INPUT]]);

      yield* harness.disconnect(ENVIRONMENT_A);
      yield* harness.connect(ENVIRONMENT_A);
      // A replaced session has no registration of its own, so the same token registers again.
      expect(yield* takeRegisters(harness, 1)).toEqual([[ENVIRONMENT_A, IOS_INPUT]]);
      expect(drain(harness.unregisters)).toEqual([]);
    }),
  );

  it.effect("an environment that is switched off or unsupported is left alone", () =>
    Effect.gen(function* () {
      const harness: Harness = yield* makeHarness([
        { environmentId: ENVIRONMENT_A, enabled: false, connected: true },
        { environmentId: ENVIRONMENT_B, unsupportedReason: "Update the server", connected: true },
        { environmentId: ENVIRONMENT_C, connected: true },
      ]);
      yield* harness.driver.setSettings({ input: IOS_INPUT });
      expect(yield* takeRegisters(harness, 1)).toEqual([[ENVIRONMENT_C, IOS_INPUT]]);
      yield* Effect.yieldNow;
      expect(drain(harness.registers)).toEqual([]);
      expect([...(yield* harness.statuses).keys()]).toEqual([ENVIRONMENT_C]);
    }),
  );

  it.effect("forgets an environment that was removed", () =>
    Effect.gen(function* () {
      const harness: Harness = yield* makeHarness([
        { environmentId: ENVIRONMENT_A, connected: true },
        { environmentId: ENVIRONMENT_B, connected: true },
      ]);
      yield* harness.driver.setSettings({ input: IOS_INPUT });
      yield* takeRegisters(harness, 2);

      yield* harness.remove(ENVIRONMENT_A);
      yield* Effect.yieldNow;
      expect([...(yield* harness.statuses).keys()]).toEqual([ENVIRONMENT_B]);
      // Ending the registration at removal is the registry's farewell, not the driver's.
      expect(drain(harness.unregisters)).toEqual([]);
    }),
  );

  it.effect("keeps the device token out of everything it reports", () =>
    Effect.gen(function* () {
      const logs: unknown[] = [];
      const harness: Harness = yield* makeHarness(
        [{ environmentId: ENVIRONMENT_A, connected: true }],
        logs,
      );
      yield* harness.failNextRegisterFor(ENVIRONMENT_A);

      yield* harness.driver.setSettings({ input: IOS_INPUT });
      expect(yield* Queue.take(harness.refused)).toBe(ENVIRONMENT_A);
      yield* harness.disconnect(ENVIRONMENT_A);
      yield* harness.connect(ENVIRONMENT_A);
      yield* takeRegisters(harness, 1);

      expect(logs.length).toBeGreaterThan(0);
      expect(JSON.stringify(logs)).not.toContain("secret-token-one");
      expect(JSON.stringify(yield* harness.statuses)).not.toContain("secret-token-one");
    }),
  );
});
