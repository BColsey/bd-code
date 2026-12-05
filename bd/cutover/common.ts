/**
 * Shared by the cutover scripts (bd/specs/release-1-cutover.md, phases 2 and 3): running the
 * installed `bdcode` and `systemctl`, reading the copies' SQLite, and the guards that keep a
 * rehearsal away from every real data folder.
 */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
// @effect-diagnostics nodeBuiltinImport:off -- Free space is node:fs statfs, and the copies are read with node:sqlite, as `bdcode import` reads the source.
import * as NodeFSP from "node:fs/promises";
import * as NodeSqlite from "node:sqlite";

import { BD_IDENTITY } from "../rebrand/identity.ts";

export class CutoverRefusedError extends Schema.TaggedError<CutoverRefusedError>()(
  "CutoverRefusedError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export class CutoverStepFailedError extends Schema.TaggedError<CutoverStepFailedError>()(
  "CutoverStepFailedError",
  { step: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `${this.step}: ${this.detail}`;
  }
}

export class CutoverCommandFailedError extends Schema.TaggedError<CutoverCommandFailedError>()(
  "CutoverCommandFailedError",
  {
    command: Schema.String,
    exitCode: Schema.Number,
    stdout: Schema.String,
    stderr: Schema.String,
  },
) {
  override get message(): string {
    return `${this.command} exited with code ${this.exitCode}.`;
  }
}

export const CutoverError = Schema.Union([
  CutoverRefusedError,
  CutoverStepFailedError,
  CutoverCommandFailedError,
]);
export type CutoverError = typeof CutoverError.Type;

/** A word the shell takes literally, or the same word in single quotes. */
export const shellQuote = (word: string): string =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

export const formatCommand = (command: string, args: ReadonlyArray<string>): string =>
  [command, ...args].map(shellQuote).join(" ");

export const formatGB = (bytes: bigint | number): string =>
  `${(Number(bytes) / 2 ** 30).toFixed(1)} GB`;

export const tail = (text: string, lines = 40): string =>
  text.trimEnd().split("\n").slice(-lines).join("\n");

export const expandHome = Effect.fn("cutover.expandHome")(function* (value: string) {
  if (value === "~") return yield* HostProcess.HomeDirectory;
  if (value.startsWith("~/")) {
    return `${yield* HostProcess.HomeDirectory}/${value.slice(2)}`;
  }
  return value;
});

/** A path as the filesystem spells it: the real path, or for a folder that does not exist yet its resolved parent plus its name. */
export const canonicalPath = Effect.fn("cutover.canonicalPath")(function* (target: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = path.resolve(yield* expandHome(target.trim()));
  return yield* fs
    .realPath(resolved)
    .pipe(Effect.orElseSucceed(() => path.join(path.dirname(resolved), path.basename(resolved))));
});

export const isInside = (parent: string, child: string): boolean =>
  child === parent || child.startsWith(`${parent}/`);

export interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
  readonly timeout?: Duration.Duration | undefined;
  /** The child's whole environment when given; otherwise this process's, with the PATH the host context names. */
  readonly env?: Readonly<Record<string, string>> | undefined;
}

/**
 * A child's environment is this process's, with the PATH the host context names, so a test puts a
 * fake `systemctl` first; the scripts themselves take no path to it.
 */
export const childEnvironment = Effect.map(HostProcess.Environment, (env) => ({
  PATH: env["PATH"] ?? "",
}));

const spawnChild = Effect.fn("cutover.spawnChild")(function* (
  input: RunInput & { readonly logPath?: string | undefined },
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const inherited = yield* childEnvironment;
  const env = input.env ?? inherited;
  const child = yield* spawner.spawn(
    ChildProcess.make(input.command, [...input.args], {
      ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
      env,
      extendEnv: input.env === undefined,
    }),
  );
  if (input.logPath !== undefined) {
    const fs = yield* FileSystem.FileSystem;
    const mirror = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
      Stream.runForEach(Stream.decodeText(stream), (text) =>
        fs.writeFileString(input.logPath!, text, { flag: "a" }),
      );
    yield* Effect.forkScoped(Effect.ignore(mirror(child.stdout)));
    yield* Effect.forkScoped(Effect.ignore(mirror(child.stderr)));
  }
  return child;
});

const collectOutput = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  Stream.mkString(Stream.decodeText(stream));

/** Runs a command to completion and returns its output; the caller decides what its code means. */
export const runProcess = Effect.fn("cutover.runProcess")(function* (input: RunInput) {
  const run = Effect.gen(function* () {
    const child = yield* spawnChild(input);
    const [stdout, stderr] = yield* Effect.all(
      [collectOutput(child.stdout), collectOutput(child.stderr)],
      { concurrency: "unbounded" },
    );
    const code = Number(yield* child.exitCode);
    return { code, stdout, stderr } satisfies RunResult;
  });
  const timeout = input.timeout;
  return yield* Effect.scoped(
    timeout === undefined
      ? run
      : run.pipe(
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              new CutoverStepFailedError({
                step: formatCommand(input.command, input.args),
                detail: `did not finish within ${Duration.format(timeout)}`,
              }),
          }),
        ),
  );
});

