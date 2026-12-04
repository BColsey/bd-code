import { describe, expect, it } from "@effect/vitest";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

import { isTurnFailoverWork } from "./TurnFailoverService.ts";

describe("isTurnFailoverWork", () => {
  it("names exactly the item types that mean the agent did something in the turn", () => {
    const everyType: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
      "notification",
      "user_message",
      "assistant_message",
      "reasoning",
      "proposed_plan",
      "todo_list",
      "user_input_request",
      "file_change",
      "command_execution",
      "file_search",
      "web_search",
      "approval_request",
      "checkpoint",
      "run_interrupt_request",
      "run_interrupt_result",
      "system_notice",
      "error",
      "compaction",
      "handoff",
      "fork",
      "thread_created",
      "subagent",
      "dynamic_tool",
    ];
    const sorted = (types: ReadonlyArray<OrchestrationV2TurnItem["type"]>) => [...types].toSorted();
    expect(sorted(everyType.filter(isTurnFailoverWork))).toEqual(
      sorted([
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
      ]),
    );
  });
});
