import * as Schema from "effect/Schema";
import { Command } from "effect/cli";
import * as Effect from "effect/Effect";

// Fork (bd/adr/0009): `bdcode update` downloads nothing. The command stays so that a habit or a
// script that runs it gets the reason instead of an unknown command. To move to a new release, a
// person installs it on the machine.

export class CliUpdateError extends Schema.TaggedError<CliUpdateError>()("CliUpdateError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

export const NO_SELF_UPDATE_REASON =
  "BD Code does not update itself. To move to another release, install it on this machine: run scripts/install.sh from the release with T3CODE_VERSION=<version>, or unpack the release archive under <home>/runtime/versions/<version>/. Then run `bdcode service install` and `bdcode service restart` if a background service runs here.";

export const updateCommand = Command.make("update").pipe(
  Command.withDescription("Explains how to install a new release; BD Code does not update itself."),
  Command.withHandler((): Effect.Effect<void, CliUpdateError> =>
    Effect.fail(new CliUpdateError({ reason: NO_SELF_UPDATE_REASON })),
  ),
);
