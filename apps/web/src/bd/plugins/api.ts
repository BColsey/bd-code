// Client for the plugin routes (bd/specs/plugin-host-v2.md, "Routes"). Plugins live on this computer's
// own environment, so requests go to its server with this client's credentials. A relative URL would
// miss it on desktop, where the app is served from its own scheme.
import * as Schema from "effect/Schema";

import type { ContributedCommand, GeneratedBy } from "@bdcode/kit/plugin-policy/manifest";
import type {
  ConsentDecision,
  PluginTerms,
  TrustLevel,
} from "@bdcode/kit/plugin-policy/permissions";

export type PluginSlot = "sidebar-tab" | "right-panel" | "thread-toolbar" | "modal";
export type PluginState = "ready" | "needs-consent" | "changed-on-disk" | "helpers-off" | "invalid";
export type PluginDelivery = "srcdoc" | "frame" | "full-trust" | null;
export type InstallKind = "git" | "copy" | "link";

/** The `bd` block the server adds to each listed plugin. */
export interface BdPluginInfo {
  readonly apiVersion: 1 | 2;
  readonly trust: TrustLevel;
  readonly helperProcess: boolean;
  readonly grant: { readonly permissions: ReadonlyArray<string>; readonly legacy: boolean };
  readonly network: ReadonlyArray<string>;
  readonly commands: ReadonlyArray<ContributedCommand>;
  readonly generatedBy?: GeneratedBy;
  readonly install?: {
    readonly kind: InstallKind;
    readonly source: string;
    readonly commit?: string;
    readonly installedAt: string;
  };
  readonly state: PluginState;
  readonly problem?: string;
  readonly delivery: PluginDelivery;
}

export interface BdPluginRecord {
  readonly manifest: {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly description?: string;
    readonly author?: string;
    readonly slots: ReadonlyArray<PluginSlot>;
    readonly subscriptions: ReadonlyArray<string>;
  };
  readonly enabled: boolean;
  readonly entryUrl: string | null;
  readonly errorMessage?: string;
  readonly bd: BdPluginInfo;
}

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

export type PrepareInput =
  | { readonly source: string; readonly link?: boolean }
  | { readonly update: string }
  | { readonly review: string };

export interface MintedFrame {
  /** Absolute, resolved against the environment's own address. */
  readonly url: string;
  readonly token: string;
  readonly expiresAt: number;
}

/** Where the plugin routes are and how to authenticate to them. `null` sends the session cookie. */
export interface PluginApiConnection {
  readonly httpBaseUrl: string;
  readonly bearerToken: string | null;
}

export class PluginApiError extends Schema.TaggedError<PluginApiError>()("BdPluginApiError", {
  /** The HTTP status, or 0 when no request was made. */
  status: Schema.Number,
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

const apiError = (status: number, reason: string) => new PluginApiError({ status, reason });

const BASE = "/api/bd-plugins";

export function createPluginApi(connection: () => PluginApiConnection | null) {
  const request = async <T>(path: string, init?: { method?: string; body?: unknown }) => {
    const target = connection();
    if (target === null) throw apiError(0, "This computer's environment is not connected.");
    const headers: Record<string, string> = {};
    if (target.bearerToken !== null) headers.authorization = `Bearer ${target.bearerToken}`;
    if (init?.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(new URL(path, target.httpBaseUrl), {
      method: init?.method ?? "GET",
      headers,
      cache: "no-store",
      ...(target.bearerToken === null ? { credentials: "include" as const } : {}),
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const json: unknown = await response.json().catch(() => null);
    const body = (typeof json === "object" && json !== null ? json : {}) as Record<string, unknown>;
    if (!response.ok || body.ok === false) {
      throw apiError(
        response.status,
        typeof body.error === "string" ? body.error : `The server answered ${response.status}.`,
      );
    }
    return body as T;
  };
  const post = <T>(path: string, body: unknown) => request<T>(path, { method: "POST", body });
  const id = encodeURIComponent;

  return {
    list: () =>
      request<{ plugins?: ReadonlyArray<BdPluginRecord>; pluginsDir?: string }>(BASE).then(
        (body) => ({ plugins: body.plugins ?? [], pluginsDir: body.pluginsDir ?? null }),
      ),
    settings: () => request<{ helperProcesses: boolean }>(`${BASE}/settings`),
    setSettings: (settings: { helperProcesses: boolean }) =>
      post<{ helperProcesses: boolean }>(`${BASE}/settings`, settings),
    prepare: (input: PrepareInput) => post<PrepareResult>(`${BASE}/install/prepare`, input),
    confirm: (stagingId: string, termsDigest: string) =>
      post<{ plugin: BdPluginRecord }>(`${BASE}/install/confirm`, { stagingId, termsDigest }),
    cancel: (stagingId: string) => post(`${BASE}/install/cancel`, { stagingId }),
    setEnabled: (pluginId: string, enabled: boolean) =>
      post(`${BASE}/toggle`, { pluginId, enabled }),
    uninstall: (pluginId: string) => post(`${BASE}/uninstall`, { pluginId }),
    srcdoc: (pluginId: string) =>
      request<{ srcdoc: string }>(`${BASE}/srcdoc/${id(pluginId)}`).then((body) => body.srcdoc),
    mintFrame: async (pluginId: string): Promise<MintedFrame> => {
      const minted = await post<MintedFrame>(`${BASE}/frame`, { pluginId });
      const base = connection()?.httpBaseUrl;
      if (base === undefined) throw apiError(0, "The environment went away.");
      return { ...minted, url: new URL(minted.url, base).href };
    },
    renewFrame: (token: string) =>
      post<{ expiresAt: number }>(`${BASE}/frame/renew`, { token }).then((body) => body.expiresAt),
    revokeFrame: (token: string) => post(`${BASE}/frame/revoke`, { token }),
    storageGet: (pluginId: string, key: string) =>
      request<{ value: unknown }>(
        `${BASE}/storage/${id(pluginId)}?key=${encodeURIComponent(key)}`,
      ).then((body) => body.value ?? null),
    storageSet: (pluginId: string, key: string, value: unknown) =>
      post(`${BASE}/storage/${id(pluginId)}`, { key, value }),
    /** A full-trust plugin's version 1 entry, which loads in the server's own origin. */
    resolve: (path: string) => {
      const base = connection()?.httpBaseUrl;
      return base === undefined ? null : new URL(path, base).href;
    },
  };
}

export type PluginApi = ReturnType<typeof createPluginApi>;
