// Trust levels, grants and the decisions the host makes for each bridge message (guide 5.3, 5.5).
// Pure, so the web app's bridge and the server decide the same way.
import type { ContributedCommand, ManifestV2Fields, PluginPermission } from "./manifest.ts";

export type TrustLevel = "panel" | "connected-panel" | "helper-process" | "full-trust";

/** The parts of a validated manifest the policy reads. `M3PluginManifest` satisfies it. */
export interface PolicyManifest extends ManifestV2Fields {
  readonly id: string;
  readonly runtime:
    | { readonly type: "static"; readonly entry: string }
    | {
        readonly type: "sidecar";
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly env?: Readonly<Record<string, string>>;
      };
  readonly subscriptions: ReadonlyArray<string>;
}

export interface PluginGrant {
  /** A version 1 plugin: full trust, the version 1 commands and every event. */
  readonly legacy: boolean;
  readonly permissions: ReadonlyArray<PluginPermission>;
  readonly subscriptions: ReadonlyArray<string>;
}

export type CommandDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

export type EventDecision =
  | { readonly deliver: false }
  | {
      readonly deliver: true;
      /** Whether message text may be sent. Without it, send IDs, titles and status only. */
      readonly content: boolean;
    };

const LEGACY_PERMISSIONS: ReadonlyArray<PluginPermission> = [
  "prompt:inject",
  "threads:create",
  "files:open",
  "events:thread",
  "events:content",
];

export function trustLevelOf(manifest: PolicyManifest): TrustLevel {
  if (manifest.apiVersion !== 2) return "full-trust";
  if (manifest.runtime.type === "sidecar") return "helper-process";
  return (manifest.network?.length ?? 0) > 0 ? "connected-panel" : "panel";
}

/** A version 1 sidecar is full trust and a helper process. */
export const runsHelperProcess = (manifest: PolicyManifest): boolean =>
  manifest.runtime.type === "sidecar";

export function grantOf(manifest: PolicyManifest): PluginGrant {
  const legacy = manifest.apiVersion !== 2;
  return {
    legacy,
    permissions: legacy ? LEGACY_PERMISSIONS : (manifest.permissions ?? []),
    subscriptions: manifest.subscriptions,
  };
}

type CommandRule = PluginPermission | "nothing" | "legacy";

const COMMAND_RULES: ReadonlyMap<string, CommandRule> = new Map<string, CommandRule>([
  ["plugin:ready", "nothing"],
  ["context:get", "nothing"],
  ["theme:get", "nothing"],
  ["prompt:inject", "prompt:inject"],
  ["thread:create", "threads:create"],
  ["threads:send", "threads:send"],
  ["file:open", "files:open"],
  ["storage:get", "storage"],
  ["storage:set", "storage"],
  ["toast:show", "legacy"],
  ["plugins:list", "legacy"],
]);

const LEGACY_COMMANDS: ReadonlySet<string> = new Set([
  "plugin:ready",
  "thread:create",
  "prompt:inject",
  "file:open",
  "toast:show",
  "plugins:list",
]);

/** Whether a plugin may run a bridge command. The caller identifies the plugin by its frame. */
export function decideCommand(grant: PluginGrant, command: string): CommandDecision {
  const rule = COMMAND_RULES.get(command);
  if (rule === undefined) return { allowed: false, reason: `Unknown command "${command}".` };
  if (rule === "nothing") return { allowed: true };
  if (grant.legacy) {
    return LEGACY_COMMANDS.has(command)
      ? { allowed: true }
      : { allowed: false, reason: `"${command}" needs a version 2 plugin.` };
  }
  if (rule === "legacy") {
    return { allowed: false, reason: `"${command}" is not available to version 2 plugins.` };
  }
  return grant.permissions.includes(rule)
    ? { allowed: true }
    : { allowed: false, reason: `This plugin does not have the "${rule}" permission.` };
}

const THREAD_EVENTS: ReadonlySet<string> = new Set([
  "thread:updated",
  "thread:selected",
  "agent:spawned",
  "agent:status",
  "workspace:changed",
]);

