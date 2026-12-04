import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentThreadDetails } from "../../state/threads";

/** A thread's held merges and, for a coordinator, whether its Hermes skill is the reviewed one. */
export const coordinatorThreadStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "bd:coordinator:thread-status",
  tag: WS_METHODS.bdCoordinatorThreadStatus,
  staleTimeMs: 0,
  // A held merge ends the coordinator's turn, so the thread's status changing reads it again.
  refreshTrigger: ({ environmentId, input }) =>
    environmentThreadDetails.statusAtom(scopeThreadRef(environmentId, input.threadId)),
});

export const decideCoordinatorMerge = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "bd:coordinator:decide-merge",
  tag: WS_METHODS.bdCoordinatorDecideMerge,
});
