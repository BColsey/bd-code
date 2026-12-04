// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off extendsNativeError:off -- wraps the standalone M3 plugin host (plain promises, no Effect failure channel): plugin files, locks, frames and the loopback helper proxy.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { M3PluginManifest, M3PluginRecord } from "../../m3/plugin-host/manifest.ts";
import type {
  M3PluginHttpRequest,
  M3PluginHttpResponse,
} from "../../m3/plugin-host/server/httpHandler.ts";
import { PluginHostManager } from "../../m3/plugin-host/server/PluginHostManager.ts";
import { panelResponseHeaders, srcdocDocument } from "../plugin-policy/csp.ts";
import type { ContributedCommand, GeneratedBy } from "../plugin-policy/manifest.ts";
import {
  consentNeeded,
  grantOf,
  offeredCommands,
  runsHelperProcess,
  termsOf,
  trustLevelOf,
  uncoveredTerms,
  type ConsentDecision,
  type PluginTerms,
  type TrustLevel,
} from "../plugin-policy/permissions.ts";
import { FrameTokens } from "./frameTokens.ts";
import {
  classifySource,
  copyFolder,
  fetchGit,
  inferIdFromSource,
  isSafePluginId,
  readManifestIn,
  runGit,
  type GitRunner,
} from "./install.ts";
import {
  listPluginFiles,
  PluginHasher,
  readLock,
  readPluginFile,
  termsDigest,
  writeLock,
  type InstallKind,
  type PluginLock,
} from "./lockFile.ts";

export class HostError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type PluginState = "ready" | "needs-consent" | "changed-on-disk" | "helpers-off" | "invalid";
export type PluginDelivery = "srcdoc" | "frame" | "full-trust" | null;

export interface BdInstallInfo {
  readonly kind: InstallKind;
  readonly source: string;
  readonly commit?: string;
  readonly installedAt: string;
}

/** What the web app reads to decide how, and whether, to load a plugin. */
export interface BdPluginInfo {
  readonly apiVersion: 1 | 2;
  readonly trust: TrustLevel;
  readonly helperProcess: boolean;
  /** What `decideCommand` and `decideEvent` read. */
  readonly grant: { readonly permissions: ReadonlyArray<string>; readonly legacy: boolean };
  readonly network: ReadonlyArray<string>;
  readonly commands: ReadonlyArray<ContributedCommand>;
  readonly generatedBy?: GeneratedBy;
  readonly install?: BdInstallInfo;
  readonly state: PluginState;
  readonly problem?: string;
  readonly delivery: PluginDelivery;
}

export interface BdPluginRecord extends M3PluginRecord {
  readonly bd: BdPluginInfo;
}

export interface BdPluginHostSettings {
  readonly helperProcesses: boolean;
}

export type PrepareInput =
  | { readonly source: string; readonly id?: string; readonly link?: boolean }
  | { readonly update: string }
  | { readonly review: string };

export interface PrepareResult {
  readonly stagingId: string;
  readonly mode: "install" | "update" | "review";
  readonly plugin: {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly description?: string;
    readonly author?: string;
  };
  readonly trust: TrustLevel;
  readonly terms: PluginTerms;
  readonly termsDigest: string;
  readonly consent: ConsentDecision;
  readonly install: {
    readonly kind: InstallKind;
    readonly source: string;
    readonly commit?: string;
  };
  readonly generatedBy?: GeneratedBy;
  readonly expiresAt: number;
}

interface Staged {
  readonly mode: PrepareResult["mode"];
  readonly pluginId: string;
  readonly folder: string;
  readonly dir?: string;
  readonly linkTarget?: string;
  readonly install: {
    readonly kind: InstallKind;
    readonly source: string;
    readonly commit?: string;
    readonly installedAt?: string;
  };
  readonly files?: Record<string, string>;
  readonly terms: PluginTerms;
  readonly termsDigest: string;
  readonly runsPrograms: boolean;
  readonly expiresAt: number;
}

interface Assessment {
  readonly state: PluginState;
  readonly problem?: string;
  readonly lock?: PluginLock;
  readonly delivery: PluginDelivery;
}

interface FrameContext {
  readonly rootDir: string;
  readonly files: Readonly<Record<string, string>> | undefined;
  readonly network: ReadonlyArray<string>;
  readonly helper: boolean;
}

export const STAGING_TTL_MS = 10 * 60_000;
const MAX_STAGED = 8;
const MAX_SRCDOC_BYTES = 4 * 1024 * 1024;
export const MAX_STORAGE_BYTES = 256 * 1024;
const MAX_STORAGE_KEY = 200;
const LEFTOVER = /^\.(?:staging|old)-[0-9a-f]{32}$/;

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

