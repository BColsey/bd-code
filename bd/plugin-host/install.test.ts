// @effect-diagnostics nodeBuiltinImport:off -- builds source folders on disk to copy and fake clones.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  classifySource,
  cloneArguments,
  copyFolder,
  fetchGit,
  isSafePluginId,
  type GitRunner,
} from "./install.ts";

const folders: Array<string> = [];
afterEach(async () => {
  for (const folder of folders.splice(0))
    await NodeFSP.rm(folder, { recursive: true, force: true });
});
const temporary = async () => {
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bd-install-"));
  folders.push(folder);
  return folder;
};

describe("classifySource", () => {
  it.each([
    ["github:owner/repo", { kind: "git", url: "https://github.com/owner/repo.git" }],
    ["github:owner/repo.git", { kind: "git", url: "https://github.com/owner/repo.git" }],
    ["https://example.com/p.git", { kind: "git", url: "https://example.com/p.git" }],
    ["ssh://git@example.com/p.git", { kind: "git", url: "ssh://git@example.com/p.git" }],
    ["git@example.com:owner/p.git", { kind: "git", url: "git@example.com:owner/p.git" }],
    ["/srv/plugins/notes", { kind: "folder", path: "/srv/plugins/notes" }],
  ])("accepts %s", (source, expected) => {
    expect(classifySource(source)).toEqual(expected);
  });

  it.each([
    ["plain http", "http://example.com/p.git"],
    ["a file URL", "file:///srv/p"],
    ["git's ext transport", "ext::sh-c-touch"],
    ["a relative folder", "plugins/notes"],
    ["an option as host", "ssh://-oProxyCommand=touch/p.git"],
    ["an option as user", "ssh://-oProxyCommand=x@example.com/p.git"],
    ["an option as scp path", "git@example.com:-u/p.git"],
    ["credentials in https", "https://user:pass@example.com/p.git"],
    ["a github path with more parts", "github:owner/repo/extra"],
    ["whitespace", "https://example.com/p.git --upload-pack=x"],
    ["nothing", "   "],
  ])("refuses %s", (_label, source) => {
    expect(classifySource(source)).toHaveProperty("error");
  });
});

describe("git installs", () => {
  it("clone over https and ssh only, one commit deep, without submodules", () => {
    expect(cloneArguments("https://example.com/p.git", "/plugins/.staging-1")).toEqual([
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      "-c",
      "protocol.ssh.allow=always",
      "clone",
      "--depth",
      "1",
      "--no-recurse-submodules",
      "--",
      "https://example.com/p.git",
      "/plugins/.staging-1",
    ]);
  });

  const fakeGit = (commit: string): { git: GitRunner; calls: Array<ReadonlyArray<string>> } => {
    const calls: Array<ReadonlyArray<string>> = [];
    return {
      calls,
      git: async (args) => {
        calls.push(args);
        if (args.includes("clone")) {
          const dir = args.at(-1) ?? "";
          await NodeFSP.mkdir(NodePath.join(dir, ".git"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
          await NodeFSP.writeFile(NodePath.join(dir, "plugin.json"), "{}");
          return "";
        }
        return `${commit}\n`;
      },
    };
  };

  it("record the commit and drop .git", async () => {
    const dir = NodePath.join(await temporary(), "clone");
    const { git, calls } = fakeGit("a".repeat(40));
    expect(await fetchGit(git, "https://example.com/p.git", dir)).toBe("a".repeat(40));
    expect(calls[1]).toEqual(["-C", dir, "rev-parse", "HEAD"]);
    expect(await NodeFSP.readdir(dir)).toEqual(["plugin.json"]);
  });

  it("fail when git reports no commit", async () => {
    const dir = NodePath.join(await temporary(), "clone");
    await expect(fetchGit(fakeGit("main").git, "https://example.com/p.git", dir)).rejects.toThrow(
      "git did not report a commit.",
    );
  });
});

describe("copyFolder", () => {
  it("copies a plugin without its .git folder", async () => {
    const source = await temporary();
    await NodeFSP.mkdir(NodePath.join(source, ".git"));
    await NodeFSP.writeFile(NodePath.join(source, ".git", "config"), "[core]");
    await NodeFSP.mkdir(NodePath.join(source, "assets"));
    await NodeFSP.writeFile(NodePath.join(source, "assets", "app.js"), "run()");
    const target = NodePath.join(await temporary(), "copy");
    await copyFolder(source, target);
    expect(await NodeFSP.readdir(target)).toEqual(["assets"]);
    expect(await NodeFSP.readFile(NodePath.join(target, "assets", "app.js"), "utf8")).toBe("run()");
  });

  it("refuses a plugin holding a symbolic link", async () => {
    const source = await temporary();
    await NodeFSP.symlink(NodeOS.homedir(), NodePath.join(source, "home"));
    await expect(copyFolder(source, NodePath.join(await temporary(), "copy"))).rejects.toThrow(
      "home is a symbolic link.",
    );
  });
});

describe("isSafePluginId", () => {
  it.each([
    ["notes", true],
    ["notes.v2_beta-1", true],
    ["..", false],
    [".hidden", false],
    ["a..b", false],
    ["-dash", false],
    ["", false],
  ])("%j → %s", (id, safe) => {
    expect(isSafePluginId(id)).toBe(safe);
  });
});
