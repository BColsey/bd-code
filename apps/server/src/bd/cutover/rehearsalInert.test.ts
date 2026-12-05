// @effect-diagnostics nodeBuiltinImport:off -- The fixture and the stubs live in temporary folders the test creates and removes; the server is started only on a home the test made, on a loopback port it chose.
import { assert, describe, it } from "@effect/vitest";
import { Command } from "effect/cli";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { runProcess } from "@bdcode/kit/cutover/common";
import { rehearseCommand } from "@bdcode/kit/cutover/rehearse";
import { INERT_LOG_LINE, LEDGER_FILE, readLedgerFile } from "@bdcode/kit/inert/shared";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";

import {
  awaitLog,
  EGRESS_HOOK,
  RealServerError,
  firedSignal,
  listen,
  NODE_DIR,
  startRealServer,
  stubCalls,
  writeProviderStub,
  writeRealCli,
} from "./realServerKit.ts";
import { insertMinimum, makePreviewInstall, makeStubs, output } from "./testKit.ts";

const run = (args: ReadonlyArray<string>) =>
  Command.runWith(rehearseCommand, { version: "0.0.0" })([...args]);

/** The preview install with the state that would make a live server carry work on. */
const withFixture = Effect.fn("inertRehearsal.withFixture")(function* () {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-inert-rehearsal-"));
  const home = NodePath.join(root, "home");
  NodeFS.mkdirSync(home);
  const install = yield* makePreviewInstall(root);
  const stubs = makeStubs(NodePath.join(root, "stubs"));
  const fired = yield* Effect.promise(() => firedSignal());
  const peer = yield* Effect.promise(() => listen());
  const forge = yield* Effect.promise(() => listen());
  writeProviderStub(stubs.dir, "codex", fired.port);
  const realCli = writeRealCli(stubs.dir);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      peer.close();
      forge.close();
      fired.close();
      NodeFS.rmSync(root, { recursive: true, force: true });
    }),
  );
  return { root, home, install, stubs, fired, peer, forge, realCli };
});

const PAST = "2026-12-01T00:00:00.000Z";

/** A due interval task, an enabled webhook task, a pull request link and a peer link to the stub. */
const addStoredWork = (install: { readonly database: string }, peer: { readonly port: number }) => {
  const db = new NodeSqlite.DatabaseSync(install.database);
  try {
    db.exec("BEGIN");
    db.prepare("UPDATE scheduled_tasks SET next_run_at = ? WHERE task_id = 'task-briefing'").run(
      PAST,
    );
    insertMinimum(db, "scheduled_tasks", {
      task_id: "task-webhook",
      enabled: 1,
      next_run_at: null,
      schedule_json: '{"type":"webhook"}',
      project_id: "project-1",
    });
    insertMinimum(db, "projection_thread_pull_requests", {
      thread_id: "thread-1",
      host: "github.com",
      repository: "bd-code/example",
      number: 7,
      url: "https://github.com/bd-code/example/pull/7",
      source: "agent",
      linked_at: PAST,
    });
    insertMinimum(db, "peer_environment_links", {
      environment_id: "peer-stub",
      secret_name: "peer-link-token",
      label: "The other machine",
      urls_json: JSON.stringify([`http://127.0.0.1:${peer.port}`]),
      access: "full",
      linked_at: PAST,
      expires_at: "2099-01-01T00:00:00.000Z",
    });
    db.exec("COMMIT");
  } finally {
    db.close();
  }
};

const readCopy = (home: string) => {
  const database = NodePath.join(home, "userdata", "statev2.sqlite");
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    const latest = Number(
      db.prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations").get()?.id,
    );
    const tasks = db
      .prepare(
        "SELECT task_id, enabled, next_run_at, last_run_at, last_run_status, last_run_error FROM scheduled_tasks ORDER BY task_id",
      )
      .all();
    const threads = Number(
      db.prepare("SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads").get()?.count,
    );
    const runs = Number(
      db.prepare("SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs").get()?.count,
    );
    const links = Number(
      db.prepare("SELECT COUNT(*) AS count FROM peer_environment_links").get()?.count,
    );
    return { latest, tasks, runs, links, threads };
  } finally {
    db.close();
  }
};

const post = (port: number, path: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const request = NodeHttp.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { "content-type": "application/json" },
      },
      (response) => {
        response.resume();
        response.once("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.once("error", reject);
    request.end("{}");
  });

const freePort = (): Promise<number> => {
  const server = NodeHttp.createServer();
  return new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
};

/** The server's own environment under the rehearsal's containment, with the stubs reachable or not. */
const serverEnv = (home: string, path: string, extra: Readonly<Record<string, string>> = {}) => ({
  PATH: path,
  HOME: NodePath.join(home, "containment", "home"),
  TMPDIR: NodePath.join(home, "containment", "tmp"),
  XDG_CACHE_HOME: NodePath.join(home, "containment", "home", ".cache"),
  LANG: "C.UTF-8",
  ...extra,
});

