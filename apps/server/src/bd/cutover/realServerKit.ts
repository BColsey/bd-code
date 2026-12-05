/**
 * Starts the real BD Code server from this worktree on a temporary home (bd/specs/rehearsal-isolation.md):
 * the stand-in for the installed `bdcode` is a shell wrapper around `apps/server/src/bin.ts`, the
 * provider executable is a stub on PATH that records every call, and loopback listeners stand in
 * for a linked machine and a forge. Nothing here reaches a real provider, forge or peer.
 */
// @effect-diagnostics nodeBuiltinImport:off -- The kit writes plain Node and shell scripts to a temporary folder and spawns node directly.
import {
  CommandId,
  DEFAULT_RUNTIME_MODE,
  EnvironmentHttpApi,
  MessageId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as NodeWS from "@effect/platform-node/NodeWS";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Socket } from "effect/socket";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

const REPO_ROOT = NodePath.resolve(
  NodePath.join(import.meta.dirname, "..", "..", "..", "..", ".."),
);
const SERVER_ENTRY = NodePath.join(REPO_ROOT, "apps", "server", "src", "bin.ts");
export const EGRESS_HOOK = NodePath.join(REPO_ROOT, "bd", "egress-test", "hook.mjs");
export const NODE_DIR = NodePath.dirname(process.execPath);

