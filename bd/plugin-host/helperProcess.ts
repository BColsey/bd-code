// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- helper processes are plain Node child processes, stopped as a process group.
import * as NodeChildProcess from "node:child_process";

import { ENV_NAME } from "../plugin-policy/manifest.ts";

const PASSED = ["PATH", "HOME", "LANG"] as const;
const TEMP = { unix: ["TMPDIR"], windows: ["TEMP", "TMP"] } as const;
export const HELPER_STOP_GRACE_MS = 3000;
// oxlint-disable-next-line t3code/no-global-process-runtime -- the M3 host starts helpers outside any Effect runtime.
const PLATFORM = process.platform;

export interface HelperEnvironmentInput {
  readonly serverEnv: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly declared?: Readonly<Record<string, string>> | undefined;
  readonly port: number;
  readonly pluginId: string;
  readonly pluginDir: string;
}

/**
 * The whole environment a helper process gets. Nothing else from the server passes, so its tokens,
 * API keys and `T3CODE_*` settings stay out. The port variables come last and cannot be overridden.
 */
export function helperEnvironment(input: HelperEnvironmentInput): Record<string, string> {
  const windows = input.platform === "win32";
  // Windows names are case-insensitive; one key per name, the later value wins.
  const env = new Map<string, readonly [string, string]>();
  const put = (name: string, value: string) =>
    env.set(windows ? name.toUpperCase() : name, [name, value]);
  const serverValue = (name: string) =>
    windows
      ? Object.entries(input.serverEnv).find(([key]) => key.toUpperCase() === name)?.[1]
      : input.serverEnv[name];

  for (const name of [...PASSED, ...(windows ? TEMP.windows : TEMP.unix)]) {
    const value = serverValue(name);
    if (value !== undefined) put(name, value);
  }
  const fixed: ReadonlyArray<readonly [string, string]> = [
    ["PORT", String(input.port)],
    ["M3_PLUGIN_PORT", String(input.port)],
    ["M3_PLUGIN_ID", input.pluginId],
    ["M3_PLUGIN_DIR", input.pluginDir],
  ];
  for (const [name, value] of Object.entries(input.declared ?? {})) {
    if (ENV_NAME.test(name)) put(name, value);
  }
  for (const [name, value] of fixed) put(name, value);
  return Object.fromEntries(env.values());
}

export interface HelperRuntime {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>>;
}

/** Starts a helper in its own process group with the clean environment (guide 5.6). */
export function spawnHelperProcess(
  pluginId: string,
  runtime: HelperRuntime,
  pluginDir: string,
  port: number,
  serverEnv: Readonly<Record<string, string | undefined>> = process.env,
): NodeChildProcess.ChildProcess {
  return NodeChildProcess.spawn(runtime.command, [...runtime.args], {
    cwd: pluginDir,
    env: helperEnvironment({
      serverEnv,
      platform: PLATFORM,
      declared: runtime.env,
      port,
      pluginId,
      pluginDir,
    }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: PLATFORM !== "win32",
    windowsHide: true,
  });
}

const groupAlive = (pgid: number) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
};

const signalGroup = (pgid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-pgid, signal);
  } catch {
    // The group is already gone.
  }
};

/**
 * Stops a helper and everything it started: `SIGTERM` to the group, then `SIGKILL` to whatever is
 * left of the group after the grace period. Resolves once the group is gone or has been killed.
 */
export function stopHelperProcess(
  child: NodeChildProcess.ChildProcess,
  graceMs: number = HELPER_STOP_GRACE_MS,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return Promise.resolve();
  if (PLATFORM === "win32") {
    return new Promise((resolve) => {
      const killer = NodeChildProcess.spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("error", () => {
        child.kill();
        resolve();
      });
      killer.once("exit", () => resolve());
    });
  }
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      child.off("exit", onExit);
      resolve();
    };
    const timer = setTimeout(() => {
      if (groupAlive(pid)) signalGroup(pid, "SIGKILL");
      finish();
    }, graceMs);
    const onExit = () => {
      if (!groupAlive(pid)) finish();
    };
    child.on("exit", onExit);
    signalGroup(pid, "SIGTERM");
    if (child.exitCode !== null || child.signalCode !== null) onExit();
  });
}
