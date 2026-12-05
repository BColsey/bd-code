// @effect-diagnostics nodeBuiltinImport:off -- The fixture is a real-schema SQLite file built by the migrations, and the stubs are plain Node scripts written to a temporary folder.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as Schema from "effect/Schema";
import * as TestConsole from "effect/testing/TestConsole";
// @effect-diagnostics nodeBuiltinImport:off -- the fixture is a file the stubs and scripts read
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { runMigrations } from "../../persistence/Migrations.ts";
import PeerLinks from "../../persistence/Migrations/070_PeerLinks.ts";

/**
 * A T3 Code install as the live one is: the 0.0.46 preview's history (ids 1 to 60 and its
 * 61_PeerLinks), two projects, three threads with messages and attachments, two provider instances
 * in settings.json, a signing key, two sessions, and three scheduled tasks of which two are enabled.
 */
export const PREVIEW_TASKS = {
  enabled: ["task-briefing", "task-digest"],
  disabled: ["task-prune"],
} as const;

export interface PreviewInstall {
  readonly home: string;
  readonly userdata: string;
  readonly database: string;
}

const T = "2026-12-01T00:00:00.000Z";
const encodeSettings = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Fills every NOT NULL column without a default, so the fixture survives the schema up to 61. */
export const insertMinimum = (
  database: NodeSqlite.DatabaseSync,
  table: string,
  values: Readonly<Record<string, string | number | null>>,
) => {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    readonly name: string;
    readonly notnull: number;
    readonly dflt_value: string | null;
    readonly pk: number;
    readonly type: string;
  }>;
  const row: Record<string, string | number | null> = { ...values };
  for (const column of columns) {
    if (
      column.name in row ||
      column.notnull !== 1 ||
      column.dflt_value !== null ||
      column.pk !== 0
    ) {
      continue;
    }
    const type = column.type.toUpperCase();
    row[column.name] = type.includes("INT")
      ? 0
      : column.name.endsWith("_json") || type.includes("JSON")
        ? "{}"
        : column.name.endsWith("_at")
          ? T
          : `x-${column.name}`;
  }
  const names = Object.keys(row);
  database
    .prepare(
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    )
    .run(...names.map((name) => row[name]!));
};

