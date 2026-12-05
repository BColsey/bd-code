// @effect-diagnostics nodeBuiltinImport:off -- hashes plugin folders and reads and writes lock files on disk.
import * as NodeCrypto from "node:crypto";
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { PluginTerms } from "../plugin-policy/permissions.ts";

export const MAX_PLUGIN_FILES = 10_000;
export const MAX_PLUGIN_BYTES = 200 * 1024 * 1024;

export type InstallKind = "git" | "copy" | "link";

export interface PluginLock {
  readonly lockVersion: 1;
  readonly pluginId: string;
  /** The folder name under the plugins folder. A lock covers one folder only. */
  readonly folder: string;
  readonly install: {
    readonly kind: InstallKind;
    readonly source: string;
    readonly commit?: string;
    /** Real path a linked install points at. */
    readonly linkTarget?: string;
    readonly installedAt: string;
  };
  /** Relative path → SHA-256 of its bytes. Absent for a linked install. */
  readonly files?: Readonly<Record<string, string>>;
  readonly consent: {
    readonly terms: PluginTerms;
    readonly termsDigest: string;
    readonly at: string;
  };
}

export const sha256 = (bytes: Uint8Array | string): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

/** Fixed key order in `termsOf` makes this canonical. */
export const termsDigest = (terms: PluginTerms): string => sha256(JSON.stringify(terms));

interface FolderEntry {
  readonly relative: string;
  readonly absolute: string;
  readonly stat: NodeFS.Stats;
}

/** Every regular file under `root`, without following links. Refuses links and special files. */
export async function listPluginFiles(
  root: string,
  options: { readonly skipTopLevelGit?: boolean } = {},
): Promise<ReadonlyArray<FolderEntry>> {
  const found: Array<FolderEntry> = [];
  let bytes = 0;
  const visit = async (dir: string, prefix: string): Promise<void> => {
    for (const name of (await NodeFSP.readdir(dir)).toSorted()) {
      if (prefix === "" && name === ".git" && options.skipTopLevelGit) continue;
      const absolute = NodePath.join(dir, name);
      const relative = prefix === "" ? name : `${prefix}/${name}`;
      const stat = await NodeFSP.lstat(absolute);
      if (stat.isSymbolicLink()) throw new Error(`${relative} is a symbolic link.`);
      if (stat.isDirectory()) {
        await visit(absolute, relative);
        continue;
      }
      if (!stat.isFile()) throw new Error(`${relative} is not a regular file.`);
      found.push({ relative, absolute, stat });
      bytes += stat.size;
      if (found.length > MAX_PLUGIN_FILES) {
        throw new Error(`A plugin may hold at most ${MAX_PLUGIN_FILES} files.`);
      }
      if (bytes > MAX_PLUGIN_BYTES) {
        throw new Error(`A plugin may hold at most ${MAX_PLUGIN_BYTES} bytes.`);
      }
    }
  };
  await visit(root, "");
  return found;
}

/**
 * Hashes plugin files. A file's hash is reused while its size, times and inode are unchanged, so
 * listing plugins does not reread them.
 */
export class PluginHasher {
  private readonly cache = new Map<string, { readonly key: string; readonly hash: string }>();

  async hashFolder(root: string): Promise<Record<string, string>> {
    const files: Record<string, string> = {};
    for (const entry of await listPluginFiles(root)) {
      files[entry.relative] = await this.hashEntry(entry);
    }
    return files;
  }

  /** Why the folder no longer matches its lock, or undefined when it does. */
  async verifyFolder(
    root: string,
    locked: Readonly<Record<string, string>>,
  ): Promise<string | undefined> {
    let entries: ReadonlyArray<FolderEntry>;
    try {
      entries = await listPluginFiles(root);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    const seen = new Set<string>();
    for (const entry of entries) {
      seen.add(entry.relative);
      const expected = Object.hasOwn(locked, entry.relative) ? locked[entry.relative] : undefined;
      if (expected === undefined) return `${entry.relative} was added.`;
      if ((await this.hashEntry(entry)) !== expected) return `${entry.relative} changed.`;
    }
    const removed = Object.keys(locked).find((relative) => !seen.has(relative));
    return removed === undefined ? undefined : `${removed} was removed.`;
  }

  private async hashEntry(entry: FolderEntry): Promise<string> {
    const { stat } = entry;
    const key = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const cached = this.cache.get(entry.absolute);
    if (cached?.key === key) return cached.hash;
    const hash = sha256(await NodeFSP.readFile(entry.absolute));
    this.cache.set(entry.absolute, { key, hash });
    return hash;
  }
}

const SEGMENT = /^[^\\/\0]+$/;

/**
 * Reads one file a panel asks for. The path must name a file inside the plugin's real folder with
 * no link on the way, and, when the plugin is locked, its bytes must match the lock.
 */
export async function readPluginFile(
  rootDir: string,
  relative: string,
  locked: Readonly<Record<string, string>> | undefined,
  maxBytes: number = MAX_PLUGIN_BYTES,
): Promise<Uint8Array | undefined> {
  const segments = relative.split("/");
  if (segments.some((segment) => !SEGMENT.test(segment) || segment === "." || segment === "..")) {
    return undefined;
  }
  if (locked !== undefined && !Object.hasOwn(locked, relative)) return undefined;
  try {
    const root = await NodeFSP.realpath(rootDir);
    const absolute = NodePath.join(root, ...segments);
    if ((await NodeFSP.realpath(absolute)) !== absolute) return undefined;
    const stat = await NodeFSP.lstat(absolute);
    if (!stat.isFile() || stat.size > maxBytes) return undefined;
    const bytes = await NodeFSP.readFile(absolute);
    if (locked !== undefined && sha256(bytes) !== locked[relative]) return undefined;
    return bytes;
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringList = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const isTerms = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.pluginId === "string" &&
  isStringList(value.permissions) &&
  isStringList(value.network) &&
  (value.helper === null ||
    (isRecord(value.helper) &&
      typeof value.helper.command === "string" &&
      isStringList(value.helper.args) &&
      isStringList(value.helper.envNames)));

export async function readLock(path: string): Promise<PluginLock | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await NodeFSP.readFile(path, "utf8"));
  } catch {
    return undefined;
  }
  if (
    !isRecord(parsed) ||
    parsed.lockVersion !== 1 ||
    typeof parsed.pluginId !== "string" ||
    typeof parsed.folder !== "string" ||
    !isRecord(parsed.install) ||
    !["git", "copy", "link"].includes(String(parsed.install.kind)) ||
    typeof parsed.install.source !== "string" ||
    !isRecord(parsed.consent) ||
    !isTerms(parsed.consent.terms) ||
    (parsed.files !== undefined && !isRecord(parsed.files))
  ) {
    return undefined;
  }
  return parsed as unknown as PluginLock;
}

export async function writeLock(path: string, lock: PluginLock): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  const temporary = `${path}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  await NodeFSP.writeFile(temporary, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
  await NodeFSP.rename(temporary, path);
}
