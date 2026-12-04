import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";

import { AlertTracker, type Decision, type ThreadActivity } from "./alertPolicy.ts";

const THREAD_ID = ThreadId.make("thread");
const OTHER_THREAD_ID = ThreadId.make("other-thread");
const REQUEST_A = RuntimeRequestId.make("request-a");
const REQUEST_B = RuntimeRequestId.make("request-b");
const STARTED_AT = 1_000_000;
const NOW = STARTED_AT + 60_000;

function state(phase: RelayAgentActivityState["phase"]): RelayAgentActivityState {
  return {
    environmentId: EnvironmentId.make("env"),
    threadId: THREAD_ID,
    projectTitle: "Project",
    threadTitle: "Thread",
    phase,
    headline: "Headline",
    modelTitle: "Model",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deepLink: "/threads/env/thread",
  };
}

function activity(
  phase: RelayAgentActivityState["phase"] | null,
  overrides: Partial<ThreadActivity> = {},
): ThreadActivity {
  return {
    threadId: THREAD_ID,
    state: phase === null ? null : state(phase),
    requestId: null,
    runCompletedAtMs: null,
    ...overrides,
  };
}

const waiting = (requestId: ThreadActivity["requestId"]) =>
  activity("waiting_for_approval", { requestId });
const ended = (runCompletedAtMs: number, phase: "completed" | "failed" = "completed") =>
  activity(phase, { runCompletedAtMs });

/** Runs a sequence through one tracker and returns the decision of each step, in a tuple. */
function run<const S extends ReadonlyArray<(tracker: AlertTracker) => Decision>>(steps: S) {
  const tracker = new AlertTracker(STARTED_AT);
  const decisions = steps.map((step) => step(tracker)) as { -readonly [K in keyof S]: Decision };
  return { tracker, decisions };
}

