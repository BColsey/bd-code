import {
  type ModelSelection,
  type OrchestrationV2Run,
  isProviderAvailable,
} from "@t3tools/contracts";
import type { ServerProvider, ServerSettings } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { modelFallbackChainKey } from "@t3tools/shared/model";

type ProviderTerminalEvent = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { readonly type: "turn.terminal" }
>;

/**
 * Whether a failed turn is worth a fallback. Auth, validation and unknown failures say
 * something about the request or the account, which another model would hit too; the
 * adapters retry capacity errors inside a turn before they fail it.
 */
export function isCapacityFailure(terminal: ProviderTerminalEvent): boolean {
  if (terminal.status !== "failed") return false;
  if (terminal.failure.class === "usage_limit") return true;
  return (
    terminal.failure.retryable === true &&
    (terminal.failure.class === "provider_error" || terminal.failure.class === "transport_error")
  );
}

/** The fallbacks configured for `rootSelection`; the root itself is not an entry. */
export function resolveChain(
  settings: ServerSettings,
  rootSelection: ModelSelection,
): ReadonlyArray<ModelSelection> {
  return settings.modelFallbackChains[modelFallbackChainKey(rootSelection)] ?? [];
}

/**
 * The next fallback for a failed run, or undefined when the chain is exhausted. A run
 * without a marker is attempt 0 of its own selection's chain; attempt N runs entry N-1,
 * so the next entry is at index `attempt` of the root's chain, never of the failed one's.
 */
export function nextAttempt(
  run: Pick<OrchestrationV2Run, "modelSelection" | "failover">,
  settings: ServerSettings,
): ModelSelection | undefined {
  const rootSelection = run.failover?.rootSelection ?? run.modelSelection;
  return resolveChain(settings, rootSelection)[run.failover?.attempt ?? 0];
}

/** Whether a fallback target can run, as the user picking it would find. */
export function isFallbackTargetUsable(snapshot: ServerProvider | undefined): boolean {
  return (
    snapshot !== undefined &&
    snapshot.enabled &&
    snapshot.installed &&
    snapshot.auth.status !== "unauthenticated" &&
    isProviderAvailable(snapshot)
  );
}
