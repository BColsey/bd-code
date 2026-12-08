// @effect-diagnostics nodeBuiltinImport:off -- builds a small git repository on disk to scan.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { findUpstreamNames, renameUpstreamNames } from "./names.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const repo = (files: Record<string, string>) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-names-test-"));
  made.push(dir);
  for (const [name, content] of Object.entries(files)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(dir, name)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, name), content);
  }
  NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: dir });
  NodeChildProcess.execFileSync("git", ["add", "-A"], { cwd: dir });
  return dir;
};

describe("renameUpstreamNames", () => {
  it("renames a name right after a string escape, and none inside a longer word", () => {
    expect(
      renameUpstreamNames(String.raw`"./t3-1.2.3-linux-x64/bdcode\r\nt3-1.2.3-linux-x64/client/"`)
        .text,
    ).toBe(String.raw`"./bdcode-1.2.3-linux-x64/bdcode\r\nbdcode-1.2.3-linux-x64/client/"`);
    expect(renameUpstreamNames(String.raw`env="a\nT3CODE_LAN=1";nota3-thread`).text).toBe(
      String.raw`env="a\nBDCODE_LAN=1";nota3-thread`,
    );
  });
});

describe("findUpstreamNames", () => {
  it("names each upstream name with its line, and each path that holds one", () => {
    const dir = repo({ "skills/t3-workflows/SKILL.md": "---\nname: t3-workflows\n---\n" });
    expect(findUpstreamNames(dir)).toEqual([
      "skills/t3-workflows/SKILL.md: the path holds an upstream name",
      expect.stringMatching(/^skills\/t3-workflows\/SKILL\.md:2: skill: t3-workflows/),
    ]);
  });

  it("passes a path the rebrand has moved before the move is staged", () => {
    const dir = repo({ "skills/t3-workflows/SKILL.md": "---\nname: bd-workflows\n---\n" });
    NodeFS.mkdirSync(NodePath.join(dir, "skills", "bd-workflows"));
    NodeFS.renameSync(
      NodePath.join(dir, "skills", "t3-workflows", "SKILL.md"),
      NodePath.join(dir, "skills", "bd-workflows", "SKILL.md"),
    );
    expect(findUpstreamNames(dir)).toEqual([]);
  });
});
