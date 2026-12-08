#!/usr/bin/env node
/**
 * Phase 3 of the release-1 cutover (bd/specs/release-1-cutover.md) in three dry-until---execute
 * steps: `import` (stop the old service, import, one inert start, the inventory), `release` (the
 * owner's choice per category, nothing by default) and `go-live` (marker off, service on).
 * See docs/operations/04_cutover-from-t3-code.md.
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
import * as CliError from "effect/cli/CliError";
import { Command, Flag } from "effect/cli";
// @effect-diagnostics nodeBuiltinImport:off -- the home's database is opened read-write for the release step, as `bdcode import` opens the source
import * as NodeSqlite from "node:sqlite";

import { BD_IDENTITY } from "../rebrand/identity.ts";
import { LEDGER_FILE } from "../inert/shared.ts";
import { assessInertness } from "../inert/report.ts";
import {
  carriedState,
  check,
  countDatabase,
  CutoverRefusedError,
  CutoverStepFailedError,
  describeAction,
  expandHome,
  formatCommand,
  perform,
  probePort,
  readCutoverState,
  readImportSnapshot,
  rollbackActions,
  RUNTIME_STATE_FILE,
  runProcess,
  awaitRuntimeState,
  awaitServerReady,
  spawnServer,
  stateFilePath,
  stopServer,
  systemctl,
  tail,
  upsertEnv,
  writeCutoverState,
  type CutoverState,
} from "./common.ts";
import { INERT_ENV, INERT_INTERRUPT_ENV, INERT_MARKER } from "../inert/shared.ts";
import { describeInventory, encodeInventory, INVENTORY_FILE, readInventory } from "./inventory.ts";
import { findDatabase } from "./rehearse.ts";
import {
  applyRelease,
  DEFAULT_RELEASE_CHOICES,
  describeRelease,
  encodeReleaseRecord,
  planRelease,
  readReleaseTargets,
  RELEASE_FILE,
  ReleaseChoices,
  releaseNow,
} from "./release.ts";
import * as Snapshot from "./snapshot.ts";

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
  readonly dryRun: boolean;
  readonly timeout: Option.Option<Duration.Duration>;
}

export interface ReleaseInput extends CutoverInput {
  readonly choices: ReleaseChoices;
}

export interface GoLiveInput extends CutoverInput {
  readonly removeInertMarker: boolean;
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
  const from = yield* canonical(input.from);
  const fromUserdata = path.join(from, "userdata");
  if (Option.isNone(yield* findDatabase(fromUserdata))) {
    return yield* new CutoverRefusedError({
      reason: `No database in ${from}: expected userdata/statev2.sqlite (or state.sqlite).`,
    });
  }
  const to = yield* canonical(input.to);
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

const canonical = Effect.fn("cutover.canonical")(function* (target: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = path.resolve(yield* expandHome(target.trim()));
  return yield* fs
    .realPath(resolved)
    .pipe(Effect.orElseSucceed(() => path.join(path.dirname(resolved), path.basename(resolved))));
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
        stripQuotes(line.slice("Environment=".length)) === `BDCODE_HOME=${to}`,
    );

/** The lines every step opens with: what is where, and what the state file says. */
const describeSituation = Effect.fn("cutover.describeSituation")(function* (
  input: CutoverInput,
  p: Preflight,
) {
  const recorded = Option.getOrUndefined(p.state);
  yield* Console.log(`${BD_IDENTITY.productName} ${p.version} (${p.bdcode})`);
  yield* Console.log(`From ${p.from} into ${p.to}`);
  yield* Console.log(
    `Units: old ${input.oldUnit}, BD Code ${input.bdUnit} (in ${p.unitDir}, from ${p.unitDirOrigin}), dependents ${input.dependents.length === 0 ? "none" : input.dependents.join(" ")}${p.collision ? "; both services share one unit file, so the old one is kept aside" : ""}.`,
  );
  const steps =
    recorded === undefined
      ? []
      : [
          ...(recorded.imported === true ? ["imported"] : []),
          ...(recorded.inventoried === true ? ["inventoried"] : []),
          ...(recorded.released === true ? ["released"] : []),
          ...(recorded.markerRemoved === true ? ["marker removed"] : []),
          ...(recorded.live === true ? ["live"] : []),
        ];
  yield* Console.log(
    `Now: ${[...p.active].length === 0 ? "none of these units is active" : `active: ${[...p.active].join(" ")}`}; ${p.toUserdata} ${p.imported ? "already holds a database" : "holds no database"}${recorded === undefined ? "" : `; a cutover was started before (${stateFilePath(p.to)}: ${steps.join(", ") || "nothing recorded"})`}.`,
  );
});