export const makePreviewInstall = Effect.fn("cutoverTestKit.makePreviewInstall")(function* (
  root: string,
) {
  const home = NodePath.join(root, "old-install");
  const userdata = NodePath.join(home, "userdata");
  const database = NodePath.join(userdata, "statev2.sqlite");
  NodeFS.mkdirSync(NodePath.join(userdata, "attachments"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(userdata, "secrets"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(userdata, "logs"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(userdata, "attachments", "a1.bin"), "attachment one");
  NodeFS.writeFileSync(NodePath.join(userdata, "attachments", "a2.bin"), "attachment two");
  NodeFS.writeFileSync(
    NodePath.join(userdata, "settings.json"),
    encodeSettings({
      theme: "dark",
      providerInstances: { codex: { driver: "codex" }, pi: { driver: "pi" } },
      // A saved SSH device host: an ordinary start probes it with `ssh -G` at construction (DeviceService.make).
      deviceHosts: [{ id: "lab", label: "Lab machine", target: "ben@lab" }],
    }),
  );
  NodeFS.writeFileSync(NodePath.join(userdata, "keybindings.json"), "[]");
  NodeFS.writeFileSync(NodePath.join(userdata, "secrets", "server-signing-key.bin"), "signing key");
  NodeFS.writeFileSync(NodePath.join(userdata, "secrets", "codex-api-key.bin"), "api key");
  NodeFS.writeFileSync(NodePath.join(userdata, "logs", "server.log"), "not copied");
  NodeFS.writeFileSync(NodePath.join(userdata, "environment-id"), "env-old");

  yield* Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 60 });
    yield* Migrator.make({})({ loader: Migrator.fromRecord({ "61_PeerLinks": PeerLinks }) });
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: database })), Effect.scoped);

  const db = new NodeSqlite.DatabaseSync(database);
  try {
    for (const projectId of ["project-1", "project-2"]) {
      insertMinimum(db, "projection_projects", {
        project_id: projectId,
        workspace_root: `/repos/${projectId}`,
      });
    }
    for (const threadId of ["thread-1", "thread-2", "thread-3"]) {
      insertMinimum(db, "orchestration_v2_projection_threads", {
        thread_id: threadId,
        project_id: threadId === "thread-3" ? "project-2" : "project-1",
      });
      insertMinimum(db, "projection_thread_messages", {
        message_id: `${threadId}-m1`,
        thread_id: threadId,
        role: "user",
        text: `message one of ${threadId}`,
      });
      insertMinimum(db, "projection_thread_messages", {
        message_id: `${threadId}-m2`,
        thread_id: threadId,
        role: "assistant",
        text: `message two of ${threadId}`,
        attachments_json: '[{"name":"a1.bin"}]',
      });
      for (const messageId of ["m1", "m2", "m3"]) {
        insertMinimum(db, "orchestration_v2_projection_messages", {
          message_id: `${threadId}-${messageId}`,
          thread_id: threadId,
          role: messageId === "m1" ? "user" : "assistant",
        });
      }
    }
    const task = (taskId: string, enabled: number, nextRunAt: string | null) =>
      insertMinimum(db, "scheduled_tasks", {
        task_id: taskId,
        enabled,
        next_run_at: nextRunAt,
        schedule_json: '{"type":"interval","everyMs":3600000}',
        project_id: "project-1",
      });
    // Past, so the task is overdue whenever the tests run, as the live install's were at the cutover.
    task(PREVIEW_TASKS.enabled[0], 1, "2026-12-01T09:00:00.000Z");
    task(PREVIEW_TASKS.enabled[1], 1, null);
    task(PREVIEW_TASKS.disabled[0], 0, null);
    for (const sessionId of ["session-1", "session-2"]) {
      insertMinimum(db, "auth_sessions", { session_id: sessionId });
    }
    // The fixture is the preview's history, so the first BD Code start has migrations 61 to 70 to run.
    const [latest] = db.prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations").all();
    assert.strictEqual(Number(latest?.id), 61);
    const tasks = db
      .prepare("SELECT COUNT(*) AS count, SUM(enabled) AS enabled FROM scheduled_tasks")
      .get();
    assert.deepStrictEqual(
      { count: Number(tasks?.count), enabled: Number(tasks?.enabled) },
      { count: 3, enabled: 2 },
    );
  } finally {
    db.close();
  }
  return { home, userdata, database } satisfies PreviewInstall;
});

/** What `bdcode service install` writes (BOOT_SERVICE_UNIT_FILE in apps/server/src/cloud/bootService.ts). */
export const BD_UNIT = "bdcode.service";

/**
 * A stand-in for the installed `bdcode`: records its argv and does enough of each command; its
 * shebang is this node, as the containment's PATH holds nothing else. With --inert (or
 * BDCODE_INERT=1) it logs the mode's lines and writes a self-test ledger like the real server,
 * unless a `serve-not-inert` marker beside it makes it ignore the mode.
 */
/** The checkout's snapshot module, which the stub's import reads its record with, as the real one does. */
const SNAPSHOT_MODULE = NodePath.resolve(
  NodePath.join(import.meta.dirname, "..", "..", "..", "..", "..", "bd", "cutover", "snapshot.ts"),
);

