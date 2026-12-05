import { BD_IDENTITY } from "@bdcode/kit/rebrand/identity";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
// @effect-diagnostics nodeBuiltinImport:off -- A consistent copy of a live database is node:sqlite's backup, and a folder copy is fs.cp.
import * as NodeFSP from "node:fs/promises";
import * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { IMPORT_HOLD_FILE, writeImportHold } from "../bd/checkpointProtection.ts";
import { expandHomePath, resolveBaseDir } from "../os-jank.ts";
import { baseDirFlag, DurationFromString } from "./config.ts";
import { configuredHome } from "./home.ts";
import { resolveCliCommand } from "./invocation.ts";

const V2_DATABASE = "statev2.sqlite";
/** The database before V2; the server's first launch copies it into `statev2.sqlite`. */
const LEGACY_DATABASE = "state.sqlite";
/** Copied with the database. Everything else under userdata is this install's own. */
const COPIED_DIRECTORIES = ["attachments", "themes"] as const;
const COPIED_FILES = ["settings.json", "keybindings.json"] as const;
const SECRETS_DIRECTORY = "secrets";

/**
 * Every page in one step: node:sqlite takes a positive int, and SQLite's own "all remaining
 * pages" is a negative count.
 */
const ALL_PAGES = 2 ** 31 - 1;
const PROGRESS_INTERVAL = "10 seconds" as const;
const DEFAULT_COPY_TIMEOUT = Duration.hours(2);

export class ImportCopyTimeoutError extends Schema.TaggedError<ImportCopyTimeoutError>()(
  "ImportCopyTimeoutError",
  {
    source: Schema.String,
    timeout: Schema.String,
    copiedBytes: Schema.Number,
    totalBytes: Schema.Number,
  },
) {
  override get message(): string {
    return `The copy of ${this.source} did not finish within ${this.timeout}: ${formatBytes(this.copiedBytes)} of ${formatBytes(this.totalBytes)} copied. Nothing under the source was changed. Stop the server that writes to it and import again, or pass --copy-timeout with more time.`;
  }
}

export class ImportSourceWithoutDatabaseError extends Schema.TaggedError<ImportSourceWithoutDatabaseError>()(
  "ImportSourceWithoutDatabaseError",
  { sourceDir: Schema.String },
) {
  override get message(): string {
    return `No database in ${this.sourceDir}: expected userdata/${V2_DATABASE}, or an older userdata/${LEGACY_DATABASE}. Pass --from another install's data folder, for example ~/.t3.`;
  }
}

export class ImportDestinationInUseError extends Schema.TaggedError<ImportDestinationInUseError>()(
  "ImportDestinationInUseError",
  { databasePath: Schema.String },
) {
  override get message(): string {
    return `${this.databasePath} already exists. Import into an empty data folder with --base-dir, or move that database aside first.`;
  }
}

export class ImportSameFolderError extends Schema.TaggedError<ImportSameFolderError>()(
  "ImportSameFolderError",
  { sourceDir: Schema.String, destinationDir: Schema.String },
) {
  override get message(): string {
    return `--from ${this.sourceDir} is the destination itself. Pass --from another install's data folder, or --base-dir a different one.`;
  }
}

