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
import { BD_IDENTITY } from "@bdcode/kit/rebrand/identity";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { expect } from "vite-plus/test";

import { makeCli } from "../binCli.ts";
import { IMPORT_HOLD_FILE, importedHoldFile } from "../bd/checkpointProtection.ts";
import {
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
      assert.include(help, "T3CODE_HOME is accepted");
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
    }).pipe(Effect.provide(testLayer)),
  );
});
