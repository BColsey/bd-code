// @effect-diagnostics nodeBuiltinImport:off - node:path.win32 stands in for a Windows host in one test; the source check reads the module itself.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ProcessRunner from "../processRunner.ts";
import {
  findPosixLauncher,
  ensurePinnedRuntimeInstalled,
  pinnedRuntimeCommand,
  pinnedRuntimePaths,
  PinnedRuntimeInstallError,
  type PinnedRuntimeProgress,
  posixLauncherScript,
  prunePinnedRuntimes,
  resolveLauncherPath,
  standaloneRuntimeDir,
} from "./pinnedRuntime.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "./serviceProtocol.ts";

const version = "1.2.3";

/** A runtime laid out as the install scripts leave it, under a home of its own. */
const makeSourceRuntime = Effect.fn("makeSourceRuntime")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sourceHome = yield* fs.makeTempDirectoryScoped({ prefix: "bd-source-home-" });
  const versionDir = path.join(sourceHome, "runtime", "versions", version);
  yield* fs.makeDirectory(versionDir, { recursive: true });
  yield* fs.writeFileString(path.join(versionDir, "bdcode"), "#!/bin/sh\necho bdcode v" + version);
  yield* fs.writeFileString(path.join(versionDir, "resource-monitor"), "monitor");
  yield* fs.makeDirectory(path.join(versionDir, "lib"), { recursive: true });
  yield* fs.writeFileString(path.join(versionDir, "lib", "libatomic.so.1"), "lib");
  return { versionDir, executable: path.join(versionDir, "bdcode") };
});

const recordProgress = () => {
  const stages: Array<PinnedRuntimeProgress["stage"]> = [];
  return { stages, onProgress: (progress: PinnedRuntimeProgress) => stages.push(progress.stage) };
};

