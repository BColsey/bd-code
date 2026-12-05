// Where a plugin's panel opens. Its side panel is a tab of the thread on screen, beside the chat
// rather than over it, so the composer stays usable (bd/specs/plugin-host-v2.md, "The client").
// A plugin asking only for the `modal` slot, or one with no thread on screen to host a tab,
// opens as the slot host's dialog.
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useRightPanelStore } from "~/rightPanelStore";

import type { BdPluginRecord } from "./api";
import { usePluginStore } from "./store";

export function openPluginPanel(plugin: BdPluginRecord, host: ScopedThreadRef | null): void {
  const store = usePluginStore.getState();
  store.forgive(plugin.manifest.id);
  if (host === null || plugin.manifest.slots.every((slot) => slot === "modal")) {
    store.openPanel(plugin.manifest.id);
    return;
  }
  store.closePanel();
  useRightPanelStore
    .getState()
    .openPluginPanel(host, { id: plugin.manifest.id, name: plugin.manifest.name });
}
