/**
 * The phone registers for push with each environment it is paired with, over the session it already
 * holds (bd/specs/relay-and-mobile.md, J10), and a registration ends with that session. The device
 * token goes into the register request and nowhere else: no status, log line or error carries it.
 */
import { type EnvironmentId, type PushDeviceRegisterInput, WS_METHODS } from "@t3tools/contracts";
import type { Atom, AtomRegistry } from "effect/reactivity";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { EnvironmentSessionFarewell } from "../connection/sessionFarewell.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import { RpcPermissionGuard, requestGuarded } from "../rpc/client.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export type PushRegistrationSettings = {
  /** What every connected environment gets. Null registers nowhere and ends what this process registered. */
  readonly input: PushDeviceRegisterInput | null;
};

export const PUSH_REGISTRATION_OFF: PushRegistrationSettings = { input: null };

export type PushRegistrationStatus =
  | "registering"
  | "registered"
  | "unregistering"
  | "unregistered"
  | "failed";

export interface PushRegistrationRequest {
  /**
   * One request over the environment's current session, settled: whatever it failed with is that
   * environment's alone, and the driver never lets it out.
   */
  readonly register: (
    environmentId: EnvironmentId,
    input: PushDeviceRegisterInput,
  ) => Effect.Effect<Exit.Exit<unknown, unknown>>;
  readonly unregister: (environmentId: EnvironmentId) => Effect.Effect<Exit.Exit<unknown, unknown>>;
}

export interface PushRegistrationDriver {
  /** What to register, or null to register nowhere. Each change reaches every connected environment. */
  readonly setSettings: (settings: PushRegistrationSettings) => Effect.Effect<void>;
  /** Per environment, what this process last settled on. An environment it never reached has no entry. */
  readonly statuses: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<EnvironmentId, PushRegistrationStatus>
  >;
  /** Follows the catalog and each environment's connection until interrupted; fork it in a scope. */
  readonly run: Effect.Effect<void, never, EnvironmentRegistry.EnvironmentRegistry>;
}

/** The J6 RPCs as environment commands: `permissionAtom` gates a client's own controls. */
export function createPushDeviceCommands<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  return {
    register: createEnvironmentRpcCommand(runtime, {
      label: "push-devices:register",
      tag: WS_METHODS.pushDeviceRegister,
    }),
    unregister: createEnvironmentRpcCommand(runtime, {
      label: "push-devices:unregister",
      tag: WS_METHODS.pushDeviceUnregister,
    }),
  };
}

/** The commands as the driver sends them: one run per environment, over that environment's session. */
export const pushRegistrationCommands = <R, ER>(
  commands: ReturnType<typeof createPushDeviceCommands<R, ER>>,
  registry: AtomRegistry.AtomRegistry,
): PushRegistrationRequest => ({
  register: (environmentId, input) =>
    Effect.exit(commands.register.run(registry, { environmentId, input })),
  unregister: (environmentId) =>
    Effect.exit(commands.unregister.run(registry, { environmentId, input: {} })),
});

const REQUEST_TIMEOUT = "20 seconds";

const inputKey = (input: PushDeviceRegisterInput): string => JSON.stringify(input);