const BDCODE_STUB = `#!${process.execPath}
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
const here = dirname(fileURLToPath(import.meta.url));
const [command, ...rest] = process.argv.slice(2);
const record = (entry) => appendFileSync(join(here, "bdcode.log"), JSON.stringify(entry) + "\\n");
record([command, ...rest]);
const flag = (name) => { const i = rest.indexOf(name); return i === -1 ? undefined : rest[i + 1]; };
const file = (name) => join(here, name);
if (command === "--version") { console.log("bdcode v0.0.0-stub"); process.exit(0); }
if (command === "import") {
  if (existsSync(file("import-fail"))) { console.error("stub import failed"); process.exit(1); }
  const from = flag("--from"), baseDir = flag("--base-dir");
  const source = join(from, "userdata"), dest = join(baseDir, "userdata");
  mkdirSync(dest, { recursive: true });
  cpSync(join(source, "statev2.sqlite"), join(dest, "statev2.sqlite"));
  writeFileSync(join(dest, "bd-preserve-imported"), "stub\\n");
  // The record the real import leaves, made the same way (a file copy counts the copy); a marker
  // then makes the copy lose a row, for the rehearsal's fidelity check to catch.
  const { countSnapshot } = await import(pathToFileURL(${JSON.stringify(SNAPSHOT_MODULE)}).href);
  const copied = new DatabaseSync(join(dest, "statev2.sqlite"), { readOnly: true });
  const counts = countSnapshot(copied);
  copied.close();
  if (existsSync(file("import-lose-rows"))) {
    const lost = new DatabaseSync(join(dest, "statev2.sqlite"));
    lost.exec("DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'thread-3'");
    lost.close();
  }
  writeFileSync(join(dest, "bd-import-snapshot.json"), JSON.stringify({ version: 1, method: "file-copy", source: join(source, "statev2.sqlite"), asOf: new Date().toISOString(), copied: { bytes: statSync(join(dest, "statev2.sqlite")).size, millis: 0 }, ...counts }, null, 2));
  for (const name of ["attachments", "themes", "settings.json", "keybindings.json"]) {
    if (existsSync(join(source, name))) cpSync(join(source, name), join(dest, name), { recursive: true });
  }
  if (rest.includes("--with-secrets") && existsSync(join(source, "secrets"))) {
    cpSync(join(source, "secrets"), join(dest, "secrets"), { recursive: true });
  }
  console.log(\`stub import \${from} -> \${baseDir}\`);
  process.exit(0);
}
if (command === "serve") {
  const baseDir = flag("--base-dir"), port = Number(flag("--port"));
  const mode = existsSync(file("serve-exit")) ? "exit" : existsSync(file("serve-no-listen")) ? "no-listen" : "listen";
  process.on("SIGTERM", () => {
    record(["SIGTERM", process.pid]);
    // The interrupt-on-stop hook (BDCODE_INERT_INTERRUPT): the real server logs this once its shutdown reconciliation is written.
    if (process.env["BDCODE_INERT_INTERRUPT"] === "1") console.error("[stub] INFO: V2 orchestration shutdown reconciliation completed { terminalizedRuns: 0, stoppedSessions: 0, closedRequests: 0, retiredEffects: 0, requeuedEffects: 0 }");
    process.exit(0);
  });
  if (mode === "exit") { console.error("stub serve exiting"); process.exit(3); }
  const inert = (rest.includes("--inert") || process.env["BDCODE_INERT"] === "1") && !existsSync(file("serve-not-inert"));
  if (inert) {
    console.error("[stub] WARN: INERT MODE: this BD Code server recovers, resumes and starts nothing, starts no process, leaves loopback for nothing, writes nothing outside its home, and refuses requests that start work. Enabled by flag (stub).");
    console.error("[stub] WARN: Inert mode: the legacy import, runtime recovery, delegated-task recovery, the effect worker and the agent awareness relay are not started.");
    console.error("[stub] INFO: V2 orchestration recovery completed { skipped: 'inert' }");
    const at = new Date().toISOString(), pid = process.pid;
    const entry = (kind, target) => JSON.stringify({ at, pid, phase: "self-test", kind, target, stack: ["at selfTest (stub)"] });
    mkdirSync(join(baseDir, "userdata", "logs"), { recursive: true });
    writeFileSync(join(baseDir, "userdata", "logs", "inert-ledger.jsonl"),
      [entry("process", "true"), entry("filesystem", "/tmp/bd-inert-selftest-x"), entry("network", "example.com:80")].join("\\n") + "\\n");
  }
  const ready = () => {
    writeFileSync(join(baseDir, "userdata", "server-runtime.json"), JSON.stringify({
      version: 1, pid: process.pid, port, origin: \`http://127.0.0.1:\${port}\`, startedAt: new Date().toISOString(),
    }));
    console.log("stub serve ready");
  };
  if (mode === "listen") createServer((_, res) => res.end("ok")).listen(port, "127.0.0.1", ready);
  else ready();
  setInterval(() => {}, 1 << 30);
  await new Promise(() => {});
}
if (command === "service" && rest[0] === "install") {
  const baseDir = flag("--base-dir");
  const env = existsSync(join(baseDir, "service.env")) ? readFileSync(join(baseDir, "service.env"), "utf8") : "";
  const port = Number(/^T3CODE_PORT=(.*)$/m.exec(env)?.[1] ?? "0");
  const host = /^T3CODE_HOST=(.*)$/m.exec(env)?.[1] ?? "127.0.0.1";
  const units = join(here, "units");
  mkdirSync(units, { recursive: true });
  const unit = existsSync(file("bd-unit")) ? readFileSync(file("bd-unit"), "utf8").trim() : "${BD_UNIT}";
  writeFileSync(join(units, unit), "[Service]\\nExec=/versions/t3 __service-launcher\\nEnvironment=T3CODE_HOME=" + baseDir + "\\n");
  const state = JSON.parse(existsSync(file("units.json")) ? readFileSync(file("units.json"), "utf8") : '{"active":{},"enabled":{}}');
  state.active[unit] = true; state.enabled[unit] = true;
  writeFileSync(file("units.json"), JSON.stringify(state));
  // systemd now owns a server: a detached listener that writes the readiness record once listening.
  const child = spawn(process.execPath, [file("listener.mjs"), String(port), host, join(baseDir, "userdata", "server-runtime.json"), file("listener.pid")], { detached: true, stdio: "ignore" });
  child.unref();
  console.log(\`Service installed (stub) on \${host}:\${port}\`);
  process.exit(0);
}
console.error(\`stub: unknown command \${command}\`); process.exit(2);
`;