/**
 * The state every step starts from: what was recorded, or a new record. The unit file's path
 * stays the one the first step resolved: once the old unit file is kept aside systemd no longer
 * knows it, and a later step would otherwise point the rollback at the XDG default.
 */
const initialState = (input: CutoverInput, p: Preflight): CutoverState => {
  const recorded = Option.getOrUndefined(p.state);
  return {
    version: 1,
    from: p.from,
    to: p.to,
    oldUnit: input.oldUnit,
    bdUnit: input.bdUnit,
    dependents: [...input.dependents],
    host: input.host,
    port: input.port,
    bdUnitFile: recorded?.bdUnitFile ?? p.bdUnitFile,
    ...carriedState(recorded),
  };
};

/** Refuses a step whose prerequisite was not recorded, saying which to run. */
const requireStep = (p: Preflight, done: boolean, what: string, run: string) =>
  done
    ? Effect.void
    : Effect.fail(
        new CutoverRefusedError({
          reason: `${what} was not done for ${p.to} (nothing in ${stateFilePath(p.to)} says so); run ${run} first.`,
        }),
      );

/** A server still running on the home would race the step; the PID comes from the home's own record. */
const refuseRunningServer = Effect.fn("cutover.refuseRunningServer")(function* (
  toUserdata: string,
) {
  const recordPath = `${toUserdata}/${RUNTIME_STATE_FILE}`;
  const contents = yield* readString(recordPath);
  const pid = Number(/"pid"\s*:\s*(\d+)/.exec(contents)?.[1] ?? Number.NaN);
  if (!Number.isInteger(pid) || pid <= 0) return;
  const alive = yield* Effect.try({
    try: () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    catch: (cause) =>
      new CutoverStepFailedError({
        step: `checking pid ${pid} of ${recordPath}`,
        detail: String(cause),
      }),
  });
  if (alive) {
    return yield* new CutoverRefusedError({
      reason: `a server is running on ${toUserdata} (pid ${pid} in ${recordPath}); stop it before this step.`,
    });
  }
});

/**
 * Starts the home once in the inert mode, with `extra` in its environment, on a free loopback
 * port, and stops it again. Returns the log's path and the ledger's verdict lines.
 */
const inertStart = Effect.fn("cutover.inertStart")(function* (input: {
  readonly bdcode: string;
  readonly to: string;
  readonly toUserdata: string;
  readonly logName: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeout: Duration.Duration;
}) {
  const path = yield* Path.Path;
  const net = yield* NetService.NetService;
  const env = yield* HostProcess.Environment;
  const logPath = path.join(input.to, "cutover", input.logName);
  const port = yield* net.reserveLoopbackPort();
  yield* Console.log(
    `Starting ${BD_IDENTITY.productName} once in the inert mode on 127.0.0.1:${port} (the ${INERT_MARKER} marker, --inert and ${INERT_ENV}=1 all say inert); log ${logPath}.`,
  );
  const child = yield* spawnServer({
    command: input.bdcode,
    args: [
      "serve",
      "--base-dir",
      input.to,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--inert",
    ],
    cwd: input.to,
    logPath,
    env: { ...env, [INERT_ENV]: "1", ...input.env },
  });
  yield* awaitServerReady({
    child,
    statePath: path.join(input.toUserdata, RUNTIME_STATE_FILE),
    port,
    timeout: input.timeout,
    logPath,
  });
  yield* Console.log(`  Ready on 127.0.0.1:${port}; stopping it.`);
  const stopped = yield* stopServer(child);
  yield* Console.log(`  ${stopped}.`);
  return {
    serverLogPath: logPath,
    ledgerPath: path.join(input.toUserdata, "logs", LEDGER_FILE),
  };
});