export const contentTypeOf = (path: string): string =>
  MIME_TYPES[NodePath.extname(path).toLowerCase()] ?? "application/octet-stream";

const randomId = () => NodeCrypto.randomBytes(16).toString("hex");

/** Helper processes run a program; full-trust plugins run in the app's origin. */
const runsPrograms = (manifest: M3PluginManifest) =>
  runsHelperProcess(manifest) || trustLevelOf(manifest) === "full-trust";

const isSrcdocCompanion = (relative: string) =>
  relative === "plugin.json" ||
  /\.(?:md|txt)$/i.test(relative) ||
  /^LICENSE/i.test(NodePath.posix.basename(relative));

const asHostError = (error: unknown): HostError =>
  error instanceof HostError
    ? error
    : new HostError(400, error instanceof Error ? error.message : String(error));

const exists = (path: string) =>
  NodeFSP.lstat(path).then(
    () => true,
    () => false,
  );

export interface BdPluginHostOptions {
  /** The server's data folder: plugins in `plugins/`, locks and settings in `userdata/`. */
  readonly homeDir: string;
  readonly now?: () => number;
  readonly git?: GitRunner;
}

/**
 * Plugin host version 2 (bd/specs/plugin-host-v2.md). Wraps the M3 host: the M3 host finds plugins
 * and runs helpers; this decides whether each may load, and how.
 */
export class BdPluginHost {
  readonly manager: PluginHostManager;
  readonly tokens: FrameTokens;
  readonly pluginsDir: string;
  private readonly dataDir: string;
  private readonly settingsPath: string;
  private readonly now: () => number;
  private readonly git: GitRunner;
  private readonly hasher = new PluginHasher();
  private readonly staging = new Map<string, Staged>();
  private readonly frames = new Map<string, FrameContext>();
  private readonly storageWrites = new Map<string, Promise<unknown>>();
  private leftoversSwept = false;

  constructor(options: BdPluginHostOptions) {
    const homeDir = NodePath.resolve(options.homeDir);
    this.now = options.now ?? (() => Date.now());
    this.git = options.git ?? runGit;
    this.manager = new PluginHostManager({
      m3HomeDir: homeDir,
      sidecarGate: (manifest, rootDir) => this.sidecarGate(manifest, rootDir),
    });
    this.tokens = new FrameTokens(this.now);
    this.pluginsDir = this.manager.pluginsDir;
    this.dataDir = NodePath.join(homeDir, "userdata", "plugins");
    this.settingsPath = NodePath.join(homeDir, "userdata", "bd-plugin-host.json");
  }

  private lockPath(pluginId: string) {
    return NodePath.join(this.dataDir, pluginId, "lock.json");
  }

  // Settings

  async settings(): Promise<BdPluginHostSettings> {
    try {
      const parsed: unknown = JSON.parse(await NodeFSP.readFile(this.settingsPath, "utf8"));
      return {
        helperProcesses:
          typeof parsed === "object" &&
          parsed !== null &&
          (parsed as Record<string, unknown>).helperProcesses === true,
      };
    } catch {
      return { helperProcesses: false };
    }
  }

  async setSettings(
    next: BdPluginHostSettings,
    canRunPrograms: boolean,
  ): Promise<BdPluginHostSettings> {
    if (next.helperProcesses && !canRunPrograms) {
      throw new HostError(403, "Turning helper processes on needs the terminal permission.");
    }
    await NodeFSP.mkdir(NodePath.dirname(this.settingsPath), { recursive: true });
    const temporary = `${this.settingsPath}.${randomId()}.tmp`;
    await NodeFSP.writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    await NodeFSP.rename(temporary, this.settingsPath);
    if (!next.helperProcesses) {
      await this.manager.shutdown();
      for (const [pluginId, frame] of this.frames) if (frame.helper) this.revoke(pluginId);
    }
    this.manager.publishEvent("plugins:reloaded", { settings: true });
    return this.settings();
  }

  // Whether a plugin may load

  private async sidecarGate(manifest: M3PluginManifest, rootDir: string) {
    const isSymlink = (await NodeFSP.lstat(rootDir).catch(() => undefined))?.isSymbolicLink();
    const assessed = await this.assess(manifest, rootDir, isSymlink === true);
    return assessed.state === "ready" ? undefined : (assessed.problem ?? assessed.state);
  }