export class RealServerError extends Schema.TaggedError<RealServerError>()("RealServerError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** A `bdcode` that runs this worktree's CLI: `import`, `serve` and `--version` are the real ones. */
export const writeRealCli = (dir: string): string => {
  const path = NodePath.join(dir, "bdcode-real");
  NodeFS.writeFileSync(
    path,
    `#!/bin/sh\nexec ${shellWord(process.execPath)} ${shellWord(SERVER_ENTRY)} "$@"\n`,
  );
  NodeFS.chmodSync(path, 0o755);
  return path;
};

const shellWord = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/**
 * The provider executable the server would start: records its argv, answers `--version` like a
 * CLI, and tells the test it was run by connecting to `firedPort` before exiting.
 */
export const writeProviderStub = (dir: string, name: string, firedPort: number): string => {
  const path = NodePath.join(dir, name);
  NodeFS.writeFileSync(
    path,
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
import { connect } from "node:net";
const log = ${JSON.stringify(NodePath.join(dir, `${name}.calls`))};
appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.argv.includes("--version")) { console.log("${name}-stub 0.0.0"); process.exit(0); }
const socket = connect(${firedPort}, "127.0.0.1", () => socket.end());
socket.on("error", () => process.exit(1));
setTimeout(() => process.exit(1), 2_000);
`,
  );
  NodeFS.chmodSync(path, 0o755);
  return path;
};

/**
 * The fixture's agent: an ACP agent over stdio that records every request and announces each
 * `session/prompt` to `firedPort`. Model `held` starts the turn and never ends it; model `limited`
 * (unless `holdAll`) answers with a rate limit seconds away, recorded as a usage limit.
 */
export const writeHeldAgent = (
  dir: string,
  logPath: string,
  firedPort: number,
  options: { readonly holdAll?: boolean } = {},
): string => {
  const path = NodePath.join(dir, `held-agent-${NodePath.basename(logPath, ".calls")}.mjs`);
  NodeFS.writeFileSync(
    path,
    `import { appendFileSync } from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";
const log = ${JSON.stringify(logPath)}, firedPort = ${firedPort}, holdAll = ${options.holdAll === true};
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const record = (entry) => appendFileSync(log, JSON.stringify(entry) + "\\n");
const announce = () => { const socket = connect(firedPort, "127.0.0.1", () => socket.end()); socket.on("error", () => {}); };
let model = null, session = null;
createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === undefined) return;
  const params = message.params ?? {};
  record({ method: message.method, model: params.modelId ?? model, cwd: params.cwd ?? null, prompt: typeof params.prompt?.at(-1)?.content?.at(-1)?.text === "string" ? params.prompt.at(-1).content.at(-1).text.slice(0, 80) : null });
  if (params.modelId !== undefined && typeof params.modelId === "string") model = params.modelId;
  switch (message.method) {
    case "initialize":
      return send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true } }, authMethods: [], agentInfo: { name: "held-agent", version: "1" } } });
    case "session/new":
    case "session/load":
      session = message.method === "session/load" ? String(params.sessionId) : "held-session";
      return send({ id: message.id, result: { ...(message.method === "session/new" ? { sessionId: session } : {}), models: { currentModelId: model ?? "held", availableModels: [{ modelId: "held", name: "Held" }, { modelId: "limited", name: "Limited" }] } } });
    case "session/set_model":
      model = String(params.modelId);
      return send({ id: message.id, result: {} });
    case "session/prompt":
      announce();
      if (!holdAll && model === "limited") return send({ id: message.id, error: { code: -32000, message: "rate limit exceeded, reset after 5s" } });
      send({ method: "session/update", params: { sessionId: session, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Holding this turn until the server is gone." } } } });
      return undefined;
    default:
      return send({ id: message.id, error: { code: -32601, message: "Method not found" } });
  }
});
`,
  );
  return path;
};

export interface AgentCall {
  readonly method: string;
  readonly model: string | null;
  readonly cwd: string | null;
  /** The last text block of the prompt, as the server sent it; null for other requests. */
  readonly prompt: string | null;
}

/** Every request the held agent received, in order. */
export const agentCalls = (logPath: string): ReadonlyArray<AgentCall> =>
  NodeFS.existsSync(logPath)
    ? NodeFS.readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as AgentCall)
    : [];

export const stubCalls = (dir: string, name: string): ReadonlyArray<ReadonlyArray<string>> =>
  NodeFS.existsSync(NodePath.join(dir, `${name}.calls`))
    ? NodeFS.readFileSync(NodePath.join(dir, `${name}.calls`), "utf8")
        .trim()
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as ReadonlyArray<string>)
    : [];

export interface RecordingListener {
  readonly port: number;
  readonly connections: () => number;
  readonly close: () => void;
}

/** A loopback listener standing in for a peer or a forge; counts the connections it receives. */
export const listen = (): Promise<RecordingListener> =>
  new Promise((resolve, reject) => {
    let connections = 0;
    const server = NodeNet.createServer((socket) => {
      connections += 1;
      socket.on("error", () => {});
      socket.destroy();
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address !== null ? address.port : 0,
        connections: () => connections,
        close: () => server.close(),
      });
    });
  });

/** A loopback listener the provider stub announces itself to: the signal that a dispatch ran. */
export interface FiredSignal {
  readonly port: number;
  readonly awaitHit: Promise<void>;
  /** Resolves once `count` announcements arrived in total. */
  readonly awaitHits: (count: number) => Promise<void>;
  readonly hits: () => number;
  readonly close: () => void;
}

export const firedSignal = (): Promise<FiredSignal> =>
  new Promise((resolve, reject) => {
    let count = 0;
    const waiters: Array<{ readonly at: number; readonly done: () => void }> = [];
    const settle = () => {
      for (let index = waiters.length - 1; index >= 0; index -= 1) {
        const waiter = waiters[index];
        if (waiter === undefined || waiter.at > count) continue;
        waiters.splice(index, 1);
        waiter.done();
      }
    };
    const awaitHits = (target: number) =>
      new Promise<void>((done) => {
        waiters.push({ at: target, done });
        settle();
      });
    const server = NodeNet.createServer((socket) => {
      socket.on("error", () => {});
      socket.destroy();
      count += 1;
      settle();
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address !== null ? address.port : 0,
        awaitHit: awaitHits(1),
        awaitHits,
        hits: () => count,
        close: () => server.close(),
      });
    });
  });

export interface RealServer {
  readonly pid: () => number | undefined;
  readonly stop: Effect.Effect<void, never>;
  /** SIGKILL to the PID started here: the crash a live copy's server never came back from. */
  readonly kill: Effect.Effect<void, never>;
  readonly exited: Effect.Effect<Option.Option<number>, never>;
}

/** Starts the real server with exactly `env`, mirroring its output to `logPath`. */
export const startRealServer = Effect.fn("realServer.start")(function* (input: {
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly logPath: string;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const child = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [SERVER_ENTRY, ...input.args], {
      cwd: input.cwd,
      env: input.env,
      extendEnv: false,
      stdin: "ignore",
    }),
  );
  const mirror = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
    Effect.forkScoped(
      Stream.runForEach(Stream.decodeText(stream), (text) =>
        fs.writeFileString(input.logPath, text, { flag: "a" }),
      ).pipe(Effect.ignore),
    );
  yield* mirror(child.stdout);
  yield* mirror(child.stderr);
  const pid = Number(child.pid);
  return {
    pid: () => pid,
    stop: Effect.gen(function* () {
      if (!(yield* Effect.orElseSucceed(child.isRunning, () => false))) return;
      yield* Effect.ignore(child.kill({ killSignal: "SIGTERM", forceKillAfter: "60 seconds" }));
    }),
    kill: Effect.gen(function* () {
      if (!(yield* Effect.orElseSucceed(child.isRunning, () => false))) return;
      yield* Effect.ignore(child.kill({ killSignal: "SIGKILL" }));
    }),
    exited: child.isRunning.pipe(
      Effect.flatMap((running) =>
        running
          ? Effect.succeedNone
          : Effect.map(child.exitCode, (code) => Option.some(Number(code))),
      ),
      Effect.orElseSucceed(() => Option.some(-1)),
    ),
  } satisfies RealServer;
});

export interface RpcClient {
  /** Creates a project through the HTTP API, signed in with the same session. */
  readonly createProject: (input: {
    readonly title: string;
    readonly workspaceRoot: string;
  }) => Effect.Effect<string, unknown>;
  /** Launches a thread on the held agent with a first message; the agent is prompted at once. */
  readonly launchThread: (input: {
    readonly projectId: string;
    readonly title: string;
    readonly instanceId: string;
    readonly model: string;
    readonly text: string;
  }) => Effect.Effect<
    { readonly threadId: string; readonly projection: ThreadProjection },
    unknown
  >;
  /** Sends a message to a thread; a busy thread queues it. */
  readonly sendMessage: (input: {
    readonly threadId: string;
    readonly text: string;
  }) => Effect.Effect<void, unknown>;
  readonly dispatchCommand: (command: {
    readonly type: "thread.metadata.update";
    readonly commandId: string;
    readonly threadId: string;
    readonly limitRecovery: {
      readonly runId: string;
      readonly resetAt: string;
      readonly autoResume: boolean;
    };
  }) => Effect.Effect<void, unknown>;
  readonly threadProjection: (threadId: string) => Effect.Effect<ThreadProjection, unknown>;
  /** Resolves when one of the thread's runs has `status`, from the subscription's snapshot or its next event. */
  readonly awaitThreadStatus: (threadId: string, status: string) => Effect.Effect<void, unknown>;
  /** Resolves when the server arms the thread's usage-limit recovery to resume on its own. */
  readonly awaitArm: (threadId: string) => Effect.Effect<void, unknown>;
  /** Creates an enabled interval task on the held agent through the real API; returns its id. */
  readonly createScheduledTask: (input: {
    readonly projectId: string;
    readonly instanceId: string;
    readonly title: string;
    readonly text: string;
  }) => Effect.Effect<string, unknown>;
  /** The task list as the server sees it, from its subscription's first snapshot. */
  readonly scheduledTasks: () => Effect.Effect<ReadonlyArray<TaskSummary>, unknown>;
}

/** The parts of a scheduled task the fixture reads and asserts on. */
export interface TaskSummary {
  readonly id: string;
  readonly nextRunAt: string | null;
  readonly enabled: boolean;
  readonly runCount: number;
}

/** The parts of a thread projection the fixture reads and asserts on. */
export interface ThreadProjection {
  readonly thread: {
    readonly id: string;
    readonly limitRecovery: {
      readonly runId: string;
      readonly resetAt: string;
      readonly autoResume: boolean;
    } | null;
  };
  readonly runs: ReadonlyArray<{
    readonly id: string;
    readonly status: string;
    readonly queueHeld: boolean | null;
    readonly userMessageId: string;
  }>;
  readonly turnItems: ReadonlyArray<{
    readonly type: string;
    readonly runId: string | null;
    readonly failure: { readonly class: string; readonly resetAt?: string } | null;
  }>;
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly text: string;
    readonly createdBy: string;
  }>;
}

/**
 * One session of the server on `home`, signed in through its own CLI, used for the HTTP API and
 * the websocket both, so every thread it starts is its own to change. Built into the caller's scope.
 */
export const wsClient = Effect.fn("realServer.wsClient")(function* (input: {
  readonly home: string;
  readonly origin: string;
  readonly cli: string;
}) {
  const issued = yield* runProcess({
    command: input.cli,
    args: ["auth", "session", "issue", "--token-only", "--base-dir", input.home],
  });
  if (issued.code !== 0) {
    return yield* new RealServerError({
      detail: `issuing a session token failed: ${issued.stderr}`,
    });
  }
  const authorization = `Bearer ${issued.stdout.trim()}`;
  const { ticket } = yield* HttpClient.execute(
    HttpClientRequest.post(`${input.origin}/api/auth/websocket-ticket`).pipe(
      HttpClientRequest.setHeader("authorization", authorization),
    ),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ ticket: Schema.String }))),
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError(
      (cause) => new RealServerError({ detail: `no websocket ticket: ${String(cause)}` }),
    ),
  );
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `${input.origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(NodeWS.layerWebSocketConstructor),
    ),
  );
  const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
  const failWith = (what: string) => (cause: unknown) =>
    new RealServerError({ detail: `${what}: ${String(cause)}` });
  const subscription = (threadId: string) =>
    client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({ threadId: ThreadId.make(threadId) });
  const takeFirst =
    (what: string) =>
    <A, E>(stream: Stream.Stream<A, E>): Effect.Effect<void, RealServerError> =>
      stream.pipe(Stream.take(1), Stream.runDrain, Effect.mapError(failWith(what)));
  const projection = (threadId: string) =>
    client[ORCHESTRATION_V2_WS_METHODS.getThreadProjection]({
      threadId: ThreadId.make(threadId),
    }).pipe(
      Effect.map((value) => value as unknown as ThreadProjection),
      Effect.mapError(failWith(`getThreadProjection ${threadId}`)),
    );
  return {
    createProject: ({ title, workspaceRoot }) =>
      HttpApiClient.make(EnvironmentHttpApi, { baseUrl: input.origin }).pipe(
        Effect.flatMap((api) =>
          api.projects.mutate({
            headers: { authorization },
            payload: {
              type: "project.create",
              commandId: CommandId.make(NodeCrypto.randomUUID()),
              projectId: ProjectId.make(NodeCrypto.randomUUID()),
              title,
              workspaceRoot,
            },
          }),
        ),
        Effect.map((created) => created.id),
        Effect.mapError(failWith("project.create")),
        Effect.provide(FetchHttpClient.layer),
        Effect.scoped,
      ),
    launchThread: ({ projectId, title, instanceId, model, text }) =>
      client[ORCHESTRATION_V2_WS_METHODS.launchThread]({
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        projectId: ProjectId.make(projectId),
        title,
        modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model },
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: { text, attachments: [] },
      }).pipe(
        Effect.map((launched) => ({
          threadId: launched.threadId,
          projection: launched.projection as unknown as ThreadProjection,
        })),
        Effect.mapError(failWith("launchThread")),
      ),
    sendMessage: ({ threadId, text }) =>
      client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "message.dispatch",
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        threadId: ThreadId.make(threadId),
        messageId: MessageId.make(NodeCrypto.randomUUID()),
        text,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      }).pipe(Effect.asVoid, Effect.mapError(failWith("message.dispatch"))),
    dispatchCommand: (command) =>
      client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: command.type,
        commandId: CommandId.make(command.commandId),
        threadId: ThreadId.make(command.threadId),
        limitRecovery: {
          runId: RunId.make(command.limitRecovery.runId),
          resetAt: command.limitRecovery.resetAt,
          autoResume: command.limitRecovery.autoResume,
        },
      }).pipe(Effect.asVoid, Effect.mapError(failWith("dispatchCommand"))),
    threadProjection: (threadId) => projection(threadId),
    awaitThreadStatus: (threadId, status) =>
      subscription(threadId).pipe(
        Stream.filter(
          (item) =>
            (item.kind === "snapshot" &&
              item.projection.runs.some((run) => run.status === status)) ||
            (item.kind === "event" &&
              item.event.type === "run.updated" &&
              item.event.payload.status === status),
        ),
        takeFirst(`awaiting ${status} on ${threadId}`),
      ),
    awaitArm: (threadId) =>
      subscription(threadId).pipe(
        Stream.filter(
          (item) =>
            (item.kind === "snapshot" &&
              item.projection.thread.limitRecovery?.autoResume === true) ||
            (item.kind === "event" &&
              item.event.type === "thread.metadata-updated" &&
              item.event.payload.limitRecovery?.autoResume === true),
        ),
        takeFirst(`awaiting the arm on ${threadId}`),
      ),
    createScheduledTask: ({ projectId, instanceId, title, text }) =>
      client[WS_METHODS.scheduledTasksUpsert]({
        title,
        prompt: text,
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make(projectId),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model: "held" },
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: "default",
      }).pipe(
        Effect.map((result) => result.task.id),
        Effect.mapError(failWith("scheduledTasks.upsert")),
      ),
    scheduledTasks: () =>
      client[WS_METHODS.scheduledTasksSubscribe]({}).pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.map(
          (results) => (results[0]?.tasks as ReadonlyArray<TaskSummary> | undefined) ?? [],
        ),
        Effect.mapError(failWith("scheduledTasks.subscribe")),
      ),
  } satisfies RpcClient;
});

