import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type KitArgs } from "./plan.ts";
import { run } from "./run.ts";

/**
 * Sets up a Hermes profile as BD Code's coordinator (guide 9.5 and 9.6). Prints its steps by
 * default; `--apply` performs them and stops at the first one it cannot confirm.
 */

class Usage extends Schema.TaggedError<Usage>()("Usage", {
  message: Schema.String,
}) {}

const stage = Flag.Literals("stage", ["a", "b", "all"]).pipe(
  Flag.withDescription(
    "a: the profile and the Local ACP command. b: BD Code as an MCP server. Default: both.",
  ),
  Flag.withDefault("all"),
);

const command = Command.make(
  "bd-hermes-setup",
  {
    profile: Argument.String("profile").pipe(
      Argument.withDescription("New Hermes profile, lowercase letters and digits. No default."),
    ),
    hermesHome: Flag.String("hermes-home").pipe(
      Flag.withDescription("Hermes home (HERMES_HOME), for example ~/.hermes. No default."),
    ),
    bdcode: Flag.String("bdcode").pipe(
      Flag.withDescription(
        "BD Code's environment address, for example http://10.0.0.218:3773. No default.",
      ),
    ),
    hermes: Flag.String("hermes").pipe(
      Flag.withDescription(
        "The hermes executable. Default: hermes, found on PATH as BD Code finds it.",
      ),
      Flag.withDefault("hermes"),
    ),
    apply: Flag.Boolean("apply").pipe(
      Flag.withDescription("Perform the steps. Without it nothing is written."),
      Flag.withDefault(false),
    ),
    allowPlainHttp: Flag.Boolean("allow-plain-http").pipe(
      Flag.withDescription(
        "Stage B: also accept a plain http address on another host. Hermes would send the sign-in's token there unencrypted.",
      ),
      Flag.withDefault(false),
    ),
    stage,
  },
  ({ profile, hermesHome, bdcode, hermes, apply, allowPlainHttp, stage }) =>
    Effect.gen(function* () {
      const args: KitArgs = {
        profile,
        hermesHome,
        bdcodeAddress: bdcode,
        hermes,
        stage,
        allowPlainHttp,
      };
      const result = yield* run(args, {
        apply,
        interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
        env: process.env,
      });
      yield* Effect.forEach(result.lines, (line) => Console.log(line));
      if (result.stopped !== null) {
        return yield* new Usage({ message: "Stopped. Nothing further was changed." });
      }
      if (!apply) {
        yield* Console.log(
          "Dry run: nothing was changed. Run again with --apply to perform these steps.",
        );
      }
    }),
).pipe(
  Command.withDescription(
    "Set up a Hermes profile as BD Code's coordinator. Dry run by default; --apply performs the steps.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
