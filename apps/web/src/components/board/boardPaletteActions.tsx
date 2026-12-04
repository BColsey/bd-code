import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";
import { LayoutGridIcon, ListChecksIcon, MessageSquareTextIcon } from "lucide-react";

import { useRightPanelStore } from "../../rightPanelStore";
import type { CommandPaletteActionItem } from "../CommandPalette.logic";

const ACTION_ICON_CLASS = "size-4 text-icon-muted";

const OPEN_SERVICES = msg("Open services");
const OPEN_BOARD = msg("Open board");
const SHOW_CHECKLIST = msg("Show checklist");

/** The thread the palette acts on: enough to open one of its right-panel tabs. */
export interface PaletteThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
}

/**
 * The palette's way to the Services and Board pages, and to the Checklist tab of the active
 * thread. Built here so the palette's own file lists them in one spread.
 */
export function boardPaletteActions(input: {
  readonly navigate: AnyRouter["navigate"];
  /** The thread the palette acts on, when one is active. */
  readonly activeThread: PaletteThread | null | undefined;
  readonly resolve: (label: string) => string;
}): ReadonlyArray<CommandPaletteActionItem> {
  const { navigate, activeThread, resolve } = input;
  const actions: Array<CommandPaletteActionItem> = [
    {
      kind: "action",
      value: "action:services",
      searchTerms: ["services", "board", "usage", "scheduled", "pages"],
      title: resolve(OPEN_SERVICES),
      icon: <LayoutGridIcon className={ACTION_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/services" });
      },
    },
    {
      kind: "action",
      value: "action:board",
      searchTerms: ["board", "workers", "channels", "feed", "posts", "agents"],
      title: resolve(OPEN_BOARD),
      icon: <MessageSquareTextIcon className={ACTION_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/board" });
      },
    },
  ];
  if (activeThread != null) {
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    actions.push({
      kind: "action",
      value: "action:show-checklist",
      searchTerms: ["checklist", "tasks", "todo", "steps", "plan", "outlined"],
      title: resolve(SHOW_CHECKLIST),
      icon: <ListChecksIcon className={ACTION_ICON_CLASS} />,
      run: async () => {
        useRightPanelStore.getState().open(threadRef, "checklist");
      },
    });
  }
  return actions;
}
