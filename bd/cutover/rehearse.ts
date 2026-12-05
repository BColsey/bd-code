#!/usr/bin/env node
/**
 * Phase 2 of the release-1 cutover (bd/specs/release-1-cutover.md): copy a live install into a
 * scratch home with the installed `bdcode`, start BD Code there in the inert mode, report, prove
 * nothing left the copy, stop the server it started. Nothing under the source is changed.
 * See docs/operations/04_cutover-from-t3-code.md and bd/specs/rehearsal-isolation.md.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as Layer from "effect/Layer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
// @effect-diagnostics nodeBuiltinImport:off -- The copy's project folders are read with node:sqlite, as `bdcode import` reads the source.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { Command, Flag } from "effect/cli";

import { INERT_FLAG, INERT_MARKER, LEDGER_FILE } from "@bdcode/kit/inert/shared";
import {
  containmentArgv,
  containmentEnvironment,
  describeCommand,
  describeContainment,
  detectNetworkNamespace,
  makeContainment,
} from "@bdcode/kit/inert/containment";
import { neutraliseCopy } from "@bdcode/kit/inert/neutralise";
import { assessInertness } from "@bdcode/kit/inert/report";
import { describeSentinel, diffSentinel, takeSentinel } from "@bdcode/kit/inert/sentinel";

import { BD_IDENTITY } from "../rebrand/identity.ts";
import {
  awaitServerReady,
  canonicalPath,
  checkDiskSpace,
  checkSourceLog,
  COPY_BYTES_PER_SECOND_FLOOR,
  countDatabase,
  countFiles,
  createScratchHome,
  databaseCounts,
  CutoverRefusedError,
  CutoverStepFailedError,
  DEFAULT_GROWTH_FRACTION,
  expandHome,
  formatCommand,
  formatGB,
  logSize,
  protectedHomes,
  readImportSnapshot,
  removeScratchHome,
  resolveNewHome,
  runProcess,
  RUNTIME_STATE_FILE,
  SOURCE_DISK_MARGIN_BYTES,
  spawnServer,
  stopServer,
  tail,
  WAL_GROWTH_BYTES_PER_SECOND_WORST_CASE,
  type SourceLog,
} from "./common.ts";
import * as Snapshot from "./snapshot.ts";

export interface RehearseInput {
  readonly bdcode: string;
  readonly from: string;
  readonly scratch: string;
  readonly withSecrets: boolean;
  readonly keep: boolean;
  readonly port: Option.Option<number>;
  readonly timeout: Option.Option<Duration.Duration>;
  readonly growthFraction: Option.Option<number>;
  readonly walRate: Option.Option<number>;
}

const DATABASES = ["statev2.sqlite", "state.sqlite"] as const;
const DEFAULT_TIMEOUT = Duration.minutes(120);

/** The thread database an install's userdata holds, or none. */
export const findDatabase = Effect.fn("cutover.findDatabase")(function* (userdata: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const name of DATABASES) {
    const candidate = path.join(userdata, name);
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return Option.some(candidate);
    }
  }
  return Option.none<string>();
});

export const resolveSource = Effect.fn("cutover.resolveSource")(function* (from: string) {
  const path = yield* Path.Path;
  const source = yield* canonicalPath(from);
  const userdata = path.join(source, "userdata");
  const database = yield* findDatabase(userdata);
  if (Option.isNone(database)) {
    return yield* new CutoverRefusedError({
      reason: `No database in ${source}: expected userdata/statev2.sqlite (or state.sqlite). Pass --from another install's data folder.`,
    });
  }
  return { source, userdata, database: database.value };
});

