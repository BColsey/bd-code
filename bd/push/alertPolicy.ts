/**
 * Which thread activity raises a push alert (bd/specs/relay-and-mobile.md, J8), ported from the
 * relay's `agentActivityAlerts.ts` and `AgentAwarenessRelay`. The rules sit on `AlertTracker`.
 * Pure: the sink keeps the clock and the timers, the tracker keeps the memory.
 */
import type { RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";

import type { PushAlertPhase } from "./payload.ts";

/** What the sink learned about one thread. `state` is null when it has none. */
export interface ThreadActivity {
  readonly threadId: ThreadId;
  readonly state: RelayAgentActivityState | null;
  /** The runtime request behind a wait: the thread's own, or the waiting child's that drives the parent's phase. */
  readonly requestId: RuntimeRequestId | null;
  /** When the thread's latest run ended, in epoch milliseconds; null when none has. */
  readonly runCompletedAtMs: number | null;
}

export type Decision =
  | { readonly kind: "none" }
  | { readonly kind: "send"; readonly phase: PushAlertPhase; readonly key: string }
  | { readonly kind: "hold"; readonly phase: "completed" | "failed"; readonly key: string };

// Ported from the relay: an older completion is a replay, not news.
export const TERMINAL_FRESHNESS_MS = 2 * 60 * 1_000;
// Ported from AgentAwarenessRelay: a run can end moments before its continuation starts.
export const COMPLETION_CONFIRMATION_DELAY = "5 seconds";

const NONE: Decision = { kind: "none" };

export function isAttentionPhase(phase: PushAlertPhase): boolean {
  return phase === "waiting_for_approval" || phase === "waiting_for_input";
}

/** The phase that alerts, or null when this state does not. */
export function alertPhase(state: RelayAgentActivityState | null): PushAlertPhase | null {
  switch (state?.phase) {
    case "waiting_for_approval":
    case "waiting_for_input":
    case "completed":
    case "failed":
      return state.phase;
    default:
      return null;
  }
}

/** What tells two alerts apart: the phase and what brought it about, a request or a run's end. Null when the state does not alert. */
export function alertKey(activity: ThreadActivity): string | null {
  const phase = alertPhase(activity.state);
  if (phase === null) return null;
  return isAttentionPhase(phase)
    ? `${phase}:${activity.requestId ?? ""}`
    : `${phase}:${activity.runCompletedAtMs ?? ""}`;
}

function observeKey(activity: ThreadActivity): string {
  return alertKey(activity) ?? activity.state?.phase ?? "none";
}

function isFreshTerminal(activity: ThreadActivity, nowMs: number, startedAtMs: number): boolean {
  if (activity.runCompletedAtMs === null) return false;
  // Work that ended before this process started was news for an earlier one, if any.
  return (
    activity.runCompletedAtMs > startedAtMs &&
    nowMs - activity.runCompletedAtMs <= TERMINAL_FRESHNESS_MS
  );
}

/**
 * One process's memory of what each thread alerted. Only the four phases that need a person or end
 * the work alert, once per phase change: a wait on its request, a completion on the run that ended.
 * A wait alerts only after the thread was seen in another state here: one pending when the server
 * started is a replay, not news, as in the relay.
 */
export class AlertTracker {
  private readonly observed = new Map<ThreadId, string>();
  private readonly alerted = new Map<ThreadId, string>();
  private readonly held = new Map<ThreadId, string>();
  private readonly startedAtMs: number;

  constructor(startedAtMs: number) {
    this.startedAtMs = startedAtMs;
  }

  /** The completion a thread is holding, if any, for the sink to confirm or drop. */
  heldKey(threadId: ThreadId): string | undefined {
    return this.held.get(threadId);
  }

  /**
   * Records the activity and says whether it alerts now, is held for confirmation, or is silent.
   * A completion is held because a run can end moments before its continuation starts.
   */
  observe(activity: ThreadActivity, nowMs: number): Decision {
    const { threadId } = activity;
    const phase = alertPhase(activity.state);
    const key = alertKey(activity);
    let decision: Decision = NONE;
    if (phase !== null && key !== null && isAttentionPhase(phase)) {
      const seen = this.observed.get(threadId);
      decision = seen !== undefined && seen !== key ? { kind: "send", phase, key } : NONE;
    } else if (
      (phase === "completed" || phase === "failed") &&
      key !== null &&
      isFreshTerminal(activity, nowMs, this.startedAtMs)
    ) {
      decision =
        this.held.get(threadId) === key || this.alerted.get(threadId) === key
          ? NONE
          : { kind: "hold", phase, key };
    }
    this.observed.set(threadId, observeKey(activity));
    if (decision.kind === "send") this.alerted.set(threadId, decision.key);
    // A newer completion replaces the one held: the first timer to fire reads the thread and decides.
    if (decision.kind === "hold") this.held.set(threadId, decision.key);
    return decision;
  }

  /**
   * The thread read again after the delay. The held completion alerts only if it is still the
   * thread's state: one that moved on, settled or went away sends nothing, which is more
   * restrictive than the relay, where a thread that settled during the hold still alerts.
   */
  confirm(activity: ThreadActivity, nowMs: number): Decision {
    const { threadId } = activity;
    const heldKey = this.held.get(threadId);
    if (heldKey === undefined) return NONE;
    this.held.delete(threadId);
    const phase = alertPhase(activity.state);
    const decision: Decision =
      (phase === "completed" || phase === "failed") &&
      alertKey(activity) === heldKey &&
      this.alerted.get(threadId) !== heldKey &&
      isFreshTerminal(activity, nowMs, this.startedAtMs)
        ? { kind: "send", phase, key: heldKey }
        : NONE;
    if (decision.kind === "send") this.alerted.set(threadId, decision.key);
    return decision;
  }
}
