#!/usr/bin/env node
/**
 * Phase 3 of the release-1 cutover (bd/specs/release-1-cutover.md): stop the old service and its
 * dependents, import into BD Code's home, install and start its service on the given host and
 * port, verify. Dry run by default; --execute cuts over. A failure after the old units stopped
 * prints the rollback, run only with --rollback-on-failure. See docs/operations/04_cutover-from-t3-code.md.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as Layer from "effect/Layer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import { BD_IDENTITY } from "../rebrand/identity.ts";
import {
  awaitRuntimeState,
  canonicalPath,
  check,
  CutoverRefusedError,
  CutoverStepFailedError,
  CutoverState,
  databaseCounts,
  describeAction,
  expandHome,
  formatCommand,
  perform,
  probePort,
  readCutoverState,
  rollbackActions,
  runProcess,
  stateFilePath,
  systemctl,
  tail,
  upsertEnv,
  writeCutoverState,
} from "./common.ts";
import { findDatabase } from "./rehearse.ts";

export interface CutoverInput {
  readonly bdcode: string;
  readonly from: string;
  readonly to: string;
  readonly oldUnit: string;
  readonly dependents: ReadonlyArray<string>;
  readonly bdUnit: string;
  readonly host: string;
  readonly port: number;
  readonly withSecrets: boolean;
  readonly execute: boolean;
  readonly rollbackOnFailure: boolean;
  readonly timeout: Option.Option<Duration.Duration>;
}

/** Past systemd's own stop timeout (bootService.ts's STOP_STEP_TIMEOUT). */
const STOP_TIMEOUT = Duration.seconds(130);
const INSTALL_TIMEOUT = Duration.minutes(10);
const DEFAULT_TIMEOUT = Duration.minutes(120);
const SERVICE_ENV_FILE = "service.env";
/** Where `bdcode service install` writes the server's log (config.ts: logs live under userdata). */
const SERVICE_LOG_FILE = "userdata/logs/boot-service.log";

export interface Preflight {
  readonly bdcode: string;
  readonly version: string;
  readonly from: string;
  readonly fromUserdata: string;
  readonly to: string;
  readonly toUserdata: string;
  readonly imported: boolean;
  readonly state: Option.Option<CutoverState>;
  readonly oldUnitFile: string;
  readonly unitDir: string;
  readonly unitDirOrigin: string;
  readonly bdUnitFile: string;
  readonly collision: boolean;
  readonly active: ReadonlySet<string>;
}

const activeUnits = Effect.fn("cutover.activeUnits")(function* (units: ReadonlyArray<string>) {
  const result = yield* systemctl(["is-active", ...units]);
  // systemctl prints one state per unit, in the order asked.
  const states = result.stdout.split("\n").map((line) => line.trim());
  return new Set(units.filter((_unit, index) => states[index] === "active"));
});