it.layer(NodeServices.layer)("ensurePinnedRuntimeInstalled", (it) => {
  it.effect("copies the runtime this process runs from, and downloads nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bd-pinned-copy-" });
      const source = yield* makeSourceRuntime();
      const progress = recordProgress();
      const paths = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        runningExecutable: source.executable,
        onProgress: progress.onProgress,
        validate: (candidate) =>
          fs.exists(candidate.entryPath).pipe(
            Effect.flatMap((exists) => (exists ? Effect.void : Effect.die("missing runtime"))),
            Effect.orDie,
          ),
      });
      assert.equal(paths.entryPath, path.join(paths.versionDir, "bdcode"));
      assert.deepEqual(pinnedRuntimeCommand(paths), { command: paths.entryPath, args: [] });
      assert.equal(yield* fs.readFileString(paths.sentinelPath), `${version}\n`);
      assert.equal(yield* fs.readFileString(paths.entryPath), `#!/bin/sh\necho bdcode v${version}`);
      assert.equal(
        yield* fs.readFileString(path.join(paths.versionDir, "lib", "libatomic.so.1")),
        "lib",
      );
      assert.equal(
        yield* fs.readFileString(path.join(paths.versionDir, "resource-monitor")),
        "monitor",
      );
      // The source stays where it was: a copy, never a move.
      assert.isTrue(yield* fs.exists(source.executable));
      assert.deepEqual(progress.stages, ["copy", "validate"]);
      assert.deepEqual(yield* fs.readDirectory(path.dirname(paths.versionDir)), [version]);
    }),
  );

  it.effect("reuses the runtime already complete under this home", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bd-pinned-cached-" });
      const paths = pinnedRuntimePaths(path, baseDir, version, "linux");
      yield* fs.makeDirectory(paths.versionDir, { recursive: true });
      yield* fs.writeFileString(paths.entryPath, "runtime");
      yield* fs.writeFileString(paths.sentinelPath, `${version}\n`);
      const source = yield* makeSourceRuntime();
      const progress = recordProgress();
      const validated: Array<string> = [];
      const installed = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        runningExecutable: source.executable,
        onProgress: progress.onProgress,
        validate: (candidate) => Effect.sync(() => validated.push(candidate.versionDir)),
      });
      assert.equal(installed.versionDir, paths.versionDir);
      assert.deepEqual(validated, [paths.versionDir]);
      assert.deepEqual(progress.stages, ["cached"]);
      assert.equal(yield* fs.readFileString(paths.entryPath), "runtime");
    }),
  );

  it.effect("marks this home's own runtime complete when only its marker is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bd-pinned-own-" });
      const paths = pinnedRuntimePaths(path, baseDir, version, "linux");
      yield* fs.makeDirectory(paths.versionDir, { recursive: true });
      yield* fs.writeFileString(paths.entryPath, "runtime");
      const installed = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        // The launcher runs the executable inside this very home.
        runningExecutable: paths.entryPath,
        validate: () => Effect.void,
      });
      assert.equal(installed.versionDir, paths.versionDir);
      assert.equal(yield* fs.readFileString(paths.entryPath), "runtime");
      assert.equal(yield* fs.readFileString(paths.sentinelPath), `${version}\n`);
    }),
  );

  it.effect("replaces an incomplete pinned runtime with a copy of the running one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bd-pinned-incomplete-" });
      const paths = pinnedRuntimePaths(path, baseDir, version, "linux");
      yield* fs.makeDirectory(paths.versionDir, { recursive: true });
      yield* fs.writeFileString(path.join(paths.versionDir, "bdcode"), "half written");
      const source = yield* makeSourceRuntime();
      yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        runningExecutable: source.executable,
        validate: () => Effect.void,
      });
      assert.equal(yield* fs.readFileString(paths.entryPath), `#!/bin/sh\necho bdcode v${version}`);
      assert.equal(yield* fs.readFileString(paths.sentinelPath), `${version}\n`);
    }),
  );

  it.effect("publishes nothing when the copy fails validation", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bd-pinned-invalid-" });
      const source = yield* makeSourceRuntime();
      const error = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        runningExecutable: source.executable,
        validate: () =>
          Effect.fail(
            new PinnedRuntimeInstallError({
              step: "verifying the pinned bdcode runtime",
              exitCode: 1,
            }),
          ),
      }).pipe(Effect.flip);
      assert.strictEqual(error._tag, "PinnedRuntimeInstallError");
      if (error._tag !== "PinnedRuntimeInstallError") throw new Error("unreachable");
      assert.equal(error.step, "verifying the pinned bdcode runtime");
      const versionsDir = path.dirname(
        pinnedRuntimePaths(path, baseDir, version, "linux").versionDir,
      );
      assert.isFalse(
        yield* fs.exists(pinnedRuntimePaths(path, baseDir, version, "linux").versionDir),
      );
      assert.deepEqual(
        (yield* fs.readDirectory(versionsDir)).filter((entry) => !entry.startsWith(".")),
        [],
      );
      // No staging tree outlives the failure either.
      assert.deepEqual(yield* fs.readDirectory(versionsDir), []);
    }),
  );

  it.effect(
    "refuses, and says how to install by hand, when the running executable is no runtime",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bd-pinned-nodev-" });
        const error = yield* ensurePinnedRuntimeInstalled({
          baseDir,
          version,
          fs,
          path,
          platform: "linux",
          runningExecutable: yield* HostProcess.ExecutablePath,
          validate: () => Effect.die("must not validate anything"),
        }).pipe(Effect.flip);
        assert.strictEqual(error._tag, "PinnedRuntimeInstallError");
        if (error._tag !== "PinnedRuntimeInstallError") throw new Error("unreachable");
        assert.include(error.message, "BD Code does not download itself");
        assert.include(
          error.message,
          pinnedRuntimePaths(path, baseDir, version, "linux").versionDir,
        );
        assert.include(error.message, "scripts/install.sh");
        assert.isFalse(
          yield* fs.exists(pinnedRuntimePaths(path, baseDir, version, "linux").versionDir),
        );
      }),
  );
});

it("pinnedRuntime imports no module that can open a connection (bd/adr/0009)", () => {
  const text = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "pinnedRuntime.ts"), "utf8");
  assert.notInclude(text, "effect/http");
  assert.notInclude(text, "fetch(");
  assert.notInclude(text, "releases/download");
  assert.notInclude(text, "api.github.com");
});

