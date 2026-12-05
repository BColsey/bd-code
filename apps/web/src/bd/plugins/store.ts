// Plugins as this client knows them: the server's list, which panel is open, and which plugins tried to
// leave their document this session.
import * as Option from "effect/Option";
import { create } from "zustand";

import { usePreparedConnection, readPreparedConnection } from "~/state/session";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/state/environments";

import { type BdPluginRecord, type PluginApi, createPluginApi } from "./api";
import type { PluginBridge } from "./bridge";

/** The plugin routes on this computer's environment. DPoP connections go through a relay: not here. */
export const pluginApi = createPluginApi(() => {
  const environmentId = readPrimaryEnvironmentId();
  const prepared = environmentId === null ? null : readPreparedConnection(environmentId);
  if (prepared === null) return null;
  const authorization = prepared.httpAuthorization;
  if (authorization !== null && authorization._tag !== "Bearer") return null;
  return {
    httpBaseUrl: prepared.httpBaseUrl,
    bearerToken: authorization === null ? null : authorization.token,
  };
});

/** Changes when the environment the plugin routes live on connects, reconnects or goes away. */
export function usePluginConnectionKey(): string | null {
  const prepared = usePreparedConnection(usePrimaryEnvironmentId());
  return Option.isSome(prepared) ? prepared.value.httpBaseUrl : null;
}

interface PluginStore {
  readonly plugins: ReadonlyArray<BdPluginRecord>;
  readonly pluginsDir: string | null;
  readonly loaded: boolean;
  readonly error: string | null;
  /** Plugins whose panel navigated away from its document, removed until the user loads them again. */
  readonly misbehaving: ReadonlySet<string>;
  readonly openPanelId: string | null;
  /** The bridge the slot host created, for the panels the right panel shows; null until it mounts. */
  readonly bridge: PluginBridge | null;
  readonly refresh: (api: PluginApi) => Promise<void>;
  readonly markMisbehaving: (pluginId: string) => void;
  readonly forgive: (pluginId: string) => void;
  readonly openPanel: (pluginId: string) => void;
  readonly closePanel: () => void;
  readonly setBridge: (bridge: PluginBridge) => void;
}

export const usePluginStore = create<PluginStore>()((set) => ({
  plugins: [],
  pluginsDir: null,
  loaded: false,
  error: null,
  misbehaving: new Set(),
  openPanelId: null,
  refresh: async (api) => {
    try {
      const { plugins, pluginsDir } = await api.list();
      set({ plugins, pluginsDir, loaded: true, error: null });
    } catch (error) {
      set({ loaded: true, error: error instanceof Error ? error.message : String(error) });
    }
  },
  markMisbehaving: (pluginId) =>
    set((state) => ({
      misbehaving: new Set(state.misbehaving).add(pluginId),
      openPanelId: state.openPanelId === pluginId ? null : state.openPanelId,
    })),
  forgive: (pluginId) =>
    set((state) => {
      const misbehaving = new Set(state.misbehaving);
      misbehaving.delete(pluginId);
      return { misbehaving };
    }),
  openPanel: (pluginId) => set({ openPanelId: pluginId }),
  closePanel: () => set({ openPanelId: null }),
  bridge: null,
  setBridge: (bridge) => set({ bridge }),
}));

/** Whether a plugin may show a panel now. */
export const canLoad = (plugin: BdPluginRecord, misbehaving: ReadonlySet<string>) =>
  plugin.enabled &&
  plugin.bd.state === "ready" &&
  plugin.bd.delivery !== null &&
  !misbehaving.has(plugin.manifest.id);