const LISTENER_STUB = `// The service's server under the stub: listens, then writes the readiness record as the real one does.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const [port, host, statePath, pidFile] = process.argv.slice(2);
writeFileSync(pidFile, String(process.pid));
createServer((_, res) => res.end("ok")).listen(Number(port), host, () => {
  writeFileSync(statePath, JSON.stringify({ version: 1, pid: process.pid, port: Number(port), origin: \`http://\${host}:\${port}\`, startedAt: new Date().toISOString() }));
});
`;

/** A fake `systemctl --user` on PATH: records every call and keeps unit state beside itself. */
const SYSTEMCTL_STUB = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
appendFileSync(join(here, "systemctl.log"), JSON.stringify(args) + "\\n");
const stateFile = join(here, "units.json");
const load = () => existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { active: {}, enabled: {} };
const [flag, verb, ...units] = args;
if (flag !== "--user") { console.error("system manager: not supported by the stub"); process.exit(1); }
const state = load();
const save = () => writeFileSync(stateFile, JSON.stringify(state));
if (verb === "show") {
  const fragment = join(here, "units", units.at(-1));
  console.log(existsSync(fragment) ? fragment : "");
  process.exit(0);
}
if (verb === "is-active") {
  const lines = units.map((unit) => (state.active[unit] ? "active" : "inactive"));
  console.log(lines.join("\\n"));
  process.exit(lines.every((line) => line === "active") ? 0 : 3);
}
if (verb === "stop") { for (const unit of units) state.active[unit] = false; save(); process.exit(0); }
if (verb === "start") {
  for (const unit of units) {
    if (state.enabled[unit] === false) { console.error(\`Unit \${unit} is disabled\`); process.exit(1); }
    state.active[unit] = true;
  }
  save(); process.exit(0);
}
if (verb === "restart") { for (const unit of units) state.active[unit] = true; save(); process.exit(0); }
if (verb === "disable") { for (const unit of units) { state.enabled[unit] = false; state.active[unit] = false; } save(); process.exit(0); }
if (verb === "enable") { for (const unit of units) state.enabled[unit] = true; save(); process.exit(0); }
if (verb === "daemon-reload") process.exit(0);
console.error(\`systemctl stub: unknown \${verb}\`); process.exit(1);
`;

export const OLD_UNIT = "t3code.service";
/** The stub's `service install` writes BD_UNIT unless a test gives it another name, as the cutover's shared-name path needs. */
export const stubBdUnit = (stubs: Stubs, unit: string) =>
  NodeFS.writeFileSync(NodePath.join(stubs.dir, "bd-unit"), unit + "\n");
export const DEPENDENTS = ["hermes-t3-notify.timer", "hermes-t3-briefing.timer"] as const;
export const OLD_UNIT_FILE = `[Unit]
Description=T3 Code server

[Service]
ExecStart=/home/me/.local/share/t3code/versions/0.0.46-preview/t3 serve
Environment=T3CODE_HOME=/home/me/.t3
`;

export interface UnitState {
  readonly active: Record<string, boolean>;
  readonly enabled: Record<string, boolean>;
}

export interface Stubs {
  readonly dir: string;
  readonly bdcode: string;
  readonly unitDir: string;
  readonly systemctlCalls: () => ReadonlyArray<ReadonlyArray<string>>;
  readonly bdcodeCalls: () => ReadonlyArray<ReadonlyArray<string | number>>;
  readonly unitState: () => UnitState;
  readonly setUnitState: (state: UnitState) => void;
  /** Stops the listener the stub's `service install` started, by the PID it recorded at spawn. */
  readonly stopListener: () => void;
}

/** Writes the stubs and the old unit file into `dir`; {@link testLayer} puts `dir` first on PATH. */
export const makeStubs = (dir: string): Stubs => {
  NodeFS.mkdirSync(NodePath.join(dir, "units"), { recursive: true });
  const write = (name: string, contents: string) => {
    NodeFS.writeFileSync(NodePath.join(dir, name), contents);
    NodeFS.chmodSync(NodePath.join(dir, name), 0o755);
  };
  write("bdcode", BDCODE_STUB);
  write("systemctl", SYSTEMCTL_STUB);
  NodeFS.writeFileSync(NodePath.join(dir, "listener.mjs"), LISTENER_STUB);
  NodeFS.writeFileSync(NodePath.join(dir, "units", OLD_UNIT), OLD_UNIT_FILE);
  const readJsonLines = (name: string) =>
    NodeFS.existsSync(NodePath.join(dir, name))
      ? NodeFS.readFileSync(NodePath.join(dir, name), "utf8")
          .trim()
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line))
      : [];
  const statePath = NodePath.join(dir, "units.json");
  return {
    dir,
    bdcode: NodePath.join(dir, "bdcode"),
    unitDir: NodePath.join(dir, "units"),
    systemctlCalls: () => readJsonLines("systemctl.log"),
    bdcodeCalls: () => readJsonLines("bdcode.log"),
    unitState: () =>
      NodeFS.existsSync(statePath)
        ? JSON.parse(NodeFS.readFileSync(statePath, "utf8"))
        : { active: {}, enabled: {} },
    setUnitState: (state) => NodeFS.writeFileSync(statePath, JSON.stringify(state)),
    stopListener: () => {
      const pidFile = NodePath.join(dir, "listener.pid");
      if (!NodeFS.existsSync(pidFile)) return;
      const pid = Number(NodeFS.readFileSync(pidFile, "utf8"));
      try {
        process.kill(pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      NodeFS.rmSync(pidFile);
    },
  };
};

/** The old service and its dependents as this machine has them: the service and one timer active, all enabled. */
export const runningOldUnits = (): UnitState => ({
  active: { [OLD_UNIT]: true, [DEPENDENTS[0]]: true, [DEPENDENTS[1]]: false },
  enabled: { [OLD_UNIT]: true, [DEPENDENTS[0]]: true, [DEPENDENTS[1]]: true },
});

/** Everything the scripts need: the stubs first on PATH, an empty environment otherwise, a fake home, captured output. */
export const testLayer = (stubs: Stubs, homeDir: string) =>
  Layer.mergeAll(
    NodeServices.layer,
    NetService.layer,
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
    Layer.fresh(TestConsole.layer),
    Layer.succeed(HostProcess.Environment, { PATH: `${stubs.dir}:${process.env["PATH"] ?? ""}` }),
    Layer.succeed(HostProcess.HomeDirectory, homeDir),
  );

export const output = Effect.map(TestConsole.logLines, (lines) => lines.join("\n"));

/** Digests of every file under a folder, to show the source is byte for byte what it was. */
export const snapshot = (root: string) => {
  const entries = new Array<[string, string]>();
  const walk = (directory: string) => {
    for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = NodePath.join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        entries.push([NodePath.relative(root, path), NodeFS.readFileSync(path).toString("base64")]);
    }
  };
  walk(root);
  return entries;
};

export const exists = (path: string) => NodeFS.existsSync(path);

export const readText = (path: string) => NodeFS.readFileSync(path, "utf8");

export const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export const countEnabledTasks = (database: string) => {
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    const [row] = db
      .prepare("SELECT COUNT(*) AS count FROM scheduled_tasks WHERE enabled = 1")
      .all();
    return Number(row?.count);
  } finally {
    db.close();
  }
};