  private async assess(
    manifest: M3PluginManifest,
    rootDir: string,
    isSymlink: boolean,
  ): Promise<Assessment> {
    if (!isSafePluginId(manifest.id)) {
      return {
        state: "invalid",
        problem: `"${manifest.id}" is not a usable plugin id.`,
        delivery: null,
      };
    }
    const lock = await readLock(this.lockPath(manifest.id));
    if (!lock) return { state: "needs-consent", problem: "Not reviewed yet.", delivery: null };
    const refuse = (state: PluginState, problem: string): Assessment => ({
      state,
      problem,
      lock,
      delivery: null,
    });
    if (lock.pluginId !== manifest.id || lock.folder !== NodePath.basename(rootDir)) {
      return refuse("needs-consent", "The recorded consent is for another folder.");
    }
    if (lock.install.kind === "link") {
      const target = isSymlink ? await NodeFSP.realpath(rootDir).catch(() => undefined) : undefined;
      if (target === undefined || target !== lock.install.linkTarget) {
        return refuse("changed-on-disk", "The link points somewhere else now.");
      }
    } else {
      if (isSymlink || !lock.files)
        return refuse("changed-on-disk", "The plugin folder was replaced.");
      const problem = await this.hasher.verifyFolder(rootDir, lock.files);
      if (problem) return refuse("changed-on-disk", problem);
    }
    const uncovered = uncoveredTerms(lock.consent.terms, termsOf(manifest));
    if (uncovered.length > 0) return refuse("needs-consent", uncovered.join(" "));
    if (runsHelperProcess(manifest) && !(await this.settings()).helperProcesses) {
      return refuse("helpers-off", "Helper processes are turned off in Settings.");
    }
    return { state: "ready", lock, delivery: await this.deliveryOf(manifest, rootDir, lock) };
  }

  private async deliveryOf(
    manifest: M3PluginManifest,
    rootDir: string,
    lock: PluginLock,
  ): Promise<PluginDelivery> {
    if (trustLevelOf(manifest) === "full-trust") return "full-trust";
    if (manifest.runtime.type === "sidecar") return "frame";
    const entry = manifest.runtime.entry;
    if (!/\.html?$/i.test(entry)) return "frame";
    let files: ReadonlyArray<string>;
    try {
      files = lock.files
        ? Object.keys(lock.files)
        : (await listPluginFiles(rootDir)).map((file) => file.relative);
    } catch {
      return "frame";
    }
    return files.every((file) => file === entry || isSrcdocCompanion(file)) ? "srcdoc" : "frame";
  }

  private async decorate(
    record: M3PluginRecord,
  ): Promise<{ readonly record: BdPluginRecord; readonly lock?: PluginLock }> {
    const { manifest } = record;
    // The M3 host reports an unreadable manifest as a disabled record in error.
    const assessed: Assessment =
      !record.enabled && record.status === "error"
        ? {
            state: "invalid",
            problem: record.errorMessage ?? "Invalid plugin.json.",
            delivery: null,
          }
        : await this.assess(manifest, record.rootDir, record.isSymlink);
    // The gate only runs when a helper starts; one already running stops once it is not ready.
    if (runsHelperProcess(manifest) && assessed.state !== "ready") {
      await this.manager.stopSidecar(manifest.id);
    }
    const delivery = record.enabled ? assessed.delivery : null;
    const grant = grantOf(manifest);
    const install = assessed.lock?.install;
    const bd: BdPluginInfo = {
      apiVersion: manifest.apiVersion === 2 ? 2 : 1,
      trust: trustLevelOf(manifest),
      helperProcess: runsHelperProcess(manifest),
      grant: { permissions: grant.permissions, legacy: grant.legacy },
      network: manifest.network ?? [],
      commands: offeredCommands(manifest),
      ...(manifest.generatedBy ? { generatedBy: manifest.generatedBy } : {}),
      ...(install
        ? {
            install: {
              kind: install.kind,
              source: install.source,
              ...(install.commit ? { commit: install.commit } : {}),
              installedAt: install.installedAt,
            },
          }
        : {}),
      state: assessed.state,
      ...(assessed.problem ? { problem: assessed.problem } : {}),
      delivery,
    };
    return {
      // Only a full-trust plugin keeps the version 1 same-origin URL.
      record: {
        ...record,
        entryUrl: delivery === "full-trust" ? record.entryUrl : null,
        sidecarPort: assessed.state === "ready" ? record.sidecarPort : null,
        bd,
      },
      ...(assessed.lock ? { lock: assessed.lock } : {}),
    };
  }

