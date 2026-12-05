// @effect-diagnostics nodeBuiltinImport:off -- installs fetch plugins with git or copy folders on disk.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { validatePluginManifest, type M3PluginManifest } from "../../m3/plugin-host/manifest.ts";
import { listPluginFiles } from "./lockFile.ts";

export type InstallSource =
  | { readonly kind: "git"; readonly url: string }
  | { readonly kind: "folder"; readonly path: string };

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const GITHUB = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/;
const SCP = /^git@([^:/\s]+):([A-Za-z0-9_.~][A-Za-z0-9_.~/-]*)$/;
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const GIT_TIMEOUT_MS = 120_000;

/** Where a plugin comes from. Git over https or ssh, or an absolute local folder; nothing else. */
export function classifySource(raw: string): InstallSource | { readonly error: string } {
  const source = raw.trim();
  if (source === "" || /\s/.test(source)) return { error: "The source must be one word." };
  if (source.startsWith("github:")) {
    const match = GITHUB.exec(source.slice("github:".length).replace(/^\/+|\/+$/g, ""));
    return match
      ? { kind: "git", url: `https://github.com/${match[1]}/${match[2]}.git` }
      : { error: "Use github:owner/repository." };
  }
  if (source.startsWith("git@")) {
    const match = SCP.exec(source);
    return match && HOST.test(match[1] ?? "")
      ? { kind: "git", url: source }
      : { error: "That git address is not one BD Code accepts." };
  }
  if (source.startsWith("https://") || source.startsWith("ssh://")) {
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      return { error: "That address is not a URL." };
    }
    if (!HOST.test(url.hostname)) return { error: "That host name is not one BD Code accepts." };
    if (url.password || (url.protocol === "https:" && url.username)) {
      return { error: "Leave credentials out of the address; git uses its own." };
    }
    if (url.username && !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(url.username)) {
      return { error: "That user name is not one BD Code accepts." };
    }
    return { kind: "git", url: source };
  }
  if (source.startsWith("http://")) return { error: "Plain http is refused; use https." };
  if (URL_SCHEME.test(source) && !WINDOWS_DRIVE.test(source)) {
    return { error: "Only https, ssh, github: and local folders can be installed." };
  }
  const expanded = source.replace(/^~(?=$|[\\/])/, NodeOS.homedir());
  if (!NodePath.isAbsolute(expanded)) return { error: "A local folder must be an absolute path." };
  return { kind: "folder", path: NodePath.resolve(expanded) };
}

/** Runs git and returns its standard output. Injected in tests. */
export type GitRunner = (args: ReadonlyArray<string>) => Promise<string>;

/** Only https and ssh, whatever the user's git configuration allows. */
export const cloneArguments = (url: string, dir: string): ReadonlyArray<string> => [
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
  url,
  dir,
];

export const runGit: GitRunner = (args) =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn("git", [...args], {
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
        GIT_ALLOW_PROTOCOL: "https:ssh",
      },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-4000);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `git exited with code ${code ?? "unknown"}.`));
    });
  });

/** Clones into `dir`, records the commit and removes `.git`. */
export async function fetchGit(git: GitRunner, url: string, dir: string): Promise<string> {
  await git(cloneArguments(url, dir));
  const commit = (await git(["-C", dir, "rev-parse", "HEAD"])).trim();
  if (!COMMIT.test(commit)) throw new Error("git did not report a commit.");
  await NodeFSP.rm(NodePath.join(dir, ".git"), { recursive: true, force: true });
  return commit;
}

/** Copies a plugin folder without its `.git`, refusing links and anything too big. */
export async function copyFolder(source: string, dir: string): Promise<void> {
  const stat = await NodeFSP.stat(source).catch(() => undefined);
  if (!stat?.isDirectory()) throw new Error(`${source} is not a folder.`);
  const files = await listPluginFiles(source, { skipTopLevelGit: true });
  await NodeFSP.mkdir(dir, { recursive: true });
  for (const file of files) {
    const target = NodePath.join(dir, ...file.relative.split("/"));
    await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
    await NodeFSP.copyFile(file.absolute, target, NodeFSP.constants.COPYFILE_EXCL);
  }
}

export async function readManifestIn(dir: string, fallbackId?: string): Promise<M3PluginManifest> {
  const path = NodePath.join(dir, "plugin.json");
  const stat = await NodeFSP.lstat(path).catch(() => undefined);
  if (!stat?.isFile()) throw new Error("The plugin has no plugin.json.");
  if (stat.size > MAX_MANIFEST_BYTES) throw new Error("plugin.json is too big.");
  let raw: unknown;
  try {
    raw = JSON.parse(await NodeFSP.readFile(path, "utf8"));
  } catch {
    throw new Error("plugin.json is not JSON.");
  }
  const validated = validatePluginManifest(raw, fallbackId);
  if (!validated.ok) throw new Error(validated.error);
  return validated.manifest;
}

/** Folder and lock-path safe: no leading dot and no `..`, unlike `sanitizePluginId` allows. */
export const isSafePluginId = (id: string): boolean =>
  /^[a-z0-9][a-z0-9._-]{0,127}$/.test(id) && !id.includes("..");

export function inferIdFromSource(source: InstallSource): string {
  const text = source.kind === "git" ? source.url : source.path;
  const last = text
    .replace(/[\\/]+$/, "")
    .replace(/\.git$/i, "")
    .split(/[/:\\]/)
    .findLast((segment) => segment.length > 0);
  return last ?? "plugin";
}