export const requireSuccess = (
  result: RunResult,
  command: string,
): Effect.Effect<RunResult, CutoverCommandFailedError> =>
  result.code === 0
    ? Effect.succeed(result)
    : Effect.fail(
        new CutoverCommandFailedError({
          command,
          exitCode: result.code,
          stdout: tail(result.stdout),
          stderr: tail(result.stderr),
        }),
      );

export const systemctl = (args: ReadonlyArray<string>) =>
  runProcess({ command: "systemctl", args: ["--user", ...args] });

/** `systemctl --user show --property=FragmentPath --value <unit>`: the unit's file, or "" when it is not loaded. */
export const unitFragmentPath = Effect.fn("cutover.unitFragmentPath")(function* (unit: string) {
  const result = yield* systemctl(["show", "--property=FragmentPath", "--value", unit]);
  return result.code === 0 ? result.stdout.trim() : "";
});

const activeUnits = Effect.fn("cutover.activeUnits")(function* (units: ReadonlyArray<string>) {
  const result = yield* systemctl(["is-active", ...units]);
  return new Set(
    result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line === "active"),
  );
});

export const unitIsActive = (unit: string) =>
  Effect.map(activeUnits([unit]), (active) => active.size > 0);

/** Stops units and confirms each is inactive; a unit systemd does not know counts as inactive. */
export const stopUnits = Effect.fn("cutover.stopUnits")(function* (units: ReadonlyArray<string>) {
  if (units.length === 0) return;
  yield* systemctl(["stop", ...units]).pipe(
    Effect.flatMap((result) =>
      requireSuccess(result, formatCommand("systemctl", ["--user", "stop", ...units])),
    ),
  );
  const active = yield* activeUnits(units);
  if (active.size > 0) {
    return yield* new CutoverStepFailedError({
      step: `stopping ${units.join(" ")}`,
      detail: `still active: ${[...active].join(" ")}`,
    });
  }
});

export const SCHEDULED_TASKS = "scheduled_tasks";

/** Tables whose row counts the report compares between the source and the copy. */
export const COUNTED_TABLES = {
  projects: "projection_projects",
  threads: "orchestration_v2_projection_threads",
  messages: "orchestration_v2_projection_messages",
  threadItems: "orchestration_v2_projection_turn_items",
  scheduledTasks: SCHEDULED_TASKS,
  sessions: "auth_sessions",
} as const;

const openDatabase = (
  path: string,
  readOnly: boolean,
): Effect.Effect<NodeSqlite.DatabaseSync, CutoverStepFailedError> =>
  Effect.try({
    try: () => new NodeSqlite.DatabaseSync(path, readOnly ? { readOnly: true } : {}),
    catch: (cause) =>
      new CutoverStepFailedError({
        step: `opening ${path} ${readOnly ? "read-only" : "read-write"}`,
        detail: String(cause),
      }),
  });

const withDatabase = <A, E, R>(
  path: string,
  readOnly: boolean,
  use: (database: NodeSqlite.DatabaseSync) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | CutoverStepFailedError, R> =>
  Effect.scoped(
    Effect.acquireRelease(openDatabase(path, readOnly), (database) =>
      Effect.sync(() => database.close()),
    ).pipe(Effect.flatMap(use)),
  );

const tableExists = (database: NodeSqlite.DatabaseSync, table: string): boolean =>
  database
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) !== undefined;

/** Row count of a table the schema names here, or null when the database has no such table. */
export const countRows = (database: NodeSqlite.DatabaseSync, table: string): number | null =>
  tableExists(database, table)
    ? Number(database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count)
    : null;

const scalar = (database: NodeSqlite.DatabaseSync, sql: string): number | null => {
  try {
    return Number(database.prepare(sql).get()?.count);
  } catch {
    return null;
  }
};

export const migrationState = (database: NodeSqlite.DatabaseSync) => {
  if (!tableExists(database, "effect_sql_migrations")) {
    return { applied: 0, latestId: 0, latestName: "none" };
  }
  const rows = database
    .prepare("SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id DESC")
    .all();
  const latest = rows[0];
  return {
    applied: rows.length,
    latestId: Number(latest?.migration_id ?? 0),
    latestName: String(latest?.name ?? "none"),
  };
};