const printInertness = Effect.fn("cutover.printInertness")(function* (input: {
  readonly ledgerPath: string;
  readonly serverLogPath: string;
}) {
  const inertness = yield* assessInertness(input);
  for (const line of inertness.lines) yield* Console.log(`  ${line}`);
  if (inertness.failures.length > 0) {
    return yield* new CutoverStepFailedError({
      step: "proving the inert start inert",
      detail: inertness.failures.join(" "),
    });
  }
  for (const refusal of inertness.runPhase)
    yield* Console.log(`  Refused: ${refusal.kind} ${refusal.target}`);
});

const openHomeDatabase = (databasePath: string, readOnly: boolean) =>
  Effect.try({
    try: () => new NodeSqlite.DatabaseSync(databasePath, readOnly ? { readOnly: true } : {}),
    catch: (cause) =>
      new CutoverStepFailedError({
        step: `opening ${databasePath} ${readOnly ? "read-only" : "read-write"}`,
        detail: String(cause),
      }),
  });

const withHomeDatabase = <A, E, R>(
  databasePath: string,
  readOnly: boolean,
  use: (database: NodeSqlite.DatabaseSync) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | CutoverStepFailedError, R> =>
  Effect.scoped(
    Effect.acquireRelease(openHomeDatabase(databasePath, readOnly), (database) =>
      Effect.sync(() => database.close()),
    ).pipe(Effect.flatMap(use)),
  );

const writeJson = Effect.fn("cutover.writeJson")(function* (input: {
  readonly path: string;
  readonly contents: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory((yield* Path.Path).dirname(input.path), { recursive: true });
  yield* fs.writeFileString(input.path, input.contents);
});

/**
 * Steps 1 to 3: stop the old units, make room for BD Code's, import. Each detects that it
 * already ran, so a rerun continues.
 */
const stopAndImport = Effect.fn("cutover.stopAndImport")(function* (input: {
  readonly input: CutoverInput;
  readonly p: Preflight;
  readonly dry: boolean;
  readonly state: () => CutoverState;
  readonly setState: (change: Partial<CutoverState>) => void;
}) {
  const { input: flags, p, dry } = input;
  const path = yield* Path.Path;
  // 1. Stop the old service and its dependents. Under a shared unit name, a file that is
  // already BD Code's means that unit is the new service, and it stays up.
  const sharedNameIsOurs = p.collision && unitServesHome(yield* readString(p.bdUnitFile), p.to);
  const oldUnits = sharedNameIsOurs ? [...flags.dependents] : [flags.oldUnit, ...flags.dependents];
  const toStop = oldUnits.filter((unit) => p.active.has(unit));
  if (toStop.length === 0) {
    yield* Console.log(`${flags.oldUnit} and its dependents are already inactive.`);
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
  if (!dry) yield* writeCutoverState(input.state());

  // 2. Make room for BD Code's unit, or keep the old service from returning on a reboot.
  if (p.collision) {
    const current = yield* readString(p.bdUnitFile);
    if (current !== "" && !unitServesHome(current, p.to)) {
      const backup = path.join(p.to, "cutover", `${flags.oldUnit}.previous`);
      const dropIns = `${p.bdUnitFile}.d`;
      yield* perform(dry, { kind: "copy", from: p.bdUnitFile, to: backup, recursive: false });
      if (yield* exists(dropIns)) {
        input.setState({ previousDropIns: `${backup}.d` });
        yield* perform(dry, { kind: "copy", from: dropIns, to: `${backup}.d`, recursive: true });
        yield* perform(dry, { kind: "remove", path: dropIns, recursive: true });
      }
      input.setState({ previousUnitFile: backup });
      yield* perform(dry, { kind: "remove", path: p.bdUnitFile, recursive: false });
      yield* perform(dry, {
        kind: "command",
        command: "systemctl",
        args: ["--user", "daemon-reload"],
      });
    } else if (current !== "") {
      yield* Console.log(`${p.bdUnitFile} is already ${BD_IDENTITY.productName}'s unit.`);
    } else if (input.state().previousUnitFile !== undefined) {
      yield* Console.log(`The old unit file is kept at ${input.state().previousUnitFile}.`);
    } else {
      yield* Console.log(`No unit file at ${p.bdUnitFile}; nothing to keep aside.`);
    }
  } else if (p.oldUnitFile !== "" && input.state().oldUnitDisabled !== true) {
    yield* perform(dry, {
      kind: "command",
      command: "systemctl",
      args: ["--user", "disable", flags.oldUnit],
    });
    input.setState({ oldUnitDisabled: true });
  }
  if (!dry) yield* writeCutoverState(input.state());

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
        ...(flags.withSecrets ? ["--with-secrets"] : []),
      ],
    });
    input.setState({ imported: true });
    if (!dry) yield* writeCutoverState(input.state());
  }
});

