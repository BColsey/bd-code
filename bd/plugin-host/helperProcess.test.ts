// @effect-diagnostics nodeBuiltinImport:off -- spawns real helper processes to prove their environment and the group stop.
import type * as NodeChildProcess from "node:child_process";
import { describe, expect, it } from "vite-plus/test";

import { helperEnvironment, spawnHelperProcess, stopHelperProcess } from "./helperProcess.ts";

const serverEnv = {
  PATH: "/usr/bin",
  HOME: "/home/user",
  LANG: "en_GB.UTF-8",
  TMPDIR: "/tmp/user",
  BDCODE_AUTH_TOKEN: "secret-token",
  ANTHROPIC_API_KEY: "sk-secret",
  NODE_OPTIONS: "--require /somewhere/hook.js",
  SSH_AUTH_SOCK: "/run/user/agent",
};
const base = { port: 4100, pluginId: "notes", pluginDir: "/plugins/notes" };
const ports = {
  PORT: "4100",
  M3_PLUGIN_PORT: "4100",
  M3_PLUGIN_ID: "notes",
  M3_PLUGIN_DIR: "/plugins/notes",
};

const output = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let text = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("close", () => resolve(text));
  });

const firstLine = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let text = "";
    const onData = (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const end = text.indexOf("\n");
      if (end === -1) return;
      child.stdout?.off("data", onData);
      resolve(text.slice(0, end));
    };
    child.stdout?.on("data", onData);
    child.once("error", reject);
  });

describe("helperEnvironment", () => {
  it("passes PATH, HOME, LANG, the temp folder, the declared env and the port variables only", () => {
    expect(
      helperEnvironment({ ...base, serverEnv, platform: "linux", declared: { MODE: "dev" } }),
    ).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/user",
      LANG: "en_GB.UTF-8",
      TMPDIR: "/tmp/user",
      MODE: "dev",
      ...ports,
    });
  });

  it("does not let the declared env replace the port variables or use bad names", () => {
    const env = helperEnvironment({
      ...base,
      serverEnv: {},
      platform: "linux",
      declared: { PORT: "1", M3_PLUGIN_ID: "other", "BAD=NAME": "x", "1ST": "y" },
    });
    expect(env).toEqual(ports);
  });

  it("looks names up case-insensitively on Windows and passes TEMP and TMP", () => {
    const env = helperEnvironment({
      ...base,
      serverEnv: { Path: "C:\\bin", TEMP: "C:\\t", TMP: "C:\\t", APPDATA: "C:\\a", TMPDIR: "x" },
      platform: "win32",
      declared: { port: "1" },
    });
    expect(env).toEqual({ PATH: "C:\\bin", TEMP: "C:\\t", TMP: "C:\\t", ...ports });
  });
});

// oxlint-disable-next-line t3code/no-global-process-runtime -- POSIX process groups and signals only.
describe.skipIf(process.platform === "win32")("helper processes", () => {
  it("start with nothing else from the server's environment", async () => {
    const child = spawnHelperProcess(
      "notes",
      {
        command: process.execPath,
        args: ["-e", "process.stdout.write(JSON.stringify(process.env))"],
      },
      process.cwd(),
      4100,
      { ...process.env, BD_TEST_SECRET: "leak" },
    );
    const env: Record<string, string> = JSON.parse(await output(child));
    expect(env.BD_TEST_SECRET).toBeUndefined();
    expect(env.PORT).toBe("4100");
    const allowed = new Set(["PATH", "HOME", "LANG", "TMPDIR", ...Object.keys(ports)]);
    expect(Object.keys(env).filter((name) => !allowed.has(name))).toEqual([]);
  });

  it("stop with every process they started, even one that ignores SIGTERM", async () => {
    const grandchild = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);';
    const helper = [
      'const child = require("node:child_process").spawn(process.execPath, ["-e",',
      `${JSON.stringify(grandchild)}], { stdio: ["ignore", "inherit", "inherit"] });`,
      "console.log(child.pid); setInterval(() => {}, 1000);",
    ].join(" ");
    const child = spawnHelperProcess(
      "helper",
      { command: process.execPath, args: ["-e", helper] },
      process.cwd(),
      4100,
    );
    const grandchildPid = Number(await firstLine(child));
    // The pipe closes only when every process holding it, the grandchild included, has exited.
    const pipeClosed = new Promise((resolve) => child.stdout?.once("close", resolve));
    try {
      await stopHelperProcess(child, 50);
      await pipeClosed;
      expect(child.signalCode).toBe("SIGTERM");
    } finally {
      try {
        process.kill(grandchildPid, "SIGKILL");
      } catch {
        // Already stopped, as it should be.
      }
    }
  });
});
