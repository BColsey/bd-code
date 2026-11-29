import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  type OrchestrationV2ProviderFailure,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  type ServerProvider,
  ServerProvider as ServerProviderSchema,
  type ServerSettings,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { createModelSelection, modelFallbackChainKey } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";

import {
  isCapacityFailure,
  isFallbackTargetUsable,
  nextAttempt,
  resolveChain,
} from "./TurnFailoverPolicy.ts";

type ProviderTerminalEvent = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { readonly type: "turn.terminal" }
>;

const claude = ProviderInstanceId.make("claude");
const codex = ProviderInstanceId.make("codex");
const root = createModelSelection(claude, "claude-sonnet-4-5");
const haiku = createModelSelection(claude, "claude-haiku-4-5");
const luna = createModelSelection(codex, "gpt-5.6-luna");

function failure(
  failureClass: OrchestrationV2ProviderFailure["class"],
  retryable: boolean | null,
): OrchestrationV2ProviderFailure {
  return { class: failureClass, message: "boom", code: null, retryable };
}

const terminalBase = () => ({
  type: "turn.terminal" as const,
  driver: ProviderDriverKind.make("codex"),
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

const ended = (status: "completed" | "interrupted" | "cancelled"): ProviderTerminalEvent => ({
  ...terminalBase(),
  status,
  failure: null,
});

describe("isCapacityFailure", () => {
  it("fails over a usage limit whatever its retryable flag", () => {
    expect(isCapacityFailure(failed(failure("usage_limit", null)))).toBe(true);
    expect(isCapacityFailure(failed(failure("usage_limit", false)))).toBe(true);
  });

  it("fails over a retryable provider or transport error", () => {
    expect(isCapacityFailure(failed(failure("provider_error", true)))).toBe(true);
    expect(isCapacityFailure(failed(failure("transport_error", true)))).toBe(true);
  });

  it("keeps a provider or transport error that is not retryable", () => {
    expect(isCapacityFailure(failed(failure("provider_error", false)))).toBe(false);
    expect(isCapacityFailure(failed(failure("transport_error", null)))).toBe(false);
  });

  it("never fails over an auth, validation or unknown failure", () => {
    for (const failureClass of ["permission_error", "validation_error", "unknown"] as const) {
      expect(isCapacityFailure(failed(failure(failureClass, true)))).toBe(false);
    }
  });

  it("never fails over a completed, interrupted or cancelled turn", () => {
    expect(isCapacityFailure(ended("completed"))).toBe(false);
    expect(isCapacityFailure(ended("interrupted"))).toBe(false);
    expect(isCapacityFailure(ended("cancelled"))).toBe(false);
  });
});

describe("resolveChain", () => {
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    modelFallbackChains: {
      [modelFallbackChainKey(root)]: [haiku, luna],
    },
  };

  it("returns the chain keyed by the root's instance and model, whatever its options", () => {
    const withOptions = createModelSelection(claude, "claude-sonnet-4-5", [
      { id: "reasoningEffort", value: "high" },
    ]);
    expect(resolveChain(settings, withOptions)).toEqual([haiku, luna]);
  });

  it("is empty for a selection without a chain", () => {
    expect(resolveChain(settings, haiku)).toEqual([]);
    expect(resolveChain(DEFAULT_SERVER_SETTINGS, root)).toEqual([]);
  });
});

describe("nextAttempt", () => {
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    modelFallbackChains: {
      [modelFallbackChainKey(root)]: [haiku, luna],
      // A fallback's own chain is never consulted: attempts index the root's.
      [modelFallbackChainKey(haiku)]: [createModelSelection(codex, "gpt-5.4")],
    },
  };
  const marker = (attempt: number, fromModelSelection: ModelSelection) => ({
    attempt,
    maxAttempts: 2,
    rootSelection: root,
    fromModelSelection,
    mode: "create_with_handoff" as const,
    reason: "usage_limit",
    ofRunId: RunId.make("run-1"),
  });

  it("starts an unmarked run at the first entry of its own chain", () => {
    expect(nextAttempt({ modelSelection: root }, settings)).toEqual(haiku);
    expect(nextAttempt({ modelSelection: luna }, settings)).toBeUndefined();
  });

  it("continues the root's chain when a fallback itself fails", () => {
    expect(nextAttempt({ modelSelection: haiku, failover: marker(1, root) }, settings)).toEqual(
      luna,
    );
  });

  it("is exhausted after the root's last entry", () => {
    expect(
      nextAttempt({ modelSelection: luna, failover: marker(2, haiku) }, settings),
    ).toBeUndefined();
  });
});

describe("isFallbackTargetUsable", () => {
  const decode = Schema.decodeUnknownSync(ServerProviderSchema);
  const snapshot: ServerProvider = decode({
    instanceId: claude,
    driver: "codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-04-20T00:00:00.000Z",
    models: [],
  });

  it("requires the instance to be enabled, installed, signed in and available", () => {
    expect(isFallbackTargetUsable(snapshot)).toBe(true);
    expect(isFallbackTargetUsable(undefined)).toBe(false);
    expect(isFallbackTargetUsable({ ...snapshot, enabled: false })).toBe(false);
    expect(isFallbackTargetUsable({ ...snapshot, installed: false })).toBe(false);
    expect(isFallbackTargetUsable({ ...snapshot, auth: { status: "unauthenticated" } })).toBe(
      false,
    );
    expect(isFallbackTargetUsable({ ...snapshot, availability: "unavailable" })).toBe(false);
  });

  it("accepts an instance whose sign-in state is unknown, as it needs none", () => {
    expect(isFallbackTargetUsable({ ...snapshot, auth: { status: "unknown" } })).toBe(true);
  });
});