/** What the owner runs next, as the import step ends. */
const nextAfterInventory = (p: Preflight, input: CutoverInput) => [
  `Look at ${p.to}/${INVENTORY_FILE}, then decide, one category at a time:`,
  `  node bd/cutover/cutover.ts release --bdcode ${input.bdcode} --to ${p.to}                      # prints what each default would do`,
  `  node bd/cutover/cutover.ts release --bdcode ${input.bdcode} --to ${p.to} --recoveries keep --execute   # your choices, then --execute`,
  `  node bd/cutover/cutover.ts go-live --bdcode ${input.bdcode} --from ${p.from} --to ${p.to} --old-unit ${input.oldUnit} --bd-unit ${input.bdUnit} --host ${input.host} --port ${input.port} --remove-inert-marker --execute`,
  `Roll back from here with: node bd/cutover/rollback.ts --to ${p.to} --execute`,
];

/** `cutover import`: steps 1 to 3, then the home once inert and the inventory. */
export const runImport = Effect.fn("cutover.import")(function* (input: CutoverInput) {
  const path = yield* Path.Path;
  const dry = !input.execute;
  const p = yield* preflight(input);
  yield* describeSituation(input, p);
  const timeout = Option.getOrElse(input.timeout, () => DEFAULT_TIMEOUT);
  yield* Console.log(
    `The service will listen on ${input.host}:${input.port}, ready within ${Duration.format(timeout)} once started (go-live).`,
  );
  if (dry) yield* Console.log("Dry run: nothing is changed. Add --execute to run this step.");

  let state = initialState(input, p);
  const setState = (change: Partial<CutoverState>) => {
    state = { ...state, ...change } as CutoverState;
  };
  let stopReached = false;
  const outcome = yield* Effect.exit(
    Effect.scoped(
      Effect.gen(function* () {
        stopReached = true;
        yield* stopAndImport({ input, p, dry, state: () => state, setState });

        // 4. The marker: from here until go-live, the home is inert however it is started.
        const markerPath = path.join(p.to, INERT_MARKER);
        if (dry) {
          yield* Console.log(`would run: write ${markerPath}`);
          yield* Console.log(
            `would start the home once in the inert mode on a free loopback port, stop it, print the inventory and write ${path.join(p.to, INVENTORY_FILE)}.`,
          );
          yield* Console.log("would check: the inert start was inert");
          return;
        }
        if (!(yield* exists(markerPath))) {
          yield* Console.log(`writing: ${markerPath}`);
          yield* writeJson({
            path: markerPath,
            contents: `${BD_IDENTITY.productName} cutover: this home is inert until go-live removes this file.\n`,
          });
        }
        const started = yield* inertStart({
          bdcode: p.bdcode,
          to: p.to,
          toUserdata: p.toUserdata,
          logName: "inventory-server.log",
          env: {},
          timeout,
        });
        yield* printInertness(started);

        // 5. The inventory, read from the home after the stop.
        const snapshot = yield* readImportSnapshot(p.toUserdata);
        if (Option.isNone(snapshot)) {
          return yield* new CutoverRefusedError({
            reason: `The import left no ${Snapshot.IMPORT_SNAPSHOT_FILE} in ${p.toUserdata}: it is not this release's import.`,
          });
        }
        const database = Option.getOrThrow(yield* findDatabase(p.toUserdata));
        const copied = yield* countDatabase(database);
        const fidelity = Snapshot.differences(snapshot.value, copied);
        if (fidelity.length > 0) {
          return yield* new CutoverStepFailedError({
            step: "comparing the home with the rows its snapshot counted",
            detail: fidelity.join("; "),
          });
        }
        const now = yield* releaseNow;
        const inventory = yield* withHomeDatabase(database, true, (home) =>
          Effect.sync(() => readInventory(home, { home: p.to, nowMs: now.ms, nowIso: now.iso })),
        );
        yield* writeJson({
          path: path.join(p.to, INVENTORY_FILE),
          contents: yield* encodeInventory(inventory),
        });
        state = { ...state, inventoried: true } as CutoverState;
        yield* writeCutoverState(state);

        yield* Console.log("");
        yield* Console.log(
          `The home is inert and holds what the import copied (${Snapshot.describeCounts(copied)}).`,
        );
        yield* Console.log("What its first live start would act on:");
        for (const line of describeInventory(inventory)) yield* Console.log(`  ${line}`);
        yield* Console.log(`The whole of it is in ${path.join(p.to, INVENTORY_FILE)}.`);
        yield* Console.log("");
        for (const line of nextAfterInventory(p, input)) yield* Console.log(line);
      }),
    ),
  );

  if (Exit.isFailure(outcome)) {
    if (!dry && stopReached) {
      yield* Console.log("\nThe step failed after the old units were stopped. Roll back with:");
      for (const action of rollbackActions(state))
        yield* Console.log(`  ${describeAction(action)}`);
      yield* Console.log(`or: node bd/cutover/rollback.ts --to ${p.to} --execute`);
    }
    return yield* Effect.failCause(outcome.cause);
  }
});

