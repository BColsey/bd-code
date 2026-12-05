/**
 * Starts the real BD Code server from this worktree on a temporary home (bd/specs/rehearsal-isolation.md):
 * the stand-in for the installed `bdcode` is a shell wrapper around `apps/server/src/bin.ts`, the
 * provider executable is a stub on PATH that records every call, and loopback listeners stand in
 * for a linked machine and a forge. Nothing here reaches a real provider, forge or peer.
 */
// @effect-diagnostics nodeBuiltinImport:off -- The kit writes plain Node and shell scripts to a temporary folder and spawns node directly.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as FileSystem from "effect/FileSystem";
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
  readonly close: () => void;
}

export const firedSignal = (): Promise<FiredSignal> =>
  new Promise((resolve, reject) => {
    let hit: () => void = () => {};
    const awaitHit = new Promise<void>((done) => {
      hit = done;
    });
    const server = NodeNet.createServer((socket) => {
      socket.on("error", () => {});
      socket.destroy();
      hit();
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address !== null ? address.port : 0,
        awaitHit,
        close: () => server.close(),
      });
    });
  });

export interface RealServer {
  readonly pid: () => number | undefined;
  readonly stop: Effect.Effect<void, never>;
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