/** Read-only: everything the dry run and the cutover both need to decide. */
export const preflight = Effect.fn("cutover.preflight")(function* (input: CutoverInput) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;

  const bdcode = path.resolve(yield* expandHome(input.bdcode.trim()));
  const bdcodeInfo = yield* fs.stat(bdcode).pipe(Effect.orElseSucceed(() => undefined));
  if (bdcodeInfo === undefined || bdcodeInfo.type !== "File") {
    return yield* new CutoverRefusedError({ reason: `${bdcode} is not a file.` });
  }
  const version = yield* runProcess({
    command: bdcode,
    args: ["--version"],
    timeout: Duration.seconds(60),
  });
  if (version.code !== 0) {
    return yield* new CutoverRefusedError({
      reason: `${formatCommand(bdcode, ["--version"])} exited with ${version.code}: ${tail(version.stderr, 10)}`,
    });
  }
  const from = yield* canonicalPath(input.from);
  const fromUserdata = path.join(from, "userdata");
  if (Option.isNone(yield* findDatabase(fromUserdata))) {
    return yield* new CutoverRefusedError({
      reason: `No database in ${from}: expected userdata/statev2.sqlite (or state.sqlite).`,
    });
  }
  const to = yield* canonicalPath(input.to);
  if (to === `${homeDir.replace(/\/+$/, "")}/.t3` || to === `${homeDir.replace(/\/+$/, "")}/.m3`) {
    return yield* new CutoverRefusedError({
      reason: `${to} is another product's data folder; BD Code gets its own.`,
    });
  }
  if (to === from || to.startsWith(`${from}/`) || from.startsWith(`${to}/`)) {
    return yield* new CutoverRefusedError({
      reason: `${to} and the source ${from} overlap; the import refuses that too.`,
    });
  }
  const toUserdata = path.join(to, "userdata");
  const imported = Option.isSome(yield* findDatabase(toUserdata));
  const state = yield* readCutoverState(to);
  if (
    Option.isSome(state) &&
    (state.value.from !== from ||
      state.value.oldUnit !== input.oldUnit ||
      state.value.bdUnit !== input.bdUnit)
  ) {
    return yield* new CutoverRefusedError({
      reason: `${stateFilePath(to)} records another cutover (${state.value.from}, ${state.value.oldUnit}, ${state.value.bdUnit}); remove it if that one is finished.`,
    });
  }
  const oldUnitFile = yield* unitFragment(input.oldUnit);
  // BD Code reads its unit folder from systemd's UnitPath and falls back to XDG; the old unit's
  // folder is the same one when it was installed the same way, and the fallback is the same rule.
  const xdgConfigHome = (yield* HostProcess.Environment)["XDG_CONFIG_HOME"] ?? "";
  const unitDir =
    oldUnitFile !== ""
      ? path.dirname(oldUnitFile)
      : path.join(
          xdgConfigHome.startsWith("/") ? xdgConfigHome : path.join(homeDir, ".config"),
          "systemd",
          "user",
        );
  const bdUnitFile = path.join(unitDir, input.bdUnit);
  const units = [input.oldUnit, ...input.dependents, input.bdUnit];
  return {
    bdcode,
    version: version.stdout.trim(),
    from,
    fromUserdata,
    to,
    toUserdata,
    imported,
    state,
    oldUnitFile,
    unitDir,
    unitDirOrigin:
      oldUnitFile !== ""
        ? `the folder of ${input.oldUnit}'s unit file`
        : "the XDG default (the old unit is not loaded)",
    bdUnitFile,
    collision: oldUnitFile === bdUnitFile,
    active: yield* activeUnits(units),
  } satisfies Preflight;
});

const unitFragment = Effect.fn("cutover.unitFragment")(function* (unit: string) {
  const result = yield* systemctl(["show", "--property=FragmentPath", "--value", unit]);
  return result.code === 0 ? result.stdout.trim() : "";
});

const exists = (target: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.exists(target).pipe(Effect.orElseSucceed(() => false)),
  );

const readString = (target: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readFileString(target).pipe(Effect.orElseSucceed(() => "")),
  );

const stripQuotes = (value: string) => value.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");

/** True when the unit file at `bdUnitFile` is one BD Code wrote for `to`. */
const unitServesHome = (contents: string, to: string) =>
  contents
    .split("\n")
    .some(
      (line) =>
        line.startsWith("Environment=") &&
        stripQuotes(line.slice("Environment=".length)) === `T3CODE_HOME=${to}`,
    );

