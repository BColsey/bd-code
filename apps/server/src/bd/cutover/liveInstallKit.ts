/**
 * An install as a live one looks the moment its server is killed: built by driving the real server
 * on the preview fixture with a held ACP agent, so every row is the production code's own. It holds
 * a thread with a run in flight and a queued turn behind it, a thread with an armed recovery, and an
 * enabled interval task.
 */
// @effect-diagnostics nodeBuiltinImport:off globalJsonInEffect:off -- The fixture's workspace, settings, stubs and reads of its database are plain node calls on files in a temporary folder the kit made; the server is started only on a home it made, on a loopback port it chose.
import { assert } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  awaitLog,
  EGRESS_HOOK,
  firedSignal,
  NODE_DIR,
  runProcess,
  startRealServer,
  writeHeldAgent,
  writeRealCli,
  wsClient,
} from "./realServerKit.ts";
import { type PreviewInstall, makeStubs, type Stubs } from "./testKit.ts";

export const HELD_INSTANCE = "held";

export interface LiveRun {
  readonly thread_id: string;
  readonly run_id: string;
  readonly ordinal: number;
  readonly status: string;
  readonly queue_held: number | null;
}

export interface LiveMessage {
  readonly thread_id: string;
  readonly role: string;
  readonly text: string;
}

/** What the three threads hold, read from the database as a copy finds it. */
export interface LiveState {
  /** Every run of the fixture's threads, by thread and ordinal. */
  readonly runs: ReadonlyArray<LiveRun>;
  readonly inFlight: LiveRun | undefined;
  readonly queued: LiveRun | undefined;
  readonly armed:
    | {
        readonly thread_id: string;
        readonly autoResume: boolean;
        readonly resetAt: string;
      }
    | undefined;
  readonly messages: ReadonlyArray<LiveMessage>;
}

export interface LiveInstall {
  readonly install: PreviewInstall;
  readonly stubs: Stubs;
  readonly realCli: string;
  readonly projectId: string;
  readonly inFlightThreadId: string;
  readonly armedThreadId: string;
  /** An enabled interval task, created through the real API, as the live install's tasks were. */
  readonly taskId: string;
  readonly agentLog: string;
  readonly egressLog: string;
  readonly serverLog: string;
  readonly state: LiveState;
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = NodeHttp.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

/** The server's own environment under the rehearsal's containment, with the stubs on PATH. */
const liveServerEnv = (home: string, path: string, egressLog: string) => ({
  PATH: path,
  HOME: NodePath.join(home, "containment", "home"),
  TMPDIR: NodePath.join(home, "containment", "tmp"),
  XDG_CACHE_HOME: NodePath.join(home, "containment", "home", ".cache"),
  LANG: "C.UTF-8",
  NODE_OPTIONS: `--import=${EGRESS_HOOK}`,
  BD_EGRESS_LOG: egressLog,
  BD_EGRESS_ALLOWED: "",
});

interface ArmedRow {
  readonly thread_id: string;
  readonly autoResume: number;
  readonly resetAt: string;
}

/** Reads the three threads' rows as a copy finds them: every run, the arm, and the messages. */
export const readLiveState = (database: string, threads: ReadonlyArray<string>): LiveState => {
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    const placeholders = threads.map(() => "?").join(", ");
    const runs = db
      .prepare(
        `SELECT thread_id, run_id, ordinal, status, json_extract(payload_json, '$.queueHeld') AS queue_held FROM orchestration_v2_projection_runs WHERE thread_id IN (${placeholders}) ORDER BY thread_id, ordinal`,
      )
      .all(...threads) as unknown as ReadonlyArray<LiveRun>;
    const armed = db
      .prepare(
        `SELECT thread_id, json_extract(payload_json, '$.limitRecovery.autoResume') AS autoResume, json_extract(payload_json, '$.limitRecovery.resetAt') AS resetAt FROM orchestration_v2_projection_threads WHERE thread_id IN (${placeholders}) AND json_valid(payload_json) AND json_extract(payload_json, '$.limitRecovery.autoResume') = 1`,
      )
      .all(...threads) as unknown as ReadonlyArray<ArmedRow>;
    const messages = db
      .prepare(
        `SELECT thread_id, role, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id IN (${placeholders}) ORDER BY thread_id, created_at, message_id`,
      )
      .all(...threads) as unknown as ReadonlyArray<LiveMessage>;
    return {
      runs,
      inFlight: runs.find((run) => run.status === "running"),
      queued: runs.find((run) => run.status === "queued"),
      armed: armed.map((row) => ({
        thread_id: row.thread_id,
        autoResume: row.autoResume === 1,
        resetAt: row.resetAt,
      }))[0],
      messages,
    };
  } finally {
    db.close();
  }
};

/**
 * Drives the real server on an empty home until a run is in flight, a turn is queued behind it
 * and a recovery is armed, then kills that server the way a live one is lost: SIGKILL to the
 * PID started here, no shutdown, no checkpoint.
 */
