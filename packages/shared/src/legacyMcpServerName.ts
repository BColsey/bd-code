// Threads stored before the rename record BD Code's MCP server as "t3-code" and its tools by their
// `t3_` names. Timelines still recognise them; BD Code never sends either.
export const LEGACY_MCP_SERVER_NAME = "t3-code";

/** The spellings providers gave the old server name, Codex's direct server included. */
export const LEGACY_MCP_SERVER_ALIASES: readonly string[] = [
  "t3-code",
  "t3_code",
  "t3code",
  "t3-code-direct",
  "t3_code_direct",
];

export const LEGACY_MCP_TOOL_PREFIX = "t3_";