  async list(): Promise<{
    readonly pluginsDir: string;
    readonly plugins: ReadonlyArray<BdPluginRecord>;
  }> {
    const listed = await this.manager.list();
    const plugins = await Promise.all(
      listed.plugins.map(async (record) => (await this.decorate(record)).record),
    );
    return { pluginsDir: listed.pluginsDir, plugins };
  }

  private async find(
    pluginId: string,
  ): Promise<{ readonly record: BdPluginRecord; readonly lock?: PluginLock }> {
    const listed = await this.manager.list();
    const record = listed.plugins.find((plugin) => plugin.manifest.id === pluginId);
    if (!record) throw new HostError(404, `Plugin "${pluginId}" not found.`);
    return this.decorate(record);
  }

  async get(pluginId: string): Promise<BdPluginRecord> {
    return (await this.find(pluginId)).record;
  }

  // Install, update and review

  async prepare(input: PrepareInput, canRunPrograms: boolean): Promise<PrepareResult> {
    await this.sweepStaging();
    if (this.staging.size >= MAX_STAGED) {
      throw new HostError(429, "Too many installs are waiting for an answer.");
    }
    if ("review" in input) return this.prepareReview(input.review, canRunPrograms);
    if ("update" in input) return this.prepareUpdate(input.update, canRunPrograms);
    return this.prepareInstall(input, canRunPrograms);
  }

  private async prepareInstall(
    input: { readonly source: string; readonly id?: string; readonly link?: boolean },
    canRunPrograms: boolean,
  ): Promise<PrepareResult> {
    const source = classifySource(input.source);
    if ("error" in source) throw new HostError(400, source.error);
    if (input.link && source.kind !== "folder") {
      throw new HostError(400, "Only a local folder can be linked.");
    }
    const stagingId = randomId();
    const dir = input.link ? undefined : NodePath.join(this.pluginsDir, `.staging-${stagingId}`);
    try {
      let commit: string | undefined;
      let linkTarget: string | undefined;
      if (source.kind === "folder" && input.link) {
        linkTarget = await NodeFSP.realpath(source.path);
        if (!(await NodeFSP.stat(linkTarget)).isDirectory()) {
          throw new HostError(400, `${source.path} is not a folder.`);
        }
      } else if (dir) {
        await NodeFSP.mkdir(this.pluginsDir, { recursive: true });
        if (source.kind === "git") commit = await fetchGit(this.git, source.url, dir);
        else await copyFolder(source.path, dir);
      }
      const manifest = await readManifestIn(
        dir ?? linkTarget ?? "",
        input.id ?? inferIdFromSource(source),
      );
      if (!isSafePluginId(manifest.id)) {
        throw new HostError(400, `"${manifest.id}" is not a usable plugin id.`);
      }
      if (await exists(NodePath.join(this.pluginsDir, manifest.id))) {
        throw new HostError(
          409,
          `"${manifest.id}" is already installed. Update or review it instead.`,
        );
      }
      return this.stage(stagingId, manifest, canRunPrograms, undefined, {
        mode: "install",
        pluginId: manifest.id,
        folder: manifest.id,
        ...(dir ? { dir, files: await new PluginHasher().hashFolder(dir) } : {}),
        ...(linkTarget ? { linkTarget } : {}),
        install: {
          kind: input.link ? "link" : source.kind === "git" ? "git" : "copy",
          source: input.source.trim(),
          ...(commit ? { commit } : {}),
        },
      });
    } catch (error) {
      if (dir) await NodeFSP.rm(dir, { recursive: true, force: true });
      throw asHostError(error);
    }
  }

  private async prepareUpdate(pluginId: string, canRunPrograms: boolean): Promise<PrepareResult> {
    const { record, lock } = await this.find(pluginId);
    if (!lock) throw new HostError(409, "Review this plugin before updating it.");
    if (lock.install.kind === "link" || record.isSymlink) {
      throw new HostError(409, "A linked plugin changes in place. Review it instead.");
    }
    const source = classifySource(lock.install.source);
    if ("error" in source) throw new HostError(409, source.error);
    const stagingId = randomId();
    const dir = NodePath.join(this.pluginsDir, `.staging-${stagingId}`);
    try {
      const commit = source.kind === "git" ? await fetchGit(this.git, source.url, dir) : undefined;
      if (source.kind === "folder") await copyFolder(source.path, dir);
      const manifest = await readManifestIn(dir, pluginId);
      if (manifest.id !== pluginId) {
        throw new HostError(409, `The source now holds "${manifest.id}", not "${pluginId}".`);
      }
      return this.stage(stagingId, manifest, canRunPrograms, lock.consent.terms, {
        mode: "update",
        pluginId,
        folder: NodePath.basename(record.rootDir),
        dir,
        files: await new PluginHasher().hashFolder(dir),
        install: {
          kind: source.kind === "git" ? "git" : "copy",
          source: lock.install.source,
          ...(commit ? { commit } : {}),
        },
      });
    } catch (error) {
      await NodeFSP.rm(dir, { recursive: true, force: true });
      throw asHostError(error);
    }
  }

