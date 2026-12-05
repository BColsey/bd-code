// @effect-diagnostics nodeBuiltinImport:off -- The fixtures live in temporary folders the test creates and removes; the real server runs only on a home the test made, on a loopback port it chose, with a stub systemctl so no real unit is touched.
import { cutoverCommand } from "@bdcode/kit/cutover/cutover";
import { awaitRuntimeState } from "@bdcode/kit/cutover/common";
import { readInventory } from "@bdcode/kit/cutover/inventory";
import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { HELD_INSTANCE, makeLiveInstall, type LiveInstall } from "./liveInstallKit.ts";
import * as realServerKit from "./realServerKit.ts";
import {
  EGRESS_HOOK,
  firedSignal,
  NODE_DIR,
  startRealServer,
  writeRealCli,
  wsClient,
} from "./realServerKit.ts";
import { BD_UNIT, DEPENDENTS, makeStubs, OLD_UNIT, output, runningOldUnits } from "./testKit.ts";

const run = (args: ReadonlyArray<string>) =>
  Command.runWith(cutoverCommand, { version: "0.0.0" })([...args]);

const PAST = "2026-12-01T00:00:00.000Z";
const INERT_MARKER = "bd-inert-home";

interface Base {
  readonly root: string;
  readonly stubs: ReturnType<typeof makeStubs>;
  readonly realCli: string;
}

interface Home extends Base {
  readonly to: string;
  readonly live: LiveInstall;
  readonly stubsDir: string;
}

/** The folder, the stub systemctl and the real CLI, before anything runs: the layer needs the stubs' folder. */
const makeRoot = (): Base => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-release-"));
  const stubs = makeStubs(NodePath.join(root, "stubs"));
  stubs.setUnitState(runningOldUnits());
  const realCli = writeRealCli(stubs.dir);
  NodeFS.mkdirSync(NodePath.join(root, "shell-home"));
  NodeFS.mkdirSync(NodePath.join(root, "cache"));
  return { root, stubs, realCli };
};

/** The layer the cutover runs with: the stub systemctl and node on PATH, a HOME and cache inside the fixture. */
const layer = (base: Base) =>
  Layer.mergeAll(
    NodeServices.layer,
    NetService.layer,
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
    Layer.fresh(TestConsole.layer),
    Layer.succeed(HostProcess.Environment, {
      PATH: `${base.stubs.dir}:${NODE_DIR}:/usr/bin:/bin`,
      HOME: NodePath.join(base.root, "shell-home"),
      XDG_CACHE_HOME: NodePath.join(base.root, "cache"),
      LANG: "C.UTF-8",
    }),
    Layer.succeed(HostProcess.HomeDirectory, base.root),
  );

/** A live install lost mid-work, built in the root; the home is where the cutover imports it. */
const withLive = (base: Base) =>
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(base.root, { recursive: true, force: true })),
    );
    const live = yield* makeLiveInstall(base.root);
    return {
      ...base,
      to: NodePath.join(base.root, "bd-home"),
      live,
      stubsDir: base.stubs.dir,
    } satisfies Home;
  });

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = NodeHttp.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

const cutoverArgs = (home: Home, step: string, extra: ReadonlyArray<string> = []) => [
  step,
  "--bdcode",
  home.realCli,
  "--from",
  home.live.install.home,
  "--to",
  home.to,
  "--old-unit",
  OLD_UNIT,
  "--dependents",
  DEPENDENTS.join(","),
  "--bd-unit",
  BD_UNIT,
  "--host",
  "127.0.0.1",
  "--port",
  "3773",
  ...extra,
];

const copyDatabase = (home: Home) => NodePath.join(home.to, "userdata", "statev2.sqlite");

const readJson = <A>(path: string): A => JSON.parse(NodeFS.readFileSync(path, "utf8")) as A;

/** Points the copy's task at a past next run, as a cutover after an outage finds its tasks. */
const makeTaskOverdue = (home: Home) => {
  const db = new NodeSqlite.DatabaseSync(copyDatabase(home));
  try {
    db.prepare("UPDATE scheduled_tasks SET next_run_at = ? WHERE task_id = ?").run(
      PAST,
      home.live.taskId,
    );
  } finally {
    db.close();
  }
};

interface RunRow {
  readonly ordinal: number;
  readonly status: string;
  readonly held: number | null;
}