/** Whether an event goes to a plugin, and whether it may carry message text. */
export function decideEvent(grant: PluginGrant, event: string): EventDecision {
  const subscribed =
    grant.subscriptions.length === 0 ||
    grant.subscriptions.includes(event) ||
    grant.subscriptions.includes("*");
  if (!subscribed) return { deliver: false };
  if (event === "plugins:reloaded") return { deliver: true, content: false };
  const content = grant.permissions.includes("events:content");
  if (event === "message:sent") {
    return content || grant.permissions.includes("events:thread")
      ? { deliver: true, content }
      : { deliver: false };
  }
  if (THREAD_EVENTS.has(event) && grant.permissions.includes("events:thread")) {
    return { deliver: true, content: false };
  }
  return { deliver: false };
}

/** Palette entries the plugin contributes and may run. */
export function offeredCommands(manifest: PolicyManifest): ReadonlyArray<ContributedCommand> {
  const { permissions } = grantOf(manifest);
  return (manifest.contributes?.commands ?? []).filter((command) =>
    permissions.includes(command.thread ? "threads:create" : "prompt:inject"),
  );
}

/** What the user agrees to. Built in a fixed key order, so `JSON.stringify` is canonical. */
export interface PluginTerms {
  readonly pluginId: string;
  readonly apiVersion: 1 | 2;
  readonly trust: TrustLevel;
  readonly permissions: ReadonlyArray<string>;
  readonly network: ReadonlyArray<string>;
  readonly helper: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly envNames: ReadonlyArray<string>;
  } | null;
}

export function termsOf(manifest: PolicyManifest): PluginTerms {
  const { runtime } = manifest;
  return {
    pluginId: manifest.id,
    apiVersion: manifest.apiVersion === 2 ? 2 : 1,
    trust: trustLevelOf(manifest),
    permissions: [...grantOf(manifest).permissions].toSorted(),
    network: [...(manifest.network ?? [])].toSorted(),
    helper:
      runtime.type === "sidecar"
        ? {
            command: runtime.command,
            args: [...runtime.args],
            envNames: Object.keys(runtime.env ?? {}).toSorted(),
          }
        : null,
  };
}

export interface ConsentDecision {
  readonly required: boolean;
  readonly reasons: ReadonlyArray<string>;
}

const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** Why `recorded` does not cover `current`. Empty when the recorded consent still holds. */
export function uncoveredTerms(recorded: PluginTerms, current: PluginTerms): ReadonlyArray<string> {
  const reasons: Array<string> = [];
  if (recorded.pluginId !== current.pluginId) reasons.push("It is a different plugin.");
  if (recorded.apiVersion !== current.apiVersion || recorded.trust !== current.trust) {
    reasons.push(`Its trust level changed from ${recorded.trust} to ${current.trust}.`);
  }
  for (const permission of current.permissions) {
    if (!recorded.permissions.includes(permission)) {
      reasons.push(`It asks for the "${permission}" permission.`);
    }
  }
  for (const origin of current.network) {
    if (!recorded.network.includes(origin)) reasons.push(`It asks to reach ${origin}.`);
  }
  const was = recorded.helper;
  const now = current.helper;
  if (
    (was === null) !== (now === null) ||
    (was !== null &&
      now !== null &&
      (was.command !== now.command ||
        !sameList(was.args, now.args) ||
        !sameList(was.envNames, now.envNames)))
  ) {
    reasons.push("The program it runs changed.");
  }
  return reasons;
}

/**
 * Whether installing or updating to `next` must ask the user. Every install asks. An update asks
 * when the terms grew, and always for helper processes and full-trust plugins.
 */
export function consentNeeded(
  previous: PluginTerms | undefined,
  next: PluginTerms,
): ConsentDecision {
  if (previous === undefined) return { required: true, reasons: ["New install."] };
  const reasons = [...uncoveredTerms(previous, next)];
  if (next.helper !== null) reasons.push("Helper processes ask at every install and update.");
  else if (next.trust === "full-trust") {
    reasons.push("Full-trust plugins ask at every install and update.");
  }
  return { required: reasons.length > 0, reasons };
}
