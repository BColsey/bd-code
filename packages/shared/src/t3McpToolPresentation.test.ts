import { describe, expect, it } from "vite-plus/test";

import {
  BD_MCP_TOOL_NAMES,
  resolveT3McpSummaryAction,
  resolveT3McpToolDefinition,
  resolveT3McpToolPresentation,
} from "./t3McpToolPresentation.ts";
import {
  LEGACY_MCP_SERVER_ALIASES,
  LEGACY_MCP_SERVER_NAME,
  LEGACY_MCP_TOOL_PREFIX,
} from "./legacyMcpServerName.ts";

describe("resolveT3McpToolPresentation", () => {
  it("recognizes every T3 tool across provider prefixes and completion suffixes", () => {
    for (const tool of BD_MCP_TOOL_NAMES) {
      const presentation = resolveT3McpToolPresentation(tool);
      for (const prefix of [
        "mcp__bd-code__",
        "mcp__bd_code__",
        "mcp__bdcode__",
        "BD-code.",
        "bdcode.",
        "bd-code-direct.",
        "mcp__bd_code_direct__",
        "bd_code/",
        "bdcode:",
        "mcp_bd-code_",
        "BD Code ",
        "bd-code · ",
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
      const old = `${LEGACY_MCP_TOOL_PREFIX}${tool.slice(3)}`;
      expect(resolveT3McpToolPresentation(`mcp__bd-code__${old}`), old).toEqual(
        resolveT3McpToolPresentation(tool),
      );
      expect(resolveT3McpToolPresentation(old), old).not.toBeNull();
    }
  });

  it("labels a call stored under the server's old name, with the tool's old or new name", () => {
    const legacy = LEGACY_MCP_SERVER_NAME;
    const legacyUnderscore = legacy.replace("-", "_");
    for (const tool of ["bd_thread_read", "bd_queue", "delegate_task", "preview_click"]) {
      const presentation = resolveT3McpToolPresentation(tool);
      expect(presentation, tool).not.toBeNull();
      const names = [tool, `${LEGACY_MCP_TOOL_PREFIX}${tool.slice(3)}`].filter(
        (name) => resolveT3McpToolPresentation(name) !== null,
      );
      for (const name of names) {
        for (const stored of [
          `mcp__${legacy}__${name}`,
          `mcp__${legacyUnderscore}__${name}`,
          `${legacy}.${name}`,
          `${legacy} · ${name} completed`,
          `${legacyUnderscore}/${name}`,
          ...LEGACY_MCP_SERVER_ALIASES.map((alias) => `mcp__${alias}__${name}`),
          ...LEGACY_MCP_SERVER_ALIASES.map((alias) => `${alias}.${name}`),
        ]) {
          expect(resolveT3McpToolPresentation(stored), stored).toEqual(presentation);
        }
      }
    }
    expect(
      resolveT3McpToolPresentation(`${legacy}-thread_opencode2-adapter_delegate_task`)?.displayName,
    ).toBe("Delegate a child task");
    expect(resolveT3McpToolPresentation(`${legacy}.unknown_tool`)).toBeNull();
  });

  it("names no upstream product in a label", () => {
    for (const tool of BD_MCP_TOOL_NAMES) {
      expect(resolveT3McpToolDefinition(tool)?.labels.join(" "), tool).not.toMatch(/\b[TM]3\b/);
    }
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveT3McpToolPresentation("bd-code-thread_opencode2-adapter_delegate_task")?.displayName,
    ).toBe("Delegate a child task");
    expect(resolveT3McpToolPresentation("bd-code-thread_opencode2-adapter_not_a_tool")).toBeNull();
  });
});

describe("resolveT3McpToolDefinition", () => {
  it("labels an action tool call as the action it ran", () => {
    expect(
      resolveT3McpToolDefinition("mcp__bd-code__preview_act", { action: "type" })?.labels,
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
    expect(resolveT3McpSummaryAction("mcp__bd-code__bd_queue", { action: "list" })).toBe(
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
    expect(resolveT3McpToolPresentation("mcp__bd-code__board_post")).toEqual({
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
