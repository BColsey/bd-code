// @effect-diagnostics nodeBuiltinImport:off -- builds a small git repository on disk to scan.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { findUpstreamNames, renameUpstreamNames } from "./names.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const repo = (files: Record<string, string>) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-names-test-"));
  made.push(dir);
  for (const [name, content] of Object.entries(files)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(dir, name)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, name), content);
  }
  NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: dir });
  NodeChildProcess.execFileSync("git", ["add", "-A"], { cwd: dir });
  return dir;
};

describe("renameUpstreamNames", () => {
  it("renames a name right after a string escape, and none inside a longer word", () => {
    expect(
      renameUpstreamNames(String.raw`"./t3-1.2.3-linux-x64/bdcode\r\nt3-1.2.3-linux-x64/client/"`)
        .text,
    ).toBe(String.raw`"./bdcode-1.2.3-linux-x64/bdcode\r\nbdcode-1.2.3-linux-x64/client/"`);
    expect(renameUpstreamNames(String.raw`env="a\nT3CODE_LAN=1";nota3-thread`).text).toBe(
      String.raw`env="a\nBDCODE_LAN=1";nota3-thread`,
    );
  });

  it("matches the Linux helper names in both the packager and the runtime", () => {
    const helpers =
      "release/t3-${input.backend}-snap-shot t3-kde-snap-shot t3-hyprland-snap-shot t3-browser-secret";
    expect(renameUpstreamNames(helpers).text).toBe(
      "release/bd-${input.backend}-snap-shot bd-kde-snap-shot bd-hyprland-snap-shot bd-browser-secret",
    );
  });

  it("renames the MCP server in every form an agent sees, and leaves the theme and icon id", () => {
    const server = [
      `"mcp__t3-code__bd_thread_read" "mcp__t3_code" mcp_t3-code_x mcp__editor_t3_code_f6129534__x`,
      String.raw`"Bash\nmcp__t3-code__bd_thread_read"`,
      `"mcp_servers.t3-code-direct" "t3-code-direct" name: "t3-code", serverId !== "t3-code"`,
      `mcpServers: { "t3-code": { url } } servers: { "t3-code": server } added: ["t3-code"]`,
      `clientInfo: { name: "t3-code-provider-probe" } name: "t3_code" t3-code.delegate_task`,
      `\`t3-code-\${id}\` "t3-code-*" t3-code__x "@t3-code/x" \`t3-code/\${v}\` t3-code MCP`,
    ].join("\n");
    expect(renameUpstreamNames(server).text).not.toMatch(/t3[-_]code/);
    const kept = [
      `themeId: "t3-code" themeId === "t3-code" { light: "t3-code", dark: "t3-code" }`,
      `"t3-code": msg("Old News") getMobileThemeVariables("t3-code", "light")`,
      `MOBILE_DEFAULT_THEME_ID = "t3-code" ? "t3-code" : themeId`,
      "set `t3-code`, the stock theme. dark/t3-code/ next to `t3-code/`",
      `icon: "t3-code" | "t3-code" case "t3-code": return "t3-code"; logo: "t3-code"`,
      `key: "t3-code" t3-code-relay t3-code-for-github 04_cutover-from-t3-code.md t3-codex`,
    ].join("\n");
    expect(renameUpstreamNames(kept)).toEqual({ text: kept, count: 0 });
  });
});

describe("findUpstreamNames", () => {
  it("names each upstream name with its line, and each path that holds one", () => {
    const dir = repo({ "skills/t3-workflows/SKILL.md": "---\nname: t3-workflows\n---\n" });
    expect(findUpstreamNames(dir)).toEqual([
      "skills/t3-workflows/SKILL.md: the path holds an upstream name",
      expect.stringMatching(/^skills\/t3-workflows\/SKILL\.md:2: skill: t3-workflows/),
    ]);
  });

  it("checks replay assertions but keeps recorded provider replies", () => {
    const fixture = "apps/server/src/orchestration-v2/testkit/fixtures/kiro_compaction";
    const dir = repo({
      [`${fixture}/kiro_transcript.ndjson`]:
        '{"type":"emit_inbound","frame":{"title":"<t3_code_instructions>"}}',
      [`${fixture}/output.ts`]: 'prompt.startsWith("<t3_code_instructions>")',
    });
    expect(findUpstreamNames(dir)).toEqual([
      expect.stringContaining(`${fixture}/output.ts:1: prompt tag`),
    ]);
  });

  it("passes a path the rebrand has moved before the move is staged", () => {
    const dir = repo({ "skills/t3-workflows/SKILL.md": "---\nname: bd-workflows\n---\n" });
    NodeFS.mkdirSync(NodePath.join(dir, "skills", "bd-workflows"));
    NodeFS.renameSync(
      NodePath.join(dir, "skills", "t3-workflows", "SKILL.md"),
      NodePath.join(dir, "skills", "bd-workflows", "SKILL.md"),
    );
    expect(findUpstreamNames(dir)).toEqual([]);
  });
});
