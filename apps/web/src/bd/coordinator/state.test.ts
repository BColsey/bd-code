import { RunId, type OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { runKeyOf } from "./state";

type Shell = Pick<
  OrchestrationV2ThreadShell,
  "id" | "latestRunId" | "latestRunStartedAt" | "latestRunCompletedAt" | "status"
>;

const running: Shell = {
  id: ThreadId.make("thread"),
  latestRunId: RunId.make("run-1"),
  latestRunStartedAt: DateTime.makeUnsafe(1_000),
  latestRunCompletedAt: null,
  status: "running",
};

describe("runKeyOf", () => {
  it("changes when the latest run ends or another starts, and only then", () => {
    const before = runKeyOf(running);
    expect(runKeyOf({ ...running })).toBe(before);
    expect(runKeyOf({ ...running, status: "idle" })).not.toBe(before);
    expect(
      runKeyOf({ ...running, latestRunCompletedAt: DateTime.makeUnsafe(2_000), status: "idle" }),
    ).not.toBe(before);
    expect(runKeyOf({ ...running, latestRunId: RunId.make("run-2") })).not.toBe(before);
  });
});
