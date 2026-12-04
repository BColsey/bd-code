import {
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2PlanStep,
  type ServerConfig,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ChecklistPanel } from "./ChecklistPanel";

const ENVIRONMENT = EnvironmentId.make("env-checklist");
const THREAD = ThreadId.make("thread-1");
const THREAD_REF = { environmentId: ENVIRONMENT, threadId: THREAD };

function step(
  id: string,
  status: OrchestrationV2PlanStep["status"],
  text = id,
): OrchestrationV2PlanStep {
  return { id, text, status };
}

function list(
  status: OrchestrationV2PlanArtifact["status"],
  steps: ReadonlyArray<OrchestrationV2PlanStep>,
): OrchestrationV2PlanArtifact {
  return {
    kind: "todo_list",
    id: "list-1" as never,
    threadId: THREAD,
    runId: null,
    nodeId: "node-1" as never,
    status,
    steps,
  };
}

const STEPS = [
  step("migrate-api", "completed", "Migrate the API client"),
  step("migrate-ui", "running", "Start on the UI"),
  step("docs", "pending", "Update the docs"),
];

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const state = { plans: [] as ReadonlyArray<OrchestrationV2PlanArtifact>, environmentAway: false };

function setup(input: {
  readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
  readonly environmentAway?: boolean;
}) {
  listeners.clear();
  state.plans = input.plans;
  state.environmentAway = input.environmentAway ?? false;
}

vi.mock("~/state/entities", () => ({
  useServerConfigs: () =>
    new Map(state.environmentAway ? [] : [[ENVIRONMENT, {} as ServerConfig] as const]),
  useQuietThreadProjection: () => {
    useSyncExternalStore(subscribe, () => state.plans);
    return { environmentId: ENVIRONMENT, projection: { plans: state.plans } };
  },
}));

describe("ChecklistPanel", () => {
  it("shows the thread's steps with their states", async () => {
    setup({ plans: [list("active", STEPS)] });
    // No router: the tab reads one thread and links nowhere.
    await using screen = await render(<ChecklistPanel threadRef={THREAD_REF} />, { router: false });
    await expect
      .element(screen.getByRole("heading", { level: 2, name: "Checklist" }))
      .toBeVisible();
    await expect.element(screen.getByText("1 of 3 done")).toBeVisible();
    const rows = screen.getByRole("listitem");
    expect(rows.all().map((row) => row.element().textContent)).toEqual([
      "Migrate the API client",
      "Start on the UI",
      "Update the docs",
    ]);
    const completed = screen.getByRole("img", { name: "Completed" });
    const running = screen.getByRole("img", { name: "In progress" });
    const pending = screen.getByRole("img", { name: "Pending" });
    expect(completed.element().nextElementSibling?.textContent).toBe("Migrate the API client");
    expect(running.element().nextElementSibling?.textContent).toBe("Start on the UI");
    expect(pending.element().nextElementSibling?.textContent).toBe("Update the docs");
    expect(screen.container.querySelector('[aria-current="step"]')?.textContent).toBe(
      "Start on the UI",
    );
    // Steps are the agent's, not the reader's: nothing here toggles.
    expect(screen.container.querySelectorAll("input, button")).toHaveLength(0);
  });

  it("says there is no checklist yet, with how to get one", async () => {
    setup({
      plans: [
        {
          kind: "proposed_plan",
          id: "p" as never,
          threadId: THREAD,
          runId: null,
          nodeId: "n" as never,
          status: "active",
          markdown: "# Plan",
        },
      ],
    });
    // No router: the tab reads one thread and links nowhere.
    await using screen = await render(<ChecklistPanel threadRef={THREAD_REF} />, { router: false });
    await expect.element(screen.getByText("No checklist yet")).toBeVisible();
    await expect
      .element(screen.getByText(/Ask the agent to outline its steps as a to-do list/))
      .toBeVisible();
  });

  it("updates when a step completes", async () => {
    setup({ plans: [list("active", STEPS)] });
    // No router: the tab reads one thread and links nowhere.
    await using screen = await render(<ChecklistPanel threadRef={THREAD_REF} />, { router: false });
    await expect.element(screen.getByText("1 of 3 done")).toBeVisible();
    state.plans = [
      list("active", [STEPS[0]!, step("migrate-ui", "completed", "Start on the UI"), STEPS[2]!]),
    ];
    for (const listener of Array.from(listeners)) listener();
    await vi.waitFor(() =>
      expect(screen.getByText("2 of 3 done").element().textContent).toBe("2 of 3 done"),
    );
    expect(screen.container.querySelector('[aria-current="step"]')).toBeNull();
    expect(
      screen.getByRole("img", { name: "Completed" }).first().element().nextElementSibling
        ?.textContent,
    ).toBe("Migrate the API client");
    await expect.element(screen.getByRole("img", { name: "In progress" })).not.toBeInTheDocument();
  });

  it("says the thread's environment is away", async () => {
    setup({ plans: [], environmentAway: true });
    // No router: the tab reads one thread and links nowhere.
    await using screen = await render(<ChecklistPanel threadRef={THREAD_REF} />, { router: false });
    await expect.element(screen.getByText("Checklist unavailable")).toBeVisible();
    await expect
      .element(screen.getByText("The thread's environment is not available."))
      .toBeVisible();
  });
});