export interface DatabaseCounts {
  readonly tables: Readonly<Record<keyof typeof COUNTED_TABLES, number | null>>;
  readonly attachments: {
    readonly messagesWithAttachments: number | null;
    readonly files: number;
  };
  readonly scheduledTasks: {
    readonly total: number | null;
    readonly enabled: number | null;
    readonly enabledWithNextRun: number | null;
  };
  readonly migrations: {
    readonly applied: number;
    readonly latestId: number;
    readonly latestName: string;
  };
}

/** Opens a database read-only (SQLite's `mode=ro`) and counts what the cutover reports on. */
export const databaseCounts = Effect.fn("cutover.databaseCounts")(function* (input: {
  readonly databasePath: string;
  readonly attachmentsDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const files = yield* fs
    .exists(input.attachmentsDir)
    .pipe(
      Effect.flatMap((exists) => (exists ? countFiles(input.attachmentsDir) : Effect.succeed(0))),
    );
  return yield* withDatabase(input.databasePath, true, (database) =>
    Effect.sync(() => {
      const tables = {
        projects: countRows(database, COUNTED_TABLES.projects),
        threads: countRows(database, COUNTED_TABLES.threads),
        messages: countRows(database, COUNTED_TABLES.messages),
        threadItems: countRows(database, COUNTED_TABLES.threadItems),
        scheduledTasks: countRows(database, COUNTED_TABLES.scheduledTasks),
        sessions: countRows(database, COUNTED_TABLES.sessions),
      };
      return {
        tables,
        attachments: {
          messagesWithAttachments: scalar(
            database,
            "SELECT COUNT(*) AS count FROM projection_thread_messages WHERE attachments_json IS NOT NULL AND attachments_json NOT IN ('[]', '')",
          ),
          files,
        },
        scheduledTasks: {
          total: tables.scheduledTasks,
          enabled: scalar(
            database,
            "SELECT COUNT(*) AS count FROM scheduled_tasks WHERE enabled = 1",
          ),
          enabledWithNextRun: scalar(
            database,
            "SELECT COUNT(*) AS count FROM scheduled_tasks WHERE enabled = 1 AND next_run_at IS NOT NULL",
          ),
        },
        migrations: migrationState(database),
      } satisfies DatabaseCounts;
    }),
  );
});

/** Every file under a folder, depth first, with its info. `readDirectory` names entries relative to the folder. */
const walkFiles = function* (
  folder: string,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  visit: (entry: string, info: FileSystem.File.Info) => void,
): Generator<Effect.Effect<void, PlatformError.PlatformError, never>, void> {
  for (const name of yield* fs.readDirectory(folder)) {
    const entry = path.join(folder, name);
    const info = yield* fs.stat(entry);
    if (info.type === "Directory") yield* walkFiles(entry, fs, path, visit);
    else visit(entry, info);
  }
};

export const countFiles = Effect.fn("cutover.countFiles")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let count = 0;
  yield* walkFiles(directory, fs, path, () => {
    count += 1;
  });
  return count;
});

export const directoryBytes = Effect.fn("cutover.directoryBytes")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let total = 0n;
  yield* walkFiles(directory, fs, path, (_entry, info) => {
    total += BigInt(Number(info.size));
  });
  return total;
});

export const SCRATCH_MARKER = ".bd-cutover-scratch";

export const scratchMarker = (home: string) => `${home.replace(/\/+$/, "")}/${SCRATCH_MARKER}`;

/** Homes no rehearsal may write to: BD Code's own and the two it descends from. */
export const protectedHomes = (homeDir: string): ReadonlyArray<string> =>
  [BD_IDENTITY.dataDir, ".t3", ".m3"].map((name) => `${homeDir.replace(/\/+$/, "")}/${name}`);

