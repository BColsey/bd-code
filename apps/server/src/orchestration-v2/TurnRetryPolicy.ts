import type { OrchestrationV2Retry, OrchestrationV2Run, ServerSettings } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import { isCapacityFailure } from "./TurnFailoverPolicy.ts";

export type ProviderTerminalEvent = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { readonly type: "turn.terminal" }
>;

export type TurnRetryPlan =
  | {
      readonly type: "at_reset";
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly notBefore: DateTime.Utc;
    }
  | {
      readonly type: "schedule";
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly delayMs: number;
      readonly notBefore: DateTime.Utc;
    };

/** A retry plan carries the marker attempt and due instant alongside either a reset or backoff. */
export type RetryPlanInput = {
  readonly terminal: ProviderTerminalEvent;
  readonly retry: OrchestrationV2Retry | undefined;
  readonly rateLimitRetries: ServerSettings["rateLimitRetries"];
  readonly rateLimitMaxWaitSeconds: ServerSettings["rateLimitMaxWaitSeconds"];
  readonly firstFailureAt: DateTime.Utc;
  readonly now: DateTime.Utc;
  readonly random: () => number;
};

export function retryFirstFailureAt(
  run: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
): DateTime.Utc {
  const byId = new Map(runs.map((candidate) => [candidate.id, candidate]));
  let current = run;
  for (let remaining = runs.length; remaining > 0 && current.retry !== undefined; remaining--) {
    const previous = byId.get(current.retry.ofRunId);
    if (previous === undefined) break;
    current = previous;
  }
  return current.completedAt ?? run.completedAt ?? run.requestedAt;
}

export function retryDelayMs(attempt: number, random: () => number): number {
  const delay = Math.min(30_000, 2_000 * 2 ** (attempt - 1));
  return Math.floor(delay / 2 + random() * (delay / 2));
}

const retryBudgetEndMs = (
  input: Pick<RetryPlanInput, "firstFailureAt" | "rateLimitMaxWaitSeconds">,
): number => DateTime.toEpochMillis(input.firstFailureAt) + input.rateLimitMaxWaitSeconds * 1_000;

export function retryPlan(input: RetryPlanInput): TurnRetryPlan | undefined {
  if (!isRateLimitFailure(input.terminal) || input.rateLimitRetries === 0) return undefined;

  const attempt = (input.retry?.attempt ?? 0) + 1;
  const maxAttempts = input.rateLimitRetries;
  if (attempt > maxAttempts) return undefined;

  const nowMs = DateTime.toEpochMillis(input.now);
  const budgetEndMs = retryBudgetEndMs(input);
  const resetMs = input.terminal.failure?.resetAt
    ? Date.parse(input.terminal.failure.resetAt)
    : NaN;
  if (Number.isFinite(resetMs)) {
    if (resetMs > budgetEndMs) return undefined;
    if (resetMs >= nowMs) {
      return {
        type: "at_reset",
        attempt,
        maxAttempts,
        notBefore: DateTime.makeUnsafe(resetMs),
      };
    }
  }

  const delayMs = retryDelayMs(attempt, input.random);
  const notBeforeMs = nowMs + delayMs;
  return notBeforeMs <= budgetEndMs
    ? {
        type: "schedule",
        attempt,
        maxAttempts,
        delayMs,
        notBefore: DateTime.makeUnsafe(notBeforeMs),
      }
    : undefined;
}

export function isRateLimitFailure(terminal: ProviderTerminalEvent): boolean {
  return isCapacityFailure(terminal);
}

/**
 * Whether usage-limit recovery owns a failed turn, so the retry and the fallback matrix both stand
 * down (bd/specs/rate-limit-backoff.md, decision 4): a usage limit whose reset is still ahead and
 * within the retry budget, when the user's recovery settings would arm it.
 */
export function isRecoveryOwnedUsageLimit(
  input: Pick<RetryPlanInput, "terminal" | "firstFailureAt" | "now" | "rateLimitMaxWaitSeconds"> & {
    readonly settings: Pick<ServerSettings, "autoResumeLimitedThreads" | "snoozeLimitedThreads">;
  },
): boolean {
  const { terminal, settings } = input;
  if (terminal.status !== "failed" || terminal.failure?.class !== "usage_limit") return false;
  if (!settings.autoResumeLimitedThreads && !settings.snoozeLimitedThreads) return false;
  if (terminal.failure.resetAt == null) return false;
  const resetMs = Date.parse(terminal.failure.resetAt);
  return resetMs > DateTime.toEpochMillis(input.now) && resetMs <= retryBudgetEndMs(input);
}

export { classifyRateLimitMessage } from "@t3tools/provider-core/server/failure";
