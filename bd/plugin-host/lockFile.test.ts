// @effect-diagnostics nodeBuiltinImport:off -- builds plugin folders on disk to hash and tamper with.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { termsOf } from "../plugin-policy/permissions.ts";
import {
  PluginHasher,
  readLock,
  readPluginFile,
  sha256,
  termsDigest,
  writeLock,
  type PluginLock,
} from "./lockFile.ts";

const folders: Array<string> = [];
afterEach(async () => {
  for (const folder of folders.splice(0))
    await NodeFSP.rm(folder, { recursive: true, force: true });
});

const plugin = async (files: Record<string, string>) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bd-lock-"));
  folders.push(root);
  for (const [relative, text] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(root, relative)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, relative), text);
  }
  return root;
};

describe("PluginHasher", () => {
  it("hashes every file by its relative path", async () => {
    const root = await plugin({ "plugin.json": "{}", "assets/app.js": "run()" });
    expect(await new PluginHasher().hashFolder(root)).toEqual({
      "assets/app.js": sha256("run()"),
      "plugin.json": sha256("{}"),
    });
  });

  it.each([
    [
      "a changed file",
      (root: string) => NodeFSP.writeFile(NodePath.join(root, "a.js"), "evil()"),
      "a.js changed.",
    ],
    [
      "an added file",
      (root: string) => NodeFSP.writeFile(NodePath.join(root, "b.js"), "x"),
      "b.js was added.",
    ],
    [
      "a removed file",
      (root: string) => NodeFSP.rm(NodePath.join(root, "a.js")),
      "a.js was removed.",
    ],
    [
      "a symbolic link",
      (root: string) => NodeFSP.symlink("/etc/passwd", NodePath.join(root, "c.txt")),
      "c.txt is a symbolic link.",
    ],
  ])("refuses %s", async (_label, tamper, problem) => {
    const root = await plugin({ "plugin.json": "{}", "a.js": "run()" });
    const hasher = new PluginHasher();
    const locked = await hasher.hashFolder(root);
    expect(await hasher.verifyFolder(root, locked)).toBeUndefined();
    await tamper(root);
    expect(await hasher.verifyFolder(root, locked)).toBe(problem);
  });

  it("refuses to hash a folder holding a symbolic link", async () => {
    const root = await plugin({ "plugin.json": "{}" });
    await NodeFSP.symlink(NodeOS.homedir(), NodePath.join(root, "home"));
    await expect(new PluginHasher().hashFolder(root)).rejects.toThrow("home is a symbolic link.");
  });
});

describe("readPluginFile", () => {
  it("reads a locked file whose bytes match", async () => {
    const root = await plugin({ "index.html": "<p>hi</p>", "a/b.css": "p{}" });
    const locked = await new PluginHasher().hashFolder(root);
    expect(new TextDecoder().decode(await readPluginFile(root, "a/b.css", locked))).toBe("p{}");
  });

  it.each([
    "../outside.txt",
    "a/../index.html",
    "./index.html",
    "/etc/passwd",
    "a\\b.css",
    "",
    "a//b.css",
  ])("refuses the path %j", async (relative) => {
    const root = await plugin({ "index.html": "x", "a/b.css": "p{}" });
    expect(await readPluginFile(root, relative, undefined)).toBeUndefined();
  });

  it("refuses a file reached through a symbolic link, even unlocked", async () => {
    const outside = await plugin({ "secret.txt": "secret" });
    const root = await plugin({ "index.html": "x" });
    await NodeFSP.symlink(NodePath.join(outside, "secret.txt"), NodePath.join(root, "file.txt"));
    await NodeFSP.symlink(outside, NodePath.join(root, "dir"));
    expect(await readPluginFile(root, "file.txt", undefined)).toBeUndefined();
    expect(await readPluginFile(root, "dir/secret.txt", undefined)).toBeUndefined();
  });

  it("refuses a file that is not in the lock or no longer matches it", async () => {
    const root = await plugin({ "index.html": "x" });
    const locked = await new PluginHasher().hashFolder(root);
    await NodeFSP.writeFile(NodePath.join(root, "extra.js"), "y");
    expect(await readPluginFile(root, "extra.js", locked)).toBeUndefined();
    await NodeFSP.writeFile(NodePath.join(root, "index.html"), "changed");
    expect(await readPluginFile(root, "index.html", locked)).toBeUndefined();
  });

  it("refuses a file above the size limit", async () => {
    const root = await plugin({ "index.html": "0123456789" });
    expect(await readPluginFile(root, "index.html", undefined, 9)).toBeUndefined();
  });
});

describe("lock files", () => {
  const terms = termsOf({
    id: "notes",
    apiVersion: 2,
    runtime: { type: "static", entry: "index.html" },
    subscriptions: [],
  });
  const lock: PluginLock = {
    lockVersion: 1,
    pluginId: "notes",
    folder: "notes",
    install: { kind: "copy", source: "/src/notes", installedAt: "2026-12-04T00:00:00.000Z" },
    files: { "index.html": sha256("x") },
    consent: { terms, termsDigest: termsDigest(terms), at: "2026-12-04T00:00:00.000Z" },
  };

  it("round-trips", async () => {
    const path = NodePath.join(await plugin({}), "notes", "lock.json");
    await writeLock(path, lock);
    expect(await readLock(path)).toEqual(lock);
  });

  it.each([
    ["missing", undefined],
    ["not JSON", "{"],
    ["another version", JSON.stringify({ ...lock, lockVersion: 2 })],
    [
      "terms without lists",
      JSON.stringify({ ...lock, consent: { ...lock.consent, terms: { pluginId: "notes" } } }),
    ],
  ])("reads a lock that is %s as no lock", async (_label, text) => {
    const path = NodePath.join(await plugin({}), "lock.json");
    if (text !== undefined) await NodeFSP.writeFile(path, text);
    expect(await readLock(path)).toBeUndefined();
  });
});