/** `cutover release`: the choices, dry run by default. */
export const runRelease = Effect.fn("cutover.release")(function* (input: ReleaseInput) {
  const path = yield* Path.Path;
  const dry = !input.execute;
  const p = yield* preflight(input);
  yield* describeSituation(input, p);
  const state = initialState(input, p);
  yield* requireStep(p, state.imported === true, "the import", "`cutover import --execute`");
  yield* requireStep(p, state.inventoried === true, "the inventory", "`cutover import --execute`");
  if (state.live === true || p.active.has(input.bdUnit)) {
    return yield* new CutoverRefusedError({
      reason: `${BD_IDENTITY.productName} is already live on ${p.to} (${input.bdUnit}); the release step runs before go-live. Roll back first if that is not what you want.`,
    });
  }
  yield* refuseRunningServer(p.toUserdata);
  const timeout = Option.getOrElse(input.timeout, () => DEFAULT_TIMEOUT);
  const choices = input.choices;
  yield* Console.log(
    `Choices: recoveries ${choices.recoveries}, queued turns ${choices.queued}, runs in flight ${choices.runs}, scheduled tasks ${choices.tasks}, peer links ${choices.peerLinks}.`,
  );
  const database = Option.getOrThrow(yield* findDatabase(p.toUserdata));
  const now = yield* releaseNow;
  const targets = yield* withHomeDatabase(database, true, (home) =>
    Effect.sync(() => readReleaseTargets(home, now)),
  );
  for (const line of planRelease(choices, targets)) yield* Console.log(line);
  if (dry) {
    yield* Console.log("Dry run: nothing is changed. Add --execute to release this way.");
    return;
  }

  // Runs in flight: the server's own shutdown reconciliation, on an inert start that is stopped.
  let interrupted = false;
  if (choices.runs === "interrupt") {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const started = yield* inertStart({
          bdcode: p.bdcode,
          to: p.to,
          toUserdata: p.toUserdata,
          logName: "release-server.log",
          env: { [INERT_INTERRUPT_ENV]: "1" },
          timeout,
        });
        const log = yield* readString(started.serverLogPath);
        if (!log.includes("V2 orchestration shutdown reconciliation completed")) {
          return yield* new CutoverStepFailedError({
            step: "marking the runs in flight as a shutdown does",
            detail: `the server's log has no reconciliation line: it did not finish before it stopped. Log tail:\n${tail(log)}`,
          });
        }
        yield* Console.log("  Shutdown reconciliation written; no restart continuation.");
      }),
    );
    interrupted = true;
  }

  const record = yield* withHomeDatabase(database, false, (home) =>
    Effect.try({
      try: () => applyRelease(home, choices, now, interrupted),
      catch: (cause) => new CutoverStepFailedError({ step: "releasing", detail: String(cause) }),
    }),
  );
  yield* writeJson({
    path: path.join(p.to, RELEASE_FILE),
    contents: yield* encodeReleaseRecord(record),
  });
  yield* writeCutoverState({ ...state, released: true } as CutoverState);
  yield* Console.log("");
  yield* Console.log("Released:");
  for (const line of describeRelease(record)) yield* Console.log(`  ${line}`);
  yield* Console.log(`Recorded in ${path.join(p.to, RELEASE_FILE)}.`);
  yield* Console.log("");
  yield* Console.log("Go live with:");
  yield* Console.log(
    `  node bd/cutover/cutover.ts go-live --bdcode ${input.bdcode} --from ${p.from} --to ${p.to} --old-unit ${input.oldUnit} --dependents ${input.dependents.join(",")} --bd-unit ${input.bdUnit} --host ${input.host} --port ${input.port} --remove-inert-marker --execute`,
  );
  yield* Console.log(
    `Roll back from here with: node bd/cutover/rollback.ts --to ${p.to} --execute`,
  );
});

