// Mounted by routes/_chat.tsx in place of M3PluginSlotHost (bd/specs/plugin-host-v2.md). Shows the
// open plugin's panel and any toolbar frames, answers their bridge messages and feeds them events.
// The plugin manager lives on the Plugins settings page.
import { useRouter } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";

import type { BdPluginRecord } from "./api";
import { createPluginBridge } from "./bridge";
import { TRUST_LABELS } from "./labels";
import { createBridgeOperations } from "./operations";
import { PluginEventFeed } from "./PluginEventFeed";
import { PluginFrame } from "./PluginFrame";
import { canLoad, pluginApi, usePluginConnectionKey, usePluginStore } from "./store";

const misbehaved = (plugin: BdPluginRecord) => {
  usePluginStore.getState().markMisbehaving(plugin.manifest.id);
  toastManager.add({
    type: "error",
    title: m(msg("BD Code closed {plugin}", { plugin: plugin.manifest.name })),
    description: m(
      msg(
        "Its panel tried to leave the page BD Code gave it, which is how a plugin could send data out. It stays closed until you open it again from Settings.",
      ),
    ),
    timeout: 0,
  });
};

export function BdPluginSlotHost() {
  const router = useRouter();
  const [bridge] = useState(() => createPluginBridge(createBridgeOperations(router, pluginApi)));
  const connectionKey = usePluginConnectionKey();
  const plugins = usePluginStore((state) => state.plugins);
  const misbehaving = usePluginStore((state) => state.misbehaving);
  const openPanelId = usePluginStore((state) => state.openPanelId);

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
      {toolbar.length > 0 || open !== undefined ? <PluginEventFeed bridge={bridge} /> : null}
      {toolbar.length > 0 ? (
        <div className="fixed top-2 right-36 z-(--z-sheet) flex items-center gap-1.5">
          {toolbar.map((plugin) => frame(plugin, "h-8 w-44 rounded-md border bg-transparent"))}
        </div>
      ) : null}
      {open === undefined ? null : open.manifest.slots.every((slot) => slot === "modal") ? (
        <Dialog open onOpenChange={(next) => !next && usePluginStore.getState().closePanel()}>
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>{`${open.manifest.name} ${open.manifest.version}`}</DialogTitle>
              <TrustBadge plugin={open} />
            </DialogHeader>
            <DialogPanel>{frame(open, "h-[min(70vh,28rem)] w-full rounded-md border")}</DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : (
        <aside
          aria-label={open.manifest.name}
          className="fixed inset-y-0 right-0 z-(--z-sheet) flex w-[26rem] max-w-[90vw] flex-col border-l bg-background shadow-lg"
        >
          <PanelHeader plugin={open} />
          {frame(open, "min-h-0 w-full flex-1 border-0")}
        </aside>
      )}
    </>
  );
}

function TrustBadge({ plugin }: { readonly plugin: BdPluginRecord }) {
  const messages = useMessages();
  return (
    <Badge variant={plugin.bd.trust === "full-trust" ? "warning" : "outline"}>
      {messages(TRUST_LABELS[plugin.bd.trust])}
    </Badge>
  );
}

function PanelHeader({ plugin }: { readonly plugin: BdPluginRecord }) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-2 border-b px-3 py-2 text-sm font-medium">
      <span className="truncate">{`${plugin.manifest.name} ${plugin.manifest.version}`}</span>
      <TrustBadge plugin={plugin} />
      <Button
        size="icon"
        variant="ghost"
        className="ms-auto"
        aria-label={gt("Close {plugin}", { plugin: plugin.manifest.name })}
        onClick={() => usePluginStore.getState().closePanel()}
      >
        <XIcon />
      </Button>
    </div>
  );
}
