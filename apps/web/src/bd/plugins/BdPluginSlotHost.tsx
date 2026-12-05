// Mounted by routes/_chat.tsx in place of M3PluginSlotHost (bd/specs/plugin-host-v2.md): the bridge, toolbar
// frames and the modal dialog. A side panel is a tab of the thread's right panel (PluginPanel.tsx), so it
// never covers the chat. The plugin manager lives on the Plugins settings page.
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useRightPanelStore, type ThreadRightPanelState } from "~/rightPanelStore";

import type { BdPluginRecord } from "./api";
import { createPluginBridge } from "./bridge";
import { createBridgeOperations } from "./operations";
import { PluginEventFeed } from "./PluginEventFeed";
import { PluginFrame } from "./PluginFrame";
import { misbehaved, TrustBadge } from "./PluginPanel";
import { canLoad, pluginApi, usePluginConnectionKey, usePluginStore } from "./store";

/** Whether any thread's right panel shows a plugin's tab now, so panels hear events while they are on screen. */
const selectPluginTabShown = (byThreadKey: Record<string, ThreadRightPanelState>) =>
  Object.values(byThreadKey).some(
    (thread) =>
      thread.isOpen &&
      thread.surfaces.some(
        (surface) => surface.kind === "plugin" && surface.id === thread.activeSurfaceId,
      ),
  );

export function BdPluginSlotHost() {
  const router = useRouter();
  const [bridge] = useState(() => createPluginBridge(createBridgeOperations(router, pluginApi)));
  const connectionKey = usePluginConnectionKey();
  const plugins = usePluginStore((state) => state.plugins);
  const misbehaving = usePluginStore((state) => state.misbehaving);
  const openPanelId = usePluginStore((state) => state.openPanelId);
  const pluginTabShown = useRightPanelStore((state) => selectPluginTabShown(state.byThreadKey));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the bridge to the panels the right panel shows
  useEffect(() => usePluginStore.getState().setBridge(bridge), [bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the plugin list from this computer's server whenever its connection changes
  useEffect(() => {
    if (connectionKey === null) return;
    void usePluginStore.getState().refresh(pluginApi);
  }, [connectionKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plugin frames talk to the app only through window messages
  useEffect(() => {
    const listener = (event: MessageEvent) => void bridge.handleMessage(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [bridge]);

  const loadable = plugins.filter((plugin) => canLoad(plugin, misbehaving));
  const toolbar = loadable.filter((plugin) => plugin.manifest.slots.includes("thread-toolbar"));
  // A plugin asking only for the `modal` slot, or one opened with no thread on screen (openPluginPanel.ts).
  const open = loadable.find((plugin) => plugin.manifest.id === openPanelId);
  const frame = (plugin: BdPluginRecord, className: string) => (
    <PluginFrame
      key={plugin.manifest.id}
      plugin={plugin}
      api={pluginApi}
      bridge={bridge}
      onNavigated={() => misbehaved(plugin)}
      className={className}
    />
  );

  return (
    <>
      {toolbar.length > 0 || pluginTabShown || open !== undefined ? (
        <PluginEventFeed bridge={bridge} />
      ) : null}
      {toolbar.length > 0 ? (
        <div className="fixed top-2 right-36 z-(--z-sheet) flex items-center gap-1.5">
          {toolbar.map((plugin) => frame(plugin, "h-8 w-44 rounded-md border bg-transparent"))}
        </div>
      ) : null}
      {open === undefined ? null : (
        <Dialog open onOpenChange={(next) => !next && usePluginStore.getState().closePanel()}>
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>{`${open.manifest.name} ${open.manifest.version}`}</DialogTitle>
              <TrustBadge plugin={open} />
            </DialogHeader>
            <DialogPanel>{frame(open, "h-[min(70vh,28rem)] w-full rounded-md border")}</DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