/** `cutover go-live`: the marker off, the service on, verified. */
export const runGoLive = Effect.fn("cutover.goLive")(function* (input: GoLiveInput) {
  const path = yield* Path.Path;
  const dry = !input.execute;
  const p = yield* preflight(input);
  yield* describeSituation(input, p);
  const state = initialState(input, p);
  yield* requireStep(p, state.imported === true, "the import", "`cutover import --execute`");
  yield* requireStep(p, state.inventoried === true, "the inventory", "`cutover import --execute`");
  yield* requireStep(
    p,
    state.released === true,
    "the release step",
    "`cutover release --execute` (its defaults release nothing; pass keep or recover per category to let the first start act on it)",
  );
  if (state.live === true) {
    return yield* new CutoverRefusedError({
      reason: `${stateFilePath(p.to)} records that ${BD_IDENTITY.productName} is already live on ${p.to}.`,
    });
  }
  if (!input.removeInertMarker) {
    return yield* new CutoverRefusedError({
      reason: `The ${INERT_MARKER} marker makes ${p.to} inert however it is started; pass --remove-inert-marker to say the inventory was seen and the service may start for real.`,
    });
  }
  const timeout = Option.getOrElse(input.timeout, () => DEFAULT_TIMEOUT);
  yield* Console.log(
    `The service will listen on ${input.host}:${input.port} (service.env), ready within ${Duration.format(timeout)}.`,
  );
  if (dry) yield* Console.log("Dry run: nothing is changed. Add --execute to go live.");

  const outcome = yield* Effect.exit(
    Effect.gen(function* () {
      // 1. The marker off: only now can a start on this home do work.
      const markerPath = path.join(p.to, INERT_MARKER);
      if (yield* exists(markerPath)) {
        yield* perform(dry, { kind: "remove", path: markerPath, recursive: false });
      } else {
        yield* Console.log(`No ${INERT_MARKER} marker in ${p.to}.`);
      }
      if (!dry) yield* writeCutoverState({ ...state, markerRemoved: true } as CutoverState);

      // 2. Host and port for the service, in service.env beside the home.
      const serviceEnv = path.join(p.to, SERVICE_ENV_FILE);
      const current = yield* readString(serviceEnv);
      const next = upsertEnv(current, { BDCODE_HOST: input.host, BDCODE_PORT: String(input.port) });
      if (next === current) {
        yield* Console.log(`${serviceEnv} already names ${input.host}:${input.port}.`);
      } else {
        yield* perform(dry, { kind: "write", path: serviceEnv, contents: next });
      }

      // 3. Install and start the service.
      yield* perform(dry, {
        kind: "command",
        command: p.bdcode,
        args: ["service", "install", "--base-dir", p.to],
        timeout: INSTALL_TIMEOUT,
      });

      // 4. Verify.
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
      const statePath = path.join(p.toUserdata, RUNTIME_STATE_FILE);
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
          const snapshot = yield* readImportSnapshot(p.toUserdata);
          const copy = yield* countDatabase(Option.getOrThrow(yield* findDatabase(p.toUserdata)));
          const expected = Option.isSome(snapshot) ? snapshot.value.tables.scheduledTasks : null;
          yield* Console.log(
            `  Scheduled tasks: ${copy.tables.scheduledTasks ?? "n/a"} in ${p.to}${expected === null ? "" : ` (${expected} when it was imported)`}, ${copy.scheduledTasks.enabled ?? "n/a"} enabled.`,
          );
          return expected === null || copy.tables.scheduledTasks === expected
            ? undefined
            : yield* new CutoverStepFailedError({
                step: "verifying the scheduled tasks",
                detail: `${copy.tables.scheduledTasks} in ${p.to}, ${expected} when it was imported`,
              });
        }),
      );
      if (!dry)
        yield* writeCutoverState({ ...state, markerRemoved: true, live: true } as CutoverState);
    }),
  );
  if (Exit.isFailure(outcome)) {
    yield* Console.log("\nGo-live failed. Roll back with:");
    for (const action of rollbackActions(state)) {
      yield* Console.log(`  ${describeAction(action)}`);
    }
    yield* Console.log(`or: node bd/cutover/rollback.ts --to ${p.to} --execute`);
    return yield* Effect.failCause(outcome.cause);
  }
  yield* Console.log("");
  yield* Console.log(
    `Live. ${BD_IDENTITY.productName} serves ${input.host}:${input.port} from ${p.to}.`,
  );
  yield* Console.log("Manual steps left (phase 3, steps 5 to 7 of bd/specs/release-1-cutover.md):");
  yield* Console.log(
    `  5. Repoint t3_bridge.py, send_t3_project_digest.sh and t3_boot_guard.py at ${p.to} and \`${BD_IDENTITY.cliBinary}\`.`,
  );
  yield* Console.log(
    "  6. Re-pair browsers, mobile and the peer links: the import does not carry environment-id, so BD Code is a new environment.",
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

const timeoutFlag = Flag.String("timeout").pipe(
  Flag.withSchema(Schema.DurationFromString),
  Flag.withDescription(
    `How long to wait for a server on the home to answer after a start, the migrations included (default ${Duration.format(DEFAULT_TIMEOUT)}).`,
  ),
  Flag.optional,
);

/** Every step takes the same flags: the home, the units, the executable. Each uses what it needs. */
const commonFlags = {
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
    Flag.withDescription(`${BD_IDENTITY.productName}'s data folder, for example ~/.bdcode.`),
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
  timeout: timeoutFlag,
};

const refusedBoth = (flags: { execute: boolean; dryRun: boolean }) =>
  flags.execute && flags.dryRun
    ? Effect.fail(new CutoverRefusedError({ reason: "Pass --execute or --dry-run, not both." }))
    : Effect.void;

const CHOICES = {
  recoveries: [
    [
      "disarm",
      "each armed usage-limit recovery is disarmed and recorded; continue those threads by hand (the default)",
    ],
    [
      "keep",
      'the first live start sends "Continue where you left off." to each whose reset passed',
    ],
  ],
  queued: [
    [
      "hold",
      "each queued turn is held for a person, with the product's own queue hold (the default)",
    ],
    ["keep", "left as they are; with runs interrupt the shutdown reconciliation holds them anyway"],
  ],
  runs: [
    [
      "interrupt",
      "the home starts once more inert and stops, so its shutdown reconciliation marks the runs; no restart continuation (the default)",
    ],
    ["recover", "left for the first live start, which resumes or cancels each as a restart does"],
  ],
  tasks: [
    [
      "skip-overdue",
      "each overdue task's next run moves to its next slot by the product's own schedule calculation (the default)",
    ],
    ["disable", "every enabled task is disabled; re-enable them in the app"],
    ["keep", "the first live start fires each overdue task within its first ticks"],
  ],
  peerLinks: [
    ["remove", "the link rows are deleted, recorded; re-pair the other machine (the default)"],
    ["keep", "left as they are; they cannot authenticate until re-paired"],
  ],
} as const satisfies {
  readonly [K in keyof ReleaseChoices]: ReadonlyArray<readonly [ReleaseChoices[K], string]>;
};

type ChoiceKey = keyof ReleaseChoices;

/** A choice flag: a string, its default the safe option; {@link parseChoices} refuses a value that is not one of its own. */
const choice = (key: ChoiceKey) =>
  Flag.String(key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)).pipe(
    Flag.withDescription(`${CHOICES[key].map(([value, why]) => `${value}: ${why}`).join(" ")}`),
    Flag.withDefault(CHOICES[key][0][0]),
  );

