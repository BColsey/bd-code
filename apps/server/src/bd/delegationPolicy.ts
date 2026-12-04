import type {
  DelegationKind,
  DelegationSettings,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "@t3tools/contracts";

// A queued child waits in workspace preparation, so it always names the checkout it will use.
export function queuedWorkspaceStrategy(
  parent: { readonly worktreePath: string | null },
  strategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined,
): OrchestrationV2ThreadLaunchWorkspaceStrategy {
  return (
    strategy ??
    (parent.worktreePath === null
      ? { type: "root" }
      : { type: "existing_worktree", worktreePath: parent.worktreePath })
  );
}

export function delegationRequestProblem(
  kind: DelegationKind,
  parent: { readonly lineage: { readonly relationshipToParent: string | null } },
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
  settings: DelegationSettings,
): string | undefined {
  if (parent.lineage.relationshipToParent === "subagent")
    return "Queued delegations are leaf tasks. Ask the coordinator to submit the additional task.";
  const budget =
    kind === "assessment" ? settings.assessmentTaskBudget : settings.implementationTaskBudget;
  const used = tasks.filter(
    (task) => task.origin === "app_owned" && (task.delegation?.kind ?? "implementation") === kind,
  ).length;
  return used >= budget
    ? `${kind} task budget exhausted for this coordinator (${used}/${budget}). Raise the budget in Settings → Providers → Delegation, or stop submitting tasks.`
    : undefined;
}

function checkoutPathsOverlap(left: string, right: string): boolean {
  const a = left.replaceAll("\\", "/").replace(/\/+$/, "");
  const b = right.replaceAll("\\", "/").replace(/\/+$/, "");
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function delegationBlocker(
  task: OrchestrationV2Subagent,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
  settings: DelegationSettings,
): string | undefined {
  const admission = task.delegation;
  if (admission === undefined) return undefined;
  const active = tasks.filter(
    (other) =>
      other.id !== task.id &&
      other.delegation?.state !== "queued" &&
      ["pending", "running", "waiting"].includes(other.status),
  );
  const limit =
    admission.kind === "assessment"
      ? settings.assessmentConcurrency
      : settings.implementationConcurrency;
  const owned = active.filter(
    (other) =>
      other.threadId === task.threadId &&
      (other.delegation?.kind ?? "implementation") === admission.kind,
  );
  if (owned.length >= limit)
    return `Queued: coordinator ${task.threadId} has ${owned.length}/${limit} ${admission.kind} tasks active.`;
  if (admission.kind === "implementation") {
    const writer = active.find(
      (other) =>
        (other.delegation?.kind ?? "implementation") === "implementation" &&
        (other.delegation === undefined ||
          checkoutPathsOverlap(other.delegation.workspaceKey, admission.workspaceKey) ||
          (other.delegation.workspaceKey.startsWith("worktree:") &&
            !admission.workspaceKey.startsWith("worktree:"))),
    );
    if (writer !== undefined)
      return `Queued: workspace is owned by task ${writer.id} from coordinator ${writer.threadId}.`;
  }
  return undefined;
}