export const resolveNewHome = Effect.fn("cutover.resolveNewHome")(function* (input: {
  readonly home: string;
  readonly source: string;
  readonly protect: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const trimmed = input.home.trim();
  if (trimmed === "") {
    return yield* new CutoverRefusedError({ reason: "the home to create is empty." });
  }
  const resolved = path.resolve(yield* expandHome(trimmed));
  const name = path.basename(resolved);
  if (name === "" || name === "." || name === "..") {
    return yield* new CutoverRefusedError({ reason: `${input.home} names no folder.` });
  }
  // The folder is created non-recursively below, so its parent must be there.
  const parent = yield* fs.realPath(path.dirname(resolved)).pipe(
    Effect.mapError(
      () =>
        new CutoverRefusedError({
          reason: `${path.dirname(resolved)} does not exist; the parent of ${input.home} must exist, so the folder is created exactly where it is named.`,
        }),
    ),
  );
  const home = path.join(parent, name);
  if (yield* fs.exists(home).pipe(Effect.orElseSucceed(() => false))) {
    return yield* new CutoverRefusedError({ reason: `${home} already exists.` });
  }
  for (const guarded of input.protect) {
    if ((yield* canonicalPath(guarded)) === home) {
      return yield* new CutoverRefusedError({
        reason: `${home} is ${guarded}; a scratch home is never a product's data folder.`,
      });
    }
  }
  const source = yield* canonicalPath(input.source);
  if (isInside(source, home) || isInside(home, source)) {
    return yield* new CutoverRefusedError({
      reason: `${home} and the source ${source} overlap; the copy is made outside the install it copies.`,
    });
  }
  return home;
});

export const createScratchHome = Effect.fn("cutover.createScratchHome")(function* (input: {
  readonly home: string;
  readonly source: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  // Not recursive: it fails if something created the folder in the meantime.
  yield* fs
    .makeDirectory(input.home)
    .pipe(
      Effect.mapError(
        (cause) =>
          new CutoverStepFailedError({ step: `creating ${input.home}`, detail: String(cause) }),
      ),
    );
  yield* fs.chmod(input.home, 0o700);
  yield* fs.writeFileString(
    scratchMarker(input.home),
    yield* encodeMarker({ version: 1, source: input.source }),
  );
});

/** What {@link createScratchHome} leaves in a folder, so {@link removeScratchHome} knows its own. */
const ScratchMarkerContents = Schema.Struct({ version: Schema.Literal(1), source: Schema.String });
const encodeMarker = Schema.encodeEffect(Schema.fromJsonString(ScratchMarkerContents));
const decodeMarker = Schema.decodeEffect(Schema.fromJsonString(ScratchMarkerContents));

/** Deletes only a folder {@link createScratchHome} made: the marker must be there and say so. */
export const removeScratchHome = Effect.fn("cutover.removeScratchHome")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const marker = yield* fs.readFileString(scratchMarker(home)).pipe(
    Effect.mapError(
      (cause) =>
        new CutoverRefusedError({
          reason: `refusing to delete ${home}: ${SCRATCH_MARKER} is not readable (${String(cause)}); only a folder this script created is deleted.`,
        }),
    ),
  );
  yield* decodeMarker(marker).pipe(
    Effect.mapError(
      () =>
        new CutoverRefusedError({
          reason: `refusing to delete ${home}: ${SCRATCH_MARKER} is not this script's; only a folder this script created is deleted.`,
        }),
    ),
  );
  yield* fs
    .remove(home, { recursive: true, force: true })
    .pipe(
      Effect.mapError(
        (cause) => new CutoverStepFailedError({ step: `deleting ${home}`, detail: String(cause) }),
      ),
    );
});

/**
 * Growth allowed for the migrations, as a fraction of the database. The largest pending one builds
 * a trigram search index over every message's text in one transaction: in write-ahead logging its
 * pages sit in the log and then in the file, so the peak is twice the index. Half the database
 * covers an index of a quarter of it, well past the text a transcript database holds.
 */
export const DEFAULT_GROWTH_FRACTION = 0.5;

/**
 * The copy holds a read snapshot on the live source, so the server's checkpoints cannot recycle
 * its -wal meanwhile and the log grows at the server's write rate for the copy's duration. The
 * floor and the worst case are the measurements in bd/specs/rehearsal-isolation.md, rounded.
 */
export const COPY_BYTES_PER_SECOND_FLOOR = 100 * 2 ** 20;
export const WAL_GROWTH_BYTES_PER_SECOND_WORST_CASE = 100 * 2 ** 20;
/** Free space the source's disk keeps after the copy and the log's growth. */
export const SOURCE_DISK_MARGIN_BYTES = 4n * 2n ** 30n;

/** Whether two paths sit on one filesystem, by the device their stats name. */
export const sameFilesystem = Effect.fn("cutover.sameFilesystem")(function* (a: string, b: string) {
  return yield* Effect.tryPromise({
    try: async () => {
      const [left, right] = await Promise.all([NodeFSP.stat(a), NodeFSP.stat(b)]);
      return left.dev === right.dev;
    },
    catch: (cause) =>
      new CutoverStepFailedError({
        step: `reading the filesystem of ${a} and ${b}`,
        detail: String(cause),
      }),
  }).pipe(Effect.orElseSucceed(() => false));
});

export interface SourceLog {
  /** The source's -wal now; 0 when there is none, so no server has the database open. */
  readonly walBytes: bigint;
  readonly freeBytes: bigint;
  /** The scratch home is on the source's filesystem, so the copy and the log's growth share it. */
  readonly sharedWithCopy: boolean;
  /** The copy's duration at {@link COPY_BYTES_PER_SECOND_FLOOR}. */
  readonly copySeconds: number;
  readonly rateBytesPerSecond: number;
  readonly growthBytes: bigint;
  /** Free on the source's disk after the growth and, when shared, the copy. */
  readonly remainingBytes: bigint;
}

