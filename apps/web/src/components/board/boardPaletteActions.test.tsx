import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";

import { useRightPanelStore } from "../../rightPanelStore";
import { boardPaletteActions } from "./boardPaletteActions";

const thread = {
  environmentId: EnvironmentId.make("env-board"),
  id: ThreadId.make("thread-1"),
};

describe("boardPaletteActions", () => {
  it("navigates to the Services page and the Board directly", async () => {
    const navigate = vi.fn();
    const actions = boardPaletteActions({ navigate, activeThread: null, resolve: (l) => l });
    expect(actions.map((action) => action.value)).toEqual(["action:services", "action:board"]);
    await actions[0]!.run();
    await actions[1]!.run();
    expect(navigate.mock.calls).toEqual([[{ to: "/services" }], [{ to: "/board" }]]);
  });

  it("offers no checklist action without an active thread, whether null or undefined", () => {
    for (const activeThread of [null, undefined]) {
      const actions = boardPaletteActions({ navigate: vi.fn(), activeThread, resolve: (l) => l });
      expect(actions.map((action) => action.value)).toEqual(["action:services", "action:board"]);
    }
  });

  it("opens the Checklist tab of the active thread", async () => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const actions = boardPaletteActions({
      navigate: vi.fn(),
      activeThread: thread,
      resolve: (l) => l,
    });
    const checklist = actions.find((action) => action.value === "action:show-checklist");
    expect(checklist?.title).toBe("Show checklist");
    await checklist!.run();
    const state = useRightPanelStore.getState().byThreadKey[scopedThreadKey(ref)];
    expect(state?.isOpen).toBe(true);
    expect(state?.surfaces).toContainEqual({ id: "checklist", kind: "checklist" });
  });
});
