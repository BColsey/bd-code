import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Option from "effect/Option";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentShell } from "../../state/shell";

type Target = {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly threadId: ThreadId };
};

/** Changes when the thread's latest run starts or ends, so a reader knows to look again. */
export const runKeyOf = (
  shell: Pick<
    OrchestrationV2ThreadShell,
    "latestRunId" | "latestRunStartedAt" | "latestRunCompletedAt" | "status"
  >,
) =>
  [
    shell.latestRunId,
    shell.latestRunStartedAt ?? null,
    shell.latestRunCompletedAt ?? null,
    shell.status,
  ].join(":");

/**
 * The thread's latest run as the shell snapshot has it. A held merge ends the coordinator's turn,
 * so a run changing is when a new approval can appear. Read from the shell, never from the thread's
 * own atoms: the query keeps its trigger subscribed while it is idle, and a trigger on the thread's
 * status atom kept the previous thread's structure alive after the header moved on.
 */
const latestRunOf = ({ environmentId, input }: Target) => {
  const state = environmentShell.stateValueAtom(environmentId);
  return Atom.make((get) => {
    const shell = Option.getOrUndefined(
      Option.map(get(state).snapshot, (snapshot) =>
        snapshot.threads.find((thread) => thread.id === input.threadId),
      ),
    );
    return shell === null || shell === undefined ? null : runKeyOf(shell);
  });
};

/** A thread's held merges and, for a coordinator, whether its Hermes skill is the reviewed one. */
export const coordinatorThreadStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "bd:coordinator:thread-status",
  tag: WS_METHODS.bdCoordinatorThreadStatus,
  staleTimeMs: 0,
  refreshTrigger: latestRunOf,
});

export const decideCoordinatorMerge = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "bd:coordinator:decide-merge",
  tag: WS_METHODS.bdCoordinatorDecideMerge,
});