export const makePushRegistrationDriver = Effect.fn("PushRegistration.make")(function* (
  requests: PushRegistrationRequest,
): Effect.fn.Return<PushRegistrationDriver> {
  const settings = yield* SubscriptionRef.make(PUSH_REGISTRATION_OFF);
  const statuses = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, PushRegistrationStatus>>(
    new Map(),
  );
  // What each connected environment last accepted, and what it last tried: the settings re-register
  // only on a change since that attempt, so a refusal waits for the next connection. The keys hold
  // the token and are never logged.
  const accepted = new Map<EnvironmentId, string>();
  const attempted = new Map<EnvironmentId, string>();

  const setStatus = (environmentId: EnvironmentId, status: PushRegistrationStatus) =>
    SubscriptionRef.update(statuses, (current) => new Map(current).set(environmentId, status));

  const settle = Effect.fn("PushRegistration.settle")(function* (
    environmentId: EnvironmentId,
    request: Effect.Effect<Exit.Exit<unknown, unknown>>,
    context: string,
    done: PushRegistrationStatus,
  ) {
    // The request settles itself; a timeout is the one failure added here.
    const outcome = yield* Effect.exit(request.pipe(Effect.timeout(REQUEST_TIMEOUT)));
    const cause = Exit.isFailure(outcome)
      ? outcome.cause
      : Exit.isFailure(outcome.value)
        ? outcome.value.cause
        : null;
    if (cause === null) {
      yield* setStatus(environmentId, done);
      return true;
    }
    yield* Effect.logWarning(context, {
      environmentId,
      ...safeErrorLogAttributes(Cause.squash(cause)),
    });
    yield* setStatus(environmentId, "failed");
    return false;
  });

  const register = Effect.fn("PushRegistration.register")(function* (
    environmentId: EnvironmentId,
    input: PushDeviceRegisterInput,
  ) {
    attempted.set(environmentId, inputKey(input));
    yield* setStatus(environmentId, "registering");
    if (
      yield* settle(
        environmentId,
        requests.register(environmentId, input),
        "Could not register this device for push with an environment.",
        "registered",
      )
    ) {
      accepted.set(environmentId, inputKey(input));
    }
  });

  const unregister = Effect.fn("PushRegistration.unregister")(function* (
    environmentId: EnvironmentId,
  ) {
    yield* setStatus(environmentId, "unregistering");
    // A refusal keeps the environment accepted, so its next connection ends the registration.
    if (
      yield* settle(
        environmentId,
        requests.unregister(environmentId),
        "Could not end this device's push registration with an environment.",
        "unregistered",
      )
    ) {
      accepted.delete(environmentId);
      attempted.delete(environmentId);
    }
  });

  // Per environment: every new session and every settings change re-evaluate it. A new session is
  // what a successful connection looks like from here, and survives a replaced supervisor.
  const follow = (
    registry: EnvironmentRegistry.EnvironmentRegistry["Service"],
    environmentId: EnvironmentId,
    enabled: boolean,
  ): Effect.Effect<void, never> => {
    let connected = false;
    const act = Effect.fn("PushRegistration.act")(function* (signal: "connected" | "settings") {
      const { input } = yield* SubscriptionRef.get(settings);
      const desired = input !== null && enabled;
      if (signal === "connected") {
        // A fresh connection registers again: a replaced session has no registration of its own.
        if (desired && input !== null) return yield* register(environmentId, input);
        if (accepted.has(environmentId)) return yield* unregister(environmentId);
        return;
      }
      // Without a session nothing can be sent; the next connection decides.
      if (!connected) return;
      if (desired && input !== null) {
        if (attempted.get(environmentId) !== inputKey(input)) yield* register(environmentId, input);
        return;
      }
      if (accepted.has(environmentId)) yield* unregister(environmentId);
    });
    const sessions = registry.followStream(
      environmentId,
      Stream.unwrap(
        EnvironmentSupervisor.EnvironmentSupervisor.pipe(
          Effect.map((supervisor) =>
            Stream.concat(
              Stream.fromEffect(SubscriptionRef.get(supervisor.session)),
              SubscriptionRef.changes(supervisor.session),
            ),
          ),
        ),
      ),
    );
    const connections = sessions.pipe(
      Stream.tap((session) =>
        Effect.sync(() => {
          connected = Option.isSome(session);
        }),
      ),
      Stream.changesWith((previous, next) =>
        Option.isSome(previous) && Option.isSome(next)
          ? previous.value === next.value
          : previous._tag === next._tag,
      ),
      // A failure before the stream ends only ends this follower; the catalog restarts it when needed.
      Stream.catchCause(() => Stream.empty),
      Stream.filter(Option.isSome),
      Stream.map(() => "connected" as const),
    );
    // `changes` repeats the current value after the read above; one signal per distinct settings value.
    const settingsChanges = Stream.concat(
      Stream.fromEffect(SubscriptionRef.get(settings)),
      SubscriptionRef.changes(settings),
    ).pipe(
      Stream.changesWith((previous, next) => previous === next),
      Stream.map(() => "settings" as const),
    );
    return Stream.merge(connections, settingsChanges).pipe(Stream.mapEffect(act), Stream.runDrain);
  };

  const catalogSignature = (
    environments: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly enabled: boolean;
    }>,
  ) => environments.map((entry) => `${entry.environmentId}:${entry.enabled}`).join("|");

  const followers = new Map<
    EnvironmentId,
    { readonly enabled: boolean; readonly fiber: Fiber.Fiber<void, never> }
  >();
  const stop = (environmentId: EnvironmentId): Effect.Effect<void> => {
    const follower = followers.get(environmentId);
    if (follower === undefined) return Effect.void;
    followers.delete(environmentId);
    accepted.delete(environmentId);
    attempted.delete(environmentId);
    return Fiber.interrupt(follower.fiber).pipe(
      Effect.andThen(
        SubscriptionRef.update(statuses, (current) => {
          const next = new Map(current);
          next.delete(environmentId);
          return next;
        }),
      ),
    );
  };
  const stopRemoved = (keep: ReadonlyArray<EnvironmentId>): Effect.Effect<void> =>
    Effect.forEach(
      [...followers.keys()].filter((environmentId) => !keep.includes(environmentId)),
      (environmentId) => stop(environmentId),
      { concurrency: "unbounded", discard: true },
    );
  const start = (
    registry: EnvironmentRegistry.EnvironmentRegistry["Service"],
    entry: { readonly environmentId: EnvironmentId; readonly enabled: boolean },
  ): Effect.Effect<void, never, Scope.Scope> =>
    Effect.suspend(() => stop(entry.environmentId)).pipe(
      Effect.andThen(Effect.forkScoped(follow(registry, entry.environmentId, entry.enabled))),
      Effect.tap((fiber) =>
        Effect.sync(() => followers.set(entry.environmentId, { enabled: entry.enabled, fiber })),
      ),
    );

  // Followers live in `run`'s scope: an interrupt of `run` ends them with it.
  const run = Effect.scoped(
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      yield* Stream.concat(
        Stream.fromEffect(SubscriptionRef.get(registry.entries)),
        SubscriptionRef.changes(registry.entries),
      ).pipe(
        Stream.map((entries) =>
          [...entries].map(([environmentId, entry]) => ({
            environmentId,
            enabled: entry.enabled && entry.unsupportedReason === undefined,
          })),
        ),
        Stream.changesWith(
          (previous, next) => catalogSignature(previous) === catalogSignature(next),
        ),
        // Every change restarts the followers it touches; each re-reads its current phase and the settings.
        // Sequential: a follower forks into `run`'s scope, which a concurrent `forEach` would not give it.
        Stream.runForEach((environments) =>
          Effect.forEach(environments, (entry) => {
            const existing = followers.get(entry.environmentId);
            if (existing !== undefined && existing.enabled === entry.enabled) return Effect.void;
            return start(registry, entry);
          }).pipe(Effect.andThen(stopRemoved(environments.map((entry) => entry.environmentId)))),
        ),
      );
    }),
  );

  return { setSettings: (next) => SubscriptionRef.set(settings, next), statuses, run };
});

/**
 * The phone's `EnvironmentSessionFarewell`: ends this session's push registration before removal,
 * whenever the build can register. Idempotent, so sent whether or not this process registered. The
 * server is the authority on scope: the client-side check needs the atom registry, which the removal
 * path cannot reach under the environment's lease lock.
 */
export const pushSessionFarewell = (options: {
  readonly canRegister: () => boolean;
}): Context.Service.Shape<typeof EnvironmentSessionFarewell> => ({
  run: (environmentId) =>
    Effect.suspend(() =>
      options.canRegister()
        ? requestGuarded(WS_METHODS.pushDeviceUnregister, {}).pipe(
            Effect.asVoid,
            Effect.timeout(REQUEST_TIMEOUT),
            Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
            Effect.catch((error) =>
              Effect.logWarning(
                "Could not end this device's push registration before removing an environment.",
                { environmentId, ...safeErrorLogAttributes(error) },
              ),
            ),
          )
        : Effect.void,
    ),
});