export const makeLiveInstall = Effect.fn("cutover.liveInstall.make")(function* (root: string) {
  // An empty home the real server migrates and fills itself: every row is the production code's,
  // where the preview fixture's hand-filled rows are not readable by this build's projections.
  const home = NodePath.join(root, "live-install");
  const userdata = NodePath.join(home, "userdata");
  NodeFS.mkdirSync(userdata, { recursive: true });
  const install: PreviewInstall = {
    home,
    userdata,
    database: NodePath.join(userdata, "statev2.sqlite"),
  };
  const stubs = makeStubs(NodePath.join(root, "stubs"));
  const fired = yield* Effect.promise(() => firedSignal());
  yield* Effect.addFinalizer(() => Effect.sync(() => fired.close()));
  const agentLog = NodePath.join(root, "held-agent.calls");
  const agentPath = writeHeldAgent(stubs.dir, agentLog, fired.port);

  // The held agent is the one instance. With automatic resume on, as the live install has it, a
  // rate-limited thread is the recovery worker's to arm, not the retry policy's to retry; and
  // threads continue after a restart, as the live install's projects do.
  NodeFS.writeFileSync(
    NodePath.join(userdata, "settings.json"),
    JSON.stringify({
      providerInstances: {
        [HELD_INSTANCE]: {
          displayName: "Held",
          driver: "acpRegistry",
          config: { source: "local", commandPath: process.execPath, commandArgs: [agentPath] },
        },
      },
      autoResumeLimitedThreads: true,
      continueThreadsAfterServerUpdate: true,
    }),
  );

  const workspace = NodePath.join(root, "workspace");
  NodeFS.mkdirSync(workspace);
  NodeFS.writeFileSync(NodePath.join(workspace, "README.md"), "A project the live install ran.\n");
  const git = (args: ReadonlyArray<string>) =>
    runProcess({
      command: "git",
      args: ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
      cwd: workspace,
    }).pipe(
      Effect.flatMap((result) =>
        result.code === 0
          ? Effect.void
          : Effect.die(
              new Error(`git ${args.join(" ")} exited with ${result.code}: ${result.stderr}`),
            ),
      ),
    );
  yield* git(["init", "--quiet", "--initial-branch=main"]);
  yield* git(["add", "--all"]);
  yield* git(["commit", "--quiet", "--message", "Initial commit"]);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => NodeFS.rmSync(workspace, { recursive: true, force: true })),
  );

  const port = yield* Effect.promise(freePort);
  const serverLog = NodePath.join(root, "live-server.log");
  const egressLog = NodePath.join(root, "egress.jsonl");
  for (const dir of ["home", "tmp"]) {
    NodeFS.mkdirSync(NodePath.join(install.home, "containment", dir), { recursive: true });
  }
  const server = yield* startRealServer({
    args: ["serve", "--base-dir", install.home, "--host", "127.0.0.1", "--port", String(port)],
    cwd: install.home,
    env: liveServerEnv(install.home, `${stubs.dir}:${NODE_DIR}`, egressLog),
    logPath: serverLog,
  });
  // Whatever fails below, the server started here goes with the test.
  yield* Effect.addFinalizer(() => server.kill);
  yield* awaitLog({
    logPath: serverLog,
    text: "BD Code server is ready",
    server,
    timeout: Duration.minutes(3),
  });

  const realCli = writeRealCli(stubs.dir);
  // One session for everything the fixture does, so the coordinator policy sees one hand.
  const client = yield* wsClient({
    home: install.home,
    origin: `http://127.0.0.1:${port}`,
    cli: realCli,
  });

  const projectId = yield* client.createProject({ title: "Live", workspaceRoot: workspace });

  // A run in flight: the agent starts the turn and never ends it.
  const launched = yield* client.launchThread({
    projectId,
    title: "In flight",
    instanceId: HELD_INSTANCE,
    model: "held",
    text: "Hold this turn.",
  });
  const inFlightThreadId = launched.threadId;
  yield* Effect.promise(() => fired.awaitHit);
  let projection = yield* client.threadProjection(inFlightThreadId);
  assert.include(
    projection.runs.map((run) => run.status),
    "running",
    "the agent was prompted and holds the turn",
  );

  // A turn queued behind it.
  yield* client.sendMessage({ threadId: inFlightThreadId, text: "And then this one." });
  projection = yield* client.threadProjection(inFlightThreadId);
  assert.include(
    projection.runs.map((run) => run.status),
    "queued",
  );

  // An armed recovery: the agent fails this thread with a rate limit five seconds out, and the
  // server's worker arms it, as it does on the live install, on its next sweep.
  const limitedThread = yield* client.launchThread({
    projectId,
    title: "Armed",
    instanceId: HELD_INSTANCE,
    model: "limited",
    text: "Hit the limit.",
  });
  const armedThreadId = limitedThread.threadId;
  yield* client.awaitThreadStatus(armedThreadId, "failed");
  projection = yield* client.threadProjection(armedThreadId);
  const failure = projection.turnItems.find((item) => item.type === "error")?.failure;
  assert.strictEqual(failure?.class, "usage_limit");
  yield* client.awaitArm(armedThreadId);

  // An enabled interval task on the same agent, created the way the app creates one.
  const taskId = yield* client.createScheduledTask({
    projectId,
    instanceId: HELD_INSTANCE,
    title: "Hourly check",
    text: "Run the hourly check.",
  });

  // Lost the way a live server is: no shutdown, so nothing is terminalised, released or disarmed.
  yield* server.kill;
  const exited = yield* server.exited;
  assert.isTrue(Option.isSome(exited), "the server started here is gone");

  const state = readLiveState(install.database, [inFlightThreadId, armedThreadId]);
  assert.isDefined(state.inFlight, "a run is in flight in the fixture");
  assert.isDefined(state.queued, "a turn is queued in the fixture");
  assert.isDefined(state.armed, "a recovery is armed in the fixture");
  return {
    install,
    stubs,
    realCli,
    projectId: projectId!,
    inFlightThreadId,
    armedThreadId,
    taskId: taskId!,
    agentLog,
    egressLog,
    serverLog,
    state,
  } satisfies LiveInstall;
});
