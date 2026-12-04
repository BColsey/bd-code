import {
  isOrchestrationV2WorkActive,
  type DelegationKind,
  type DelegationSettings,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type { ProjectionRecordFilter } from "../orchestration-v2/ProjectionStore.ts";
import type { RuntimePolicyV2Shape } from "../orchestration-v2/RuntimePolicy.ts";
import { delegationBlocker } from "./delegationPolicy.ts";

interface SubagentReader<E> {
  readonly getThreadRecords: (
    threadId: ThreadId,
    fields: ReadonlyArray<"subagents">,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<{ readonly subagents: ReadonlyArray<OrchestrationV2Subagent> }, E>;
}

export const settledDelegationMessage =
  "This queued delegation has settled. Submit a new delegate_task request through its coordinator so budgets and workspace ownership are checked again.";

export const isDelegationSettled = (task: OrchestrationV2Subagent) =>
  !isOrchestrationV2WorkActive(task.status) || task.result !== null;

export const isQueued = (task: OrchestrationV2Subagent | undefined) =>
  task?.delegation?.state === "queued" && isOrchestrationV2WorkActive(task.status);

// Why a delegated child's workspace must not be prepared now, if it must not.
export const preparationHold = (task: OrchestrationV2Subagent | undefined) =>
  task === undefined
    ? undefined
    : isDelegationSettled(task)
      ? settledDelegationMessage
      : task.delegation?.state === "queued"
        ? "Delegated task is queued; its coordinator has not received an admission slot."
        : undefined;

// The queued task a delegated child thread was created for; undefined for every other thread.
export const childDelegation = <E>(
  store: SubagentReader<E>,
  thread: Pick<OrchestrationV2AppThread, "id" | "lineage" | "forkedFrom">,
): Effect.Effect<OrchestrationV2Subagent | undefined, E> => {
  const parentId = thread.lineage.parentThreadId;
  if (
    parentId === null ||
    thread.lineage.relationshipToParent !== "subagent" ||
    thread.forkedFrom?.type !== "node"
  )
    return Effect.undefined;
  return store
    .getThreadRecords(parentId, ["subagents"], { subagentIds: [thread.forkedFrom.nodeId] })
    .pipe(
      Effect.map((parent) =>
        parent.subagents.find(
          (task) => task.childThreadId === thread.id && task.delegation !== undefined,
        ),
      ),
    );
};

// The record a task starts with while the queue is on. A new worktree's identity is provisional
// until preparation records its path.
export const queuedDelegation = Effect.fn("bd.queuedDelegation")(function* (input: {
  readonly runtimePolicy: Pick<RuntimePolicyV2Shape, "resolve">;
  readonly fileSystem: FileSystem.FileSystem;
  readonly parentThread: OrchestrationV2AppThread;
  readonly modelSelection: ModelSelection;
  readonly strategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly childThreadId: ThreadId;
  readonly kind: DelegationKind;
}) {
  const worktreePath =
    input.strategy.type === "existing_worktree" ? input.strategy.worktreePath : null;
  const workspaceKey =
    input.strategy.type === "worktree"
      ? `worktree:${input.childThreadId}`
      : yield* input.runtimePolicy
          .resolve({
            thread: { ...input.parentThread, worktreePath },
            modelSelection: input.modelSelection,
          })
          .pipe(
            Effect.flatMap((policy) =>
              input.fileSystem.realPath(policy.cwd ?? worktreePath ?? process.cwd()),
            ),
          );
  return {
    delegation: { kind: input.kind, state: "queued", workspaceKey },
    progress: `Queued: ${input.kind}; coordinator ${input.parentThread.id}.`,
  } satisfies Pick<OrchestrationV2Subagent, "delegation" | "progress">;
});

// Checkout identities with symlinks resolved, so two aliases of one checkout compare equal.
export const listAdmissionCandidates = <E>(
  store: {
    readonly listDelegationQueue: () => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, E>;
  },
  fileSystem: FileSystem.FileSystem,
) =>
  store.listDelegationQueue().pipe(
    Effect.flatMap((tasks) =>
      Effect.forEach(tasks, (task) => {
        const delegation = task.delegation;
        return delegation === undefined || delegation.workspaceKey.startsWith("worktree:")
          ? Effect.succeed(task)
          : fileSystem.realPath(delegation.workspaceKey).pipe(
              Effect.map((workspaceKey) => ({
                ...task,
                delegation: { ...delegation, workspaceKey },
              })),
              Effect.orElseSucceed(() => task),
            );
      }),
    ),
  );

// The admission record to write for a queued task, or undefined when nothing would change.
export const nextAdmission = Effect.fn("bd.nextAdmission")(function* <E1, E2>(input: {
  readonly store: SubagentReader<E1> & {
    readonly listDelegationQueue: () => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, E2>;
  };
  readonly fileSystem: FileSystem.FileSystem;
  readonly settings: DelegationSettings;
  readonly parentThreadId: ThreadId;
  readonly taskId: NodeId;
}) {
  const parent = yield* input.store.getThreadRecords(input.parentThreadId, ["subagents"], {
    subagentIds: [input.taskId],
  });
  const task = parent.subagents.find((task) => task.id === input.taskId);
  if (task?.delegation?.state !== "queued" || !isOrchestrationV2WorkActive(task.status))
    return undefined;
  const tasks = yield* listAdmissionCandidates(input.store, input.fileSystem);
  const delegation = tasks.find((other) => other.id === task.id)?.delegation ?? task.delegation;
  const blocker = delegationBlocker({ ...task, delegation }, tasks, input.settings);
  if (blocker !== undefined && blocker === task.progress) return undefined;
  return {
    ...task,
    status: blocker === undefined ? "running" : "pending",
    progress: blocker ?? `Admitted: ${delegation.kind}; coordinator ${task.threadId}.`,
    delegation: { ...delegation, state: blocker === undefined ? "admitted" : "queued" },
    updatedAt: yield* DateTime.now,
  } satisfies OrchestrationV2Subagent;
});
