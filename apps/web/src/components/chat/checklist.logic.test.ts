import type { OrchestrationV2PlanArtifact, OrchestrationV2PlanStep } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { checklistProgress, currentChecklist } from "./checklist.logic";

function step(id: string, status: OrchestrationV2PlanStep["status"]): OrchestrationV2PlanStep {
  return { id, text: `Step ${id}`, status };
}

function list(
  id: string,
  status: OrchestrationV2PlanArtifact["status"],
  steps: ReadonlyArray<OrchestrationV2PlanStep>,
): Extract<OrchestrationV2PlanArtifact, { kind: "todo_list" }> {
  return {
    kind: "todo_list",
    id: id as never,
    threadId: "thread-1" as never,
    runId: null,
    nodeId: "node-1" as never,
    status,
    steps,
  };
}

const PLAN = {
  kind: "proposed_plan",
  id: "plan-1" as never,
  threadId: "thread-1" as never,
  runId: null,
  nodeId: "node-1" as never,
  status: "active",
  markdown: "# Plan",
} as const;

describe("currentChecklist", () => {
  it("reads to-do lists only, skipping a proposed plan and a superseded list", () => {
    const active = list("list-2", "active", [step("a", "completed"), step("b", "running")]);
    const superseded = list("list-3", "superseded", [step("x", "pending")]);
    expect(currentChecklist([PLAN, superseded, active])).toBe(active);
    expect(currentChecklist([PLAN])).toBeNull();
    expect(currentChecklist([])).toBeNull();
  });

  it("prefers the newest list still in progress, and otherwise shows the newest finished one", () => {
    const finishedFirst = list("list-1", "completed", [step("a", "completed")]);
    const finishedLast = list("list-2", "completed", [step("b", "completed")]);
    expect(currentChecklist([finishedFirst, finishedLast])).toBe(finishedLast);
    const draft = list("list-3", "draft", [step("c", "pending")]);
    expect(currentChecklist([finishedFirst, draft, finishedLast])).toBe(draft);
  });
});

describe("checklistProgress", () => {
  it("counts completed steps", () => {
    expect(
      checklistProgress([step("a", "completed"), step("b", "running"), step("c", "pending")]),
    ).toEqual({
      done: 1,
      total: 3,
    });
    expect(checklistProgress([])).toEqual({ done: 0, total: 0 });
  });
});