const runsOf = (home: Home, threadId: string): ReadonlyArray<RunRow> => {
  const db = new NodeSqlite.DatabaseSync(copyDatabase(home), { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT ordinal, status, json_extract(payload_json, '$.queueHeld') AS held FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal",
      )
      .all(threadId) as unknown as ReadonlyArray<RunRow>;
  } finally {
    db.close();
  }
};

const armedAutoResume = (home: Home): unknown => {
  const db = new NodeSqlite.DatabaseSync(copyDatabase(home), { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT json_extract(payload_json, '$.limitRecovery.autoResume') AS autoResume FROM orchestration_v2_projection_threads WHERE thread_id = ?",
      )
      .get(home.live.armedThreadId)?.autoResume;
  } finally {
    db.close();
  }
};

const taskRow = (home: Home) => {
  const db = new NodeSqlite.DatabaseSync(copyDatabase(home), { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT next_run_at, last_run_status, run_count, thread_id FROM scheduled_tasks WHERE task_id = ?",
      )
      .get(home.live.taskId) as
      | {
          next_run_at: string | null;
          last_run_status: string;
          run_count: number;
          thread_id: string | null;
        }
      | undefined;
  } finally {
    db.close();
  }
};

const userMessagesOf = (home: Home, threadId: string): ReadonlyArray<string> => {
  const db = new NodeSqlite.DatabaseSync(copyDatabase(home), { readOnly: true });
  try {
    return (
      db
        .prepare(
          "SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id = ? AND role = 'user' ORDER BY created_at",
        )
        .all(threadId) as unknown as Array<{ text: string | null }>
    ).map((row) => row.text ?? "");
  } finally {
    db.close();
  }
};

const threadCount = (home: Home): number => {
  const db = new NodeSqlite.DatabaseSync(copyDatabase(home), { readOnly: true });
  try {
    return Number(
      db.prepare("SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads").get()?.count,
    );
  } finally {
    db.close();
  }
};