/**
 * What the copy will do to the source's disk, with the numbers; refuses when the live install's
 * disk could be endangered. Without a -wal there is no reader to hold and nothing to estimate.
 */
export const checkSourceLog = Effect.fn("cutover.checkSourceLog")(function* (input: {
  readonly sourceDatabase: string;
  readonly databaseBytes: bigint;
  readonly copyBytes: bigint;
  readonly targetDirectory: string;
  readonly rateBytesPerSecond: number;
}) {
  const path = yield* Path.Path;
  const sourceDirectory = path.dirname(input.sourceDatabase);
  const walBytes = yield* logSize(input.sourceDatabase);
  const free = yield* freeBytes(sourceDirectory);
  const sharedWithCopy = yield* sameFilesystem(sourceDirectory, input.targetDirectory);
  if (walBytes === 0n) {
    return {
      walBytes,
      freeBytes: free,
      sharedWithCopy,
      copySeconds: 0,
      rateBytesPerSecond: input.rateBytesPerSecond,
      growthBytes: 0n,
      remainingBytes: free,
    } satisfies SourceLog;
  }
  const copySeconds = Number(input.databaseBytes) / COPY_BYTES_PER_SECOND_FLOOR;
  const growthBytes = BigInt(Math.ceil(copySeconds * input.rateBytesPerSecond));
  const remainingBytes = free - growthBytes - (sharedWithCopy ? input.copyBytes : 0n);
  if (remainingBytes < SOURCE_DISK_MARGIN_BYTES) {
    return yield* new CutoverRefusedError({
      reason: `the live install's disk could be endangered by the copy: ${formatGB(free)} free on ${sourceDirectory}, and the copy holds a read snapshot on the database for about ${Math.ceil(copySeconds)}s, during which the server's checkpoints cannot recycle its -wal and it may grow by ${formatGB(growthBytes)}${sharedWithCopy ? ` beside the ${formatGB(input.copyBytes)} copy on the same disk` : ""}, leaving ${formatGB(remainingBytes)} of the ${formatGB(SOURCE_DISK_MARGIN_BYTES)} margin. Stop the server first, as the real cutover does, or pass --wal-rate with the server's write rate in bytes per second once you know it.`,
    });
  }
  return {
    walBytes,
    freeBytes: free,
    sharedWithCopy,
    copySeconds,
    rateBytesPerSecond: input.rateBytesPerSecond,
    growthBytes,
    remainingBytes,
  } satisfies SourceLog;
});

/** The size of a database's -wal now; 0 when there is none. */
export const logSize = Effect.fn("cutover.logSize")(function* (database: string) {
  return yield* Effect.tryPromise({
    try: () => NodeFSP.stat(`${database}-wal`).then((info) => BigInt(info.size)),
    catch: (cause) =>
      new CutoverStepFailedError({
        step: `reading the size of ${database}-wal`,
        detail: String(cause),
      }),
  }).pipe(Effect.orElseSucceed(() => 0n));
});

/** What `bdcode import` copies from userdata, so what the disk must hold. */
const IMPORTED_ENTRIES = [
  "statev2.sqlite",
  "statev2.sqlite-wal",
  "state.sqlite",
  "state.sqlite-wal",
  "attachments",
  "themes",
  "secrets",
  "settings.json",
  "keybindings.json",
] as const;
const DATABASE_ENTRIES = new Set<string>(["statev2.sqlite", "statev2.sqlite-wal"]);

export interface SourceBytes {
  readonly databaseBytes: bigint;
  readonly totalBytes: bigint;
}

export const importSourceBytes = Effect.fn("cutover.importSourceBytes")(function* (
  userdata: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let databaseBytes = 0n;
  let totalBytes = 0n;
  for (const entry of IMPORTED_ENTRIES) {
    const target = path.join(userdata, entry);
    const info = yield* fs.stat(target).pipe(Effect.orElseSucceed(() => undefined));
    if (info === undefined) continue;
    const bytes =
      info.type === "Directory" ? yield* directoryBytes(target) : BigInt(Number(info.size));
    totalBytes += bytes;
    if (DATABASE_ENTRIES.has(entry)) databaseBytes += bytes;
  }
  return { databaseBytes, totalBytes };
});

export const freeBytes = Effect.fn("cutover.freeBytes")(function* (directory: string) {
  const stats = yield* Effect.tryPromise({
    try: () => NodeFSP.statfs(directory, { bigint: true }),
    catch: (cause) =>
      new CutoverStepFailedError({
        step: `reading free space on ${directory}`,
        detail: String(cause),
      }),
  });
  return stats.bavail * stats.bsize;
});

export interface DiskCheck {
  readonly freeBytes: bigint;
  readonly neededBytes: bigint;
  readonly databaseBytes: bigint;
  readonly copyBytes: bigint;
  readonly growthBytes: bigint;
}

