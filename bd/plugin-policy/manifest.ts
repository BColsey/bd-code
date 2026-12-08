// Version 2 manifest fields (guide 5.4, bd/specs/plugin-host-v2.md). Pure, so the web app can use it.

export const PLUGIN_PERMISSIONS = [
  "prompt:inject",
  "threads:create",
  "threads:send",
  "files:open",
  "events:thread",
  "events:content",
  "storage",
  "sidecar",
] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export interface ContributedCommand {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  /** Starts a thread with the prompt instead of inserting it into the composer. */
  readonly thread?: true;
  readonly provider?: string;
  readonly mode?: string;
}

export interface GeneratedBy {
  readonly tool: string;
  readonly version: string;
  readonly sourceSha256: string;
}

/** What a version 2 manifest adds. Every field is absent on a version 1 manifest. */
export interface ManifestV2Fields {
  readonly apiVersion?: 2;
  readonly permissions?: ReadonlyArray<PluginPermission>;
  readonly network?: ReadonlyArray<string>;
  readonly contributes?: { readonly commands: ReadonlyArray<ContributedCommand> };
  readonly generatedBy?: GeneratedBy;
}

export type ManifestV2Result =
  | { readonly ok: true; readonly fields: ManifestV2Fields }
  | { readonly ok: false; readonly error: string };

const MAX_NETWORK_ORIGINS = 16;
const MAX_COMMANDS = 32;
const MAX_ENV_KEYS = 64;
const MAX_PROMPT_LENGTH = 1_048_576;
const PERMISSION_SET: ReadonlySet<string> = new Set(PLUGIN_PERMISSIONS);
const COMMAND_ID = /^[a-z0-9][a-z0-9._-]{0,199}$/;
// CSP host-source allows letters, digits, "-" and "." only, so IPv6 literals cannot be granted.
const CSP_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/;
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const shortString = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max
    ? value.trim()
    : undefined;

const nonBlank = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max ? value : undefined;

/** Exact `https:` or `wss:` origin in normal form, or undefined. */
export function normalizeNetworkOrigin(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 300 || raw !== raw.trim()) return undefined;
  if (raw.includes("*")) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "wss:") return undefined;
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    return undefined;
  }
  if (raw.endsWith("?") || raw.endsWith("#") || /:\/\/[^/]*\/./.test(raw)) return undefined;
  if (!CSP_HOST.test(url.hostname)) return undefined;
  return `${url.protocol}//${url.host}`;
}

function parseCommand(raw: unknown, index: number): ContributedCommand | string {
  const where = `contributes.commands[${index}]`;
  if (!isRecord(raw)) return `${where} must be an object.`;
  const id = typeof raw.id === "string" && COMMAND_ID.test(raw.id) ? raw.id : undefined;
  if (!id) return `${where}.id must be lower-case letters, digits, ".", "_" or "-".`;
  const title = shortString(raw.title, 500);
  if (!title) return `${where}.title must be a non-empty string.`;
  const prompt = nonBlank(raw.prompt, MAX_PROMPT_LENGTH);
  if (!prompt) return `${where}.prompt must be a non-empty string.`;
  if (raw.thread !== undefined && typeof raw.thread !== "boolean") {
    return `${where}.thread must be true or false.`;
  }
  const provider = raw.provider === undefined ? undefined : shortString(raw.provider, 100);
  if (raw.provider !== undefined && !provider) return `${where}.provider must be a short string.`;
  const mode = raw.mode === undefined ? undefined : shortString(raw.mode, 100);
  if (raw.mode !== undefined && !mode) return `${where}.mode must be a short string.`;
  if (raw.thread !== true && (provider || mode)) {
    return `${where}: provider and mode apply only to thread commands.`;
  }
  return {
    id,
    title,
    prompt,
    ...(raw.thread === true ? { thread: true as const } : {}),
    ...(provider ? { provider } : {}),
    ...(mode ? { mode } : {}),
  };
}

/**
 * Reads the version 2 fields of a raw `plugin.json`. A manifest without `apiVersion: 2` is version 1:
 * its version 2 fields are ignored, so every version 1 manifest means what it always meant.
 */