  private async prepareReview(pluginId: string, canRunPrograms: boolean): Promise<PrepareResult> {
    const { record, lock } = await this.find(pluginId);
    if (record.bd.state === "invalid")
      throw new HostError(409, record.bd.problem ?? "Invalid plugin.");
    const folder = NodePath.basename(record.rootDir);
    try {
      const manifest = await readManifestIn(record.rootDir, folder);
      if (manifest.id !== pluginId) throw new HostError(409, "plugin.json changed during review.");
      const linkTarget = record.isSymlink ? await NodeFSP.realpath(record.rootDir) : undefined;
      const files = linkTarget ? undefined : await this.hasher.hashFolder(record.rootDir);
      const previous = lock?.install;
      const fromSource = classifySource(previous?.source ?? record.sourceUrl ?? "");
      const install: Staged["install"] = linkTarget
        ? { kind: "link", source: previous?.source ?? record.sourceUrl ?? linkTarget }
        : previous && previous.kind !== "link"
          ? previous
          : {
              kind: "kind" in fromSource && fromSource.kind === "git" ? "git" : "copy",
              source: record.sourceUrl ?? record.rootDir,
              ...(record.installedAt ? { installedAt: record.installedAt } : {}),
            };
      return this.stage(randomId(), manifest, canRunPrograms, lock?.consent.terms, {
        mode: "review",
        pluginId,
        folder,
        ...(files ? { files } : {}),
        ...(linkTarget ? { linkTarget } : {}),
        install,
      });
    } catch (error) {
      throw asHostError(error);
    }
  }

  private stage(
    stagingId: string,
    manifest: M3PluginManifest,
    canRunPrograms: boolean,
    previous: PluginTerms | undefined,
    staged: Omit<Staged, "terms" | "termsDigest" | "runsPrograms" | "expiresAt">,
  ): PrepareResult {
    const programs = runsPrograms(manifest);
    if (programs && !canRunPrograms) {
      throw new HostError(
        403,
        "This plugin runs a program or runs with full trust, which needs the terminal permission.",
      );
    }
    const terms = termsOf(manifest);
    const digest = termsDigest(terms);
    const expiresAt = this.now() + STAGING_TTL_MS;
    this.staging.set(stagingId, {
      ...staged,
      terms,
      termsDigest: digest,
      runsPrograms: programs,
      expiresAt,
    });
    const { commit } = staged.install;
    return {
      stagingId,
      mode: staged.mode,
      plugin: {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        ...(manifest.description ? { description: manifest.description } : {}),
        ...(manifest.author ? { author: manifest.author } : {}),
      },
      trust: terms.trust,
      terms,
      termsDigest: digest,
      consent: consentNeeded(previous, terms),
      install: {
        kind: staged.install.kind,
        source: staged.install.source,
        ...(commit ? { commit } : {}),
      },
      ...(manifest.generatedBy ? { generatedBy: manifest.generatedBy } : {}),
      expiresAt,
    };
  }

  async confirm(
    input: { readonly stagingId: string; readonly termsDigest: string },
    canRunPrograms: boolean,
  ): Promise<BdPluginRecord> {
    const staged = this.staging.get(input.stagingId);
    this.staging.delete(input.stagingId);
    try {
      if (!staged || staged.expiresAt <= this.now()) {
        throw new HostError(404, "This install expired or was already answered. Start again.");
      }
      if (input.termsDigest !== staged.termsDigest) {
        throw new HostError(409, "These are not the terms that were shown. Start again.");
      }
      if (staged.runsPrograms && !canRunPrograms) {
        throw new HostError(403, "This plugin runs programs, which needs the terminal permission.");
      }
      if (staged.mode === "install") await this.confirmInstall(staged);
      else if (staged.mode === "update") await this.confirmUpdate(staged);
      else await this.confirmReview(staged);
      return await this.get(staged.pluginId);
    } catch (error) {
      throw asHostError(error);
    } finally {
      if (staged?.dir) await NodeFSP.rm(staged.dir, { recursive: true, force: true });
    }
  }

