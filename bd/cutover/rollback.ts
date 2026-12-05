#!/usr/bin/env node
/**
 * Rolls a cutover back (bd/specs/release-1-cutover.md, phase 3) from what <to>/cutover/state.json
 * recorded; the flags override that record. Dry run by default; --execute rolls back. Works from any
 * point of the cutover: BD Code's unit is stopped only if it is active. Work done in BD Code since
 * the cutover stays in <to>.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as Layer from "effect/Layer";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Command, Flag } from "effect/cli";

import {
  canonicalPath,
  check,
  CutoverRefusedError,
  perform,
  readCutoverState,
  rollbackActions,
  stateFilePath,
  systemctl,
  type RollbackPlan,
} from "./common.ts";

export interface RollbackInput {
  readonly to: string;
  readonly bdUnit: Option.Option<string>;
  readonly oldUnit: Option.Option<string>;
  readonly dependents: ReadonlyArray<string>;
  readonly execute: boolean;
  readonly dryRun: boolean;
}

const unitIsActive = (unit: string) =>
  Effect.map(systemctl(["is-active", unit]), (result) => result.stdout.trim() === "active");

export const runRollback = Effect.fn("cutover.rollback")(function* (input: RollbackInput) {
  const dry = !input.execute;
  const to = yield* canonicalPath(input.to);
  const recorded = yield* readCutoverState(to);
  const bdUnit =
    Option.getOrUndefined(input.bdUnit) ??
    Option.getOrUndefined(Option.map(recorded, (s) => s.bdUnit));
  const oldUnit =
    Option.getOrUndefined(input.oldUnit) ??
    Option.getOrUndefined(Option.map(recorded, (s) => s.oldUnit));
  if (bdUnit === undefined || oldUnit === undefined) {
    return yield* new CutoverRefusedError({
      reason: `No ${stateFilePath(to)} to read the units from; pass --bd-unit and --old-unit.`,
    });
  }
  const dependents =
    input.dependents.length > 0
      ? input.dependents
      : Option.isSome(recorded)
        ? recorded.value.dependents
        : [];
  // The recorded file steps belong to the recorded units; other units get a plain stop and start.
  const sameUnits =
    Option.isSome(recorded) &&
    recorded.value.bdUnit === bdUnit &&
    recorded.value.oldUnit === oldUnit;
  const plan: RollbackPlan = sameUnits
    ? { ...recorded.value, dependents }
    : { bdUnit, oldUnit, dependents, bdUnitFile: "" };
  const actions = [...rollbackActions(plan)];
  // Before go-live, BD Code's unit was never started, and under another name it may never have
  // been loaded: stopping it is not a rollback step then.
  const first = actions[0];
  if (
    !(yield* unitIsActive(bdUnit)) &&
    first !== undefined &&
    first.kind === "command" &&
    first.args[1] === "stop" &&
    first.args.at(-1) === bdUnit
  ) {
    actions.shift();
  }

  yield* Console.log(
    `Roll back ${to}: stop ${bdUnit}${plan.previousUnitFile === undefined ? "" : `, put ${plan.previousUnitFile} back as ${plan.bdUnitFile}`}${plan.oldUnitDisabled === true ? `, enable ${oldUnit}` : ""}, start ${[oldUnit, ...dependents].join(" ")}.${recorded === undefined || Option.isNone(recorded) ? ` (no ${stateFilePath(to)}; from the flags)` : ""}`,
  );
  if (dry) yield* Console.log("Dry run: nothing is changed. Add --execute to roll back.");
  for (const action of actions) yield* perform(dry, action);
  yield* check(dry, `${oldUnit} is active`, () =>
    Effect.flatMap(unitIsActive(oldUnit), (active) =>
      active
        ? Effect.void
        : Effect.fail(
            new CutoverRefusedError({
              reason: `${oldUnit} is not active after the rollback; see journalctl --user -u ${oldUnit}.`,
            }),
          ),
    ),
  );
  if (dry) return;
  yield* Console.log(
    `Rolled back. ${oldUnit} runs the old install again; work done in ${to} since the cutover stays there.`,
  );
});

const dependentsFlag = Flag.String("dependents").pipe(
  Flag.withDescription(
    "Units to start again with the old service, comma-separated; the cutover's record is used when omitted.",
  ),
  Flag.map((value) =>
    value
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
  ),
  Flag.withDefault<ReadonlyArray<string>>([]),
);

export const rollbackCommand = Command.make(
  "rollback",
  {
    to: Flag.String("to").pipe(
      Flag.withDescription(
        "BD Code's data folder the cutover imported into; its cutover/state.json says what was done.",
      ),
    ),
    bdUnit: Flag.String("bd-unit").pipe(
      Flag.optional,
      Flag.withDescription("Overrides the recorded BD Code unit."),
    ),
    oldUnit: Flag.String("old-unit").pipe(
      Flag.optional,
      Flag.withDescription("Overrides the recorded old unit."),
    ),
    dependents: dependentsFlag,
    execute: Flag.Boolean("execute").pipe(
      Flag.withDescription(
        "Change the machine. Without it every command is printed and nothing runs.",
      ),
      Flag.withDefault(false),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription(
        "Print every command and change nothing (the default; named here to be explicit).",
      ),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    flags.execute && flags.dryRun
      ? Effect.fail(new CutoverRefusedError({ reason: "Pass --execute or --dry-run, not both." }))
      : runRollback(flags),
).pipe(Command.withDescription("Roll a cutover back to the old service. Dry run by default."));

if (import.meta.main) {
  Command.run(rollbackCommand, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.merge(NodeServices.layer, NetService.layer)),
    NodeRuntime.runMain,
  );
}