// The real CLI needs this process's node on PATH and nothing else from the layer but the spawner
// and a home; the rehearsal's own checks run against the fixture's folders.
const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
  Layer.fresh(TestConsole.layer),
  Layer.succeed(HostProcess.Environment, { PATH: `${NODE_DIR}:/usr/bin:/bin` }),
  Layer.succeed(HostProcess.HomeDirectory, NodeOS.tmpdir()),
);

describe("the cutover rehearsal against the real server", () => {
  it.live(
    "in the inert mode the copy is migrated and served, nothing fires, a write is refused, and the report proves it",
    () =>
      Effect.scoped(
        withFixture().pipe(
          Effect.flatMap((fixture) =>
            Effect.gen(function* () {
              addStoredWork(fixture.install, fixture.peer);
              const scratch = NodePath.join(fixture.home, "scratch");
              yield* run([
                "--bdcode",
                fixture.realCli,
                "--from",
                fixture.install.home,
                "--scratch",
                scratch,
                "--keep",
                "--timeout",
                "5 minutes",
              ]);
              const printed = yield* output;

              // The report proves the mode: guards proven, nothing refused, recovery skipped, no worker ran.
              assert.include(printed, "Inert: yes.");
              assert.include(printed, "Refused while the server ran: nothing.");
              assert.match(printed, /Inert mode: guards proven at start by \d+ refusals/);
              assert.include(printed, "Sentinel outside the scratch home:");
              assert.include(printed, "3 disabled (task-briefing, task-digest, task-webhook)");
              assert.include(printed, "1 peer links removed (peer-stub)");
              assert.include(printed, "Left as they are: 0 runs in flight and 0 queued");
              assert.notInclude(printed, "WARNING");
              assert.include(printed, `Migrations: 61 applied, latest 61_PeerLinks -> `);

              // Nothing reached the stubs: no provider executable was started, no peer or forge was contacted.
              assert.deepStrictEqual(stubCalls(fixture.stubs.dir, "codex"), []);
              assert.strictEqual(fixture.peer.connections(), 0);
              assert.strictEqual(fixture.forge.connections(), 0);

              // The copy is migrated, its tasks are disabled, the due task is still due, and no run exists.
              const copy = readCopy(scratch);
              assert.isTrue(copy.latest > 61, `latest migration ${copy.latest}`);
              assert.strictEqual(copy.runs, 0);
              assert.strictEqual(copy.links, 0);
              const briefing = copy.tasks.find((task) => task.task_id === "task-briefing");
              assert.strictEqual(briefing?.enabled, 0);
              assert.strictEqual(
                briefing?.next_run_at,
                PAST,
                "the due task is still due: nothing dispatched it",
              );
              assert.strictEqual(briefing?.last_run_at, null);
              assert.strictEqual(copy.threads, 3, "no thread was created for a task");
              assert.isTrue(copy.tasks.every((task) => task.enabled === 0));

              // The ledger: self-tests of every guard, nothing while running; the log: the mode announced.
              const ledger = readLedgerFile(
                NodeFS.readFileSync(
                  NodePath.join(scratch, "userdata", "logs", LEDGER_FILE),
                  "utf8",
                ),
              );
              const kinds = new Set(ledger.map((entry) => entry.kind));
              assert.includeDeepMembers([...kinds], ["process", "filesystem", "network"]);
              assert.isTrue(ledger.every((entry) => entry.phase === "self-test"));
              const log = NodeFS.readFileSync(
                NodePath.join(scratch, "rehearse-server.log"),
                "utf8",
              );
              assert.include(log, INERT_LOG_LINE);
              assert.include(log, "skipped: 'inert'");
              assert.include(log, "BD Code server is ready");

              // A client on the kept copy: the welcome carries the banner, and a write is refused.
              NodeFS.rmSync(NodePath.join(scratch, "bd-inert-home"));
              const port = yield* Effect.promise(freePort);
              NodeFS.mkdirSync(NodePath.join(scratch, "containment", "home"), { recursive: true });
              NodeFS.mkdirSync(NodePath.join(scratch, "containment", "tmp"), { recursive: true });
              const logPath = NodePath.join(scratch, "second-start.log");
              const server = yield* startRealServer({
                args: [
                  "serve",
                  "--base-dir",
                  scratch,
                  "--host",
                  "127.0.0.1",
                  "--port",
                  String(port),
                  "--inert",
                ],
                cwd: scratch,
                env: serverEnv(scratch, NODE_DIR),
                logPath,
              });
              yield* Effect.addFinalizer(() => server.stop);
              yield* awaitLog({
                logPath,
                text: "BD Code server is ready",
                server,
                timeout: Duration.seconds(90),
              });
              assert.strictEqual(yield* Effect.promise(() => post(port, "/rpc")), 403);
              assert.strictEqual(yield* Effect.promise(() => post(port, "/api/settings")), 403);
              yield* server.stop;
              assert.isTrue(Exit.isSuccess(yield* Effect.exit(server.exited)));
            }),
          ),
        ),
      ).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "without the mode the same copy fires the due task and starts the provider, and the stubs show what else reached out",
    () =>
      Effect.scoped(
        withFixture().pipe(
          Effect.flatMap((fixture) =>
            Effect.gen(function* () {
              addStoredWork(fixture.install, fixture.peer);
              // A fresh copy through the real import, nothing neutralised, no marker, no flag, no variable.
              const scratch = NodePath.join(fixture.home, "live-copy");
              const imported = yield* runProcess({
                command: fixture.realCli,
                args: ["import", "--from", fixture.install.home, "--base-dir", scratch],
                timeout: undefined,
              });
              assert.strictEqual(imported.code, 0, imported.stderr);
              const port = yield* Effect.promise(freePort);
              const egressLog = NodePath.join(fixture.root, "egress.jsonl");
              const logPath = NodePath.join(fixture.root, "live-server.log");
              const server = yield* startRealServer({
                args: [
                  "serve",
                  "--base-dir",
                  scratch,
                  "--host",
                  "127.0.0.1",
                  "--port",
                  String(port),
                ],
                cwd: scratch,
                env: serverEnv(scratch, `${fixture.stubs.dir}:${NODE_DIR}`, {
                  NODE_OPTIONS: `--import=${EGRESS_HOOK}`,
                  BD_EGRESS_LOG: egressLog,
                  BD_EGRESS_ALLOWED: "",
                }),
                logPath,
              });
              yield* Effect.addFinalizer(() => server.stop);
              yield* awaitLog({
                logPath,
                text: "BD Code server is ready",
                server,
                timeout: Duration.seconds(120),
              });
              // The signal that work started: the provider stub announces itself. The scheduler's
              // first tick is five seconds after it registers; nothing else in this test waits.
              yield* awaitFired(fixture.fired, Duration.seconds(90));
              yield* server.stop;
              const log = NodeFS.readFileSync(logPath, "utf8");
              const calls = stubCalls(fixture.stubs.dir, "codex");
              const copy = readCopy(scratch);
              const briefing = copy.tasks.find((task) => task.task_id === "task-briefing");
              // What fired, said plainly: the task's run started the provider stub; recovery ran
              // over the copy and found no run in flight; the peer and the forge were left alone
              // (the link's secret is not in the copy; the pull request link has no watch to read).
              // Said in the test output, so the run reports what fired.
              yield* Effect.sync(() =>
                process.stdout.write(
                  `\n[without the mode] codex stub calls ${JSON.stringify(calls)}\n` +
                    `  task-briefing: ${JSON.stringify(briefing)}; runs in the copy: ${copy.runs}; threads: ${copy.threads}\n` +
                    `  peer stub connections: ${fixture.peer.connections()}; forge stub connections: ${fixture.forge.connections()}\n` +
                    `  egress records: ${egressSummary(egressLog)}\n` +
                    `  ${recoveryLine(log)}\n`,
                ),
              );
              assert.isTrue(
                calls.some((call) => !call.includes("--version")),
                "the due task started the provider",
              );
              assert.include(log, "V2 orchestration recovery completed {");
              assert.notInclude(log, "skipped: 'inert'");
            }),
          ),
        ),
      ).pipe(Effect.provide(testLayer)),
  );
});