  private async confirmInstall(staged: Staged) {
    const target = NodePath.join(this.pluginsDir, staged.folder);
    if (await exists(target))
      throw new HostError(409, `"${staged.pluginId}" is already installed.`);
    await NodeFSP.mkdir(this.pluginsDir, { recursive: true });
    if (staged.linkTarget) await NodeFSP.symlink(staged.linkTarget, target, "dir");
    else if (staged.dir) await NodeFSP.rename(staged.dir, target);
    await this.writeLockFor(staged);
    this.revoke(staged.pluginId);
    await this.manager.setEnabled(staged.pluginId, true);
  }

  private async confirmUpdate(staged: Staged) {
    const { record } = await this.find(staged.pluginId);
    if (record.isSymlink || NodePath.basename(record.rootDir) !== staged.folder || !staged.dir) {
      throw new HostError(409, "The plugin changed while the update was waiting. Start again.");
    }
    await this.manager.stopSidecar(staged.pluginId);
    this.revoke(staged.pluginId);
    const old = NodePath.join(this.pluginsDir, `.old-${randomId()}`);
    await NodeFSP.rename(record.rootDir, old);
    try {
      await NodeFSP.rename(staged.dir, record.rootDir);
    } catch (error) {
      await NodeFSP.rename(old, record.rootDir);
      throw error;
    }
    await this.writeLockFor(staged);
    await NodeFSP.rm(old, { recursive: true, force: true });
    this.manager.publishEvent("plugins:reloaded", { pluginId: staged.pluginId });
  }

  private async confirmReview(staged: Staged) {
    const { record } = await this.find(staged.pluginId);
    if (NodePath.basename(record.rootDir) !== staged.folder) {
      throw new HostError(409, "The plugin changed during review. Review it again.");
    }
    if (staged.linkTarget) {
      const target = record.isSymlink ? await NodeFSP.realpath(record.rootDir) : undefined;
      const manifest = await readManifestIn(record.rootDir, staged.folder);
      if (target !== staged.linkTarget || termsDigest(termsOf(manifest)) !== staged.termsDigest) {
        throw new HostError(409, "The plugin changed during review. Review it again.");
      }
    } else {
      const problem =
        record.isSymlink || !staged.files
          ? "The plugin folder was replaced."
          : await this.hasher.verifyFolder(record.rootDir, staged.files);
      if (problem) throw new HostError(409, `The plugin changed during review: ${problem}`);
    }
    await this.writeLockFor(staged);
    this.revoke(staged.pluginId);
    await this.manager.stopSidecar(staged.pluginId);
    this.manager.publishEvent("plugins:reloaded", { pluginId: staged.pluginId });
  }

  private async writeLockFor(staged: Staged) {
    const at = new Date(this.now()).toISOString();
    const { kind, source, commit, installedAt } = staged.install;
    await writeLock(this.lockPath(staged.pluginId), {
      lockVersion: 1,
      pluginId: staged.pluginId,
      folder: staged.folder,
      install: {
        kind,
        source,
        ...(commit ? { commit } : {}),
        ...(staged.linkTarget ? { linkTarget: staged.linkTarget } : {}),
        installedAt: installedAt ?? at,
      },
      ...(staged.files ? { files: staged.files } : {}),
      consent: { terms: staged.terms, termsDigest: staged.termsDigest, at },
    });
  }

  async cancel(stagingId: string): Promise<void> {
    const staged = this.staging.get(stagingId);
    this.staging.delete(stagingId);
    if (staged?.dir) await NodeFSP.rm(staged.dir, { recursive: true, force: true });
  }

  private async sweepStaging() {
    const now = this.now();
    for (const [id, staged] of this.staging) {
      if (staged.expiresAt > now) continue;
      this.staging.delete(id);
      if (staged.dir) await NodeFSP.rm(staged.dir, { recursive: true, force: true });
    }
    if (this.leftoversSwept) return;
    this.leftoversSwept = true;
    const names = await NodeFSP.readdir(this.pluginsDir).catch(() => []);
    for (const name of names) {
      if (LEFTOVER.test(name)) {
        await NodeFSP.rm(NodePath.join(this.pluginsDir, name), { recursive: true, force: true });
      }
    }
  }

  // Version 1 operations that now check more

  async setEnabled(
    pluginId: string,
    enabled: boolean,
    canRunPrograms: boolean,
  ): Promise<BdPluginRecord> {
    const { record } = await this.find(pluginId);
    if (enabled && runsPrograms(record.manifest) && !canRunPrograms) {
      throw new HostError(403, "Turning this plugin on needs the terminal permission.");
    }
    if (!enabled) this.revoke(pluginId);
    await this.manager.setEnabled(pluginId, enabled);
    return this.get(pluginId);
  }