export const runCutover = Effect.fn("cutover.run")(function* (input: CutoverInput) {
  const path = yield* Path.Path;
  const dry = !input.execute;
  const p = yield* preflight(input);
  const recorded = Option.getOrUndefined(p.state);

  yield* Console.log(`${BD_IDENTITY.productName} ${p.version} (${p.bdcode})`);
  yield* Console.log(`From ${p.from} into ${p.to}`);
  yield* Console.log(
    `Units: old ${input.oldUnit}, BD Code ${input.bdUnit} (in ${p.unitDir}, from ${p.unitDirOrigin}), dependents ${input.dependents.length === 0 ? "none" : input.dependents.join(" ")}${p.collision ? "; both services share one unit file, so the old one is kept aside" : ""}`,
  );
  yield* Console.log(
    `Now: ${[...p.active].length === 0 ? "none of these units is active" : `active: ${[...p.active].join(" ")}`}; ${p.toUserdata} ${p.imported ? "already holds a database" : "holds no database"}${recorded === undefined ? "" : `; a cutover was started before (${stateFilePath(p.to)})`}.`,
  );
  const timeout = Option.getOrElse(input.timeout, () => DEFAULT_TIMEOUT);
  yield* Console.log(
    `Service will listen on ${input.host}:${input.port} (service.env), ready within ${Duration.format(timeout)}.`,
  );
  if (dry) yield* Console.log("Dry run: nothing is changed. Add --execute to cut over.");

  let state: CutoverState = {
    version: 1,
    from: p.from,
    to: p.to,
    oldUnit: input.oldUnit,
    bdUnit: input.bdUnit,
    dependents: [...input.dependents],
    host: input.host,
    port: input.port,
    bdUnitFile: p.bdUnitFile,
    ...(recorded === undefined
      ? {}
      : {
          ...(recorded.previousUnitFile === undefined
            ? {}
            : { previousUnitFile: recorded.previousUnitFile }),
          ...(recorded.previousDropIns === undefined
            ? {}
            : { previousDropIns: recorded.previousDropIns }),
          ...(recorded.oldUnitDisabled === undefined
            ? {}
            : { oldUnitDisabled: recorded.oldUnitDisabled }),
          ...(recorded.imported === undefined ? {} : { imported: recorded.imported }),
        }),
  };
  const setState = (change: Partial<CutoverState>) =>
    Effect.sync(() => {
      state = { ...state, ...change } as CutoverState;
    });

  let stopReached = false;
  const outcome = yield* Effect.exit(
    Effect.gen(function* () {
      // 1. Stop the old service and its dependents. Under a shared unit name, a file that is
      // already BD Code's means that unit is the new service, and it stays up.
      stopReached = true;
      const sharedNameIsOurs = p.collision && unitServesHome(yield* readString(p.bdUnitFile), p.to);
      const oldUnits = sharedNameIsOurs
        ? [...input.dependents]
        : [input.oldUnit, ...input.dependents];
      const toStop = oldUnits.filter((unit) => p.active.has(unit));
      if (toStop.length === 0) {
        yield* Console.log(`${input.oldUnit} and its dependents are already inactive.`);
      } else {
        yield* perform(dry, {
          kind: "command",
          command: "systemctl",
          args: ["--user", "stop", ...toStop],
          timeout: STOP_TIMEOUT,
        });
      }
      yield* check(
        dry,
        `${toStop.length === 0 ? "the old units stay" : "the old units are"} inactive`,
        () =>
          Effect.gen(function* () {
            const still = yield* activeUnits(oldUnits);
            return still.size === 0
              ? undefined
              : yield* new CutoverStepFailedError({
                  step: "stopping the old units",
                  detail: `still active: ${[...still].join(" ")}`,
                });
          }),
      );
      if (!dry) yield* writeCutoverState(state);

      // 2. Make room for BD Code's unit, or keep the old service from returning on a reboot.
      if (p.collision) {
        const current = yield* readString(p.bdUnitFile);
        if (current !== "" && !unitServesHome(current, p.to)) {
          const backup = path.join(p.to, "cutover", `${input.oldUnit}.previous`);
          const dropIns = `${p.bdUnitFile}.d`;
          yield* perform(dry, { kind: "copy", from: p.bdUnitFile, to: backup, recursive: false });
          if (yield* exists(dropIns)) {
            yield* setState({ previousDropIns: `${backup}.d` });
            yield* perform(dry, {
              kind: "copy",
              from: dropIns,
              to: `${backup}.d`,
              recursive: true,
            });
            yield* perform(dry, { kind: "remove", path: dropIns, recursive: true });
          }
          yield* setState({ previousUnitFile: backup });
          yield* perform(dry, { kind: "remove", path: p.bdUnitFile, recursive: false });
          yield* perform(dry, {
            kind: "command",
            command: "systemctl",
            args: ["--user", "daemon-reload"],
          });
        } else if (current !== "") {
          yield* Console.log(`${p.bdUnitFile} is already ${BD_IDENTITY.productName}'s unit.`);
        } else if (state.previousUnitFile !== undefined) {
          yield* Console.log(`The old unit file is kept at ${state.previousUnitFile}.`);
        } else {
          yield* Console.log(`No unit file at ${p.bdUnitFile}; nothing to keep aside.`);
        }
      } else if (p.oldUnitFile !== "" && state.oldUnitDisabled !== true) {
        yield* perform(dry, {
          kind: "command",
          command: "systemctl",
          args: ["--user", "disable", input.oldUnit],
        });
        yield* setState({ oldUnitDisabled: true });
      }
      if (!dry) yield* writeCutoverState(state);

      // 3. The real import.
      if (p.imported) {
        yield* Console.log(`${p.toUserdata} already holds a database; the import is skipped.`);
      } else {
        yield* perform(dry, {
          kind: "command",
          command: p.bdcode,
          args: [
            "import",
            "--from",
            p.from,
            "--base-dir",
            p.to,
            ...(input.withSecrets ? ["--with-secrets"] : []),
          ],
        });
        yield* setState({ imported: true });
        if (!dry) yield* writeCutoverState(state);
      }

      // 4. Host and port for the service, in service.env beside the home.
      const serviceEnv = path.join(p.to, SERVICE_ENV_FILE);
      const current = yield* readString(serviceEnv);
      const next = upsertEnv(current, { T3CODE_HOST: input.host, T3CODE_PORT: String(input.port) });
      if (next === current) {
        yield* Console.log(`${serviceEnv} already names ${input.host}:${input.port}.`);
      } else {
        yield* perform(dry, { kind: "write", path: serviceEnv, contents: next });
      }

      // 5. Install and start the service.
      yield* perform(dry, {
        kind: "command",
        command: p.bdcode,
        args: ["service", "install", "--base-dir", p.to],
        timeout: INSTALL_TIMEOUT,
      });

      // 6. Verify.
      yield* check(dry, `${input.bdUnit} is active`, () =>
        Effect.flatMap(activeUnits([input.bdUnit]), (active) =>
          active.size > 0
            ? Effect.void
            : new CutoverStepFailedError({
                step: "verifying the service",
                detail: `${input.bdUnit} is not active`,
              }),
        ),
      );
      const statePath = path.join(p.toUserdata, "server-runtime.json");
      yield* check(dry, `a server answers on ${input.host}:${input.port}`, () =>
        Effect.flatMap(
          awaitRuntimeState({
            statePath,
            port: input.port,
            timeout,
            logPath: path.join(p.to, SERVICE_LOG_FILE),
          }),
          (ready) => probePort(ready, statePath, input.host),
        ),
      );
      yield* check(dry, "the scheduled tasks came across", () =>
        Effect.gen(function* () {
          const source = yield* databaseCounts({
            databasePath: path.join(p.fromUserdata, "statev2.sqlite"),
            attachmentsDir: path.join(p.fromUserdata, "attachments"),
          });
          const copy = yield* databaseCounts({
            databasePath: path.join(p.toUserdata, "statev2.sqlite"),
            attachmentsDir: path.join(p.toUserdata, "attachments"),
          });
          const expected = source.scheduledTasks.total;
          yield* Console.log(
            `  Scheduled tasks: ${copy.scheduledTasks.total ?? "n/a"} of ${expected ?? "n/a"} in the source, ${copy.scheduledTasks.enabled ?? "n/a"} enabled, ${copy.scheduledTasks.enabledWithNextRun ?? "n/a"} of those with a next-run time.`,
          );
          if (copy.scheduledTasks.enabledWithNextRun !== copy.scheduledTasks.enabled) {
            yield* Console.log(
              "  WARNING: enabled tasks without a next-run time; check them in the app.",
            );
          }
          return expected === null || copy.scheduledTasks.total === expected
            ? undefined
            : yield* new CutoverStepFailedError({
                step: "verifying the scheduled tasks",
                detail: `${copy.scheduledTasks.total} in ${p.to}, ${expected} in ${p.from}`,
              });
        }),
      );
    }),
  );

  if (Exit.isFailure(outcome)) {
    if (!dry && stopReached) {
      yield* Console.log("\nThe cutover failed after the old units were stopped. Roll back with:");
      for (const action of rollbackActions(state)) {
        yield* Console.log(`  ${describeAction(action)}`);
      }
      yield* Console.log(`or: node bd/cutover/rollback.ts --to ${p.to} --execute`);
      if (input.rollbackOnFailure) {
        yield* Console.log("Rolling back now (--rollback-on-failure):");
        yield* Effect.forEach(rollbackActions(state), (action) => perform(false, action));
        yield* check(false, `${input.oldUnit} is active again`, () =>
          Effect.flatMap(activeUnits([input.oldUnit]), (active) =>
            active.size > 0
              ? Effect.void
              : new CutoverStepFailedError({
                  step: "rolling back",
                  detail: `${input.oldUnit} is not active`,
                }),
          ),
        );
      }
    }
    return yield* Effect.failCause(outcome.cause);
  }
  yield* Console.log("");
  yield* Console.log(
    `Cut over. ${BD_IDENTITY.productName} serves ${input.host}:${input.port} from ${p.to}.`,
  );
  yield* Console.log("Manual steps left (phase 3, steps 5 to 7 of bd/specs/release-1-cutover.md):");
  yield* Console.log(
    `  5. Repoint t3_bridge.py, send_t3_project_digest.sh and t3_boot_guard.py at ${p.to} and \`${BD_IDENTITY.cliBinary}\`.`,
  );
  yield* Console.log(
    "  6. Re-pair browsers, mobile and the peer link: the import does not carry environment-id, so BD Code is a new environment.",
  );
  yield* Console.log(
    `  7. Start the dependents again: ${formatCommand("systemctl", ["--user", "start", ...input.dependents])}`,
  );
  yield* Console.log(
    `Until phase 4, roll back with: node bd/cutover/rollback.ts --to ${p.to} --execute`,
  );
});

