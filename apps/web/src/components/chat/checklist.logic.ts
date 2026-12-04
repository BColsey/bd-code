import type { OrchestrationV2PlanArtifact, OrchestrationV2PlanStep } from "@t3tools/contracts";

export type ChecklistArtifact = Extract<OrchestrationV2PlanArtifact, { kind: "todo_list" }>;

/**
 * The thread's current to-do list: of the lists not superseded, the newest that is still in
 * progress (draft or active), and otherwise the newest one, so a finished run's steps stay
 * readable until a later run outlines its own.
 */
export function currentChecklist(
  plans: ReadonlyArray<OrchestrationV2PlanArtifact>,
): ChecklistArtifact | null {
  const lists = plans.filter(
    (plan): plan is ChecklistArtifact => plan.kind === "todo_list" && plan.status !== "superseded",
  );
  if (lists.length === 0) return null;
  return (
    lists.findLast((plan) => plan.status === "active" || plan.status === "draft") ?? lists.at(-1)!
  );
}

export interface ChecklistProgress {
  readonly done: number;
  readonly total: number;
}

export function checklistProgress(
  steps: ReadonlyArray<OrchestrationV2PlanStep>,
): ChecklistProgress {
  return {
    done: steps.filter((step) => step.status === "completed").length,
    total: steps.length,
  };
}
