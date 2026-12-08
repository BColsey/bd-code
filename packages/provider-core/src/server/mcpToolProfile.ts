/** Which of T3's MCP tools a session advertises. Tool text is the same in every profile. */
export const MCP_TOOL_PROFILES = ["full", "lean"] as const;
export type McpToolProfile = (typeof MCP_TOOL_PROFILES)[number];

/**
 * Tools a lean session advertises: orchestration, threads, projects, worktrees, secrets and
 * scheduling, which the always-on instructions name. Device, preview, HTML, pull request,
 * attachment, environment-preference, queue and Claude-only tools are left out, not deferred.
 * An allowlist, so a new tool stays out of lean until someone weighs its schema cost here.
 */
export const LEAN_MCP_TOOL_NAMES: ReadonlyArray<string> = [
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "task_cancel",
  "request_secret",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "create_threads",
  "bd_thread_launch",
  "bd_thread_list",
  "bd_thread_read",
  "bd_thread_update",
  "bd_thread_send",
  "bd_thread_wait",
  "bd_thread_interrupt",
  "bd_thread_search",
  "bd_thread_configure",
  "bd_thread_organize",
  "bd_pending_request",
  "bd_environment_links",
  "bd_environment_link",
  "bd_environment_unlink",
  "bd_project_list",
  "bd_project_read",
  "bd_project_create",
  "bd_project_update",
  "bd_project_delete",
  "bd_project_clone",
  "bd_worktree_handoff",
  "bd_worktree_status",
  "bd_worktree_list",
];

const LEAN = new Set(LEAN_MCP_TOOL_NAMES);

export const isMcpToolInProfile = (name: string, profile: McpToolProfile) =>
  profile === "full" || LEAN.has(name);

export const toolsForMcpProfile = <T extends { readonly name: string }>(
  tools: ReadonlyArray<T>,
  profile: McpToolProfile,
) => tools.filter((tool) => isMcpToolInProfile(tool.name, profile));

/** UTF-8 bytes of the fields a model sees for a profile's tools; protocol metadata is excluded. */
export const mcpToolListJsonBytes = (
  tools: ReadonlyArray<{
    readonly name: string;
    readonly description?: string | undefined;
    readonly inputSchema?: unknown;
  }>,
  profile: McpToolProfile,
) =>
  new TextEncoder().encode(
    JSON.stringify(
      toolsForMcpProfile(tools, profile).map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
      })),
    ),
  ).length;
