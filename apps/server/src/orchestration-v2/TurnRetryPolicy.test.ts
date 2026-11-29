import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  type OrchestrationV2ProviderFailure,
} from "@t3tools/contracts";

import {
  classifyRateLimitMessage,
  isRateLimitFailure,
  retryDelayMs,
  retryPlan,
  type ProviderTerminalEvent,
  type RetryPlanInput,
} from "./TurnRetryPolicy.ts";

const at = (milliseconds: number) => DateTime.makeUnsafe(milliseconds);

const terminalBase = () => ({
  type: "turn.terminal" as const,
  driver: ProviderDriverKind.make("pi"),
  providerThreadId: ProviderThreadId.make("thread-1"),
  providerTurnId: ProviderTurnId.make("turn-1"),
  runOrdinal: 1,
  threadDisposition: "reusable" as const,
});

const failed = (failure: OrchestrationV2ProviderFailure): ProviderTerminalEvent => ({
  ...terminalBase(),
  status: "failed",
  failure,
  failureItemOrdinal: 1,
});

const capacityTerminal = (resetAt?: string): ProviderTerminalEvent =>
  failed({
    class: "provider_error",
    message: "Rate limit reached",
    code: null,
    retryable: true,
    ...(resetAt === undefined ? {} : { resetAt }),
  });

const baseInput: RetryPlanInput = {
  terminal: capacityTerminal(),
  retry: undefined,
  rateLimitRetries: 5,
  rateLimitMaxWaitSeconds: 120,
  firstFailureAt: at(0),
  now: at(0),
  random: () => 0.5,
};

const plan = (overrides: Partial<RetryPlanInput> = {}) => retryPlan({ ...baseInput, ...overrides });

describe("retryDelayMs", () => {
  it("uses the exponential schedule capped at thirty seconds before jitter", () => {
    const fullDelays = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
    for (const [index, fullDelay] of fullDelays.entries()) {
      expect(retryDelayMs(index + 1, () => 0)).toBe(fullDelay / 2);
      const jittered = retryDelayMs(index + 1, () => 0.999999);
      expect(jittered).toBeLessThanOrEqual(fullDelay);
      expect(Number.isInteger(jittered)).toBe(true);
    }
  });

  it("keeps jitter between half and the full delay", () => {
    expect(retryDelayMs(1, () => 0.25)).toBe(1_250);
    expect(retryDelayMs(1, () => 0.75)).toBe(1_750);
  });
});

describe("retryPlan", () => {
  it("re-exports rate-limit classification for the orchestration policy", () => {
    expect(
      classifyRateLimitMessage('429: {"message":"Rate limit reached for requests"}', at(0)),
    ).toEqual({ class: "provider_error", retryable: true });
  });

  it("schedules a retry and counts attempts on a marked run", () => {
    expect(plan()).toMatchObject({
      type: "schedule",
      attempt: 1,
      maxAttempts: 5,
      delayMs: 1_500,
      notBefore: at(1_500),
    });
    expect(
      plan({
        retry: {
          attempt: 4,
          maxAttempts: 5,
          notBefore: at(0),
          ofRunId: RunId.make("run-1"),
        },
      }),
    ).toMatchObject({ type: "schedule", attempt: 5, maxAttempts: 5 });
    expect(
      plan({
        retry: {
          attempt: 5,
          maxAttempts: 5,
          notBefore: at(0),
          ofRunId: RunId.make("run-1"),
        },
      }),
    ).toBeUndefined();
  });

  it("stops when the remaining budget cannot hold the next delay", () => {
    expect(plan({ now: at(118_500), random: () => 0.999999 })).toBeUndefined();
  });

  it("does not plan when retries are disabled", () => {
    expect(plan({ rateLimitRetries: 0 })).toBeUndefined();
  });

  it("uses a reset within the budget once and rejects a reset beyond it", () => {
    const within = DateTime.formatIso(at(60_000));
    const beyond = DateTime.formatIso(at(121_000));
    expect(plan({ terminal: capacityTerminal(within) })).toMatchObject({
      type: "at_reset",
      attempt: 1,
      maxAttempts: 5,
      notBefore: at(60_000),
    });
    expect(plan({ terminal: capacityTerminal(beyond) })).toBeUndefined();
  });

  it("does not plan for a non-capacity terminal", () => {
    const terminal = failed({
      class: "validation_error",
      message: "invalid request",
      code: null,
      retryable: true,
    });
    expect(isRateLimitFailure(terminal)).toBe(false);
    expect(plan({ terminal })).toBeUndefined();
  });
});
