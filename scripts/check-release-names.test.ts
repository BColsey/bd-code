// @effect-diagnostics nodeBuiltinImport:off -- builds small release folders and archives on disk to scan.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { findReleaseNames, scanRelease } from "./check-release-names.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const release = (files: Record<string, string | Buffer>) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-release-names-test-"));
  made.push(dir);
  for (const [name, content] of Object.entries(files)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(dir, name)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, name), content);
  }
  return dir;
};

const executable = (text: string) =>
  Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0]), Buffer.from(text), Buffer.from([0])]);

describe("check-release-names", () => {
  it("passes a release whose client, executable and file names are BD Code's", () => {
    const dir = release({
      "client/index.html": '<link rel="icon" href="/black-web-favicon.ico">',
      "client/assets/app.js": 'fetch("/.well-known/bdcode/environment");open("bd-thread://v1/a")',
      bdcode: executable('process.env.BDCODE_HOME;"bdcode.json"'),
    });
    expect(scanRelease(dir)).toEqual([]);
  });

  it("names the file and the match for each upstream name in the client", () => {
    const dir = release({
      "client/assets/app.js": 'headers["x-t3-hook-outcome"]=1;const s="T3 Code";',
      "client/assets/app.js.map": '"x-t3-hook-outcome"',
    });
    const found = scanRelease(dir);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/client\/assets\/app\.js: header: .*x-t3-hook-outcome/);
    expect(found[1]).toMatch(/client\/assets\/app\.js: product name: .*T3 Code/);
  });

  it("sees a name right after a string escape, as minified code keeps it", () => {
    expect(findReleaseNames("x", String.raw`a="Made with\nT3 Code"`)).toEqual([
      expect.stringContaining("product name"),
    ]);
  });

  it("reads the executable's printable strings", () => {
    const found = scanRelease(
      release({ bdcode: executable("\0\0T3CODE_HOME\0window.M3Plugin = {\0") }),
    );
    expect(found).toEqual([
      expect.stringMatching(/bdcode: environment variable: T3CODE_HOME/),
      expect.stringMatching(/bdcode: plugin SDK: window\.M3Plugin = \{/),
    ]);
  });

  it("fails on a file named after upstream, wherever it is", () => {
    const found = scanRelease(
      release({
        "client/t3-black-web-favicon.ico": "",
        "resource-monitor/t3-resource-monitor": "",
      }),
    );
    expect(found).toEqual([
      expect.stringContaining("icon asset: client/t3-black-web-favicon.ico (file name)"),
      expect.stringContaining("resource monitor: resource-monitor/t3-resource-monitor (file name)"),
    ]);
  });

  it("keeps the compatibility names a release ships on purpose, and nothing beside them", () => {
    expect(
      findReleaseNames(
        "x",
        'const legacy="t3.json";const scheme="t3-thread";window.M3Plugin = window.BDPlugin;add("/api/m3-plugins")',
      ),
    ).toEqual([]);
    expect(findReleaseNames("x", "open('t3-thread://v1/a')")).toEqual([
      expect.stringContaining("thread link"),
    ]);
  });

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")("scans a CLI archive", () => {
    const stem = "bdcode-1.2.3-linux-x64";
    const dir = release({ [`${stem}/client/a.js`]: '"/api/m3-plugins/sdk.js"' });
    const archive = NodePath.join(dir, `${stem}.tar.gz`);
    NodeChildProcess.execFileSync("tar", ["-czf", archive, "-C", dir, stem]);
    expect(scanRelease(archive)).toEqual([
      expect.stringMatching(new RegExp(`${stem}\\.tar\\.gz/${stem}/client/a\\.js: plugin route`)),
    ]);
  });
});