  async uninstall(pluginId: string): Promise<boolean> {
    this.revoke(pluginId);
    const removed = await this.manager.uninstall(pluginId);
    if (removed && isSafePluginId(pluginId)) {
      await NodeFSP.rm(NodePath.join(this.dataDir, pluginId), { recursive: true, force: true });
    }
    return removed;
  }

  async reload() {
    this.tokens.revokeAll();
    this.frames.clear();
    await this.manager.reload();
    return this.list();
  }

  async shutdown(): Promise<void> {
    for (const id of this.staging.keys()) await this.cancel(id);
    this.tokens.revokeAll();
    this.frames.clear();
    await this.manager.shutdown();
  }

  // Panels

  async srcdoc(pluginId: string): Promise<string> {
    const { record, lock } = await this.find(pluginId);
    if (record.bd.delivery !== "srcdoc" || record.manifest.runtime.type !== "static") {
      throw new HostError(409, record.bd.problem ?? "This plugin does not load as a single file.");
    }
    const bytes = await readPluginFile(
      record.rootDir,
      record.manifest.runtime.entry,
      lock?.files,
      MAX_SRCDOC_BYTES,
    );
    if (!bytes) throw new HostError(409, "The plugin's page could not be read.");
    return srcdocDocument(new TextDecoder().decode(bytes), { network: record.bd.network });
  }

  async mintFrame(pluginId: string) {
    const { record } = await this.refreshFrame(pluginId);
    const { token, expiresAt } = this.tokens.mint(pluginId);
    const { runtime } = record.manifest;
    const entry =
      runtime.type === "static" ? runtime.entry.split("/").map(encodeURIComponent).join("/") : "";
    const id = encodeURIComponent(pluginId);
    return {
      url: `/api/bd-plugin-frames/${id}/${token}/${entry}?m3_plugin_id=${id}`,
      token,
      expiresAt,
    };
  }

  /** Re-checks the plugin each time, so a frame stops loading within one renewal of a change. */
  async renewFrame(token: string): Promise<number> {
    const pluginId = this.tokens.pluginOf(token);
    if (pluginId === undefined) throw new HostError(404, "This frame expired. Load it again.");
    try {
      await this.refreshFrame(pluginId);
    } catch (error) {
      this.revoke(pluginId);
      throw asHostError(error);
    }
    const expiresAt = this.tokens.renew(token);
    if (expiresAt === undefined) throw new HostError(404, "This frame expired. Load it again.");
    return expiresAt;
  }

  private async refreshFrame(pluginId: string) {
    const found = await this.find(pluginId);
    const { record, lock } = found;
    if (record.bd.delivery !== "frame") {
      throw new HostError(409, record.bd.problem ?? "This plugin does not load in a frame.");
    }
    this.frames.set(pluginId, {
      rootDir: record.rootDir,
      files: lock?.files,
      network: record.bd.network,
      helper: record.bd.helperProcess,
    });
    return found;
  }

  revoke(pluginId: string): void {
    this.tokens.revokePlugin(pluginId);
    this.frames.delete(pluginId);
  }

  /**
   * A frame's files, or its helper's responses. The token is the only credential; any session the
   * request carries is ignored. Every answer is a 404 unless the token is live for this plugin.
   */
  async serveFrame(
    pluginId: string,
    token: string,
    subPath: string,
    request: M3PluginHttpRequest,
    origin: string | undefined,
  ): Promise<M3PluginHttpResponse> {
    const notFound: M3PluginHttpResponse = {
      status: 404,
      headers: panelResponseHeaders(),
      body: "Not found.",
    };
    const frame = this.frames.get(pluginId);
    if (!frame || !this.tokens.verify(pluginId, token)) return notFound;
    const headers = panelResponseHeaders({
      network: frame.network,
      helper: frame.helper,
      ...(origin ? { folder: `${origin}/api/bd-plugin-frames/${pluginId}/${token}/` } : {}),
    });
    if (frame.helper) return this.proxyHelper(pluginId, subPath, request, headers);
    let relative: string;
    try {
      relative = decodeURIComponent(subPath);
    } catch {
      return notFound;
    }
    const bytes = await readPluginFile(frame.rootDir, relative, frame.files);
    if (!bytes) return notFound;
    return {
      status: 200,
      headers: { ...headers, "content-type": contentTypeOf(relative) },
      body: bytes,
    };
  }

