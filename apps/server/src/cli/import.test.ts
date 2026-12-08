// @effect-diagnostics nodeBuiltinImport:off -- The fixture is a live WAL database held open across the import, like a running install.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { assert, describe, it } from "@effect/vitest";
import { decodeImportSnapshot, IMPORT_SNAPSHOT_FILE } from "@bdcode/kit/cutover/snapshot";
import { BD_IDENTITY } from "@bdcode/kit/rebrand/identity";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { expect } from "vite-plus/test";
import * as NodeChildProcess from "node:child_process";

import { makeCli } from "../binCli.ts";
import { IMPORT_HOLD_FILE, importedHoldFile } from "../bd/checkpointProtection.ts";
import {
  ImportCopyTimeoutError,
  ImportDestinationInUseError,
  ImportSameFolderError,
  ImportSourceWithoutDatabaseError,
} from "./import.ts";

const runCli = (args: ReadonlyArray<string>) =>
  Command.runWith(makeCli(), { version: "0.0.0" })(args);

/** The CLI runtime with an empty environment, so no ambient home variable reaches the command. */
const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCryptoLayer.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
  Layer.fresh(TestConsole.layer),
);

const output = Effect.map(TestConsole.logLines, (lines) => lines.join("\n"));

const makeHome = (prefix: string) => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));

const write = (path: string, contents: string | Uint8Array) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, contents);
};

