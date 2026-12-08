import { describe, expect, it } from "vite-plus/test";

import {
  BD_MCP_TOOL_NAMES,
  resolveT3McpSummaryAction,
  resolveT3McpToolDefinition,
  resolveT3McpToolPresentation,
} from "./t3McpToolPresentation.ts";

describe("resolveT3McpToolPresentation", () => {
  it("recognizes every T3 tool across provider prefixes and completion suffixes", () => {
    for (const tool of BD_MCP_TOOL_NAMES) {
      const presentation = resolveT3McpToolPresentation(tool);
      for (const prefix of [
        "mcp__t3-code__",
        "mcp__t3_code__",
        "mcp__t3code__",
        "T3-code.",
        "t3code.",
        "t3-code-direct.",
        "mcp__t3_code_direct__",
        "t3_code/",
        "t3code:",
        "mcp_t3-code_",
        "BD Code ",
        "t3-code · ",
      ]) {
        expect(resolveT3McpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveT3McpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it("labels a call stored under a tool's old t3_ name as the tool it became", () => {
    for (const tool of ["bd_thread_read", "bd_queue", "bd_worktree_handoff"]) {
      const old = `t3_${tool.slice(3)}`;
      expect(resolveT3McpToolPresentation(`mcp__t3-code__${old}`), old).toEqual(
        resolveT3McpToolPresentation(tool),
      );
      expect(resolveT3McpToolPresentation(old), old).not.toBeNull();
    }
  });

  it("names no upstream product in a label", () => {
    for (const tool of BD_MCP_TOOL_NAMES) {
      expect(resolveT3McpToolDefinition(tool)?.labels.join(" "), tool).not.toMatch(/\b[TM]3\b/);
    }
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveT3McpToolPresentation("t3-code-thread_opencode2-adapter_delegate_task")?.displayName,
    ).toBe("Delegate a child task");
    expect(resolveT3McpToolPresentation("t3-code-thread_opencode2-adapter_not_a_tool")).toBeNull();
  });
});

describe("resolveT3McpToolDefinition", () => {
  it("labels an action tool call as the action it ran", () => {
    expect(
      resolveT3McpToolDefinition("mcp__t3-code__preview_act", { action: "type" })?.labels,
    ).toEqual(resolveT3McpToolDefinition("preview_type")?.labels);
    expect(resolveT3McpToolDefinition("bd_thread_transfer", { action: "fork" })?.displayName).toBe(
      resolveT3McpToolDefinition("bd_thread_fork")?.displayName,
    );
    expect(resolveT3McpToolDefinition("preview_act", { action: "unknown" })?.labels[2]).toBe(
      "Used",
    );
  });
});

describe("resolveT3McpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveT3McpSummaryAction("mcp__t3-code__bd_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveT3McpSummaryAction("bd_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveT3McpSummaryAction("bd_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveT3McpSummaryAction("bd_thread_configure", {})).toBe("thread-configuration");
    expect(resolveT3McpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveT3McpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });

  it("names the worker board tools instead of their raw MCP names", () => {
    expect(resolveT3McpToolPresentation("mcp__t3-code__board_post")).toEqual({
      displayName: "Post to the board",
      logo: "t3-code",
    });
    expect(resolveT3McpToolPresentation("board_read")?.displayName).toBe("Read the board");
    expect(resolveT3McpToolPresentation("BD Code board_channels")?.displayName).toBe(
      "List board channels",
    );
    expect(resolveT3McpSummaryAction("board_post", {})).toBe("board-post");
  });
});