/** Every egress record's kind and host, so the output names what tried to leave loopback. */
const egressSummary = (egressLog: string): string => {
  if (!NodeFS.existsSync(egressLog)) return "0";
  const lines = NodeFS.readFileSync(egressLog, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line !== "");
  const byKind = new Map<string, number>();
  const targets: Array<string> = [];
  for (const line of lines) {
    const record = JSON.parse(line) as { kind?: string; host?: string; port?: number | null };
    byKind.set(record.kind ?? "?", (byKind.get(record.kind ?? "?") ?? 0) + 1);
    if (record.kind !== "start") {
      targets.push(
        `${record.kind} ${record.host}${typeof record.port === "number" ? `:${record.port}` : ""}`,
      );
    }
  }
  const summarized = [...[...byKind].map(([kind, count]) => `${count} ${kind}`), ...targets];
  const stacks = lines.flatMap((line) => {
    const record = JSON.parse(line) as { stack?: ReadonlyArray<string> };
    return (record.stack ?? [])
      .filter((frame) => frame.includes("/apps/server/src/") || frame.includes("/packages/"))
      .slice(0, 2);
  });
  return `${lines.length}: ${summarized.join(", ")}\n  from: ${stacks.map((frame) => frame.replace(/^.*?\/((apps|packages|bd)\/)/, "$1").slice(0, 90)).join(" | ")}`;
};

const recoveryLine = (log: string): string => {
  const start = log.indexOf("V2 orchestration recovery completed {");
  return start === -1
    ? "no recovery line"
    : log
        .slice(start, start + 160)
        .split("\n")
        .slice(0, 4)
        .join(" ");
};

/** The stub's announcement, or a failure after `timeout`: nothing else in the test waits. */
const awaitFired = (fired: { readonly awaitHit: Promise<void> }, timeout: Duration.Duration) =>
  Effect.promise(() => fired.awaitHit).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        new RealServerError({
          detail: `the provider stub was not started within ${Duration.format(timeout)}`,
        }),
    }),
    Effect.asVoid,
  );
