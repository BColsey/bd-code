import { type EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";

/**
 * A platform's last use of an environment's live session before the registry closes it on removal.
 * The phone ends its push registration here (bd/specs/relay-and-mobile.md, J10): the registration
 * belongs to the session it was made over, and after removal the phone cannot reach that session.
 * The registry runs it under the environment's supervisor while holding the lease lock.
 */
export class EnvironmentSessionFarewell extends Context.Reference<{
  /** Runs under the environment's supervisor, which the registry provides. */
  readonly run: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<void, never, EnvironmentSupervisor.EnvironmentSupervisor>;
}>("@t3tools/client-runtime/connection/EnvironmentSessionFarewell", {
  defaultValue: () => ({ run: () => Effect.void }),
}) {}

/** Called before an environment's scope closes: a failure is logged and never blocks the removal. */
export const farewellBeforeRemoval = Effect.fn("EnvironmentSessionFarewell.beforeRemoval")(
  function* (
    environmentId: EnvironmentId,
    supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"] | undefined,
  ) {
    if (supervisor === undefined) return;
    const farewell = yield* EnvironmentSessionFarewell;
    const exit = yield* farewell
      .run(environmentId)
      .pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.exit,
      );
    if (Exit.isFailure(exit)) {
      yield* Effect.logWarning("Could not reach an environment before removing it.", {
        environmentId,
        ...safeErrorLogAttributes(Cause.squash(exit.cause)),
      });
    }
  },
);
