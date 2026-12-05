/**
 * Holds the ACP Registry driver's agent starts behind the host's readiness, as the managed CLI
 * probes are held: in the inert mode that readiness never comes, so no instance probe, refresh or
 * workspace session listing starts an agent (bd/specs/rehearsal-isolation.md, section 4).
 */
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import type { ProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const holdInstance = Effect.fn("inert.holdAgentStarts")(function* (instance: ProviderInstance) {
  // Optional, so a driver whose context has no host keeps its own behaviour.
  const host = yield* Effect.serviceOption(ProviderHost.ProviderHost);
  const ready = Option.flatMap(host, (candidate) =>
    Option.fromUndefinedOr(candidate.awaitServerReady),
  );
  if (Option.isNone(ready)) return instance;
  const hold = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    ready.value.pipe(Effect.andThen(effect));
  const management = instance.acpSessionManagement;
  return {
    ...instance,
    snapshot: { ...instance.snapshot, refresh: hold(instance.snapshot.refresh) },
    ...(instance.snapshotForCwd === undefined
      ? {}
      : { snapshotForCwd: (cwd: string) => hold(instance.snapshotForCwd!(cwd)) }),
    ...(instance.refreshModels === undefined
      ? {}
      : { refreshModels: () => hold(instance.refreshModels!()) }),
    ...(management === undefined
      ? {}
      : {
          acpSessionManagement: {
            listSessions: (input) => hold(management.listSessions(input)),
            logout: (cwd) => hold(management.logout(cwd)),
            deleteSession: (input) => hold(management.deleteSession(input)),
            listProviders: (cwd) => hold(management.listProviders(cwd)),
            setProvider: (input) => hold(management.setProvider(input)),
            disableProvider: (input) => hold(management.disableProvider(input)),
          },
        }),
  } satisfies ProviderInstance;
});

export const holdAgentStartsUntilReady = <Config, R, UsageR>(
  driver: ProviderDriver<Config, R, UsageR>,
): ProviderDriver<Config, R, UsageR> => ({
  ...driver,
  create: (input) => driver.create(input).pipe(Effect.flatMap(holdInstance)),
});