describe("the cutover's first start on a copy of an install lost mid-work", () => {
  it.live(
    "import records the inventory the fixture holds; release with the defaults leaves nothing that fires on the first live start",
    () => {
      const base = makeRoot();
      return Effect.gen(function* () {
        const home = yield* withLive(base);
        const { live, to } = home;
        const copyAgentLog = NodePath.join(home.root, "copy-agent.calls");
        const fired = yield* Effect.promise(() => firedSignal());
        yield* Effect.addFinalizer(() => Effect.sync(() => fired.close()));
        const agentPath = realServerKit.writeHeldAgent(live.stubs.dir, copyAgentLog, fired.port, {
          holdAll: true,
        });
        const settingsPath = NodePath.join(live.install.userdata, "settings.json");
        const settings = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8")) as {
          providerInstances: Record<string, { config: { commandArgs: ReadonlyArray<string> } }>;
        };
        settings.providerInstances[HELD_INSTANCE]!.config.commandArgs = [agentPath];
        NodeFS.writeFileSync(settingsPath, JSON.stringify(settings));

        // Step 1: import, with the real CLI and the stub systemctl: the home starts once inert.
        yield* run(cutoverArgs(home, "import", ["--execute"]));
        const imported = yield* output;
        assert.include(imported, "Inert mode: guards proven at start by");
        assert.include(imported, "Refused while the server ran: nothing.");
        assert.isTrue(NodeFS.existsSync(NodePath.join(to, INERT_MARKER)));
        const inventory = readJson<ReturnType<typeof readInventory>>(
          NodePath.join(to, "cutover", "inventory.json"),
        );
        yield* Effect.sync(() =>
          process.stdout.write(
            `\n[inventory] ${JSON.stringify({
              runsInFlight: inventory.runsInFlight.total,
              byStatus: inventory.runsInFlight.byStatus,
              queued: inventory.queuedTurns.total,
              armed: inventory.armedRecoveries.total,
              pastReset: inventory.armedRecoveries.pastReset,
              tasksEnabled: inventory.scheduledTasks.enabled,
              taskTitles: inventory.scheduledTasks.items.map((task) => task.title),
              pendingEffects: inventory.pendingEffects,
            })}\n`,
          ),
        );
        assert.strictEqual(inventory.runsInFlight.total, 1, "the run in flight");
        assert.strictEqual(inventory.runsInFlight.items[0]?.status, "running");
        assert.strictEqual(inventory.runsInFlight.items[0]?.title, "In flight");
        assert.strictEqual(inventory.queuedTurns.total, 1, "the queued turn");
        assert.strictEqual(inventory.queuedTurns.held, 0);
        assert.strictEqual(inventory.armedRecoveries.total, 1, "the armed recovery");
        assert.strictEqual(inventory.armedRecoveries.pastReset, 1, "past its reset");
        assert.strictEqual(inventory.armedRecoveries.items[0]?.title, "Armed");
        assert.strictEqual(inventory.scheduledTasks.enabled, 1, "the interval task");
        assert.strictEqual(inventory.peerLinks.total, 0);
        assert.include(imported, "Runs in flight: 1 (1 running).");
        assert.include(imported, '"In flight" in Live (#1 running)');
        assert.include(imported, "Queued turns: 1, of which 0 already held for a person.");
        assert.include(imported, "Armed usage-limit recoveries: 1, 1 past their reset.");
        const state = readJson<{ imported?: true; inventoried?: true }>(
          NodePath.join(to, "cutover", "state.json"),
        );
        assert.deepStrictEqual(
          { imported: state.imported, inventoried: state.inventoried },
          { imported: true, inventoried: true },
        );
        assert.deepStrictEqual(realServerKit.agentCalls(copyAgentLog), []);
        assert.strictEqual(fired.hits(), 0);

        // The task fell due while the old service was down, as the live install's did.
        makeTaskOverdue(home);
        const threadsBefore = threadCount(home);

        // Step 2: release, dry then for real, with every default.
        yield* run(cutoverArgs(home, "release"));
        const plan = yield* output;
        assert.include(plan, "Armed usage-limit recoveries: 1 would be disarmed");
        assert.include(plan, "Queued turns: 1 would be held for a person");
        assert.include(
          plan,
          "Runs in flight: 1. The home would start once more in the inert mode and stop",
        );
        assert.include(plan, "Scheduled tasks: 1 overdue would move to their next slot");
        assert.strictEqual(taskRow(home)?.next_run_at, PAST, "the dry run moved nothing");

        yield* run(cutoverArgs(home, "release", ["--execute"]));
        const released = yield* output;
        assert.include(released, "Shutdown reconciliation written; no restart continuation.");
        assert.include(released, "Armed usage-limit recoveries: 1 disarmed.");
        assert.include(
          released,
          "Queued turns: held as a shutdown leaves them (0 more set to held by this step).",
        );
        assert.include(released, "Scheduled tasks: 1 moved to their next slot.");
        assert.deepStrictEqual(
          realServerKit.agentCalls(copyAgentLog),
          [],
          "the second inert start ran nothing",
        );
        assert.strictEqual(fired.hits(), 0);
        assert.strictEqual(armedAutoResume(home), 0, "the arm is disarmed");
        assert.deepStrictEqual(
          runsOf(home, live.inFlightThreadId).map((run) => [run.ordinal, run.status, run.held]),
          [
            [1, "queued", 1],
            [2, "queued", 1],
          ],
          "the run in flight and the queued turn are held for a person",
        );
        const task = taskRow(home);
        assert.isTrue(
          Date.parse(String(task?.next_run_at)) > (yield* Clock.currentTimeMillis) + 30_000,
          "the task's next run is a future slot",
        );
        assert.strictEqual(task?.last_run_status, "failed");
        assert.strictEqual(task?.run_count, 0);
        assert.isTrue(
          NodeFS.existsSync(NodePath.join(to, INERT_MARKER)),
          "still inert until go-live",
        );

        // Step 3 is go-live, which refuses until asked, and is not run here (it installs the service).
        const unasked = yield* Effect.exit(run(cutoverArgs(home, "go-live", ["--execute"])));
        assert.isTrue(unasked._tag === "Failure");
        assert.include(String(unasked), "pass --remove-inert-marker");

        // The first live start, as go-live makes it: the marker off, the server on. Nothing fires.
        NodeFS.rmSync(NodePath.join(to, INERT_MARKER));
        const port = yield* Effect.promise(freePort);
        const logPath = NodePath.join(home.root, "live-server.log");
        for (const dir of ["home", "tmp"]) {
          NodeFS.mkdirSync(NodePath.join(to, "containment", dir), { recursive: true });
        }
        const server = yield* startRealServer({
          args: ["serve", "--base-dir", to, "--host", "127.0.0.1", "--port", String(port)],
          cwd: to,
          env: {
            PATH: `${live.stubs.dir}:${NODE_DIR}`,
            HOME: NodePath.join(to, "containment", "home"),
            TMPDIR: NodePath.join(to, "containment", "tmp"),
            XDG_CACHE_HOME: NodePath.join(to, "containment", "home", ".cache"),
            LANG: "C.UTF-8",
            NODE_OPTIONS: `--import=${EGRESS_HOOK}`,
            BD_EGRESS_LOG: NodePath.join(home.root, "egress.jsonl"),
            BD_EGRESS_ALLOWED: "",
          },
          logPath,
        });
        yield* Effect.addFinalizer(() => server.stop);
        // The listener's readiness record, as the cutover waits for it: it comes after the
        // start-up recovery and the effect worker's start, and the scheduler's first tick follows
        // within five seconds (the kept-arm test below shows it firing in this window); the reads
        // below happen in it.
        yield* awaitRuntimeState({
          statePath: NodePath.join(to, "userdata", "server-runtime.json"),
          port,
          timeout: Duration.minutes(3),
          logPath,
          exited: server.exited,
        });
        // The server's own view of the task: still a future slot, never run. Read before the stop,
        // whose shutdown would reconcile the copy again.
        const client = yield* wsClient({
          home: to,
          origin: `http://127.0.0.1:${port}`,
          cli: home.realCli,
        });
        const tasks = yield* client.scheduledTasks();
        const threadsLive = threadCount(home);
        const runsLive = runsOf(home, live.inFlightThreadId);
        yield* server.stop;
        const log = NodeFS.readFileSync(logPath, "utf8");
        yield* Effect.sync(() =>
          process.stdout.write(
            `\n[first live start] agent calls ${JSON.stringify(realServerKit.agentCalls(copyAgentLog).map((call) => call.method))}; tasks ${JSON.stringify(tasks.map((item) => [item.runCount, item.nextRunAt]))}; threads ${threadsLive}; runs ${JSON.stringify(runsLive)}\n  ${log
              .split("\n")
              .filter((line) => /recovery completed|Scheduled task|Continue/.test(line))
              .join("\n  ")}\n`,
          ),
        );
        assert.deepStrictEqual(
          tasks.map((item) => [item.id, item.runCount]),
          [[live.taskId, 0]],
          "the task did not run",
        );
        assert.isTrue(Date.parse(tasks[0]?.nextRunAt ?? "") > (yield* Clock.currentTimeMillis));
        assert.strictEqual(threadsLive, threadsBefore, "no thread was created for the task");
        assert.deepStrictEqual(
          runsLive.map((run) => [run.ordinal, run.status, run.held]),
          [
            [1, "queued", 1],
            [2, "queued", 1],
          ],
        );
        // A live start brings up the configured provider driver's agent itself (initialize, a
        // session for the server's cwd), as on any server start; a dispatch is a prompt, and there
        // is none.
        const prompts = realServerKit
          .agentCalls(copyAgentLog)
          .filter((call) => call.method === "session/prompt");
        assert.deepStrictEqual(prompts, [], "the agent was never prompted");
        assert.strictEqual(fired.hits(), 0);
        assert.deepStrictEqual(realServerKit.stubCalls(live.stubs.dir, "codex"), []);
        assert.strictEqual(armedAutoResume(home), 0);
        assert.notInclude(log, "Continue where you left off.");
      }).pipe(Effect.provide(layer(base)));
    },
  );

  it.live(
    "a kept arm is the one thing the first live start releases: the recovery prompts the agent once, and nothing else moves",
    () => {
      const base = makeRoot();
      return Effect.gen(function* () {
        const home = yield* withLive(base);
        const { live, to } = home;
        const copyAgentLog = NodePath.join(home.root, "copy-agent.calls");
        const fired = yield* Effect.promise(() => firedSignal());
        yield* Effect.addFinalizer(() => Effect.sync(() => fired.close()));
        const agentPath = realServerKit.writeHeldAgent(live.stubs.dir, copyAgentLog, fired.port, {
          holdAll: true,
        });
        const settingsPath = NodePath.join(live.install.userdata, "settings.json");
        const settings = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8")) as {
          providerInstances: Record<string, { config: { commandArgs: ReadonlyArray<string> } }>;
        };
        settings.providerInstances[HELD_INSTANCE]!.config.commandArgs = [agentPath];
        NodeFS.writeFileSync(settingsPath, JSON.stringify(settings));

        yield* run(cutoverArgs(home, "import", ["--execute"]));
        makeTaskOverdue(home);
        yield* run(cutoverArgs(home, "release", ["--execute", "--recoveries", "keep"]));
        const released = yield* output;
        assert.include(released, "Armed usage-limit recoveries: kept");
        assert.strictEqual(armedAutoResume(home), 1, "the arm is kept");
        const threadsBefore = threadCount(home);

        // The first live start: the recovery worker's first tick sends the message; the task,
        // moved to its next slot, does not run; the held runs stay held.
        NodeFS.rmSync(NodePath.join(to, INERT_MARKER));
        const port = yield* Effect.promise(freePort);
        const logPath = NodePath.join(home.root, "live-server.log");
        for (const dir of ["home", "tmp"]) {
          NodeFS.mkdirSync(NodePath.join(to, "containment", dir), { recursive: true });
        }
        const server = yield* startRealServer({
          args: ["serve", "--base-dir", to, "--host", "127.0.0.1", "--port", String(port)],
          cwd: to,
          env: {
            PATH: `${live.stubs.dir}:${NODE_DIR}`,
            HOME: NodePath.join(to, "containment", "home"),
            TMPDIR: NodePath.join(to, "containment", "tmp"),
            XDG_CACHE_HOME: NodePath.join(to, "containment", "home", ".cache"),
            LANG: "C.UTF-8",
            NODE_OPTIONS: `--import=${EGRESS_HOOK}`,
            BD_EGRESS_LOG: NodePath.join(home.root, "egress.jsonl"),
            BD_EGRESS_ALLOWED: "",
          },
          logPath,
        });
        yield* Effect.addFinalizer(() => server.stop);
        yield* awaitRuntimeState({
          statePath: NodePath.join(to, "userdata", "server-runtime.json"),
          port,
          timeout: Duration.minutes(3),
          logPath,
          exited: server.exited,
        });
        // The signal that the recovery fired: the agent is prompted. Nothing else in this test waits.
        yield* Effect.promise(() => fired.awaitHits(1)).pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(90),
            orElse: () =>
              new realServerKit.RealServerError({
                detail: `the copy's agent was prompted ${fired.hits()} time(s), not 1`,
              }),
          }),
        );
        const client = yield* wsClient({
          home: to,
          origin: `http://127.0.0.1:${port}`,
          cli: home.realCli,
        });
        const tasks = yield* client.scheduledTasks();
        const runsLive = runsOf(home, live.inFlightThreadId);
        const threadsLive = threadCount(home);
        const armedLive = armedAutoResume(home);
        yield* server.stop;
        const calls = realServerKit.agentCalls(copyAgentLog);
        yield* Effect.sync(() =>
          process.stdout.write(
            `\n[kept arm] agent calls ${JSON.stringify(calls)}; tasks ${JSON.stringify(tasks)}; threads ${threadsLive}; armed ${armedLive}; runs ${JSON.stringify(runsLive)}\n`,
          ),
        );
        // The agent's own record has the prompt as the server sent it (its last text block is not
        // what the held agent reads for a server-sent message); the thread's messages say which.
        const prompts = calls.filter((call) => call.method === "session/prompt");
        assert.strictEqual(prompts.length, 1, "prompted once: for the kept arm");
        assert.include(
          userMessagesOf(home, live.armedThreadId),
          "Continue where you left off.",
          "the kept arm sent its message",
        );
        assert.deepStrictEqual(userMessagesOf(home, live.inFlightThreadId), [
          "Hold this turn.",
          "And then this one.",
        ]);
        assert.deepStrictEqual(
          tasks.map((item) => [item.id, item.runCount]),
          [[live.taskId, 0]],
          "the task did not run",
        );
        assert.strictEqual(threadsLive, threadsBefore, "no thread was created");
        assert.deepStrictEqual(
          runsLive.map((run) => [run.ordinal, run.status, run.held]),
          [
            [1, "queued", 1],
            [2, "queued", 1],
          ],
        );
        assert.deepStrictEqual(realServerKit.stubCalls(live.stubs.dir, "codex"), []);
      }).pipe(Effect.provide(layer(base)));
    },
  );
});
