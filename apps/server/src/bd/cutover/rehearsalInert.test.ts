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
  agentCalls,
  awaitLog,
  EGRESS_HOOK,
  firedSignal,
  listen,
  NODE_DIR,
  RealServerError,
  startRealServer,
  stubCalls,
  writeHeldAgent,
  writeProviderStub,
  writeRealCli,
  type FiredSignal,
} from "./realServerKit.ts";
import {
  HELD_INSTANCE,
  type LiveInstall,
  makeLiveInstall,
  readLiveState,
} from "./liveInstallKit.ts";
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

/**
 * The install as a live one is lost: a run in flight, a turn queued behind it and an armed
 * recovery, every row the real server wrote, then SIGKILL. Built in a temporary folder that goes
 * with the test, like the server it started.
 */
const withLiveFixture = Effect.fn("inertRehearsal.withLiveFixture")(function* () {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-inert-live-"));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
  );
  const live = yield* makeLiveInstall(root);
  return { root, live };
});

/**
 * Points the install's agent at a fresh script that holds every turn and records into a new log,
 * so a copy's server counts from zero and announces each prompt to `fired`. Written before the copy
 * is made, so the copy carries it.
 */
const pointAgentAtFreshLog = (live: LiveInstall, logPath: string, fired: FiredSignal): string => {
  const agentPath = writeHeldAgent(live.stubs.dir, logPath, fired.port, { holdAll: true });
  const settingsPath = NodePath.join(live.install.userdata, "settings.json");
  const settings = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8")) as {
    providerInstances: Record<string, { config: { commandArgs: ReadonlyArray<string> } }>;
  };
  settings.providerInstances[HELD_INSTANCE]!.config.commandArgs = [agentPath];
  NodeFS.writeFileSync(settingsPath, JSON.stringify(settings));
  return logPath;
};

/** The copy's state for the three threads, plus what reached the agent and the provider stub. */
const describeCopy = (live: LiveInstall, database: string, agentLog: string) => {
  const state = readLiveState(database, [live.inFlightThreadId, live.armedThreadId]);
  return {
    runs: state.runs.map(
      (run) =>
        `${run.thread_id === live.inFlightThreadId ? "in-flight thread" : "armed thread"} #${run.ordinal} ${run.status}${run.queue_held === 1 ? " (held)" : ""}`,
    ),
    armed: state.armed,
    messages: state.messages.map(
      (message) =>
        `${message.thread_id === live.inFlightThreadId ? "in-flight" : "armed"}: ${message.role} ${JSON.stringify(message.text.slice(0, 60))}`,
    ),
    agentCalls: agentCalls(agentLog).map(
      (call) =>
        `${call.method}${call.model ? ` (${call.model})` : ""}${call.prompt ? ` ${JSON.stringify(call.prompt.slice(0, 40))}` : ""}`,
    ),
    codexStub: stubCalls(live.stubs.dir, "codex"),
  };
};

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
              // The copy's settings carry a saved SSH device host (testKit), which an ordinary start
              // probes with `ssh -G` while the device service is built; "nothing" proves that gate.
              assert.include(printed, "Inert: yes.");
              assert.include(printed, "Refused while the server ran: nothing.");
              // The real import's record and the real server's log: fidelity before the start, each
              // migration's time from the log's own timestamps, nothing changed after the start.
              assert.include(printed, "Copy fidelity: exact.");
              assert.match(
                printed,
                /Copy: [\d.]+ [KMG]?B in [\dms]+; the live -wal [\d.]+ [KMG]?B before, [\d.]+ [KMG]?B at its peak during the copy, [\d.]+ [KMG]?B after\./,
              );
              assert.match(
                printed,
                /Migrations' time: [\dms]+ for 60 migrations; slowest: \w+ [\dms]+, \w+ [\dms]+, \w+ [\dms]+\./,
              );
              assert.include(printed, "every counted table as it was.");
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
              assert.isFalse(ledger.some((entry) => entry.target.startsWith("ssh")));
              const copiedSettings = JSON.parse(
                NodeFS.readFileSync(NodePath.join(scratch, "userdata", "settings.json"), "utf8"),
              ) as { deviceHosts: ReadonlyArray<{ id: string }> };
              assert.deepStrictEqual(
                copiedSettings.deviceHosts.map((host) => host.id),
                ["lab"],
                "the copy carries the saved SSH host the gate held",
              );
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