/** The five choices as the release step takes them, each checked against its own options. */
const parseChoices = (
  flags: Record<ChoiceKey, string>,
): Effect.Effect<ReleaseChoices, CutoverRefusedError> => {
  const parsed = {} as Record<ChoiceKey, string>;
  for (const key of Object.keys(CHOICES) as Array<ChoiceKey>) {
    const value = flags[key];
    const known = CHOICES[key].find(([option]) => option === value);
    if (known === undefined) {
      return Effect.fail(
        new CutoverRefusedError({
          reason: `--${key} takes ${CHOICES[key].map(([option]) => option).join("|")}, not ${JSON.stringify(value)}.`,
        }),
      );
    }
    parsed[key] = value;
  }
  return Effect.succeed(parsed as ReleaseChoices);
};

export const importCommand = Command.make("import", commonFlags, (flags) =>
  refusedBoth(flags).pipe(Effect.andThen(runImport(flags))),
).pipe(
  Command.withDescription(
    `Stop the old service and its dependents, import into ${BD_IDENTITY.productName}'s home, start that home once in the inert mode, print what it holds and stop. Dry run by default.`,
  ),
);

export const releaseCommand = Command.make(
  "release",
  {
    ...commonFlags,
    recoveries: choice("recoveries"),
    queued: choice("queued"),
    runs: choice("runs"),
    tasks: choice("tasks"),
    peerLinks: choice("peerLinks"),
  },
  ({ recoveries, queued, runs, tasks, peerLinks, ...rest }) =>
    refusedBoth(rest).pipe(
      Effect.andThen(parseChoices({ recoveries, queued, runs, tasks, peerLinks })),
      Effect.flatMap((choices) => runRelease({ ...rest, choices })),
    ),
).pipe(
  Command.withDescription(
    `Apply your choices for what the imported home holds before its first live start: ${Object.entries(
      DEFAULT_RELEASE_CHOICES,
    )
      .map(([key, value]) => `${key} ${value}`)
      .join(", ")} by default, so nothing fires. Dry run by default.`,
  ),
);