export function parseManifestV2Fields(
  raw: Record<string, unknown>,
  runtime: { readonly type: "static" | "sidecar"; readonly env?: Readonly<Record<string, string>> },
): ManifestV2Result {
  const fail = (error: string): ManifestV2Result => ({ ok: false, error });
  if (raw.apiVersion === undefined || raw.apiVersion === 1) return { ok: true, fields: {} };
  if (raw.apiVersion !== 2) {
    return fail("apiVersion must be 1 or 2. This plugin may need a newer BD Code.");
  }

  const permissionsRaw = raw.permissions ?? [];
  if (!Array.isArray(permissionsRaw)) return fail("permissions must be a list.");
  const unknown = permissionsRaw.find(
    (name) => typeof name !== "string" || !PERMISSION_SET.has(name),
  );
  if (unknown !== undefined) return fail(`Unknown permission: ${JSON.stringify(unknown)}.`);
  const permissions = [...new Set(permissionsRaw as ReadonlyArray<PluginPermission>)];

  const networkRaw = raw.network ?? [];
  if (!Array.isArray(networkRaw)) return fail("network must be a list of origins.");
  if (networkRaw.length > MAX_NETWORK_ORIGINS) {
    return fail(`network may list at most ${MAX_NETWORK_ORIGINS} origins.`);
  }
  const network: Array<string> = [];
  for (const entry of networkRaw) {
    const origin = normalizeNetworkOrigin(entry);
    if (!origin) {
      return fail(
        `network: ${JSON.stringify(entry)} is not an exact https:// or wss:// origin without a path or wildcard.`,
      );
    }
    if (!network.includes(origin)) network.push(origin);
  }

  const isSidecar = runtime.type === "sidecar";
  if (isSidecar !== permissions.includes("sidecar")) {
    return fail(
      isSidecar
        ? 'A sidecar runtime needs the "sidecar" permission.'
        : 'The "sidecar" permission needs a sidecar runtime.',
    );
  }
  const envKeys = Object.keys(runtime.env ?? {});
  if (envKeys.length > MAX_ENV_KEYS) return fail(`runtime.env may set at most ${MAX_ENV_KEYS}.`);
  const badEnv = envKeys.find((key) => !ENV_NAME.test(key));
  if (badEnv !== undefined) return fail(`runtime.env: ${JSON.stringify(badEnv)} is not a name.`);

  let contributes: ManifestV2Fields["contributes"];
  if (raw.contributes !== undefined) {
    if (!isRecord(raw.contributes)) return fail("contributes must be an object.");
    const commandsRaw = raw.contributes.commands ?? [];
    if (!Array.isArray(commandsRaw)) return fail("contributes.commands must be a list.");
    if (commandsRaw.length > MAX_COMMANDS) {
      return fail(`contributes.commands may list at most ${MAX_COMMANDS}.`);
    }
    const commands: Array<ContributedCommand> = [];
    for (const [index, entry] of commandsRaw.entries()) {
      const command = parseCommand(entry, index);
      if (typeof command === "string") return fail(command);
      if (commands.some((existing) => existing.id === command.id)) {
        return fail(`contributes.commands: "${command.id}" is listed twice.`);
      }
      const needs: PluginPermission = command.thread ? "threads:create" : "prompt:inject";
      if (!permissions.includes(needs)) {
        return fail(`contributes.commands: "${command.id}" needs the "${needs}" permission.`);
      }
      commands.push(command);
    }
    contributes = { commands };
  }

  let generatedBy: GeneratedBy | undefined;
  if (raw.generatedBy !== undefined) {
    const given = raw.generatedBy;
    const tool = isRecord(given) ? shortString(given.tool, 100) : undefined;
    const version = isRecord(given) ? shortString(given.version, 100) : undefined;
    const sourceSha256 =
      isRecord(given) &&
      typeof given.sourceSha256 === "string" &&
      SHA256_HEX.test(given.sourceSha256)
        ? given.sourceSha256
        : undefined;
    if (!tool || !version || !sourceSha256) {
      return fail("generatedBy needs tool, version and a hex sourceSha256.");
    }
    generatedBy = { tool, version, sourceSha256 };
  }

  return {
    ok: true,
    fields: {
      apiVersion: 2,
      permissions,
      network,
      ...(contributes ? { contributes } : {}),
      ...(generatedBy ? { generatedBy } : {}),
    },
  };
}