it("standaloneRuntimeDir is the version folder of a runtime, and undefined for any other layout", () => {
  const path = NodePath.posix;
  assert.equal(
    standaloneRuntimeDir(path, "/home/u/.bdcode/runtime/versions/1.2.3/bdcode"),
    "/home/u/.bdcode/runtime/versions/1.2.3",
  );
  assert.equal(
    standaloneRuntimeDir(path, "/opt/bdcode/runtime/versions/1.2.3/bdcode.exe"),
    "/opt/bdcode/runtime/versions/1.2.3",
  );
  assert.isUndefined(standaloneRuntimeDir(path, "/w/apps/server/dist-exe/bdcode"));
  assert.isUndefined(standaloneRuntimeDir(path, "/home/u/.local/bin/bdcode"));
  assert.isUndefined(standaloneRuntimeDir(path, "/x/versions/bdcode"));
});

it.layer(NodeServices.layer)("prunePinnedRuntimes", (it) => {
  const lsofRunner = (stdout: string) =>
    ProcessRunner.ProcessRunner.of({
      run: () =>
        Effect.succeed({
          stdout,
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        }),
    });

  const setup = Effect.fn(function* (versions: ReadonlyArray<string>) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-prune-" });
    const versionsDir = path.join(baseDir, "runtime", "versions");
    const now = Duration.toMillis(Duration.days(1));
    yield* TestClock.setTime(now);
    const install = Effect.fn(function* (
      version: string,
      completed: "long ago" | "just now" | "never" = "long ago",
    ) {
      const directory = path.join(versionsDir, version);
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* fs.writeFileString(path.join(directory, "bdcode"), "");
      if (completed === "never") return;
      const sentinel = path.join(directory, ".install-complete");
      yield* fs.writeFileString(sentinel, `${version}\n`);
      const at = completed === "just now" ? now : 0;
      yield* fs.utimes(sentinel, at, at);
    });
    for (const version of versions) yield* install(version);
    return { baseDir, versionsDir, install };
  });

  it.effect("removes only completed runtimes nothing references", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir, install } = yield* setup([
        "1.0.0",
        "1.1.0",
        "1.2.0",
        "1.2.5",
        "1.3.0",
        "1.3.5",
        "1.4.0",
        "1.5.0",
        "2.0.0",
        "2.1.0",
      ]);
      // A downgrade another process installed but has not pointed anything at yet.
      yield* install("0.5.0", "just now");
      yield* install("1.0.1", "never");
      yield* install(".staging-abc", "never");
      yield* install(".pruned-0.8.0");
      yield* install("other", "never");
      yield* fs.symlink(path.join(versionsDir, "other"), path.join(versionsDir, "0.9.0"));
      const binDir = path.join(baseDir, "bin");
      const customBinDir = path.join(baseDir, "custom-bin");
      yield* fs.makeDirectory(binDir);
      yield* fs.makeDirectory(customBinDir);
      // Chained: the launcher reaches its runtime through a second link.
      yield* fs.symlink(
        path.join(versionsDir, "1.2.0", "bdcode"),
        path.join(baseDir, "alias-bdcode"),
      );
      yield* fs.symlink(path.join(baseDir, "alias-bdcode"), path.join(binDir, "bdcode"));
      yield* fs.symlink(
        path.join(versionsDir, "1.2.5", "bdcode"),
        path.join(customBinDir, "bdcode"),
      );
      yield* fs.writeFileString(
        path.join(baseDir, "runtime", "launchers"),
        `${path.join(customBinDir, "bdcode")}\n`,
      );
      yield* fs.writeFileString(
        path.join(baseDir, "runtime", "service-state.json"),
        JSON.stringify({
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.4.0",
          update: { id: "u", fromVersion: "1.4.0", targetVersion: "1.5.0", status: "rolled-back" },
        }),
      );

      const removed = yield* prunePinnedRuntimes({
        baseDir,
        keep: ["2.0.0"],
        references: [`ExecStart=${path.join(versionsDir, "1.3.5", "bdcode")} __service-launcher`],
      }).pipe(
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          lsofRunner(`p42\nftxt\nn${path.join(versionsDir, "1.3.0", "bdcode")}\n`),
        ),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, { BDCODE_INSTALL_BIN_DIR: binDir }),
      );

      // 1.2.0 is the default launcher, 1.2.5 a recorded one, 1.3.0 running, 1.3.5 in the unit,
      // 1.4.0 active, 1.5.0 the rolled-back target, 2.0.0 the caller's, 0.5.0 just installed.
      // Being newer than the caller's version does not keep 2.1.0.
      assert.deepEqual(removed.toSorted(), ["0.8.0", "1.0.0", "1.1.0", "2.1.0"]);
      // The launcher found on PATH is remembered for a service that cannot see it.
      assert.equal(
        yield* fs.readFileString(path.join(baseDir, "runtime", "launchers")),
        `${path.join(customBinDir, "bdcode")}\n\n${path.join(binDir, "bdcode")}\n`,
      );
      assert.deepEqual((yield* fs.readDirectory(versionsDir)).toSorted(), [
        ".staging-abc",
        "0.5.0",
        "0.9.0",
        "1.0.1",
        "1.2.0",
        "1.2.5",
        "1.3.0",
        "1.3.5",
        "1.4.0",
        "1.5.0",
        "2.0.0",
        "other",
      ]);
    }),
  );

  it.effect("removes the runtime a committed update replaced", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir } = yield* setup(["1.0.0", "1.1.0"]);
      yield* fs.writeFileString(
        path.join(baseDir, "runtime", "service-state.json"),
        JSON.stringify({
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          activeVersion: "1.1.0",
          update: { id: "u", fromVersion: "1.0.0", targetVersion: "1.1.0", status: "committed" },
        }),
      );

      const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["1.1.0"] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, lsofRunner("p1\nftxt\nn/bin/sh\n")),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, {}),
      );
      assert.deepEqual(removed, ["1.0.0"]);
    }),
  );

  it.effect("removes a staging directory an interrupted install abandoned long ago", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir, install } = yield* setup(["1.0.0"]);
      yield* install(".staging-abc", "never");
      yield* fs.utimes(path.join(versionsDir, ".staging-abc"), 0, 0);

      yield* prunePinnedRuntimes({ baseDir, keep: ["1.0.0"] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, lsofRunner("p1\nftxt\nn/bin/sh\n")),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, {}),
      );
      assert.deepEqual(yield* fs.readDirectory(versionsDir), ["1.0.0"]);
    }),
  );

  it.effect.each([
    { name: "its directory is on PATH", onPath: true, recorded: false, linkedHome: false },
    {
      name: "an earlier prune recorded its entry as a launcher",
      onPath: false,
      recorded: true,
      linkedHome: false,
    },
    {
      name: "its real directory in a symlinked home is on PATH",
      onPath: true,
      recorded: false,
      linkedHome: true,
    },
  ])("removes a runtime only its own entry names when $name", ({ onPath, recorded, linkedHome }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
      const binDir = path.join(baseDir, "bin");
      yield* fs.makeDirectory(binDir);
      yield* fs.symlink(path.join(versionsDir, "1.1.0", "bdcode"), path.join(binDir, "bdcode"));
      const ownDir = path.join(versionsDir, "1.0.0");
      if (recorded) {
        yield* fs.writeFileString(
          path.join(baseDir, "runtime", "launchers"),
          `${path.join(ownDir, "bdcode")}\n`,
        );
      }

      const home = linkedHome
        ? path.join(yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-link-" }), "home")
        : baseDir;
      if (linkedHome) yield* fs.symlink(baseDir, home);

      // The launch agent puts the running runtime's own directory on PATH.
      const removed = yield* prunePinnedRuntimes({ baseDir: home, keep: ["2.0.0"] }).pipe(
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          lsofRunner("p1\nftxt\nn/sbin/launchd\n"),
        ),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, {
          BDCODE_INSTALL_BIN_DIR: binDir,
          PATH: onPath ? `${ownDir}:/usr/bin:/bin` : "/usr/bin:/bin",
        }),
      );
      assert.deepEqual(removed, ["1.0.0"]);
    }),
  );

  it.effect.each([
    { name: "a launcher inside the versions directory", via: "bin" as const },
    { name: "a PATH directory linked to its version directory", via: "linked dir" as const },
    {
      name: "a PATH directory in the versions directory linked to its version directory",
      via: "linked versions dir" as const,
    },
  ])("keeps a runtime $name names", ({ via }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
      let pathDirs = "/usr/bin:/bin";
      if (via === "bin") {
        // The installer accepts any bin directory, including one under the versions directory.
        const binDir = path.join(versionsDir, "bin");
        yield* fs.makeDirectory(binDir);
        yield* fs.symlink(path.join(versionsDir, "1.0.0", "bdcode"), path.join(binDir, "bdcode"));
        yield* fs.writeFileString(
          path.join(baseDir, "runtime", "launchers"),
          `${path.join(binDir, "bdcode")}\n`,
        );
      } else {
        const linkedDir = path.join(via === "linked dir" ? baseDir : versionsDir, "current");
        yield* fs.symlink(path.join(versionsDir, "1.0.0"), linkedDir);
        pathDirs = `${linkedDir}:${pathDirs}`;
      }

      const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          lsofRunner("p1\nftxt\nn/sbin/launchd\n"),
        ),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, { PATH: pathDirs }),
      );
      assert.deepEqual(removed, ["1.1.0"]);
    }),
  );

  it.effect.each([
    // An interrupted append cut this record short.
    { name: "an unterminated launcher record", recorded: "/opt/t", cut: "" },
    // Another process's append is cut short after prune reads the records.
    { name: "a record cut short after the read", recorded: "/opt/t3\n", cut: "/opt/t" },
  ])("remembers a launcher found on PATH after $name", ({ recorded, cut }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
      const binDir = path.join(baseDir, "custom-bin");
      yield* fs.makeDirectory(binDir);
      yield* fs.symlink(path.join(versionsDir, "1.0.0", "bdcode"), path.join(binDir, "bdcode"));
      const launchersFile = path.join(baseDir, "runtime", "launchers");
      yield* fs.writeFileString(launchersFile, recorded);
      const prune = (environment: Record<string, string>) =>
        prunePinnedRuntimes({ baseDir, keep: [] }).pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, lsofRunner("p1\nftxt\nn/bin/sh\n")),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Environment, environment),
          Effect.provideService(HostProcess.HomeDirectory, baseDir),
        );

      yield* prune({ PATH: binDir }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readFileString: (file, encoding) =>
            fs
              .readFileString(file, encoding)
              .pipe(
                Effect.tap(() =>
                  file === launchersFile
                    ? fs.writeFileString(file, cut, { flag: "a" })
                    : Effect.void,
                ),
              ),
        }),
      );
      // A service that cannot see the interactive PATH.
      const removed = yield* prune({});

      assert.deepEqual(removed, []);
      assert.isTrue(yield* fs.exists(path.join(versionsDir, "1.0.0", "bdcode")));
    }),
  );

  it.effect("matches a Windows shim whatever its casing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
      const shim = path.join(baseDir, "bdcode.cmd");
      yield* fs.writeFileString(
        shim,
        `@echo off\r\n"${path.join(versionsDir, "1.0.0", "bdcode.exe").toUpperCase()}" %*`,
      );
      yield* fs.writeFileString(path.join(baseDir, "runtime", "launchers"), `${shim}\n`);

      const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          lsofRunner("C:\\Windows\\explorer.exe\n"),
        ),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Environment, {}),
      );
      assert.deepEqual(removed, ["1.1.0"]);
    }),
  );

  it.effect.each([
    { name: "the process list is unavailable", state: undefined, lsof: "" },
    { name: "the service state is unparseable", state: "{", lsof: "p1\nftxt\nn/sbin/launchd\n" },
    {
      name: "the service state cannot be read",
      state: null,
      lsof: "p1\nftxt\nn/sbin/launchd\n",
    },
  ])("keeps everything when $name", ({ state, lsof }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, versionsDir } = yield* setup(["1.0.0"]);
      const statePath = path.join(baseDir, "runtime", "service-state.json");
      if (state === null) yield* fs.makeDirectory(statePath);
      else if (state !== undefined) yield* fs.writeFileString(statePath, state);

      const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, lsofRunner(lsof)),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, { BDCODE_INSTALL_BIN_DIR: baseDir }),
      );
      assert.deepEqual(removed, []);
      assert.deepEqual(yield* fs.readDirectory(versionsDir), ["1.0.0"]);
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "keeps a runtime a process runs through a symlink",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { baseDir, versionsDir } = yield* setup(["1.0.0", "1.1.0"]);
        const entry = path.join(versionsDir, "1.0.0", "bdcode");
        // Multicall coreutils (Ubuntu's uutils) refuse to run renamed, so copy Node instead.
        yield* fs.copyFile(process.execPath, entry);
        yield* fs.chmod(entry, 0o755);
        const link = path.join(baseDir, "bdcode");
        yield* fs.symlink(entry, link);
        // Its argv names only the link, as with `bdcode serve` run from PATH. Removing the link after
        // spawning leaves the process's executable as the only reference.
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        yield* spawner.spawn(ChildProcess.make(link, ["-e", "setTimeout(() => {}, 30_000)"]));
        yield* fs.remove(link);

        const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.Environment, { BDCODE_INSTALL_BIN_DIR: baseDir }),
          Effect.provide(ProcessRunner.layer),
        );
        assert.deepEqual(removed, ["1.1.0"]);
      }),
  );
});

