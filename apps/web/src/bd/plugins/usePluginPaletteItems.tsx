// Command palette rows for plugins (guide 5.7): "Open plugins", each loadable panel, and the commands
// plugins contribute. A contributed command does what its manifest says through the same operations
// the bridge uses, so a thread command opens a draft and never sends it.
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PanelRightIcon, PuzzleIcon, SquareTerminalIcon } from "lucide-react";
import { useState } from "react";

import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "~/components/CommandPalette.logic";
import { toastManager } from "~/components/ui/toast";
import { useShownThreadRouteTarget } from "~/hooks/useShownThreadRouteTarget";

import { openPluginPanel } from "./openPluginPanel";
import { createBridgeOperations } from "./operations";
import { bridgePluginOf } from "./PluginFrame";
import { canLoad, pluginApi, usePluginStore } from "./store";

export function usePluginPaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const router = useRouter();
  const [operations] = useState(() => createBridgeOperations(router, pluginApi));
  const plugins = usePluginStore((state) => state.plugins);
  const misbehaving = usePluginStore((state) => state.misbehaving);
  // The thread on screen, also under Settings: its right panel hosts the plugin's tab.
  const { shownTarget } = useShownThreadRouteTarget();
  const host = shownTarget?.kind === "server" ? shownTarget.threadRef : null;

  const items: Array<CommandPaletteActionItem> = [
    {
      kind: "action",
      value: "action:bd-plugins",
      searchTerms: ["plugins", "extensions", "install", "panel"],
      title: gt("Open plugins"),
      icon: <PuzzleIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await router.navigate({ to: "/settings/plugins" });
      },
    },
  ];
  for (const plugin of plugins) {
    if (!canLoad(plugin, misbehaving)) continue;
    const { id, name } = plugin.manifest;
    if (plugin.manifest.slots.some((slot) => slot !== "thread-toolbar")) {
      items.push({
        kind: "action",
        value: `action:bd-plugin:${id}`,
        searchTerms: ["plugin", name],
        title: gt("Open {plugin}", { plugin: name }),
        icon: <PanelRightIcon className={ITEM_ICON_CLASS} />,
        run: async () => openPluginPanel(plugin, host),
      });
    }
    const caller = bridgePluginOf(plugin);
    for (const command of plugin.bd.commands) {
      items.push({
        kind: "action",
        value: `action:bd-plugin:${id}:${command.id}`,
        searchTerms: ["plugin", name, command.title],
        title: `${name}: ${command.title}`,
        icon: <SquareTerminalIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          try {
            await (command.thread
              ? operations.createThread(caller, {
                  text: command.prompt,
                  ...(command.provider === undefined ? {} : { provider: command.provider }),
                  ...(command.mode === "plan" || command.mode === "default"
                    ? { mode: command.mode }
                    : {}),
                })
              : operations.injectPrompt(caller, command.prompt));
          } catch (error) {
            toastManager.add({
              type: "error",
              title: `${name}: ${command.title}`,
              description: error instanceof Error ? error.message : String(error),
            });
          }
        },
      });
    }
  }
  return items;
}