/** Refuses, with the numbers, when the target cannot hold the copy and the migrations' growth. */
export const checkDiskSpace = Effect.fn("cutover.checkDiskSpace")(function* (input: {
  readonly sourceUserdata: string;
  readonly targetDirectory: string;
  readonly growthFraction: number;
  readonly extraBytes?: bigint;
}) {
  const source = yield* importSourceBytes(input.sourceUserdata);
  const free = yield* freeBytes(input.targetDirectory);
  const growth = BigInt(Math.ceil(Number(source.databaseBytes) * input.growthFraction));
  const needed = source.totalBytes + growth + (input.extraBytes ?? 0n);
  if (free < needed) {
    return yield* new CutoverRefusedError({
      reason: `not enough room on ${input.targetDirectory}: ${formatGB(free)} free, ${formatGB(needed)} needed (${formatGB(source.totalBytes)} to copy, of which the database is ${formatGB(source.databaseBytes)}, plus ${formatGB(growth)} for the migrations at ${input.growthFraction}x the database). Free space first, or pass a smaller --growth-fraction once you know what the pending migrations build.`,
    });
  }
  return {
    freeBytes: free,
    neededBytes: needed,
    databaseBytes: source.databaseBytes,
    copyBytes: source.totalBytes,
    growthBytes: growth,
  };
});

export const RUNTIME_STATE_FILE = "server-runtime.json";

/** The server writes this only once its listener is up and it accepts commands (serverRuntimeState.ts). */
export const RuntimeState = Schema.Struct({
  pid: Schema.Number,
  port: Schema.Number,
  origin: Schema.String,
  serverVersion: Schema.optional(Schema.String),
});
export type RuntimeState = typeof RuntimeState.Type;

const decodeRuntimeState = Schema.decodeEffect(Schema.fromJsonString(RuntimeState));

export const readRuntimeState = Effect.fn("cutover.readRuntimeState")(function* (
  statePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const contents = yield* fs.readFileString(statePath).pipe(Effect.orElseSucceed(() => ""));
  if (contents.trim() === "") return Option.none<RuntimeState>();
  return yield* decodeRuntimeState(contents).pipe(
    Effect.asSome,
    Effect.orElseSucceed(() => Option.none<RuntimeState>()),
  );
});

export type ServerChild = ChildProcessSpawner.ChildProcessHandle;

export const STOP_GRACE = Duration.seconds(120);

/** SIGTERM to the spawned PID, SIGKILL to the same PID after the grace; never a name or pattern. */
export const stopServer = Effect.fn("cutover.stopServer")(function* (child: ServerChild) {
  if (!(yield* child.isRunning)) return "already exited" as const;
  yield* child.kill({ killSignal: "SIGTERM", forceKillAfter: STOP_GRACE });
  return "stopped" as const;
});

/** Spawns the server with its output mirrored to `logPath`; closing the scope stops that PID. */
export const spawnServer = Effect.fn("cutover.spawnServer")(function* (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly logPath: string;
  readonly env?: Readonly<Record<string, string>> | undefined;
}) {
  const child = yield* spawnChild(input);
  yield* Effect.addFinalizer(() => Effect.ignore(stopServer(child)));
  return child;
});

export const READY_POLL_INTERVAL = "500 millis" as const;

const readLog = Effect.fn("cutover.readLog")(function* (logPath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(logPath).pipe(Effect.orElseSucceed(() => ""));
});

/**
 * Waits for the server's own readiness record, `server-runtime.json`, naming this port. The
 * record appears only once the listener is up and the server accepts commands.
 */
export const awaitRuntimeState = Effect.fn("cutover.awaitRuntimeState")(function* (input: {
  readonly statePath: string;
  readonly port: number;
  readonly timeout: Duration.Duration;
  readonly logPath: string;
  /** Some exit code when the process that should write the record is gone. */
  readonly exited?: Effect.Effect<Option.Option<number>, never, never>;
}) {
  const attempt = Effect.gen(function* () {
    const state = yield* readRuntimeState(input.statePath);
    if (Option.isSome(state) && state.value.port === input.port) {
      return { _tag: "ready" as const, state: state.value };
    }
    const exited = input.exited === undefined ? Option.none<number>() : yield* input.exited;
    if (Option.isSome(exited)) return { _tag: "exited" as const, code: exited.value };
    return { _tag: "pending" as const };
  });
  const outcome = yield* attempt.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(READY_POLL_INTERVAL),
      until: (result) => result._tag !== "pending",
    }),
    Effect.timeoutOrElse({
      duration: input.timeout,
      orElse: () =>
        readLog(input.logPath).pipe(
          Effect.flatMap(
            (log) =>
              new CutoverStepFailedError({
                step: "waiting for the server to become ready",
                detail: `no ${input.statePath} naming port ${input.port} within ${Duration.format(input.timeout)}. Log tail:\n${tail(log)}`,
              }),
          ),
        ),
    }),
  );
  if (outcome._tag === "exited") {
    return yield* new CutoverStepFailedError({
      step: "starting the server",
      detail: `the server exited with code ${outcome.code} before it was ready. Log tail:\n${tail(yield* readLog(input.logPath))}`,
    });
  }
  if (outcome._tag === "pending") {
    return yield* new CutoverStepFailedError({
      step: "waiting for the server to become ready",
      detail: "gave up",
    });
  }
  return outcome.state;
});