// NTFS reports no exec bits, and these lookups pass over files without them.
const posixHost = HostProcess.Platform.defaultValue() !== "win32";

it.layer(NodeServices.layer)("launcher lookup on PATH", (it) => {
  it.effect.skipIf(!posixHost)(
    "resolves an empty entry of a nonempty PATH against the working directory",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-launcher-path-" });
        const launcher = path.join(root, "bdcode");
        yield* fs.writeFileString(launcher, "", { mode: 0o755 });
        const missing = path.join(root, "missing");
        const lookup = (platform: NodeJS.Platform, searchPath: string) =>
          resolveLauncherPath.pipe(
            Effect.provideService(HostProcess.InvokedAs, "bdcode"),
            Effect.provideService(HostProcess.Platform, platform),
            Effect.provideService(HostProcess.Environment, { PATH: searchPath }),
            Effect.provideService(HostProcess.WorkingDirectory, root),
          );

        assert.equal(yield* lookup("linux", `:${missing}`), launcher);
        assert.equal(yield* lookup("linux", `${missing}:`), launcher);
        assert.equal(yield* lookup("linux", `${missing}::${missing}`), launcher);
        // An empty PATH searches nothing, and Windows has no such rule.
        assert.isUndefined(yield* lookup("linux", ""));
        assert.isUndefined(yield* lookup("win32", `;${missing}`));
      }),
  );

  it.effect.skipIf(!posixHost)("finds a launcher script through an empty PATH entry", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-launcher-path-" });
      const versionsDir = path.join(root, ".t3", "runtime", "versions");
      const executable = path.join(versionsDir, "1.0.0", "bdcode");
      yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
      yield* fs.writeFileString(executable, "", { mode: 0o755 });
      const bin = path.join(root, "bin");
      yield* fs.makeDirectory(bin);
      yield* fs.writeFileString(path.join(bin, "bdcode"), posixLauncherScript(executable), {
        mode: 0o755,
      });
      const script = yield* fs.realPath(path.join(bin, "bdcode"));
      const missing = path.join(root, "missing");
      const lookup = (searchPath: string) =>
        findPosixLauncher({ launchedAs: executable, versionsDir }).pipe(
          Effect.provideService(HostProcess.Environment, {
            PATH: searchPath,
            BDCODE_INSTALL_BIN_DIR: missing,
          }),
          Effect.provideService(HostProcess.WorkingDirectory, bin),
        );

      assert.equal(yield* lookup(`:${missing}`), script);
      assert.equal(yield* lookup(`${missing}:`), script);
      // An empty PATH searches nothing, not even the working directory.
      assert.isUndefined(yield* lookup(""));
    }),
  );
});