export const goLiveCommand = Command.make(
  "go-live",
  {
    ...commonFlags,
    removeInertMarker: Flag.Boolean("remove-inert-marker").pipe(
      Flag.withDescription(
        "Say the inventory was seen: the bd-inert-home marker is removed and the service started for real. Refused without it.",
      ),
      Flag.withDefault(false),
    ),
  },
  (flags) => refusedBoth(flags).pipe(Effect.andThen(runGoLive(flags))),
).pipe(
  Command.withDescription(
    `Remove the inert marker, install and start ${BD_IDENTITY.productName}'s service, verify. Refuses until import and release ran. Dry run by default.`,
  ),
);

/** Bare `cutover` shows the steps; nothing runs without one named. */
export const cutoverCommand = Command.make("cutover", {}, () =>
  Effect.fail(new CliError.ShowHelp({ commandPath: ["cutover"], errors: [] })),
).pipe(
  Command.withDescription(
    `Cut one machine over from a running T3 Code service to ${BD_IDENTITY.productName}, in three steps: import, release, go-live. Each is a dry run by default; --execute runs it.`,
  ),
  Command.withSubcommands([importCommand, releaseCommand, goLiveCommand]),
);

if (import.meta.main) {
  Command.run(cutoverCommand, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.merge(NodeServices.layer, NetService.layer)),
    NodeRuntime.runMain,
  );
}