/** Opens a WAL database and leaves frames uncheckpointed, as a running server does. */
const openLiveDatabase = Effect.acquireRelease(
  Effect.sync(() => {
    const home = makeHome("bdcode-import-source-");
    NodeFS.mkdirSync(NodePath.join(home, "userdata"));
    const database = new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata", "statev2.sqlite"));
    database.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE threads(id INTEGER PRIMARY KEY);
      CREATE TABLE projection_projects(id TEXT PRIMARY KEY, workspace_root TEXT);
      CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY);
      CREATE TABLE scheduled_tasks(id TEXT PRIMARY KEY, enabled INTEGER, thread_id TEXT);
      INSERT INTO projection_projects VALUES ('project-1', '/repo'), ('project-2', '/other');
      INSERT INTO orchestration_v2_projection_threads VALUES ('thread-1'), ('thread-2'), ('thread-3');
      INSERT INTO scheduled_tasks VALUES ('task-1', 1, 'thread-1'), ('task-2', 0, NULL);
    `);
    database.exec("INSERT INTO threads VALUES (1), (2)");
    database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    // Written after the checkpoint, so only the backup (which reads the log) carries them.
    database.exec("INSERT INTO threads VALUES (3)");
    database.exec(
      "INSERT INTO orchestration_v2_projection_threads VALUES ('thread-4'); INSERT INTO scheduled_tasks VALUES ('task-3', 1, 'thread-4')",
    );
    return { home, database };
  }),
  ({ database }) =>
    Effect.sync(() => {
      database.close();
    }),
);

const withLiveDatabase = <A, E, R>(
  use: (fixture: { home: string; database: NodeSqlite.DatabaseSync }) => Effect.Effect<A, E, R>,
) => openLiveDatabase.pipe(Effect.flatMap(use));

const readSnapshot = (userdata: string) =>
  decodeImportSnapshot(NodeFS.readFileSync(NodePath.join(userdata, IMPORT_SNAPSHOT_FILE), "utf8"));
const countRows = (path: string, table: string = "threads") =>
  Effect.sync(() => {
    const database = new NodeSqlite.DatabaseSync(path, { readOnly: true });
    try {
      return Number(database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count);
    } finally {
      database.close();
    }
  });

/** Files under a folder with their digests; the WAL index is transient and left out. */
const snapshot = (root: string) =>
  Effect.promise(async () => {
    const entries = new Array<[string, string]>();
    const walk = async (directory: string) => {
      for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
        const path = NodePath.join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(path);
          continue;
        }
        if (entry.name.endsWith("-shm")) continue;
        const digest = NodeCrypto.createHash("sha256");
        digest.update(await NodeFSP.readFile(path));
        entries.push([NodePath.relative(root, path), digest.digest("hex")]);
      }
    };
    await walk(root);
    return entries.sort(([a], [b]) => a.localeCompare(b));
  });

const listFiles = (root: string) =>
  Effect.promise(async () => {
    const entries: Array<string> = [];
    const walk = async (directory: string) => {
      for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
        const path = NodePath.join(directory, entry.name);
        if (entry.isDirectory()) await walk(path);
        else entries.push(NodePath.relative(root, path));
      }
    };
    await walk(root);
    return entries.sort();
  });

const pathExists = (path: string) =>
  Effect.promise(() =>
    NodeFSP.stat(path).then(
      () => true,
      () => false,
    ),
  );

/**
 * A writer in its own process, driven by lines on its stdin: `one` commits once, `go` commits
 * once per event-loop turn until `stop`, `quit` closes. Each transaction bumps one ledger row's
 * tag and the meta counter, so SUM(ledger.tag) = meta.tx in every consistent snapshot and a torn
 * copy shows it. Replies with the commit count so nothing here waits on a clock.
 */
const WRITER = `import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
const [database, rows] = process.argv.slice(2);
const db = new DatabaseSync(database);
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL");
const bump = db.prepare("UPDATE ledger SET tag = tag + 1 WHERE seq = ?");
const tick = db.prepare("UPDATE meta SET tx = tx + 1");
// One thread row per commit too, in a table the import's snapshot record counts.
const thread = db.prepare("INSERT INTO orchestration_v2_projection_threads(thread_id) VALUES (?)");
let commits = 0;
let running = false;
function commit() {
  db.exec("BEGIN");
  bump.run(1 + ((commits * 7919) % Number(rows)));
  tick.run();
  thread.run("writer-" + commits);
  db.exec("COMMIT");
  commits += 1;
}
function loop() {
  if (!running) return;
  commit();
  setImmediate(loop);
}
createInterface({ input: process.stdin, terminal: false }).on("line", (line) => {
  if (line === "go" && !running) {
    running = true;
    setImmediate(loop);
  } else if (line === "stop") {
    running = false;
    setImmediate(() => process.stdout.write(commits + "\\n"));
  } else if (line === "one") {
    commit();
    process.stdout.write(commits + "\\n");
  } else if (line === "quit") {
    db.close();
    process.exit(0);
  }
});
`;

const BUSY_ROWS = 8192;

interface Writer {
  readonly pid: number;
  /** Sends a line and resolves with the writer's reply (the commit count). */
  readonly ask: (command: "one" | "stop") => Promise<number>;
  readonly go: () => void;
  readonly quit: () => Promise<void>;
}

/** A 32 MB WAL database in an install's layout, held open by a writer process this test spawned. */
const withBusySource = Effect.fn("import.withBusySource")(function* () {
  const home = makeHome("bdcode-import-busy-");
  const userdata = NodePath.join(home, "userdata");
  NodeFS.mkdirSync(userdata);
  const databasePath = NodePath.join(userdata, "statev2.sqlite");
  const database = new NodeSqlite.DatabaseSync(databasePath);
  database.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE ledger(seq INTEGER PRIMARY KEY, tag INTEGER NOT NULL DEFAULT 0, blob BLOB); CREATE TABLE meta(k INTEGER PRIMARY KEY, tx INTEGER NOT NULL); INSERT INTO meta VALUES (1, 0); CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY); INSERT INTO orchestration_v2_projection_threads VALUES ('thread-1'), ('thread-2'), ('thread-3')",
  );
  const insert = database.prepare("INSERT INTO ledger(seq, blob) VALUES (?, zeroblob(4000))");
  database.exec("BEGIN");
  for (let seq = 1; seq <= BUSY_ROWS; seq += 1) insert.run(seq);
  database.exec("COMMIT");
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  database.close();

  const script = NodePath.join(home, "writer.mjs");
  write(script, WRITER);
  const child = NodeChildProcess.spawn(
    process.execPath,
    [script, databasePath, String(BUSY_ROWS)],
    {
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const replies: Array<(count: number) => void> = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      replies.shift()?.(Number(line));
    }
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      // The PID this test spawned, and no other.
      if (child.exitCode === null) child.kill("SIGKILL");
    }),
  );
  const ask = (command: "one" | "stop") =>
    new Promise<number>((resolve) => {
      replies.push(resolve);
      child.stdin.write(`${command}\n`);
    });
  const writer: Writer = {
    pid: child.pid ?? -1,
    ask,
    go: () => void child.stdin.write("go\n"),
    quit: async () => {
      if (child.exitCode !== null) return;
      child.stdin.write("quit\n");
      await exited;
    },
  };
  // One commit puts frames in the log, as a running server's does, so the import takes the backup.
  assert.strictEqual(yield* Effect.promise(() => ask("one")), 1);
  return { home, userdata, databasePath, writer };
});

/** The checksum of a copy: integrity, and SUM(tag) against the counter every commit bumps with it. */
const checksum = (path: string) =>
  Effect.sync(() => {
    const database = new NodeSqlite.DatabaseSync(path, { readOnly: true });
    try {
      return {
        integrity: String(database.prepare("PRAGMA integrity_check").get()?.integrity_check),
        sum: Number(database.prepare("SELECT SUM(tag) AS sum FROM ledger").get()?.sum),
        tx: Number(database.prepare("SELECT tx FROM meta WHERE k = 1").get()?.tx),
      };
    } finally {
      database.close();
    }
  });

/** The parts of userdata the import must copy, and the parts it must leave alone. */
const populateUserdata = (home: string) => {
  const userdata = NodePath.join(home, "userdata");
  write(NodePath.join(userdata, "attachments", "a", "note.txt"), "attached");
  write(NodePath.join(userdata, "themes", "dusk.json"), '{"name":"Dusk"}');
  write(NodePath.join(userdata, "settings.json"), '{"defaultTheme":"dusk"}\n');
  write(NodePath.join(userdata, "keybindings.json"), '{"keybindings":[]}\n');
  write(NodePath.join(userdata, "environment-id"), "source-environment");
  write(NodePath.join(userdata, "server-runtime.json"), '{"pid":1}');
  write(NodePath.join(userdata, "mtls", "ca.pem"), "ca");
  write(NodePath.join(userdata, "logs", "server.log"), "log");
  write(NodePath.join(userdata, "browser-artifacts", "profile"), "cache");
  write(NodePath.join(userdata, "secrets", "provider-key.bin"), "secret");
  // A link into the source's live data must not come across as a link into that data.
  write(NodePath.join(home, "live", "blob.bin"), "live");
  NodeFS.symlinkSync(
    NodePath.join(home, "live", "blob.bin"),
    NodePath.join(userdata, "attachments", "linked.bin"),
  );
};

describe("bdcode import", () => {
  it.effect(
    "copies the database with its write-ahead log, projects, threads and scheduled tasks, attachments, themes, settings and keybindings, and nothing else",
    () =>
      withLiveDatabase(({ home, database }) =>
        Effect.gen(function* () {
          populateUserdata(home);
          const before = yield* snapshot(home);
          const destination = makeHome("bdcode-import-destination-");

          yield* runCli(["import", "--from", home, "--base-dir", destination]);

          const userdata = NodePath.join(destination, "userdata");
          const hold = NodePath.join(userdata, IMPORT_HOLD_FILE);
          // Listed before the copy is opened: a read-only open leaves its own -wal and -shm beside it.
          assert.deepEqual(yield* listFiles(userdata), [
            NodePath.join("attachments", "a", "note.txt"),
            NodePath.join("attachments", "linked.bin"),
            IMPORT_SNAPSHOT_FILE,
            IMPORT_HOLD_FILE,
            "keybindings.json",
            "settings.json",
            "statev2.sqlite",
            NodePath.join("themes", "dusk.json"),
          ]);
          const copied = NodePath.join(userdata, "statev2.sqlite");
          assert.equal(yield* countRows(copied), 3);
          for (const [table, count] of [
            ["projection_projects", 2],
            ["orchestration_v2_projection_threads", 4],
            ["scheduled_tasks", 3],
          ] as const)
            assert.equal(yield* countRows(copied, table), count, table);
          assert.isFalse(
            NodeFS.lstatSync(NodePath.join(userdata, "attachments", "linked.bin")).isSymbolicLink(),
          );
          assert.equal(
            NodeFS.readFileSync(NodePath.join(userdata, "attachments", "linked.bin"), "utf8"),
            "live",
          );
          assert.equal(
            NodeFS.readFileSync(NodePath.join(userdata, "settings.json"), "utf8"),
            '{"defaultTheme":"dusk"}\n',
          );
          assert.deepEqual(yield* snapshot(home), before);
          assert.equal(
            Number(database.prepare("SELECT COUNT(*) AS count FROM threads").get()?.count),
            3,
          );
          // The hold storage cleanup reads is the one the import wrote, and it names the source.
          assert.strictEqual(yield* importedHoldFile(copied), hold);
          assert.include(NodeFS.readFileSync(hold, "utf8"), `Imported from ${home} on `);
          const printed = yield* output;
          assert.include(printed, `Copied ${home} into ${destination}:`);
          assert.include(printed, "userdata/statev2.sqlite");
          assert.include(
            printed,
            `checkpoint refs and worktrees until ${hold} is deleted. Delete it once ${home} is retired.`,
          );
          assert.include(printed, "Pass --with-secrets");
          assert.include(printed, "Counted the copy's rows inside the same snapshot in");
          // The record beside the copy counts the rows the log carries (thread-4, task-3), which
          // only a read of the database sees, and nothing that is not there.
          const record = yield* readSnapshot(userdata);
          assert.strictEqual(record.method, "backup");
          assert.deepStrictEqual(
            {
              projects: record.tables.projects,
              threads: record.tables.threads,
              tasks: record.tables.scheduledTasks,
              messages: record.tables.messages,
            },
            { projects: 2, threads: 4, tasks: 3, messages: null },
          );
          assert.strictEqual(record.source, NodePath.join(home, "userdata", "statev2.sqlite"));
          assert.strictEqual(record.copied.bytes > 0, true);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect("copies secrets only with --with-secrets", () =>
    withLiveDatabase(({ home }) =>
      Effect.gen(function* () {
        populateUserdata(home);
        const destination = makeHome("bdcode-import-destination-");

        yield* runCli(["import", "--from", home, "--base-dir", destination, "--with-secrets"]);

        assert.equal(
          NodeFS.readFileSync(
            NodePath.join(destination, "userdata", "secrets", "provider-key.bin"),
            "utf8",
          ),
          "secret",
        );
        assert.isFalse(yield* pathExists(NodePath.join(destination, "userdata", "logs")));
        const printed = yield* output;
        assert.include(printed, "userdata/secrets/");
        expect(printed).not.toContain("Pass --with-secrets");
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("copies an older state.sqlite as it is, with its write-ahead log", () =>
    Effect.gen(function* () {
      const home = makeHome("bdcode-import-legacy-");
      NodeFS.mkdirSync(NodePath.join(home, "userdata"));
      const source = new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata", "state.sqlite"));
      source.exec("PRAGMA journal_mode=WAL; CREATE TABLE threads(id INTEGER PRIMARY KEY)");
      source.exec("INSERT INTO threads VALUES (1)");
      source.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      source.exec("INSERT INTO threads VALUES (2)");
      const destination = makeHome("bdcode-import-destination-");

      try {
        yield* runCli(["import", "--from", home, "--base-dir", destination]);
        const userdata = NodePath.join(destination, "userdata");
        assert.isFalse(yield* pathExists(NodePath.join(userdata, "statev2.sqlite")));
        assert.equal(yield* countRows(NodePath.join(userdata, "state.sqlite")), 2);
        assert.isTrue(yield* pathExists(NodePath.join(userdata, "state.sqlite-wal")));
      } finally {
        source.close();
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses a source without a database and says what to point --from at", () =>
    Effect.gen(function* () {
      const home = makeHome("bdcode-import-empty-");
      write(NodePath.join(home, "userdata", "settings.json"), "{}");
      const destination = makeHome("bdcode-import-destination-");

      const failure = yield* runCli(["import", "--from", home, "--base-dir", destination]).pipe(
        Effect.flip,
      );

      assert.instanceOf(failure, ImportSourceWithoutDatabaseError);
      assert.include(failure.message, `No database in ${home}`);
      assert.include(failure.message, "userdata/statev2.sqlite");
      assert.isFalse(yield* pathExists(NodePath.join(destination, "userdata")));
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses a destination that already holds a database", () =>
    Effect.gen(function* () {
      const home = makeHome("bdcode-import-source-");
      NodeFS.mkdirSync(NodePath.join(home, "userdata"));
      const source = new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata", "statev2.sqlite"));
      source.exec("CREATE TABLE threads(id INTEGER PRIMARY KEY)");
      source.close();
      const destination = makeHome("bdcode-import-destination-");
      write(
        NodePath.join(destination, "userdata", "statev2.sqlite"),
        NodeFS.readFileSync(NodePath.join(home, "userdata", "statev2.sqlite")),
      );

      const failure = yield* runCli(["import", "--from", home, "--base-dir", destination]).pipe(
        Effect.flip,
      );

      assert.instanceOf(failure, ImportDestinationInUseError);
      assert.include(failure.message, NodePath.join(destination, "userdata", "statev2.sqlite"));
      assert.include(failure.message, "move that database aside");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses a source that is the destination", () =>
    Effect.gen(function* () {
      const home = makeHome("bdcode-import-same-");

      const failure = yield* runCli(["import", "--from", home, "--base-dir", home]).pipe(
        Effect.flip,
      );

      assert.instanceOf(failure, ImportSameFolderError);
      assert.include(failure.message, "is the destination itself");
      assert.isFalse(yield* pathExists(NodePath.join(home, "userdata")));
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("help names BDCODE_HOME and says what --with-secrets includes", () =>
    Effect.gen(function* () {
      yield* runCli(["import", "--help"]);

      const help = yield* output;
      assert.include(help, "bdcode import [flags]");
      assert.include(help, BD_IDENTITY.homeEnv);
      assert.include(help, "BDCODE_HOME is accepted");
      assert.include(help, "userdata/secrets");
      assert.include(help, "OAuth tokens");
    }).pipe(Effect.provide(testLayer)),
  );
  it.effect("leaves a closed source byte-for-byte as it was: no sidecar file appears", () =>
    Effect.gen(function* () {
      const source = makeHome("bdcode-import-closed-");
      NodeFS.mkdirSync(NodePath.join(source, "userdata"));
      const database = new NodeSqlite.DatabaseSync(
        NodePath.join(source, "userdata", "statev2.sqlite"),
      );
      database.exec("PRAGMA journal_mode=WAL; CREATE TABLE threads(id INTEGER PRIMARY KEY)");
      database.exec("INSERT INTO threads VALUES (1), (2)");
      database.close();
      populateUserdata(source);
      const before = yield* snapshot(source);
      const destination = makeHome("bdcode-import-destination-");

      yield* runCli(["import", "--from", source, "--base-dir", destination]);

      assert.deepEqual(yield* snapshot(source), before);
      assert.equal(yield* countRows(NodePath.join(destination, "userdata", "statev2.sqlite")), 2);
      // A byte copy counts the copy it made, and says so; the source was never opened.
      const record = yield* readSnapshot(NodePath.join(destination, "userdata"));
      assert.strictEqual(record.method, "file-copy");
      assert.isNull(record.tables.threads);
    }).pipe(Effect.provide(testLayer)),
  );
  it.live(
    "copies a database a running server writes to: as of one moment, under continuous writes, and changing no byte of the source itself",
    () =>
      Effect.gen(function* () {
        const { home, databasePath, writer } = yield* withBusySource();
        yield* Effect.addFinalizer(() => Effect.promise(() => writer.quit()));

        // The writer idle: one commit's frames sit in the log. The copy carries them, and the
        // source's database and log files are byte for byte what they were (the WAL index is
        // transient and left out, as the writer's open connection rewrites it).
        const before = yield* snapshot(home);
        const idle = makeHome("bdcode-import-destination-");
        yield* runCli(["import", "--from", home, "--base-dir", idle]);
        const idleCopy = yield* checksum(NodePath.join(idle, "userdata", "statev2.sqlite"));
        assert.strictEqual(idleCopy.integrity, "ok");
        assert.deepStrictEqual(
          { sum: idleCopy.sum, tx: idleCopy.tx },
          { sum: 1, tx: 1 },
          "the copy is the source as of its one commit, log frames included",
        );
        assert.deepEqual(yield* snapshot(home), before);

        // The writer committing once per event-loop turn, many times a second, for the whole copy.
        const walBefore = NodeFS.statSync(`${databasePath}-wal`).size;
        writer.go();
        const busy = makeHome("bdcode-import-destination-");
        yield* runCli(["import", "--from", home, "--base-dir", busy]);
        const commits = yield* Effect.promise(() => writer.ask("stop"));
        const walAfter = NodeFS.statSync(`${databasePath}-wal`).size;
        assert.isAbove(commits, 1, "the writer committed while the copy ran");
        const busyCopy = yield* checksum(NodePath.join(busy, "userdata", "statev2.sqlite"));
        const source = yield* checksum(databasePath);
        yield* Effect.sync(() =>
          process.stdout.write(
            `\n[busy copy] writer commits while the copy ran: ${commits - 1}; the copy is as of tx ${busyCopy.tx}; the source's -wal: ${walBefore} to ${walAfter} bytes\n`,
          ),
        );
        assert.strictEqual(busyCopy.integrity, "ok");
        assert.strictEqual(busyCopy.sum, busyCopy.tx, "one moment, not a torn copy");
        assert.isAbove(busyCopy.tx, 1, "the copy is later than the idle one");
        assert.isAtMost(busyCopy.tx, source.tx, "and no later than the source");
        // The source holds the writer's commits and nothing else: the import wrote no byte of it.
        assert.strictEqual(source.integrity, "ok");
        assert.deepStrictEqual({ sum: source.sum, tx: source.tx }, { sum: commits, tx: commits });
        // The record the import leaves is the copy's own row count, taken inside the read
        // transaction whose snapshot the backup copied: not the source's before (the writer had
        // committed once, then went on), nor the source's now.
        const record = yield* readSnapshot(NodePath.join(busy, "userdata"));
        const copyThreads = yield* countRows(
          NodePath.join(busy, "userdata", "statev2.sqlite"),
          "orchestration_v2_projection_threads",
        );
        const sourceThreads = yield* countRows(databasePath, "orchestration_v2_projection_threads");
        assert.strictEqual(record.method, "backup");
        assert.strictEqual(record.tables.threads, copyThreads, "the record is the copy's");
        assert.isAbove(record.tables.threads ?? 0, 4, "later than the source's first commit");
        assert.isBelow(record.tables.threads ?? 0, sourceThreads, "earlier than the source's now");
        assert.strictEqual(record.migrations.applied.length, 0);
        const printed = yield* output;
        assert.match(
          printed,
          /Copying statev2\.sqlite: \d+ pages \([\d.]+ [KMG]B\) as of \d{4}-\d{2}-\d{2}T[^,]+, in one step/,
        );
        assert.include(printed, "The copy held one read snapshot on the source");
      }).pipe(Effect.provide(testLayer)),
  );
  it.live("stops a copy that exceeds --copy-timeout, with the numbers and the way forward", () =>
    Effect.gen(function* () {
      const { home, writer } = yield* withBusySource();
      yield* Effect.addFinalizer(() => Effect.promise(() => writer.quit()));
      const destination = makeHome("bdcode-import-destination-");

      const failure = yield* runCli([
        "import",
        "--from",
        home,
        "--base-dir",
        destination,
        "--copy-timeout",
        "1 millis",
      ]).pipe(Effect.flip);

      assert.instanceOf(failure, ImportCopyTimeoutError);
      assert.include(
        failure.message,
        `${NodePath.join(home, "userdata", "statev2.sqlite")} did not finish within ${Duration.format(Duration.millis(1))}: 0 B of 32.1 MB copied`,
      );
      assert.include(failure.message, "Nothing under the source was changed. Stop the server");
      // The partial copy is gone; the hold and the folder are what a rerun finds.
      assert.isFalse(yield* pathExists(NodePath.join(destination, "userdata", "statev2.sqlite")));
      assert.isTrue(yield* pathExists(NodePath.join(destination, "userdata", IMPORT_HOLD_FILE)));
    }).pipe(Effect.provide(testLayer)),
  );
  it.effect("help names --copy-timeout and what the copy holds", () =>
    Effect.gen(function* () {
      yield* runCli(["import", "--help"]);
      const help = yield* output;
      assert.include(help, "--copy-timeout");
      assert.include(help, "read snapshot");
    }).pipe(Effect.provide(testLayer)),
  );
});