  private async proxyHelper(
    pluginId: string,
    subPath: string,
    request: M3PluginHttpRequest,
    headers: Record<string, string>,
  ): Promise<M3PluginHttpResponse> {
    let port = this.manager.getSidecarPort(pluginId);
    if (port === null) {
      await this.manager.list();
      port = this.manager.getSidecarPort(pluginId);
    }
    if (port === null) {
      return { status: 503, headers, body: "The helper process is not running." };
    }
    const search = new URL(request.url, "http://localhost").search;
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const contentType = request.headers["content-type"];
    const accept = request.headers.accept;
    try {
      const upstream = await fetch(`http://127.0.0.1:${port}/${subPath}${search}`, {
        method: request.method,
        headers: {
          ...(typeof contentType === "string" ? { "content-type": contentType } : {}),
          accept: typeof accept === "string" ? accept : "*/*",
        },
        ...(hasBody ? { body: await request.readBytes() } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
      return {
        status: upstream.status,
        headers: {
          ...headers,
          "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
        },
        body: new Uint8Array(await upstream.arrayBuffer()),
      };
    } catch {
      return { status: 502, headers, body: "The helper process did not answer." };
    }
  }

  /** A version 1 static file, for a full-trust plugin that is ready only. */
  async fullTrustFile(
    pluginId: string,
    subPath: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | undefined> {
    const { record, lock } = await this.find(pluginId).catch(() => ({
      record: undefined,
      lock: undefined,
    }));
    if (record?.bd.delivery !== "full-trust" || record.manifest.runtime.type !== "static") {
      return undefined;
    }
    let relative: string;
    try {
      relative = decodeURIComponent(subPath.replace(/^\/+/, "")) || record.manifest.runtime.entry;
    } catch {
      return undefined;
    }
    const bytes = await readPluginFile(record.rootDir, relative, lock?.files);
    return bytes ? { bytes, contentType: contentTypeOf(relative) } : undefined;
  }

  /** Whether the version 1 sidecar proxy may serve this plugin: full trust, on and running. */
  async fullTrustSidecar(pluginId: string): Promise<boolean> {
    const listed = await this.manager.list();
    const record = listed.plugins.find((plugin) => plugin.manifest.id === pluginId);
    return (
      record !== undefined &&
      record.enabled &&
      record.manifest.runtime.type === "sidecar" &&
      trustLevelOf(record.manifest) === "full-trust" &&
      this.manager.getSidecarPort(pluginId) !== null
    );
  }

  // Storage

  private async storageFor(pluginId: string): Promise<string> {
    const { record } = await this.find(pluginId);
    if (record.bd.state !== "ready" || !record.enabled) {
      throw new HostError(409, record.bd.problem ?? "This plugin is not loaded.");
    }
    if (record.bd.grant.legacy || !record.bd.grant.permissions.includes("storage")) {
      throw new HostError(403, 'This plugin does not have the "storage" permission.');
    }
    return NodePath.join(this.dataDir, pluginId, "storage.json");
  }

  private async readStorage(path: string): Promise<Map<string, unknown>> {
    try {
      const parsed: unknown = JSON.parse(await NodeFSP.readFile(path, "utf8"));
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? new Map(Object.entries(parsed))
        : new Map();
    } catch {
      return new Map();
    }
  }

  async storageGet(pluginId: string, key: string): Promise<unknown> {
    checkStorageKey(key);
    const values = await this.readStorage(await this.storageFor(pluginId));
    return values.has(key) ? values.get(key) : null;
  }

  async storageSet(pluginId: string, key: string, value: unknown): Promise<void> {
    checkStorageKey(key);
    const path = await this.storageFor(pluginId);
    const previous = this.storageWrites.get(pluginId) ?? Promise.resolve();
    const write = previous
      .catch(() => {})
      .then(async () => {
        const values = await this.readStorage(path);
        if (value === null || value === undefined) values.delete(key);
        else values.set(key, value);
        const text = JSON.stringify(Object.fromEntries(values));
        if (new TextEncoder().encode(text).byteLength > MAX_STORAGE_BYTES) {
          throw new HostError(413, `A plugin may store at most ${MAX_STORAGE_BYTES} bytes.`);
        }
        await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
        const temporary = `${path}.${randomId()}.tmp`;
        await NodeFSP.writeFile(temporary, text, "utf8");
        await NodeFSP.rename(temporary, path);
      });
    this.storageWrites.set(pluginId, write);
    try {
      await write;
    } finally {
      if (this.storageWrites.get(pluginId) === write) this.storageWrites.delete(pluginId);
    }
  }
}

function checkStorageKey(key: string) {
  if (key.length === 0 || key.length > MAX_STORAGE_KEY) {
    throw new HostError(400, `A storage key is 1 to ${MAX_STORAGE_KEY} characters.`);
  }
}