/** The readiness record, then a connection to the port it names. */
export const awaitServerReady = Effect.fn("cutover.awaitServerReady")(function* (input: {
  readonly child: ServerChild;
  readonly statePath: string;
  readonly port: number;
  readonly timeout: Duration.Duration;
  readonly logPath: string;
}) {
  const state = yield* awaitRuntimeState({
    ...input,
    exited: input.child.isRunning.pipe(
      Effect.flatMap((running) =>
        running
          ? Effect.succeed(Option.none<number>())
          : Effect.map(input.child.exitCode, (code) => Option.some(Number(code))),
      ),
      Effect.orElseSucceed(() => Option.some(-1)),
    ),
  });
  return yield* probePort(state, input.statePath, "127.0.0.1");
});

/** Fails when nothing accepts a connection on the port the record names. */
export const probePort = Effect.fn("cutover.probePort")(function* (
  state: RuntimeState,
  statePath: string,
  host: string,
) {
  const net = yield* NetService.NetService;
  if (!(yield* net.hasListenerOnHost(state.port, host))) {
    return yield* new CutoverStepFailedError({
      step: "probing the server's port",
      detail: `${statePath} names port ${state.port}, but nothing accepts a connection on ${host}:${state.port}.`,
    });
  }
  return state;
});

export type Action =
  | {
      readonly kind: "command";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly timeout?: Duration.Duration | undefined;
    }
  | { readonly kind: "write"; readonly path: string; readonly contents: string }
  | {
      readonly kind: "copy";
      readonly from: string;
      readonly to: string;
      readonly recursive: boolean;
    }
  | { readonly kind: "remove"; readonly path: string; readonly recursive: boolean };

/** An action as a person would type it, so a dry run and a rollback can be pasted. */
export const describeAction = (action: Action): string => {
  switch (action.kind) {
    case "command":
      return formatCommand(action.command, action.args);
    case "write":
      return `write ${action.path}`;
    case "copy":
      return `cp -a ${shellQuote(action.from)} ${shellQuote(action.to)}`;
    case "remove":
      return `rm -rf ${shellQuote(action.path)}`;
  }
};

/** Prints the action and, unless `dry`, runs it; a failing command fails with its output. */
export const perform = Effect.fn("cutover.perform")(function* (dry: boolean, action: Action) {
  const fs = yield* FileSystem.FileSystem;
  const description = describeAction(action);
  yield* Console.log(`${dry ? "would run" : "running"}: ${description}`);
  if (dry) return;
  switch (action.kind) {
    case "command": {
      const result = yield* runProcess({
        command: action.command,
        args: action.args,
        timeout: action.timeout,
      });
      for (const line of result.stdout.trimEnd().split("\n")) {
        if (line !== "") yield* Console.log(`  ${line}`);
      }
      yield* requireSuccess(result, description);
      return;
    }
    case "write":
      yield* fs
        .makeDirectory((yield* Path.Path).dirname(action.path), { recursive: true })
        .pipe(Effect.ignore);
      yield* fs.writeFileString(action.path, action.contents);
      return;
    case "copy":
      // cp with overwrite: the rollback puts the old unit file back over BD Code's.
      yield* fs.copy(action.from, action.to, { overwrite: true }).pipe(
        Effect.mapError(
          (cause) =>
            new CutoverStepFailedError({
              step: describeAction(action),
              detail: String(cause),
            }),
        ),
      );
      return;
    case "remove":
      yield* fs
        .remove(action.path, { recursive: action.recursive, force: true })
        .pipe(
          Effect.mapError(
            (cause) =>
              new CutoverStepFailedError({ step: describeAction(action), detail: String(cause) }),
          ),
        );
      return;
  }
});

/** Prints what a step would check and, unless `dry`, checks it. */
export const check = Effect.fn("cutover.check")(function* <A, E, R>(
  dry: boolean,
  description: string,
  verify: () => Effect.Effect<A, E, R>,
) {
  if (dry) return yield* Console.log(`would check: ${description}`);
  yield* verify();
  yield* Console.log(`checked: ${description}`);
});