describe("the cutover rehearsal against a copy of an install lost mid-work", () => {
  it.live(
    "in the mode the run in flight, the queued turn and the armed recovery are left as they were, and no agent or provider is started",
    () =>
      Effect.scoped(
        withLiveFixture().pipe(
          Effect.flatMap(({ root, live }) =>
            Effect.gen(function* () {
              const copyAgentLog = NodePath.join(root, "copy-agent.calls");
              const fired = yield* Effect.promise(() => firedSignal());
              yield* Effect.addFinalizer(() => Effect.sync(() => fired.close()));
              pointAgentAtFreshLog(live, copyAgentLog, fired);
              const scratch = NodePath.join(root, "scratch");
              yield* run([
                "--bdcode",
                live.realCli,
                "--from",
                live.install.home,
                "--scratch",
                scratch,
                "--keep",
                "--timeout",
                "5 minutes",
              ]);
              const printed = yield* output;
              const before = live.state;

              assert.include(printed, "Inert: yes.");
              assert.include(printed, "Refused while the server ran: nothing.");
              assert.include(printed, "1 armed usage-limit recoveries disarmed (");
              assert.include(printed, "Left as they are: 1 runs in flight and 1 queued");
              // Nothing started: the agent the copy names recorded nothing, and announced nothing.
              assert.deepStrictEqual(agentCalls(copyAgentLog), []);
              assert.strictEqual(fired.hits(), 0);
              assert.deepStrictEqual(stubCalls(live.stubs.dir, "codex"), []);
              const copy = readLiveState(NodePath.join(scratch, "userdata", "statev2.sqlite"), [
                live.inFlightThreadId,
                live.armedThreadId,
              ]);
              const summary = describeCopy(
                live,
                NodePath.join(scratch, "userdata", "statev2.sqlite"),
                copyAgentLog,
              );
              yield* Effect.sync(() =>
                process.stdout.write(`\n[in the mode] ${JSON.stringify(summary, null, 1)}\n`),
              );
              // The run in flight is still in flight, the queued turn still queued: recovery did not
              // terminalise either, and nothing started a continuation.
              assert.deepStrictEqual(
                copy.runs.map((run) => [run.ordinal, run.status, run.run_id]),
                before.runs.map((run) => [run.ordinal, run.status, run.run_id]),
              );
              // The armed recovery is disarmed by the neutraliser, as the spec says, and not acted on.
              assert.isUndefined(copy.armed);
              assert.deepStrictEqual(
                copy.messages.map((message) => message.text),
                before.messages.map((message) => message.text),
                "no message was sent to either thread",
              );
              const ledger = readLedgerFile(
                NodeFS.readFileSync(
                  NodePath.join(scratch, "userdata", "logs", LEDGER_FILE),
                  "utf8",
                ),
              );
              assert.isTrue(ledger.every((entry) => entry.phase === "self-test"));
              const log = NodeFS.readFileSync(
                NodePath.join(scratch, "rehearse-server.log"),
                "utf8",
              );
              assert.include(log, "skipped: 'inert'");
            }),
          ),
        ),
      ).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "without the mode the same copy acts on what it holds: the armed recovery sends its message and starts the agent, and the run in flight and the queued turn are held for the person",
    () =>
      Effect.scoped(
        withLiveFixture().pipe(
          Effect.flatMap(({ root, live }) =>
            Effect.gen(function* () {
              const copyAgentLog = NodePath.join(root, "copy-agent.calls");
              const fired = yield* Effect.promise(() => firedSignal());
              yield* Effect.addFinalizer(() => Effect.sync(() => fired.close()));
              pointAgentAtFreshLog(live, copyAgentLog, fired);
              const scratch = NodePath.join(root, "live-copy");
              const imported = yield* runProcess({
                command: live.realCli,
                args: ["import", "--from", live.install.home, "--base-dir", scratch],
              });
              assert.strictEqual(imported.code, 0, imported.stderr);
              const port = yield* Effect.promise(freePort);
              const logPath = NodePath.join(root, "live-copy-server.log");
              for (const dir of ["home", "tmp"]) {
                NodeFS.mkdirSync(NodePath.join(scratch, "containment", dir), { recursive: true });
              }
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
                env: serverEnv(scratch, `${live.stubs.dir}:${NODE_DIR}`, {
                  NODE_OPTIONS: `--import=${EGRESS_HOOK}`,
                  BD_EGRESS_LOG: NodePath.join(root, "egress.jsonl"),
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
              // The signal that work started: the agent is prompted for the recovery's message.
              // Nothing else in this test waits.
              yield* Effect.promise(() => fired.awaitHits(1)).pipe(
                Effect.timeoutOrElse({
                  duration: Duration.seconds(90),
                  orElse: () =>
                    new RealServerError({
                      detail: `the copy's agent was prompted ${fired.hits()} time(s), not 1: ${JSON.stringify(describeCopy(live, NodePath.join(scratch, "userdata", "statev2.sqlite"), copyAgentLog))}`,
                    }),
                }),
              );
              // Read while the server runs: its own shutdown would reconcile what it holds.
              const copyDatabase = NodePath.join(scratch, "userdata", "statev2.sqlite");
              const summary = describeCopy(live, copyDatabase, copyAgentLog);
              const copy = readLiveState(copyDatabase, [live.inFlightThreadId, live.armedThreadId]);
              yield* server.stop;
              const log = NodeFS.readFileSync(logPath, "utf8");
              yield* Effect.sync(() =>
                process.stdout.write(
                  `\n[without the mode] ${JSON.stringify(summary, null, 1)}\n  ${recoveryLine(log)}\n`,
                ),
              );
              // What fired is said in the output above; the assertions pin each part of it.
              assert.include(log, "V2 orchestration recovery completed {");
              const calls = agentCalls(copyAgentLog);
              assert.strictEqual(
                calls.filter((call) => call.method === "session/prompt").length,
                1,
                "the agent was prompted once: for the recovery's message",
              );
              const inFlight = copy.runs.filter((run) => run.thread_id === live.inFlightThreadId);
              assert.deepStrictEqual(
                inFlight.map((run) => [run.ordinal, run.status, run.queue_held]),
                [
                  [1, "queued", 1],
                  [2, "queued", 1],
                ],
                "the run in flight and the queued turn are held, neither resumed nor started",
              );
              assert.isTrue(
                copy.messages.some(
                  (message) =>
                    message.thread_id === live.armedThreadId &&
                    message.text === "Continue where you left off.",
                ),
                "the armed recovery sent its message",
              );
              assert.include(
                copy.runs
                  .filter((run) => run.thread_id === live.armedThreadId)
                  .map((run) => run.status),
                "running",
                "and its run is in flight on the agent",
              );
            }),
          ),
        ),
      ).pipe(Effect.provide(testLayer)),
  );
});

describe("an inert server the cutover's release step starts with BDCODE_INERT_INTERRUPT", () => {
  it.live(
    "writes what its own shutdown reconciliation writes when it stops, and no continuation: the runs are held, nothing starts",
    () =>
      Effect.scoped(
        withLiveFixture().pipe(
          Effect.flatMap(({ root, live }) =>
            Effect.gen(function* () {
              const copyAgentLog = NodePath.join(root, "copy-agent.calls");
              const fired = yield* Effect.promise(() => firedSignal());
              yield* Effect.addFinalizer(() => Effect.sync(() => fired.close()));
              pointAgentAtFreshLog(live, copyAgentLog, fired);
              const scratch = NodePath.join(root, "interrupted-copy");
              const imported = yield* runProcess({
                command: live.realCli,
                args: ["import", "--from", live.install.home, "--base-dir", scratch],
              });
              assert.strictEqual(imported.code, 0, imported.stderr);
              const port = yield* Effect.promise(freePort);
              const logPath = NodePath.join(root, "interrupted-copy-server.log");
              for (const dir of ["home", "tmp"]) {
                NodeFS.mkdirSync(NodePath.join(scratch, "containment", dir), { recursive: true });
              }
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
                env: serverEnv(scratch, NODE_DIR, { BDCODE_INERT_INTERRUPT: "1" }),
                logPath,
              });
              yield* Effect.addFinalizer(() => server.stop);
              yield* awaitLog({
                logPath,
                text: "BD Code server is ready",
                server,
                timeout: Duration.minutes(3),
              });
              // Read while it runs: what the copy held before the stop, as the inventory reads it.
              const copyDatabase = NodePath.join(scratch, "userdata", "statev2.sqlite");
              const beforeStop = readLiveState(copyDatabase, [
                live.inFlightThreadId,
                live.armedThreadId,
              ]);
              assert.isDefined(beforeStop.inFlight, "the run was in flight while the server ran");
              yield* server.stop;
              const exited = yield* server.exited;
              assert.isTrue(
                Exit.isSuccess(yield* Effect.exit(server.exited)),
                `exit ${String(exited)}`,
              );
              const log = NodeFS.readFileSync(logPath, "utf8");
              const copy = readLiveState(copyDatabase, [live.inFlightThreadId, live.armedThreadId]);
              yield* Effect.sync(() =>
                process.stdout.write(
                  `\n[interrupt on stop] ${JSON.stringify(describeCopy(live, copyDatabase, copyAgentLog), null, 1)}\n  ${recoveryLine(log)}\n`,
                ),
              );
              // The shutdown reconciliation ran on the way out, and nothing started meanwhile.
              assert.include(log, "V2 orchestration shutdown reconciliation completed");
              assert.include(log, "BDCODE_INERT_INTERRUPT is set");
              assert.deepStrictEqual(agentCalls(copyAgentLog), []);
              assert.strictEqual(fired.hits(), 0);
              // The run in flight and the queued turn are held for a person, the way a shutdown leaves
              // them; the arm is the release step's to disarm, not the server's.
              const inFlight = copy.runs.filter((run) => run.thread_id === live.inFlightThreadId);
              assert.deepStrictEqual(
                inFlight.map((run) => [run.ordinal, run.status, run.queue_held]),
                [
                  [1, "queued", 1],
                  [2, "queued", 1],
                ],
              );
              assert.isDefined(copy.armed, "the arm is left to the release step");
              assert.deepStrictEqual(
                copy.messages.map((message) => message.text),
                beforeStop.messages.map((message) => message.text),
              );
              const ledger = readLedgerFile(
                NodeFS.readFileSync(
                  NodePath.join(scratch, "userdata", "logs", LEDGER_FILE),
                  "utf8",
                ),
              );
              assert.isTrue(ledger.every((entry) => entry.phase === "self-test"));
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