describe("AlertTracker", () => {
  it.each([
    ["running", "waiting_for_approval", "send"],
    ["starting", "waiting_for_input", "send"],
    ["completed", "waiting_for_approval", "send"],
    ["failed", "waiting_for_input", "send"],
    ["stale", "waiting_for_approval", "send"],
    ["running", "running", "none"],
    ["running", "starting", "none"],
    ["running", "stale", "none"],
    ["running", null, "none"],
  ] as const)("%s then %s alerts: %s (a wait, on a change into it)", (from, to, expected) => {
    const next =
      to === "waiting_for_approval" || to === "waiting_for_input"
        ? waiting(REQUEST_A)
        : activity(to);
    const {
      decisions: [, decision],
    } = run([
      (tracker) => tracker.observe(activity(from), NOW),
      (tracker) => tracker.observe(next, NOW + 1),
    ]);
    expect(decision.kind).toBe(expected);
  });

  it("keys a wait by its request, so a child's next request is a new wait", () => {
    const {
      decisions: [, first, repeat, next],
    } = run([
      (tracker) => tracker.observe(activity("running"), NOW),
      (tracker) => tracker.observe(waiting(REQUEST_A), NOW + 1),
      // A repeat, however the rest of the state changed: another title, another time.
      (tracker) =>
        tracker.observe(
          {
            ...waiting(REQUEST_A),
            state: { ...state("waiting_for_approval"), updatedAt: "later" },
          },
          NOW + 2,
        ),
      (tracker) => tracker.observe(waiting(REQUEST_B), NOW + 3),
    ]);
    expect(first.kind).toBe("send");
    expect(repeat).toEqual({ kind: "none" });
    expect(next).toEqual({
      kind: "send",
      phase: "waiting_for_approval",
      key: "waiting_for_approval:request-b",
    });
  });

  it("does not burst: ten repeats of one wait send once", () => {
    const {
      decisions: [, first, ...repeats],
    } = run([
      (tracker) => tracker.observe(activity("running"), NOW),
      (tracker) => tracker.observe(waiting(REQUEST_A), NOW),
      ...Array.from(
        { length: 10 },
        (_, i) => (tracker: AlertTracker) => tracker.observe(waiting(REQUEST_A), NOW + 1 + i),
      ),
    ]);
    expect(first.kind).toBe("send");
    expect(repeats.filter((decision) => decision.kind !== "none")).toEqual([]);
  });

  it("treats a wait pending when the server started as a replay, not news", () => {
    const {
      decisions: [replay, afterResume, again],
    } = run([
      (tracker) => tracker.observe(waiting(REQUEST_A), NOW),
      (tracker) => tracker.observe(activity("running"), NOW + 1),
      (tracker) => tracker.observe(waiting(REQUEST_A), NOW + 2),
    ]);
    expect(replay).toEqual({ kind: "none" });
    expect(afterResume).toEqual({ kind: "none" });
    // The thread was seen running in between, so the same wait coming back is a change again.
    expect(again.kind).toBe("send");
  });

  it("keeps threads apart", () => {
    const tracker = new AlertTracker(STARTED_AT);
    tracker.observe(activity("running"), NOW);
    expect(tracker.observe(waiting(REQUEST_A), NOW).kind).toBe("send");
    expect(tracker.observe({ ...activity("running"), threadId: OTHER_THREAD_ID }, NOW)).toEqual({
      kind: "none",
    });
    expect(tracker.observe({ ...waiting(REQUEST_A), threadId: OTHER_THREAD_ID }, NOW).kind).toBe(
      "send",
    );
  });

  it.each(["completed", "failed"] as const)(
    "holds a %s and sends it when the thread still shows it",
    (phase) => {
      const tracker = new AlertTracker(STARTED_AT);
      const endedNow = ended(NOW, phase);
      expect(tracker.observe(endedNow, NOW)).toEqual({
        kind: "hold",
        phase,
        key: `${phase}:${NOW}`,
      });
      expect(tracker.heldKey(THREAD_ID)).toBe(`${phase}:${NOW}`);
      expect(tracker.confirm(endedNow, NOW + 5_000)).toEqual({
        kind: "send",
        phase,
        key: `${phase}:${NOW}`,
      });
      expect(tracker.heldKey(THREAD_ID)).toBeUndefined();
      // Neither a second confirmation nor a repeat of the same run alerts again.
      expect(tracker.confirm(endedNow, NOW + 6_000)).toEqual({ kind: "none" });
      expect(tracker.observe(endedNow, NOW + 7_000)).toEqual({ kind: "none" });
    },
  );

  it.each([
    ["a run that started after it", activity("running")],
    ["a wait that came after it", waiting(REQUEST_B)],
    ["a settled or archived thread", activity(null)],
    ["another run that ended", ended(NOW + 1_000)],
  ])("drops a held completion when the thread read again shows %s", (_, later) => {
    const tracker = new AlertTracker(STARTED_AT);
    expect(tracker.observe(ended(NOW), NOW).kind).toBe("hold");
    expect(tracker.confirm(later, NOW + 5_000)).toEqual({ kind: "none" });
    expect(tracker.heldKey(THREAD_ID)).toBeUndefined();
  });

  it("alerts the newest completion once when two runs end inside the hold", () => {
    const tracker = new AlertTracker(STARTED_AT);
    expect(tracker.observe(ended(NOW), NOW)).toMatchObject({
      kind: "hold",
      key: `completed:${NOW}`,
    });
    expect(tracker.observe(ended(NOW + 1_000), NOW + 1_000)).toMatchObject({
      kind: "hold",
      key: `completed:${NOW + 1_000}`,
    });
    // The first timer fires and reads the thread: the second completion is what it shows.
    expect(tracker.confirm(ended(NOW + 1_000), NOW + 5_000)).toMatchObject({
      kind: "send",
      key: `completed:${NOW + 1_000}`,
    });
    expect(tracker.confirm(ended(NOW + 1_000), NOW + 6_000)).toEqual({ kind: "none" });
  });

  it.each([
    ["ended before the server started", ended(STARTED_AT - 1)],
    ["ended more than two minutes ago", ended(NOW - 120_001)],
    ["has no recorded end", activity("completed", { runCompletedAtMs: null })],
  ])("never alerts a completion that %s", (_, stale) => {
    const tracker = new AlertTracker(STARTED_AT);
    expect(tracker.observe(stale, NOW)).toEqual({ kind: "none" });
  });

  it("sends a later completion after an earlier one", () => {
    const tracker = new AlertTracker(STARTED_AT);
    tracker.observe(ended(NOW), NOW);
    expect(tracker.confirm(ended(NOW), NOW + 5_000).kind).toBe("send");
    expect(tracker.observe(activity("running"), NOW + 10_000)).toEqual({ kind: "none" });
    expect(tracker.observe(ended(NOW + 20_000), NOW + 20_000)).toMatchObject({
      kind: "hold",
      key: `completed:${NOW + 20_000}`,
    });
    expect(tracker.confirm(ended(NOW + 20_000), NOW + 25_000)).toMatchObject({
      kind: "send",
      key: `completed:${NOW + 20_000}`,
    });
  });
});
