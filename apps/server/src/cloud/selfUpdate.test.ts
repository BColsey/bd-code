// @effect-diagnostics nodeBuiltinImport:off - the source check reads the module itself.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { ManagedPolicyDocument, ServerSelfUpdateInput } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServiceLauncherClient from "./serviceLauncherClient.ts";
import * as ServerSelfUpdate from "./selfUpdate.ts";

const target: ServerSelfUpdateInput = { targetVersion: "99.0.0" };

/** Every way a server could once update itself; each must now refuse (bd/adr/0009). */
const harness = Effect.fn("test.self_update_refusal")(function* (input: {
  readonly mode: "web" | "desktop";
  readonly managed: boolean;
  readonly desktopAppUpdate?: boolean;
  readonly policy?: ManagedPolicyDocument;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bd-self-update-" });
  const calls: Array<
    "launcher.requestUpdate" | "launcher.prepareTrial" | "desktop.run" | "desktop.commit"
  > = [];
  const managed = input.managed;
  const launcher = ServiceLauncherClient.ServiceLauncherClient.of({
    managed,
    protocol: managed ? 4 : undefined,
    requestUpdate: () =>
      Effect.sync(() => {
        calls.push("launcher.requestUpdate");
        return "launcher-id";
      }),
    prepareTrial: () =>
      Effect.sync(() => {
        calls.push("launcher.prepareTrial");
      }).pipe(Effect.as(undefined)),
  });
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
  );
  const desktop = DesktopAppUpdate.DesktopAppUpdate.of({
    available: input.desktopAppUpdate ?? false,
    run: () =>
      Effect.sync(() => calls.push("desktop.run")).pipe(
        Effect.andThen(Effect.die("unexpected desktop app update run")),
      ),
    commit: () =>
      Effect.sync(() => calls.push("desktop.commit")).pipe(
        Effect.andThen(Effect.die("unexpected desktop app update commit")),
      ),
  });
  const selfUpdate = yield* ServerSelfUpdate.make().pipe(
    Effect.provideService(
      ProcessRunner.ProcessRunner,
      ProcessRunner.ProcessRunner.of({
        run: () => Effect.die("no process runs for a refused update"),
      }),
    ),
    Effect.provideService(ServiceLauncherClient.ServiceLauncherClient, launcher),
    Effect.provideService(DesktopAppUpdate.DesktopAppUpdate, desktop),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.ExecutablePath, "/usr/bin/node"),
    Effect.provide(
      Layer.merge(
        ServerConfig.layer({ ...config, mode: input.mode }),
        ManagedPolicy.layerTest(input.policy),
      ),
    ),
  );
  return { selfUpdate, calls, path };
});