const Settings = Schema.fromJsonString(
  Schema.Struct({
    providerInstances: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const decodeSettings = Schema.decodeEffect(Settings);

const describeSettings = Effect.fn("rehearse.describeSettings")(function* (userdata: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const keybindings = yield* fs
    .exists(path.join(userdata, "keybindings.json"))
    .pipe(Effect.orElseSucceed(() => false));
  const contents = yield* fs
    .readFileString(path.join(userdata, "settings.json"))
    .pipe(Effect.orElseSucceed(() => ""));
  if (contents.trim() === "") {
    return `settings.json absent; keybindings.json ${keybindings ? "present" : "absent"}`;
  }
  const instances = yield* decodeSettings(contents).pipe(
    Effect.map((settings) =>
      settings.providerInstances === undefined
        ? "no providerInstances key"
        : `${Object.keys(settings.providerInstances).length} provider instances`,
    ),
    Effect.orElseSucceed(() => "unreadable"),
  );
  return `settings.json present (${instances}); keybindings.json ${keybindings ? "present" : "absent"}`;
});

const signingKeyPresent = Effect.fn("rehearse.signingKeyPresent")(function* (userdata: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs
    .readDirectory(path.join(userdata, "secrets"))
    .pipe(Effect.orElseSucceed(() => [] as Array<string>));
  return names.some((name) => path.basename(name).startsWith("server-signing-key"));
});

/** The server's log so far; it is mirrored to the file while the server runs. */
const readLog = Effect.fn("rehearse.readLog")(function* (logPath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(logPath).pipe(Effect.orElseSucceed(() => ""));
});

const countOrZero = (directory: string) =>
  Effect.map(FileSystem.FileSystem, (fs) => fs).pipe(
    Effect.flatMap((fs) =>
      fs.exists(directory).pipe(
        Effect.flatMap(() => countFiles(directory)),
        Effect.orElseSucceed(() => 0),
      ),
    ),
  );

const formatBytes = (bytes: bigint): string => {
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let value = Number(bytes);
  let unit = 0;
  while (Math.abs(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
};

/**
 * Samples the size of a database's -wal every `interval` while the caller's scope lasts, keeping
 * the peak: the copy holds a read snapshot on the source, and the log grows at the server's write
 * rate until the copy ends and a checkpoint runs.
 */
export const sampleLogSize = Effect.fn("rehearse.sampleLogSize")(function* (
  database: string,
  interval: Duration.Input,
) {
  let peak = 0n;
  yield* Effect.gen(function* () {
    while (true) {
      const size = yield* logSize(database);
      if (size > peak) peak = size;
      yield* Effect.sleep(interval);
    }
  }).pipe(Effect.ignore, Effect.forkScoped);
  return { peak: () => peak };
});

const LOG_STAMP = /^\[(\d{2}):(\d{2}):(\d{2})\.(\d{3})\] \w+ \(#\d+\): /;
const STARTED = "Running database migrations";
const UPGRADING = "Upgrading database";
const FINISHED = "Migrations ran successfully";

export interface MigrationTimings {
  /** The migrations the server logged, in order, with how long each took. */
  readonly migrations: ReadonlyArray<{ readonly name: string; readonly millis: number }>;
  readonly totalMillis: number | null;
  readonly summary: string;
}

const stampMillis = (line: string): number | null => {
  const match = LOG_STAMP.exec(line);
  if (match === null) return null;
  const [, h = "0", m = "0", s = "0", ms = "0"] = match;
  return (Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000 + Number(ms);
};

/** Midnight is a day boundary, not a negative duration. */
const elapsed = (from: number, to: number) => (to < from ? to + 86_400_000 : to) - from;

/**
 * How long the migrations took, from the server's own log: each "Upgrading database" line is
 * written as its migration starts, so a migration took until the next such line, or until the
 * finished line. Zero when the log has no such lines (a current schema, or a server that logs
 * nothing).
 */
export const migrationTimings = (log: string): MigrationTimings => {
  const lines = log.split("\n");
  let startedAt: number | null = null;
  let finishedAt: number | null = null;
  const starts: Array<{ name: string; at: number }> = [];
  for (const [index, line] of lines.entries()) {
    const at = stampMillis(line);
    if (at === null) continue;
    if (line.includes(STARTED)) startedAt = at;
    else if (line.includes(FINISHED)) finishedAt = at;
    else if (line.includes(UPGRADING)) {
      const name =
        /migration: '([^']+)'/.exec(line)?.[1] ??
        /migration: '([^']+)'/.exec(lines[index + 1] ?? "")?.[1] ??
        "?";
      starts.push({ name, at });
    }
  }
  const migrations = starts.map((start, index) => {
    const next = starts[index + 1]?.at ?? finishedAt;
    return {
      name: start.name,
      millis: next === undefined || next === null ? 0 : elapsed(start.at, next),
    };
  });
  const total = startedAt === null || finishedAt === null ? null : elapsed(startedAt, finishedAt);
  const totalMillis = total;
  const slowest = [...migrations].toSorted((a, b) => b.millis - a.millis).slice(0, 3);
  const format = (millis: number) => Duration.format(Duration.millis(millis));
  return {
    migrations,
    totalMillis,
    summary:
      totalMillis === null
        ? "Migrations' time: the server logged no migration lines (a current schema, or a server that logs none)."
        : `Migrations' time: ${format(totalMillis)} for ${migrations.length} migrations; slowest: ${slowest.map((migration) => `${migration.name} ${format(migration.millis)}`).join(", ")}.`,
  };
};

/** What the copy will do to the source's log and disk, with the numbers {@link checkSourceLog} took. */
const describeSourceLog = (log: SourceLog, database: string, databaseBytes: bigint): string =>
  log.walBytes === 0n
    ? `Source log: none beside ${database}; no server has it open, so the copy is a plain file copy and holds no reader.`
    : `Source log: ${formatBytes(log.walBytes)} in ${database}-wal, so a server has it open. The copy holds one read snapshot on the database for about ${Math.ceil(log.copySeconds)}s (${formatGB(databaseBytes)} at ${COPY_BYTES_PER_SECOND_FLOOR / 2 ** 20} MB/s, the slowest seen), and the server's checkpoints cannot recycle the log meanwhile: it may grow by up to ${formatGB(log.growthBytes)} at ${log.rateBytesPerSecond / 2 ** 20} MB/s, the most a writer has been seen to put there. Free on the source's disk: ${formatGB(log.freeBytes)}${log.sharedWithCopy ? ", shared with the copy" : ""}; after the copy and the growth: ${formatGB(log.remainingBytes)} (margin ${formatGB(SOURCE_DISK_MARGIN_BYTES)}).`;

/** What copying the secrets folder risks, printed before anything is copied. */
const SECRETS_RISK =
  "Secrets are copied (--with-secrets): the copy holds the live server's provider keys, its signing key and its peer-link secrets. The inert mode refuses their use (no process, no connection off loopback, no write outside the scratch home), but the files are there until the scratch home is deleted.";

/** The checkout this script runs from: its migration sources explain what the first start changed. */
const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..", "..");
const MIGRATIONS_DIR = NodePath.join(
  REPO_ROOT,
  "apps",
  "server",
  "src",
  "persistence",
  "Migrations",
);

/** The counted tables a migration's source names; none when this checkout has no such source. */
const migrationSource = (migration: {
  id: number;
  name: string;
}): ReadonlyArray<Snapshot.CountedTable> => {
  const candidates = [
    NodePath.join(MIGRATIONS_DIR, `${String(migration.id).padStart(3, "0")}_${migration.name}.ts`),
    NodePath.join(MIGRATIONS_DIR, "OrchestrationV2", `${migration.name}.ts`),
  ];
  for (const candidate of candidates) {
    if (!NodeFS.existsSync(candidate)) continue;
    return Snapshot.mentionedTables(NodeFS.readFileSync(candidate, "utf8"));
  }
  return [];
};

/** The workspace roots the copy's database names, for the sentinel; read-only. */
const projectFolders = Effect.fn("rehearse.projectFolders")(function* (databasePath: string) {
  return yield* Effect.try({
    try: () => {
      const copy = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
      try {
        return copy
          .prepare(
            "SELECT DISTINCT workspace_root AS root FROM projection_projects WHERE workspace_root IS NOT NULL ORDER BY root",
          )
          .all()
          .map((row) => String(row.root));
      } finally {
        copy.close();
      }
    },
    catch: () => [] as ReadonlyArray<string>,
  });
});

export const runRehearse = Effect.fn("rehearse.run")(function* (input: RehearseInput) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const net = yield* NetService.NetService;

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
  if (input.withSecrets) yield* Console.log(SECRETS_RISK);
  const network = yield* detectNetworkNamespace();
  const { source, userdata, database: sourceDatabase } = yield* resolveSource(input.from);
  const scratch = yield* resolveNewHome({
    home: input.scratch,
    source,
    protect: protectedHomes(homeDir),
  });
  const growthFraction = Option.getOrElse(input.growthFraction, () => DEFAULT_GROWTH_FRACTION);
  const timeout = Option.getOrElse(input.timeout, () => DEFAULT_TIMEOUT);
  const disk = yield* checkDiskSpace({
    sourceUserdata: userdata,
    targetDirectory: path.dirname(scratch),
    growthFraction,
  });
  const log = yield* checkSourceLog({
    sourceDatabase,
    databaseBytes: disk.databaseBytes,
    copyBytes: disk.copyBytes,
    targetDirectory: path.dirname(scratch),
    rateBytesPerSecond: Option.getOrElse(
      input.walRate,
      () => WAL_GROWTH_BYTES_PER_SECOND_WORST_CASE,
    ),
  });
  yield* Console.log(`bdcode: ${version.stdout.trim()} (${bdcode})`);
  yield* Console.log(`Source: ${source} (database ${sourceDatabase})`);
  yield* Console.log(`Scratch home: ${scratch}`);
  yield* Console.log(
    `Disk on ${path.dirname(scratch)}: ${formatGB(disk.freeBytes)} free, ${formatGB(disk.neededBytes)} needed (${formatGB(disk.copyBytes)} to copy, ${formatGB(disk.growthBytes)} for the migrations at ${growthFraction}x the ${formatGB(disk.databaseBytes)} database).`,
  );
  yield* Console.log(describeSourceLog(log, sourceDatabase, disk.databaseBytes));

  return yield* Effect.scoped(
    Effect.gen(function* () {
      yield* createScratchHome({ home: scratch, source });
      // Whatever happens next, the copy goes unless asked to stay.
      yield* Effect.addFinalizer(() =>
        input.keep ? Effect.void : Effect.ignore(removeScratchHome(scratch)),
      );

      const { imported, walPeak } = yield* Effect.scoped(
        Effect.gen(function* () {
          const wal = yield* sampleLogSize(sourceDatabase, "500 millis");
          const imported = yield* runProcess({
            command: bdcode,
            args: [
              "import",
              "--from",
              source,
              "--base-dir",
              scratch,
              ...(input.withSecrets ? ["--with-secrets"] : []),
            ],
          });
          return { imported, walPeak: wal.peak() };
        }),
      );
      for (const line of imported.stdout.trim().split("\n")) yield* Console.log(`  ${line}`);
      if (imported.code !== 0) {
        return yield* new CutoverRefusedError({
          reason: `${BD_IDENTITY.cliBinary} import exited with ${imported.code}: ${tail(imported.stderr, 10)}`,
        });
      }
      const copyUserdata = path.join(scratch, "userdata");
      const copyDatabase = yield* findDatabase(copyUserdata);
      if (Option.isNone(copyDatabase)) {
        return yield* new CutoverRefusedError({
          reason: `The import left no database in ${copyUserdata}.`,
        });
      }
      const walAfter = yield* logSize(sourceDatabase);
      yield* Console.log(
        `  The source's -wal after the import: ${formatBytes(walAfter)}${walAfter === log.walBytes ? "" : ` (was ${formatBytes(log.walBytes)})`}; the copy never wrote to it.`,
      );
      // Copy fidelity, before anything touches the copy: the import counted the source inside the
      // read transaction whose snapshot it copied, so the copy must hold exactly those rows. A
      // difference here is the copy's, not the live server's.
      const snapshot = yield* readImportSnapshot(copyUserdata);
      if (Option.isNone(snapshot)) {
        return yield* new CutoverRefusedError({
          reason: `The import left no ${Snapshot.IMPORT_SNAPSHOT_FILE} in ${copyUserdata}: it is not this release's import (the record is what the copy is compared against), or it failed to write it.`,
        });
      }
      const copied = yield* countDatabase(copyDatabase.value);
      const fidelity = Snapshot.differences(snapshot.value, copied);
      if (fidelity.length > 0) {
        return yield* new CutoverStepFailedError({
          step: "comparing the copy with the rows its snapshot counted",
          detail: fidelity.join("; "),
        });
      }
      yield* Console.log(
        `Copy fidelity: exact. The import counted the source inside the read transaction whose snapshot it copied (as of ${snapshot.value.asOf}); the copy holds exactly those rows: ${Snapshot.describeCounts(copied)}.`,
      );
      const neutralised = yield* neutraliseCopy({
        databasePath: copyDatabase.value,
        scratchHome: scratch,
      });
      yield* Console.log(
        `Scheduled tasks in the copy: ${snapshot.value.scheduledTasks.total ?? "n/a"} found, ${neutralised.scheduledTasksDisabled.length} disabled (${neutralised.scheduledTasksDisabled.join(", ")}); none enabled.`,
      );
      yield* Console.log(
        `Also neutralised in the copy: ${neutralised.limitRecoveriesDisarmed.length} armed usage-limit recoveries disarmed (${neutralised.limitRecoveriesDisarmed.join(", ")}); ${neutralised.pullRequestWatchesCleared.length} threads' pull request watches cleared (${neutralised.pullRequestWatchesCleared.join(", ")}); ${neutralised.peerLinksRemoved.length} peer links removed (${neutralised.peerLinksRemoved.join(", ")}).`,
      );
      yield* Console.log(
        `Left as they are: ${neutralised.runsInFlight.running} runs in flight and ${neutralised.runsInFlight.queued} queued, as the live server had them; the inert mode recovers none, and the marker keeps this home inert however it is started.`,
      );
      // The marker: a later start on a kept copy is inert even without the flag.
      yield* fs.writeFileString(
        path.join(scratch, INERT_MARKER),
        `${BD_IDENTITY.productName} cutover rehearsal left this copy here; it is inert however it is started.\n`,
      );
      const containment = yield* makeContainment({
        scratchHome: scratch,
        nodeExecPath: process.execPath,
        network,
      });
      yield* Console.log(describeContainment(containment));
      yield* Console.log(
        `The server starts with --${INERT_FLAG}, the ${INERT_MARKER} marker in its home, and BDCODE_INERT=1 in its environment: three ways on, so a mistake in one cannot leave it live.`,
      );

      const folders = yield* projectFolders(copyDatabase.value);
      const sentinelBefore = yield* takeSentinel({ sourceHome: source, projectFolders: folders });

      const port = Option.isSome(input.port) ? input.port.value : yield* net.reserveLoopbackPort();
      const serveArgs = [
        "serve",
        "--base-dir",
        scratch,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        `--${INERT_FLAG}`,
      ];
      const argv = containmentArgv(containment, bdcode, serveArgs);
      yield* Console.log(
        `Starting ${describeCommand(argv.command, argv.args)} on 127.0.0.1:${port}...`,
      );
      const logPath = path.join(scratch, "rehearse-server.log");
      const startedAt = yield* Clock.currentTimeMillis;
      const child = yield* spawnServer({
        command: argv.command,
        args: argv.args,
        cwd: scratch,
        logPath,
        env: containmentEnvironment(containment),
      });
      const state = yield* awaitServerReady({
        child,
        statePath: path.join(copyUserdata, RUNTIME_STATE_FILE),
        port,
        timeout,
        logPath,
      });
      const readyAfter = Duration.millis((yield* Clock.currentTimeMillis) - startedAt);
      const stopped = yield* stopServer(child);

      const sentinelAfter = yield* takeSentinel({ sourceHome: source, projectFolders: folders });
      const sentinel = diffSentinel(sentinelBefore, sentinelAfter);
      const inertness = yield* assessInertness({
        ledgerPath: path.join(copyUserdata, "logs", LEDGER_FILE),
        serverLogPath: logPath,
      });

      const after = yield* databaseCounts({
        databasePath: copyDatabase.value,
        attachmentsDir: path.join(copyUserdata, "attachments"),
      });

      yield* Console.log("");
      yield* Console.log("Report");
      yield* Console.log(
        `  Time from start to ready, the migrations included: ${Duration.format(readyAfter)}`,
      );
      const ran = Snapshot.migrationsBetween(snapshot.value, after);
      yield* Console.log(
        `  Migrations: ${snapshot.value.migrations.applied.length} applied, latest ${Snapshot.migrationLabel(Snapshot.latestMigration(snapshot.value))} -> ${after.migrations.applied.length} applied, latest ${Snapshot.migrationLabel(Snapshot.latestMigration(after))}; ${ran.length} run by this start.`,
      );
      const timings = migrationTimings(yield* readLog(logPath));
      yield* Console.log(`  ${timings.summary} (time to ready above includes them).`);
      yield* Console.log(
        `  Copy: ${formatGB(snapshot.value.copied.bytes)} in ${Duration.format(Duration.millis(snapshot.value.copied.millis))}; the live -wal ${formatBytes(log.walBytes)} before, ${formatBytes(walPeak)} at its peak during the copy, ${formatBytes(walAfter)} after.`,
      );
      yield* Console.log(
        `  Server pid ${state.pid} (${state.pid === Number(child.pid) ? "the process this script spawned" : "NOT the process this script spawned"}), ${state.origin}; ${stopped}.`,
      );
      const afterStart = Snapshot.differences(snapshot.value, after);
      yield* Console.log(
        `  After the first start, against the snapshot the copy was taken as: ${afterStart.length === 0 ? "every counted table as it was." : ""}`,
      );
      for (const difference of afterStart) {
        yield* Console.log(`    ${difference}`);
      }
      const ranSources = ran.map((migration) => ({
        migration,
        tables: migrationSource(migration),
      }));
      const explain = (table: string) =>
        ranSources
          .filter((source) => source.tables.includes(table as Snapshot.CountedTable))
          .map((source) => Snapshot.migrationLabel(source.migration));
      let unexplained = false;
      for (const difference of afterStart) {
        const table = difference.split(":")[0] ?? "";
        const migrations = explain(table);
        yield* Console.log(
          `      ${table}: ${migrations.length === 0 ? "no migration run by this start names this table" : `touched by ${migrations.join(", ")}`}`,
        );
        unexplained ||= migrations.length === 0;
      }
      const sourceAttachments = yield* countOrZero(path.join(userdata, "attachments"));
      yield* Console.log(
        `  Attachment files: ${after.attachments.files} in the copy; the source holds ${sourceAttachments} now (live, so files may be added after the snapshot).`,
      );
      yield* Console.log(
        `  Scheduled tasks: copy ${after.scheduledTasks.total ?? "n/a"} total, ${after.scheduledTasks.enabled ?? "n/a"} enabled (all disabled before the start); the snapshot held ${snapshot.value.scheduledTasks.total ?? "n/a"} total, ${snapshot.value.scheduledTasks.enabled ?? "n/a"} enabled.`,
      );
      for (const line of inertness.lines) yield* Console.log(`  ${line}`);
      yield* Console.log(
        `  ${describeSentinel(sentinel)}${
          sentinel.changed.length === 0
            ? ""
            : " WARNING: the live server and its agents write to the source home and to project folders while the rehearsal runs, so a change there is not by itself the copy's doing; the ledger above is the proof that the copy's server wrote nothing outside its home."
        }`,
      );
      const serverLog = yield* readLog(logPath);
      const settingsRejected = serverLog.includes("failed to parse settings.json");
      yield* Console.log(
        `  Settings: ${yield* describeSettings(copyUserdata)}${settingsRejected ? `; WARNING: the server rejected settings.json, so its provider instances did not load (see ${logPath})` : ""}`,
      );
      yield* Console.log(
        `  Secrets: ${input.withSecrets ? `${yield* countOrZero(path.join(userdata, "secrets"))} files in the source; the copy holds ${yield* countOrZero(path.join(copyUserdata, "secrets"))} after the start, the server's own keys included; their use was refused by the mode` : "not copied (no --with-secrets); the copy signed no request and reached no linked machine with the live server's credentials"}`,
      );
      yield* Console.log(
        `  Sessions: ${after.tables.sessions ?? "n/a"} rows (the snapshot held ${snapshot.value.tables.sessions ?? "n/a"}); signing key ${input.withSecrets && (yield* signingKeyPresent(copyUserdata)) ? "present" : "not in the copy"}.`,
      );
      yield* Console.log(
        "  Whether a copied session still signs in cannot be checked without a browser: the cookie lives in the browser, not the database. Confirm one after the cutover.",
      );
      yield* Console.log(
        "  The unit `bdcode service install` writes is BOOT_SERVICE_UNIT_FILE in apps/server/src/cloud/bootService.ts (bdcode.service today); pass it to the cutover as --bd-unit.",
      );
      if (unexplained) {
        yield* Console.log(
          "  WARNING: a count changed after the start that no migration run by it explains; see above.",
        );
      }
      if (inertness.failures.length > 0) {
        for (const failure of inertness.failures) yield* Console.log(`  FAILED: ${failure}`);
        return yield* new CutoverStepFailedError({
          step: "proving the rehearsal inert",
          detail: inertness.failures.join(" "),
        });
      }
      yield* Console.log(
        `  Inert: ${inertness.verdict === "inert" ? "yes" : "yes, with refusals (see above)"}.`,
      );
      if (input.keep) {
        yield* Console.log(`Kept ${scratch} (--keep). Server log: ${logPath}`);
      } else {
        yield* Console.log("Scratch home deleted. Re-run with --keep to inspect it.");
      }
    }),
  );
});

export const rehearseCommand = Command.make(
  "rehearse",
  {
    bdcode: Flag.String("bdcode").pipe(
      Flag.withDescription(
        "The installed bdcode executable; it is run, so build and install it first.",
      ),
    ),
    from: Flag.String("from").pipe(
      Flag.withDescription("The install to copy, for example ~/.t3. Nothing there is changed."),
    ),
    scratch: Flag.String("scratch").pipe(
      Flag.withDescription(
        "A home that does not exist yet, outside --from and not ~/.bdcode, ~/.t3 or ~/.m3. Deleted at the end unless --keep.",
      ),
    ),
    withSecrets: Flag.Boolean("with-secrets").pipe(
      Flag.withDescription("Also copy userdata/secrets, as the real cutover will."),
      Flag.withDefault(false),
    ),
    keep: Flag.Boolean("keep").pipe(
      Flag.withDescription("Leave the scratch home and its server log in place, on failure too."),
      Flag.withDefault(false),
    ),
    port: Flag.Int("port").pipe(
      Flag.withDescription(
        "Loopback port for the rehearsal's server; a free one is picked when omitted.",
      ),
      Flag.optional,
    ),
    timeout: Flag.String("timeout").pipe(
      Flag.withSchema(Schema.DurationFromString),
      Flag.withDescription(
        `How long to wait for the server to become ready, the migrations included (default ${Duration.format(DEFAULT_TIMEOUT)}).`,
      ),
      Flag.optional,
    ),
    growthFraction: Flag.String("growth-fraction").pipe(
      Flag.withSchema(Schema.NumberFromString),
      Flag.withDescription(
        `Room for the migrations as a fraction of the database (default ${DEFAULT_GROWTH_FRACTION}); see DEFAULT_GROWTH_FRACTION in common.ts for why.`,
      ),
      Flag.optional,
    ),
    walRate: Flag.Int("wal-rate").pipe(
      Flag.withDescription(
        `Bytes per second a live server may add to the source's -wal while the copy holds a read snapshot on it (default ${WAL_GROWTH_BYTES_PER_SECOND_WORST_CASE}, the most a writer has been seen to put there). The rehearsal refuses when the source's disk, less the log's growth and the copy, would fall under 4 GB; pass the server's real write rate once you know it.`,
      ),
      Flag.optional,
    ),
  },
  runRehearse,
).pipe(
  Command.withDescription(
    `Rehearse the cutover: copy an install into a scratch home with the installed ${BD_IDENTITY.cliBinary}, neutralise the copy, start it on a loopback port in the inert mode under a minimal environment, report, prove nothing left the copy, and stop it.`,
  ),
);

if (import.meta.main) {
  Command.run(rehearseCommand, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.merge(NodeServices.layer, NetService.layer)),
    NodeRuntime.runMain,
  );
}