export class ImportFailedError extends Schema.TaggedError<ImportFailedError>()(
  "ImportFailedError",
  { step: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not ${this.step}.`;
  }
}

export interface ImportInput {
  readonly from: string;
  readonly baseDir: Option.Option<string>;
  readonly withSecrets: boolean;
  readonly copyTimeout: Duration.Duration;
}

interface Database {
  readonly name: string;
  readonly path: string;
}

const formatBytes = (bytes: number): string => {
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
};

const exists = Effect.fn("cli.import.exists")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false));
});

/** The path as the filesystem spells it, so a symlinked home compares equal to its target. */
const canonical = Effect.fn("cli.import.canonical")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(path).pipe(Effect.orElseSucceed(() => path));
});

const findDatabase = Effect.fn("cli.import.findDatabase")(function* (userdata: string) {
  const path = yield* Path.Path;
  for (const name of [V2_DATABASE, LEGACY_DATABASE]) {
    const database = path.join(userdata, name);
    if (yield* exists(database)) return Option.some({ name, path: database } satisfies Database);
  }
  return Option.none<Database>();
});

/** Bytes in a file; 0 when it does not exist or is empty. */
const sizeOf = Effect.fn("cli.import.sizeOf")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stat(path).pipe(
    Effect.map((info) => Number(info.size)),
    Effect.orElseSucceed(() => 0),
  );
});

/** Opens the source read-only; the backup reads its write-ahead log, so a live install copies consistently. */
const backupDatabase = Effect.fn("cli.import.backupDatabase")(function* (
  source: string,
  destination: string,
  timeout: Duration.Duration,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const walBefore = yield* sizeOf(`${source}-wal`);
  const asOf = yield* DateTime.now;
  const started = DateTime.toEpochMillis(asOf);
  // Read before the copy starts, so the total is the one the copy reports against.
  const { pages, bytes: totalBytes } = yield* Effect.try({
    try: () => {
      const database = new NodeSqlite.DatabaseSync(source, { readOnly: true });
      try {
        const pages = Number(database.prepare("PRAGMA page_count").get()?.page_count);
        const pageSize = Number(database.prepare("PRAGMA page_size").get()?.page_size);
        return { pages, bytes: pages * pageSize };
      } finally {
        database.close();
      }
    },
    catch: (cause) => new ImportFailedError({ step: `read ${source}`, cause }),
  });
  yield* Console.log(
    `Copying ${path.basename(source)}: ${pages} pages (${formatBytes(totalBytes)}) as of ${DateTime.formatIso(asOf)}, in one step; the source's -wal is ${formatBytes(walBefore)}.`,
  );
  const copy = Effect.gen(function* () {
    // The copy runs on the thread pool; this reports the destination's growth while it does.
    yield* Effect.gen(function* () {
      yield* Effect.sleep(PROGRESS_INTERVAL);
      const copied = yield* sizeOf(destination);
      yield* Console.log(
        `  ${formatBytes(copied)} of ${formatBytes(totalBytes)} copied (${Math.floor((100 * copied) / totalBytes)}%).`,
      );
    }).pipe(Effect.forever, Effect.ignore, Effect.forkScoped);
    yield* Effect.tryPromise({
      try: async () => {
        const database = new NodeSqlite.DatabaseSync(source, { readOnly: true });
        try {
          // One step of every page. Stepped, SQLite restarts the copy from page 1 whenever another
          // connection writes to the source between steps, and a server writing many times a second
          // never lets it finish; one step holds one read snapshot for the whole copy instead.
          await NodeSqlite.backup(database, destination, { rate: ALL_PAGES });
        } finally {
          database.close();
        }
      },
      catch: (cause) => new ImportFailedError({ step: `copy the database from ${source}`, cause }),
    });
  });
  // Abandoned: the step in progress runs to its end on the thread pool, writing into the removed file.
  const deadline = Effect.sleep(timeout).pipe(
    Effect.andThen(sizeOf(destination)),
    Effect.flatMap((copied) =>
      Effect.fail(
        new ImportCopyTimeoutError({
          source,
          timeout: Duration.format(timeout),
          copiedBytes: copied,
          totalBytes,
        }),
      ),
    ),
    Effect.tapError(() => fs.remove(destination, { force: true }).pipe(Effect.ignore)),
  );
  yield* Effect.raceFirst(copy, deadline);
  const elapsed = Duration.millis(DateTime.toEpochMillis(yield* DateTime.now) - started);
  const walAfter = yield* sizeOf(`${source}-wal`);
  yield* Console.log(
    `Copied ${formatBytes(totalBytes)} in ${Duration.format(elapsed)}. The copy held one read snapshot on the source, so the server's checkpoints could not recycle its -wal meanwhile: ${formatBytes(walBefore)} to ${formatBytes(walAfter)}. Its next checkpoint recycles the log and its next log reset truncates it to the server's journal_size_limit.`,
  );
});

/**
 * A closed database is one file with an empty write-ahead log. It is copied without being opened,
 * which leaves the source folder exactly as it was: opening a WAL database, even read-only, puts
 * its -wal and -shm beside it. A database with a log is live, and its consistent copy is the
 * backup below.
 */
const copyDatabase = Effect.fn("cli.import.copyDatabase")(function* (
  source: string,
  destination: string,
  timeout: Duration.Duration,
) {
  if ((yield* sizeOf(`${source}-wal`)) === 0) return yield* copyFile(source, destination);
  yield* backupDatabase(source, destination, timeout);
});

const copyFile = Effect.fn("cli.import.copyFile")(function* (source: string, destination: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* exists(source))) return false;
  yield* fs
    .copyFile(source, destination)
    .pipe(Effect.mapError((cause) => new ImportFailedError({ step: `copy ${source}`, cause })));
  return true;
});

const copyDirectory = (source: string, destination: string) =>
  Effect.tryPromise({
    // Links are followed, so a link into the source's live data never ends up inside the copy.
    try: () => NodeFSP.cp(source, destination, { recursive: true, dereference: true }),
    catch: (cause) => new ImportFailedError({ step: `copy ${source}`, cause }),
  });