export const STATE_DIR = "cutover";
export const STATE_FILE = "cutover/state.json";

/** What the cutover did, so a rollback undoes exactly that and a rerun skips what is done. */
export const CutoverState = Schema.Struct({
  version: Schema.Literal(1),
  from: Schema.String,
  to: Schema.String,
  oldUnit: Schema.String,
  bdUnit: Schema.String,
  dependents: Schema.Array(Schema.String),
  host: Schema.String,
  port: Schema.Number,
  /** Where BD Code's unit goes; the old unit's file when both units share a name. */
  bdUnitFile: Schema.String,
  /** The old unit's file, kept when it stood where BD Code writes its own and had to move. */
  previousUnitFile: Schema.optional(Schema.String),
  /** The old unit's drop-ins, kept with its file when it had any. */
  previousDropIns: Schema.optional(Schema.String),
  /** Set when the old unit, named differently from BD Code's, was disabled. */
  oldUnitDisabled: Schema.optional(Schema.Literal(true)),
  imported: Schema.optional(Schema.Literal(true)),
});
export type CutoverState = typeof CutoverState.Type;

export const stateFilePath = (to: string) => `${to.replace(/\/+$/, "")}/${STATE_FILE}`;

export const readCutoverState = Effect.fn("cutover.readState")(function* (to: string) {
  const fs = yield* FileSystem.FileSystem;
  const contents = yield* fs.readFileString(stateFilePath(to)).pipe(Effect.orElseSucceed(() => ""));
  if (contents.trim() === "") return Option.none();
  return yield* decodeState(contents).pipe(
    Effect.asSome,
    Effect.mapError(
      (cause) =>
        new CutoverRefusedError({
          reason: `${stateFilePath(to)} is not a state file this script wrote (${String(cause)}).`,
        }),
    ),
  );
});

const encodeState = Schema.encodeEffect(Schema.fromJsonString(CutoverState, { space: 2 }));
const decodeState = Schema.decodeEffect(Schema.fromJsonString(CutoverState));

export const writeCutoverState = Effect.fn("cutover.writeState")(function* (state: CutoverState) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = stateFilePath(state.to);
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, yield* encodeState(state));
});

/** Keeps every line of a `service.env` as written, setting or adding the given entries. */
export const upsertEnv = (contents: string, entries: Readonly<Record<string, string>>): string => {
  const lines = contents.split("\n");
  const written = new Set<string>();
  const kept: Array<string> = [];
  for (const line of lines) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const key = match?.[1];
    if (key === undefined || !(key in entries) || written.has(key)) {
      kept.push(line);
      continue;
    }
    written.add(key);
    kept.push(`${key}=${entries[key]}`);
  }
  while (kept.at(-1) === "") kept.pop();
  for (const [key, value] of Object.entries(entries)) {
    if (!written.has(key)) kept.push(`${key}=${value}`);
  }
  return kept.length === 0 ? "" : `${kept.join("\n")}\n`;
};

/** What a rollback needs to know; the cutover's state file is one of these. */
export type RollbackPlan = Pick<CutoverState, "bdUnit" | "oldUnit" | "dependents" | "bdUnitFile"> &
  Partial<Pick<CutoverState, "previousUnitFile" | "previousDropIns" | "oldUnitDisabled">>;

/** Undoes the cutover: BD Code's service off, the old unit file back where it was, the old units on. */
export const rollbackActions = (plan: RollbackPlan): ReadonlyArray<Action> => {
  const actions: Array<Action> = [
    { kind: "command", command: "systemctl", args: ["--user", "stop", plan.bdUnit] },
  ];
  if (plan.previousUnitFile !== undefined && plan.bdUnitFile !== "") {
    actions.push({
      kind: "copy",
      from: plan.previousUnitFile,
      to: plan.bdUnitFile,
      recursive: false,
    });
    if (plan.previousDropIns !== undefined) {
      actions.push({
        kind: "copy",
        from: plan.previousDropIns,
        to: `${plan.bdUnitFile}.d`,
        recursive: true,
      });
    }
    actions.push({ kind: "command", command: "systemctl", args: ["--user", "daemon-reload"] });
  } else if (plan.bdUnit !== plan.oldUnit) {
    // A unit under another name stays enabled after its stop and would return on a reboot.
    actions.push({
      kind: "command",
      command: "systemctl",
      args: ["--user", "disable", plan.bdUnit],
    });
  }
  if (plan.oldUnitDisabled === true) {
    actions.push({
      kind: "command",
      command: "systemctl",
      args: ["--user", "enable", plan.oldUnit],
    });
  }
  actions.push({
    kind: "command",
    command: "systemctl",
    args: ["--user", "start", plan.oldUnit, ...plan.dependents],
  });
  return actions;
};