it.layer(NodeServices.layer)("server self update is refused (bd/adr/0009)", (it) => {
  it.effect.each([
    { mode: "web", managed: true, label: "a background service" },
    { mode: "web", managed: false, label: "a server started by hand" },
    { mode: "desktop", managed: true, label: "the desktop app's server" },
  ] as const)("$label: update fails with the reason and touches nothing", (options) =>
    Effect.gen(function* () {
      const { selfUpdate, calls } = yield* harness(options);
      const error = yield* selfUpdate.update(target).pipe(Effect.flip);
      expect(error._tag).toBe("ServerSelfUpdateError");
      expect(error.reason).toBe(ServerSelfUpdate.NO_SELF_UPDATE_REASON);
      expect(error.reason).toContain("does not update itself");
      // Staging only, a channel and a hand-off callback change nothing.
      const staged = yield* selfUpdate
        .update(
          { ...target, stageOnly: true, channel: "latest" },
          () => Effect.void,
          () => Effect.die("no hand-off for a refused update"),
        )
        .pipe(Effect.flip);
      expect(staged.reason).toBe(ServerSelfUpdate.NO_SELF_UPDATE_REASON);
      expect(calls).toEqual([]);
    }),
  );

  it.effect("the desktop app's server refuses even when the app says it can update", () =>
    Effect.gen(function* () {
      const { selfUpdate, calls } = yield* harness({
        mode: "desktop",
        managed: true,
        desktopAppUpdate: true,
      });
      const error = yield* selfUpdate.update(target).pipe(Effect.flip);
      expect(error.reason).toBe(ServerSelfUpdate.NO_SELF_UPDATE_REASON);
      const commit = yield* selfUpdate
        .commitDesktopUpdate("request-1", () => Effect.die("no hand-off for a refused update"))
        .pipe(Effect.flip);
      expect(commit.reason).toBe(ServerSelfUpdate.NO_SELF_UPDATE_REASON);
      expect(calls).toEqual([]);
    }),
  );

  it.effect("a managed policy that allows updates changes nothing", () =>
    Effect.gen(function* () {
      const { selfUpdate } = yield* harness({
        mode: "web",
        managed: true,
        policy: {
          schemaVersion: 1,
          organization: "Example Corp",
          limits: { updates: { mode: "auto" } },
        } as const,
      });
      const error = yield* selfUpdate.update(target).pipe(Effect.flip);
      expect(error.reason).toBe(ServerSelfUpdate.NO_SELF_UPDATE_REASON);
    }),
  );

  it.effect("the progress stream ends with the reason and no progress", () =>
    Effect.gen(function* () {
      const { selfUpdate } = yield* harness({ mode: "web", managed: true });
      // The stream fails with the reason; no progress event precedes it.
      const outcome = yield* ServerSelfUpdate.updateProgressStream(selfUpdate, target).pipe(
        Stream.runCollect,
        Effect.flip,
        Effect.scoped,
      );
      expect(outcome._tag).toBe("ServerSelfUpdateError");
      expect(outcome.reason).toBe(ServerSelfUpdate.NO_SELF_UPDATE_REASON);
    }),
  );

  it("advertises no self-update capability, whatever hosts the server", () => {
    expect(
      ServerSelfUpdate.resolveServerSelfUpdateCapability({
        desktopManaged: true,
        launcherManaged: true,
      }),
    ).toBeNull();
    expect(
      ServerSelfUpdate.resolveServerSelfUpdateCapability({
        desktopManaged: false,
        launcherManaged: true,
      }),
    ).toBeNull();
    expect(
      ServerSelfUpdate.resolveServerSelfUpdateCapability({
        desktopManaged: false,
        launcherManaged: false,
      }),
    ).toBeNull();
  });

  it("imports nothing that can open a connection or stage a runtime", () => {
    const text = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "selfUpdate.ts"), "utf8");
    expect(text).not.toContain("effect/http");
    expect(text).not.toContain("ensurePinnedRuntimeInstalled");
    expect(text).not.toContain("runStagedServicePreflight");
  });
});

