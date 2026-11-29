import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2Failover,
  OrchestrationV2Retry,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@t3tools/contracts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

type ProviderTerminalEvent = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { readonly type: "turn.terminal" }
>;

export interface TurnFailoverRootRunInput {
  readonly threadId: ThreadId;
  readonly run: OrchestrationV2Run;
  readonly terminal: ProviderTerminalEvent;
  /** Whether the root turn accepted a turn item of a work type before it ended. */
  readonly producedWork: boolean;
}

type DispatchCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

/**
 * The hook `RunExecutionService` calls once the root terminal is written. It is a reference with
 * a no-op default because the failover sends a command through the orchestrator, which sits above
 * the run service in the layer graph; `TurnFailover.layer` provides the real one to the effect
 * executor, the environment a run executes in. Never fails and never interrupts ingestion.
 */
export class TurnFailoverService extends Context.Reference<{
  readonly afterRootRun: (input: TurnFailoverRootRunInput) => Effect.Effect<void>;
}>("t3/orchestration-v2/TurnFailoverService", {
  defaultValue: () => ({ afterRootRun: () => Effect.void }),
}) {}

// Work types (fallback matrix decision 6): lifecycle, diagnostics and bookkeeping items never
// mean the agent did something in the turn; everything else it may report does.
const workTurnItemTypes: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "assistant_message",
  "reasoning",
  "command_execution",
  "file_change",
  "dynamic_tool",
  "user_input_request",
  "todo_list",
  "proposed_plan",
  "subagent",
  "checkpoint",
]);

export function isTurnFailoverWork(type: OrchestrationV2TurnItem["type"]): boolean {
  return workTurnItemTypes.has(type);
}

/**
 * The marker the orchestrator honours on a dispatch (decision 8): only the server may re-run a
 * turn as a fallback; a client that sends one gets a plain run.
 */
export type ServerTurnMarker = OrchestrationV2Failover | OrchestrationV2Retry;

export function serverTurnMarker(
  command: Pick<DispatchCommand, "failover" | "retry" | "creationSource">,
): ServerTurnMarker | undefined {
  return command.creationSource === "server" ? (command.failover ?? command.retry) : undefined;
}

/**
 * The run a server dispatch re-runs, which must still be the thread's latest executed run and
 * have failed. A person's message or a recovered session that ran since supersedes it.
 */
export function failoverSourceRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  command: Pick<DispatchCommand, "failover" | "retry" | "messageId">,
): OrchestrationV2Run | undefined {
  const marker = command.failover ?? command.retry;
  if (marker === undefined) return undefined;
  const latest = latestExecutedRun(runs);
  return latest?.id === marker.ofRunId &&
    latest.status === "failed" &&
    latest.userMessageId === command.messageId
    ? latest
    : undefined;
}

/** Decision 3: server retries and in-session switches are not sticky. */
export function failoverKeepsThreadSelection(
  failover: OrchestrationV2Failover | undefined,
  retry: OrchestrationV2Retry | undefined = undefined,
): boolean {
  return retry !== undefined || failover?.mode === "switch_model_in_session";
}

type ThreadEvent = Extract<
  OrchestrationV2DomainEvent,
  { readonly payload: OrchestrationV2AppThread }
>;

/** Decision 10: a failover supersedes the limited run whose reset the thread was armed to resume. */
export function failoverReleasesLimitRecovery(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly now: DateTime.Utc;
}): Omit<ThreadEvent, "id"> | null {
  if (input.thread.limitRecovery == null) return null;
  return {
    type: "thread.metadata-updated",
    threadId: input.thread.id,
    providerInstanceId: input.thread.providerInstanceId,
    occurredAt: input.now,
    payload: { ...input.thread, limitRecovery: null, updatedAt: input.now },
  };
}