const dependentsFlag = Flag.String("dependents").pipe(
  Flag.withDescription(
    "Units that depend on the old service, comma-separated, for example hermes-t3-notify.timer,hermes-t3-briefing.timer. None when omitted.",
  ),
  Flag.map((value) =>
    value
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
  ),
  Flag.withDefault<ReadonlyArray<string>>([]),
);

export const cutoverCommand = Command.make(
  "cutover",
  {
    bdcode: Flag.String("bdcode").pipe(
      Flag.withDescription(
        "The installed bdcode executable; it is run, so build and install it first.",
      ),
    ),
    from: Flag.String("from").pipe(
      Flag.withDescription(
        "The old install's data folder, for example ~/.t3. Nothing there is changed.",
      ),
    ),
    to: Flag.String("to").pipe(
      Flag.withDescription(
        `${BD_IDENTITY.productName}'s data folder, for example ~/.bdcode. It must hold no database yet.`,
      ),
    ),
    oldUnit: Flag.String("old-unit").pipe(
      Flag.withDescription("The old service's user unit, for example t3code.service."),
    ),
    dependents: dependentsFlag,
    bdUnit: Flag.String("bd-unit").pipe(
      Flag.withDescription(
        "The user unit `bdcode service install` writes (BOOT_SERVICE_UNIT_FILE in apps/server/src/cloud/bootService.ts): t3code.service today. The same name as the old unit is fine.",
      ),
    ),
    host: Flag.String("host").pipe(Flag.withDescription("Address the service listens on.")),
    port: Flag.Int("port").pipe(Flag.withDescription("Port the service listens on.")),
    withSecrets: Flag.Boolean("with-secrets").pipe(
      Flag.withDescription("Also copy userdata/secrets, as the rehearsal did."),
      Flag.withDefault(false),
    ),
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
    rollbackOnFailure: Flag.Boolean("rollback-on-failure").pipe(
      Flag.withDescription(
        "Run the printed rollback when a step fails after the old units were stopped.",
      ),
      Flag.withDefault(false),
    ),
    timeout: Flag.String("timeout").pipe(
      Flag.withSchema(Schema.DurationFromString),
      Flag.withDescription(
        `How long to wait for the service to answer after the start, the migrations included (default ${Duration.format(DEFAULT_TIMEOUT)}).`,
      ),
      Flag.optional,
    ),
  },
  (flags) =>
    flags.execute && flags.dryRun
      ? Effect.fail(new CutoverRefusedError({ reason: "Pass --execute or --dry-run, not both." }))
      : runCutover(flags),
).pipe(
  Command.withDescription(
    `Cut one machine over from a running T3 Code service to ${BD_IDENTITY.productName}. Dry run by default.`,
  ),
);

if (import.meta.main) {
  Command.run(cutoverCommand, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.merge(NodeServices.layer, NetService.layer)),
    NodeRuntime.runMain,
  );
}