it.layer(NodeServices.layer)("pruning runtimes on start", (it) => {
  const staleVersion = "0.0.1";
  const otherProcesses = ProcessRunner.ProcessRunner.of({
    run: () =>
      Effect.succeed({
        stdout: "p42\nftxt\nn/bin/sh\n",
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
  });

  const pruneOnStart = Effect.fn("test.prune_on_start")(function* (input: {
    readonly executable: "own runtime" | "elsewhere";
    readonly managed?: boolean;
    readonly symlinkedHome?: boolean;
    readonly servicePlistStarts?: string;
    readonly servicePlistThroughLink?: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prune-on-start-" });
    const realHome = path.join(tempDir, "home");
    const baseDir = input.symlinkedHome ? path.join(tempDir, "linked-home") : realHome;
    const versionsDir = path.join(baseDir, "runtime", "versions");
    yield* TestClock.setTime(24 * 60 * 60 * 1000);
    for (const version of [staleVersion, packageJson.version]) {
      const directory = path.join(realHome, "runtime", "versions", version);
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* fs.writeFileString(path.join(directory, "bdcode"), "");
      const sentinel = path.join(directory, ".install-complete");
      yield* fs.writeFileString(sentinel, `${version}\n`);
      yield* fs.utimes(sentinel, 0, 0);
    }
    if (input.symlinkedHome) yield* fs.symlink(realHome, baseDir);
    const userHome = path.join(tempDir, "user");
    if (input.servicePlistStarts !== undefined) {
      const agentsDir = path.join(userHome, "Library", "LaunchAgents");
      yield* fs.makeDirectory(agentsDir, { recursive: true });
      const programHome = input.servicePlistThroughLink
        ? path.join(tempDir, "alias-home")
        : baseDir;
      if (input.servicePlistThroughLink) yield* fs.symlink(realHome, programHome);
      const program = path.join(
        programHome,
        "runtime",
        "versions",
        input.servicePlistStarts,
        "bdcode",
      );
      yield* fs.writeFileString(
        path.join(agentsDir, "io.github.bcolsey.bdcode.service.plist"),
        `<plist><dict>\n<key>ProgramArguments</key>\n<array>\n<string>${program}</string>\n<string>__service-launcher</string>\n</array>\n</dict></plist>\n`,
      );
    }
    // Like `process.execPath`, the running runtime is reported by its real path.
    const executablePath =
      input.executable === "own runtime"
        ? yield* fs.realPath(path.join(versionsDir, packageJson.version, "bdcode"))
        : "/usr/local/bin/node";
    const removed = yield* ServerSelfUpdate.pruneRuntimesOnStart({
      baseDir,
      managed: input.managed ?? false,
    }).pipe(
      Effect.provideService(HostProcess.ExecutablePath, executablePath),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(HostProcess.HomeDirectory, userHome),
      Effect.provideService(ProcessRunner.ProcessRunner, otherProcesses),
    );
    return { removed, remaining: (yield* fs.readDirectory(versionsDir)).toSorted() };
  });

  // The SSH launcher runs `bdcode serve` straight from the pinned runtime, with no boot service.
  it.effect("prunes for a server started from its home's pinned runtime", () =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({ executable: "own runtime" });
      expect(removed).toEqual([staleVersion]);
      expect(remaining).toEqual([packageJson.version]);
    }),
  );

  it.effect("recognizes its runtime through a symlinked T3 home", () =>
    Effect.gen(function* () {
      const { removed } = yield* pruneOnStart({ executable: "own runtime", symlinkedHome: true });
      expect(removed).toEqual([staleVersion]);
    }),
  );

  it.effect("prunes for a boot-service server wherever it runs from", () =>
    Effect.gen(function* () {
      const { removed } = yield* pruneOnStart({ executable: "elsewhere", managed: true });
      expect(removed).toEqual([staleVersion]);
    }),
  );

  // In-place updates move the active version but leave the launch agent on the launcher's runtime.
  it.effect.each([
    { name: "", throughLink: false },
    { name: " through a symlinked T3 home", throughLink: true },
  ])("keeps the runtime a stopped service's launch agent starts$name", ({ throughLink }) =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({
        executable: "own runtime",
        servicePlistStarts: staleVersion,
        servicePlistThroughLink: throughLink,
      });
      expect(removed).toEqual([]);
      expect(remaining).toEqual([staleVersion, packageJson.version].toSorted());
    }),
  );

  it.effect("leaves runtimes alone for an unmanaged server started elsewhere", () =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({ executable: "elsewhere" });
      expect(removed).toEqual([]);
      expect(remaining).toEqual([staleVersion, packageJson.version].toSorted());
    }),
  );
});

it("a host crosses tracks only to a release that knows its whole database", () => {
  const cross = (
    serverVersion: string,
    targetVersion: string,
    targetDatabaseMigration: number | undefined,
    databaseMigration = 72,
  ) =>
    ServerSelfUpdate.trackSwitchBlockReason({
      serverVersion,
      targetVersion,
      targetDatabaseMigration,
      databaseMigration: () => databaseMigration,
    });
  const nightly = "0.1.4-nightly.20261027.3796";

  expect(cross(nightly, "0.1.4", 72)).toBeNull();
  // Another client moved this host to a newer Nightly after the switch was planned.
  expect(cross(nightly, "0.1.4", 72, 73)).toContain("does not support yet");
  expect(cross(nightly, "0.1.4", undefined)).toContain("Cannot confirm");
  // A Stable tag can carry a migration the latest Nightly lacks.
  expect(cross("0.1.4", nightly, 72, 73)).toContain("does not support yet");
  expect(cross("0.1.3", "0.1.4", undefined)).toBeNull();
  // A database that exists but cannot be read proves nothing.
  expect(
    ServerSelfUpdate.trackSwitchBlockReason({
      serverVersion: nightly,
      targetVersion: "0.1.4",
      targetDatabaseMigration: 72,
      databaseMigration: () => undefined,
    }),
  ).toContain("Cannot confirm");
});