const runImport = Effect.fn("cli.import.run")(function* (input: ImportInput) {
  const path = yield* Path.Path;
  const sourceDir = yield* canonical(path.resolve(yield* expandHomePath(input.from.trim())));
  const destinationDir = yield* resolveBaseDir(
    Option.getOrUndefined(Option.firstSomeOf([input.baseDir, yield* configuredHome])),
  );
  const canonicalDestination = yield* canonical(destinationDir);
  if (sourceDir === canonicalDestination) {
    return yield* new ImportSameFolderError({
      sourceDir: input.from.trim(),
      destinationDir,
    });
  }

  const sourceUserdata = path.join(sourceDir, "userdata");
  const sourceDatabase = yield* findDatabase(sourceUserdata);
  if (Option.isNone(sourceDatabase)) {
    return yield* new ImportSourceWithoutDatabaseError({ sourceDir });
  }

  const destinationUserdata = path.join(destinationDir, "userdata");
  const existing = yield* findDatabase(destinationUserdata);
  if (Option.isSome(existing)) {
    return yield* new ImportDestinationInUseError({ databasePath: existing.value.path });
  }

  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .makeDirectory(destinationUserdata, { recursive: true })
    .pipe(
      Effect.mapError(
        (cause) => new ImportFailedError({ step: `create ${destinationUserdata}`, cause }),
      ),
    );
  yield* fs
    .chmod(destinationUserdata, 0o700)
    .pipe(
      Effect.catchCause(() => Effect.logWarning("Could not restrict state directory permissions.")),
    );
  // Written before the copy: interrupted or finished, the imported threads' refs and worktrees
  // stay out of cleanup here, since the install they came from may still use them.
  const hold = yield* writeImportHold(destinationUserdata, sourceDir).pipe(
    Effect.mapError(
      (cause) =>
        new ImportFailedError({
          step: `write ${IMPORT_HOLD_FILE} in ${destinationUserdata}`,
          cause,
        }),
    ),
  );

  const copied: Array<string> = [];
  if (sourceDatabase.value.name === V2_DATABASE) {
    yield* copyDatabase(
      sourceDatabase.value.path,
      path.join(destinationUserdata, V2_DATABASE),
      input.copyTimeout,
    );
    copied.push(`userdata/${V2_DATABASE}`);
  } else {
    // Only the legacy database and its write-ahead log: the first launch makes statev2.sqlite from them.
    for (const suffix of ["", "-wal"]) {
      const source = `${sourceDatabase.value.path}${suffix}`;
      if (yield* copyFile(source, path.join(destinationUserdata, `${LEGACY_DATABASE}${suffix}`))) {
        copied.push(`userdata/${LEGACY_DATABASE}${suffix}`);
      }
    }
  }
  const directories = input.withSecrets
    ? [...COPIED_DIRECTORIES, SECRETS_DIRECTORY]
    : COPIED_DIRECTORIES;
  for (const name of directories) {
    const source = path.join(sourceUserdata, name);
    if (!(yield* exists(source))) continue;
    yield* copyDirectory(source, path.join(destinationUserdata, name));
    copied.push(`userdata/${name}/`);
  }
  for (const name of COPIED_FILES) {
    const source = path.join(sourceUserdata, name);
    if (yield* copyFile(source, path.join(destinationUserdata, name))) {
      copied.push(`userdata/${name}`);
    }
  }

  yield* Console.log(`Copied ${sourceDir} into ${destinationDir}:`);
  for (const entry of copied) yield* Console.log(`  ${entry}`);
  yield* Console.log(
    `Storage cleanup here keeps the imported threads' checkpoint refs and worktrees until ${hold} is deleted. Delete it once ${sourceDir} is retired.`,
  );
  yield* Console.log(
    `Left behind: this install's identity and runtime state (environment-id, server-runtime.json, mtls/, logs/, caches).`,
  );
  if (!input.withSecrets) {
    yield* Console.log(
      `Secrets stay in the source. Pass --with-secrets to copy userdata/${SECRETS_DIRECTORY} too.`,
    );
  }
  const defaultHome = path.join(yield* HostProcess.HomeDirectory, BD_IDENTITY.dataDir);
  if (canonicalDestination !== (yield* canonical(defaultHome))) {
    yield* Console.log(
      `Start ${BD_IDENTITY.productName} on it: \`${yield* resolveCliCommand(`--base-dir ${destinationDir}`)}\``,
    );
  }
});

export const importCommand = Command.make("import", {
  baseDir: baseDirFlag,
  from: Flag.String("from").pipe(
    Flag.withDescription(
      "Another install's data folder, for example ~/.t3. Its userdata is copied; nothing there is moved or deleted.",
    ),
  ),
  withSecrets: Flag.Boolean("with-secrets").pipe(
    Flag.withDescription(
      `Also copy userdata/${SECRETS_DIRECTORY}: provider API keys and OAuth tokens, and the signing keys that install issued for links and sessions.`,
    ),
    Flag.withDefault(false),
  ),
  copyTimeout: Flag.String("copy-timeout").pipe(
    Flag.withSchema(DurationFromString),
    Flag.withDescription(
      `How long the database copy may take (default ${Duration.format(DEFAULT_COPY_TIMEOUT)}). One page-copy of the source as of one moment, so it finishes under a running server; a copy that exceeds this is abandoned with a message, since it holds a read snapshot on the source for its whole duration and the source's -wal grows meanwhile.`,
    ),
    Flag.withDefault(DEFAULT_COPY_TIMEOUT),
  ),
}).pipe(
  Command.withDescription(
    `Copy another install's threads into this ${BD_IDENTITY.productName} data folder. Nothing is moved, and an existing database here is never replaced.`,
  ),
  Command.withHandler((flags) =>
    runImport({
      from: flags.from,
      baseDir: flags.baseDir,
      withSecrets: flags.withSecrets,
      copyTimeout: flags.copyTimeout,
    }),
  ),
);