/** Runs a command to completion with this process's environment; its output is the caller's to read. */
export const runProcess = Effect.fn("realServer.runProcess")(function* (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(input.command, [...input.args], {
      stdin: "ignore",
      ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    }),
  );
  const [stdout, stderr] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
    ],
    { concurrency: "unbounded" },
  );
  return { code: Number(yield* child.exitCode), stdout, stderr };
});

/**
 * Waits until the server's log contains `text`: the log is the server's own readiness signal.
 * Fails if the server exits first, or after `timeout`.
 */
export const awaitLog = Effect.fn("realServer.awaitLog")(function* (input: {
  readonly logPath: string;
  readonly text: string;
  readonly server: RealServer;
  readonly timeout: Duration.Duration;
}) {
  const fs = yield* FileSystem.FileSystem;
  const read = fs.readFileString(input.logPath).pipe(Effect.orElseSucceed(() => ""));
  const attempt = Effect.gen(function* () {
    const log = yield* read;
    if (log.includes(input.text)) return true;
    const exited = yield* input.server.exited;
    if (Option.isSome(exited)) {
      return yield* new RealServerError({
        detail: `the server exited with ${exited.value} before its log said "${input.text}"`,
      });
    }
    return false;
  });
  yield* attempt.pipe(
    Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: (found) => found }),
    Effect.timeoutOrElse({
      duration: input.timeout,
      orElse: () =>
        read.pipe(
          Effect.map(
            (log) =>
              new RealServerError({
                detail: `no "${input.text}" in ${input.logPath} within ${Duration.format(input.timeout)}:\n${log.slice(-2_000)}`,
              }),
          ),
        ),
    }),
    Effect.asVoid,
  );
});
