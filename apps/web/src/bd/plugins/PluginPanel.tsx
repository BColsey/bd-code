// A plugin's side panel as a tab of the thread's right panel: the frame the slot host would show,
// beside the chat instead of over it, so the composer stays reachable (bd/specs/plugin-host-v2.md,
// "The client"). The slot host publishes the bridge; the frame loads as every panel does.
import { T, msg, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";

import type { BdPluginRecord } from "./api";
import { NAVIGATED_AWAY_NOTE, STATE_LABELS, TRUST_LABELS } from "./labels";
import { PluginFrame } from "./PluginFrame";
import { canLoad, pluginApi, usePluginStore } from "./store";

/** A panel that left the page BD Code gave it is closed until the user opens it again. */
export function misbehaved(plugin: BdPluginRecord) {
  usePluginStore.getState().markMisbehaving(plugin.manifest.id);
  toastManager.add({
    type: "error",
    title: m(msg("BD Code closed {plugin}", { plugin: plugin.manifest.name })),
    description: m(NAVIGATED_AWAY_NOTE),
    timeout: 0,
  });
}

export function TrustBadge({ plugin }: { readonly plugin: BdPluginRecord }) {
  const messages = useMessages();
  return (
    <Badge variant={plugin.bd.trust === "full-trust" ? "warning" : "outline"}>
      {messages(TRUST_LABELS[plugin.bd.trust])}
    </Badge>
  );
}

function PanelNote({ children }: { readonly children: ReactNode }) {
  return (
    <div role="status" className="flex flex-col gap-2 p-4 text-sm text-muted-foreground">
      {children}
    </div>
  );
}

/** The panel of a plugin that cannot show now: why, and the way back when there is one. */
function Unavailable({ plugin }: { readonly plugin: BdPluginRecord }) {
  const gt = useGT();
  const messages = useMessages();
  const refresh = usePluginStore((state) => state.refresh);
  const misbehaving = usePluginStore((state) => state.misbehaving);
  const id = plugin.manifest.id;
  if (misbehaving.has(id)) {
    return (
      <PanelNote>
        <p>
          <T>Closed: tried to leave its page</T>
        </p>
        <p>{messages(NAVIGATED_AWAY_NOTE)}</p>
      </PanelNote>
    );
  }
  if (!plugin.enabled) {
    return (
      <PanelNote>
        <p>
          <T>This plugin is turned off.</T>
        </p>
        <div>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              pluginApi
                .setEnabled(id, true)
                .then(() => refresh(pluginApi))
                .catch((error: unknown) =>
                  toastManager.add({
                    type: "error",
                    title: plugin.manifest.name,
                    description: error instanceof Error ? error.message : String(error),
                  }),
                );
            }}
          >
            {gt("Enable {plugin}", { plugin: plugin.manifest.name })}
          </Button>
        </div>
      </PanelNote>
    );
  }
  return (
    <PanelNote>
      <p>
        <T>This plugin's panel did not load.</T>
      </p>
      <p>{messages(STATE_LABELS[plugin.bd.state === "ready" ? "invalid" : plugin.bd.state])}</p>
    </PanelNote>
  );
}

/** The right panel's content for a `plugin` surface: the plugin's name, its trust level, its frame. */
export function PluginPanel({ pluginId }: { readonly pluginId: string }) {
  const bridge = usePluginStore((state) => state.bridge);
  const loaded = usePluginStore((state) => state.loaded);
  const plugins = usePluginStore((state) => state.plugins);
  const misbehaving = usePluginStore((state) => state.misbehaving);
  const plugin = plugins.find((entry) => entry.manifest.id === pluginId);
  if (plugin === undefined) {
    return (
      <PanelNote>
        <p>{loaded ? <T>This plugin is no longer installed.</T> : <T>Loading plugins…</T>}</p>
      </PanelNote>
    );
  }
  if (!canLoad(plugin, misbehaving)) return <Unavailable plugin={plugin} />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2 text-sm font-medium">
        <span className="truncate">{`${plugin.manifest.name} ${plugin.manifest.version}`}</span>
        <TrustBadge plugin={plugin} />
      </div>
      {bridge === null ? null : (
        <PluginFrame
          plugin={plugin}
          api={pluginApi}
          bridge={bridge}
          onNavigated={() => misbehaved(plugin)}
          className="min-h-0 w-full flex-1 border-0"
        />
      )}
    </div>
  );
}
