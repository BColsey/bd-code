// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- a synchronous scan that check-fork-invariants.sh runs before anything is installed or built.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { BD_BUILD_ENV_PREFIX, BD_IDENTITY as id } from "./identity.ts";

/**
 * The upstream names a person, an agent or an integration reads, and BD Code's for them
 * (bd/specs/no-upstream-names.md, sections 3.1 and 3.2). `rebrand.ts` renames them in every text
 * file and path outside `NAMES_KEPT`. Run this file to list any that remain.
 */
export interface NameRule {
  readonly name: string;
  /** Global, and matching only the part that is renamed. */
  readonly pattern: RegExp;
  readonly to: string;
}

const TOOL_GROUPS =
  "thread|project|worktree|queue|pending_request|environment|theme|preview|attachment|background|submit|workflow";
const VERSION = String.raw`(?:\$\{?[\w.]*(?:version|VERSION|Version)\w*\}?|<version>|\d+\.\d+\.\d+)`;

/**
 * A name that is not preceded by `notAfter`, or that follows a string escape such as `\n`, whose
 * letter would otherwise read as part of a longer word.
 */
export const namePattern = (notAfter: string, name: string) =>
  new RegExp(String.raw`(?:(?<!${notAfter})|(?<=\\[nrt]))${name}`, "g");

export const NAME_RULES: readonly NameRule[] = [
  {
    name: "environment variable",
    pattern: namePattern(String.raw`\w`, "T3CODE_(?=[A-Z0-9])"),
    to: BD_BUILD_ENV_PREFIX,
  },
  {
    name: "environment variable",
    pattern: namePattern(String.raw`\w`, "T3_(?=[A-Z0-9])"),
    to: "BD_",
  },
  {
    name: "header",
    pattern: namePattern(String.raw`[\w/.-]`, "x-t3code-(?=[a-z])"),
    to: `x-${id.cliBinary}-`,
  },
  { name: "header", pattern: namePattern(String.raw`[\w/.-]`, "x-t3-(?=[a-z])"), to: "x-bd-" },
  {
    name: "well-known path",
    pattern: /\/\.well-known\/t3\//g,
    to: `/.well-known/${id.cliBinary}/`,
  },
  {
    name: "MCP tool",
    pattern: namePattern(
      "[A-Za-z0-9]",
      String.raw`t3_(?=(?:queue|pending_request|workflow)(?![\w])|(?:${TOOL_GROUPS})_(?:[a-z]|\*))`,
    ),
    to: "bd_",
  },
  // BD Code's MCP server. The mobile colour theme and the timeline icon share its bare id, and a
  // saved setting holds the theme id, so every form here is anchored to a server context.
  {
    name: "MCP server",
    pattern:
      /(?<=(?:^|[^A-Za-z0-9]|\\[nrt])mcp__?|mcp__editor_|mcp_servers\.)t3(?=[-_]code(?![A-Za-z0-9]))/g,
    to: "bd",
  },
  { name: "MCP server", pattern: /(?<![\w.@/-])t3(?=[-_]code[-_]direct\b)/g, to: "bd" },
  {
    name: "MCP server",
    pattern:
      /(?<=\b(?:name|clientName|serverId|server|serverName|ServerName|server_name|extensionName|added|removed|requireMcpServersOff|CLAUDE_CODE_ENTRYPOINT)\s*(?:[:=]|[!=]==)\s*\[?\s*["'`])t3(?=[-_]code(?:-[a-z-]+)?["'`])/g,
    to: "bd",
  },
  { name: "MCP server", pattern: /(?<!case\s+["'])(?<=["'])t3(?=-code["']\s*:\s*\{)/g, to: "bd" },
  {
    name: "MCP server",
    pattern: /(?<=\b(?:mcpServers|servers|mcp_servers)\s*:\s*\{\s*["'])t3(?=-code["'])/g,
    to: "bd",
  },
  {
    name: "MCP server",
    pattern:
      /(?<![\w/.-])t3(?=-code(?:[./](?:\$\{|[a-z<"])|::|_+[a-z]|-(?:\$\{|\*|\[|<|thread_|web_|[0-9a-f]{16}\b)| (?:MCP|·)))/g,
    to: "bd",
  },
  {
    name: "project file",
    pattern: namePattern(String.raw`[\w.-]`, String.raw`t3\.json\b`),
    to: `${id.cliBinary}.json`,
  },
  {
    name: "thread link",
    pattern: namePattern(String.raw`[\w-]`, String.raw`t3-thread(?![\w-])`),
    to: "bd-thread",
  },
  {
    name: "release archive",
    pattern: namePattern(String.raw`[\w$-]`, String.raw`t3-(?=${VERSION}-|\*\.(?:tar\.gz|zip)\b)`),
    to: `${id.cliBinary}-`,
  },
  {
    name: "resource monitor",
    pattern: namePattern(String.raw`[\w-]`, String.raw`t3-resource-monitor\b`),
    to: "bd-resource-monitor",
  },
  {
    name: "template",
    pattern: namePattern(
      String.raw`[\w-]`,
      String.raw`t3code(?=\.admx\b|\.adml\b|\.mobileconfig\b|-url-handler\.desktop\b)`,
    ),
    to: id.cliBinary,
  },
  {
    name: "skill",
    pattern: namePattern(String.raw`[\w-]`, String.raw`test-t3-(?=app\b|mobile\b)`),
    to: "test-bd-",
  },
  {
    name: "skill",
    pattern: namePattern(String.raw`[\w-]`, String.raw`t3-workflows\b`),
    to: "bd-workflows",
  },
  { name: "icon asset", pattern: namePattern(String.raw`[\w-]`, "t3-black-"), to: "black-" },
  {
    name: "request header",
    pattern: namePattern(String.raw`[\w-]`, String.raw`T3-(?=Mode-Limit\b|Sender-Thread\b)`),
    to: "BD-",
  },
  {
    name: "request header",
    pattern: namePattern(String.raw`[\w-]`, String.raw`t3-(?=mode-limit\b|sender-thread\b)`),
    to: "bd-",
  },
  { name: "request header", pattern: /(?<![\w-])X-T3-(?=[a-z])/g, to: "X-BD-" },
  { name: "build variable", pattern: /(?<=VITE_)T3CODE_(?=[A-Z0-9])/g, to: "BDCODE_" },
  { name: "build variable", pattern: /(?<=EXPO_PUBLIC_)T3_(?=[A-Z0-9])/g, to: "BD_" },
  {
    name: "Linux desktop helper",
    pattern: namePattern(
      String.raw`[\w-]`,
      String.raw`t3-(?=(?:(?:hyprland|kde|\$\{input\.backend\})-snap-shot|browser-secret)\b)`,
    ),
    to: "bd-",
  },
  { name: "cache folder", pattern: /(?<=\.cache\/)t3code(?=\/)/g, to: id.cliBinary },
  { name: "policy file", pattern: /(?<=Application Support\/)T3Code(?=\/policy)/g, to: "BDCode" },
  {
    name: "policy file",
    pattern: /(?<=Program Files(?:\\\\|\\))T3Code(?=\\policy)/g,
    to: "BDCode",
  },
  { name: "policy file", pattern: /(?<=\/etc\/)t3code(?=\/policy\.json)/g, to: id.cliBinary },
  { name: "D-Bus name", pattern: /com\.t3tools\.SnapShot/g, to: `${id.appId}.SnapShot` },
  { name: "prompt tag", pattern: /(?<![\w-])t3_code_(?=[a-z])/g, to: "bd_code_" },
  {
    name: "command hint",
    pattern: new RegExp(
      String.raw`(?<=\`)t3 (?=(?:serve|service|browser|triage|pair|up|doctor|import|trace|thread|project|push|policy|plugin)(?: protect| stop| install| uninstall)?\b)`,
      "g",
    ),
    to: `${id.cliBinary} `,
  },
  { name: "command hint", pattern: /(?<![\w-])npx t3(?![\w@.-])/g, to: id.cliBinary },
  { name: "workflow global", pattern: /(?<![\w.])T3(?=\.workflow\b)/g, to: "BD" },
  { name: "runtime", pattern: /(?<![\w-])t3-runtime(?=["'.])/g, to: `${id.cliBinary}-runtime` },
];

/** Where the upstream names stay: section 4 of the spec. A trailing `/` or `*` is a prefix. */
export const NAMES_KEPT: readonly string[] = [
  // Acknowledgement of where the code started.
  "LICENSE",
  "TRADEMARK.md",
  "README.md",
  "bd/origin/",
  "bd/adr/",
  "bd/specs/implementation-guide.md",
  "bd/specs/decisions/inherited-test-failures.md",
  // The spec that lists the names, this tool, and the release scan and its test, which need them.
  "bd/specs/no-upstream-names.md",
  "bd/rebrand/",
  "scripts/check-release-names.ts",
  "scripts/check-release-names.test.ts",
  // Migration and compatibility, until the owner's cutover is done.
  "bd/cutover/",
  "bd/specs/release-1-cutover.md",
  "bd/specs/rehearsal-isolation.md",
  "docs/operations/04_cutover-from-t3-code.md",
  "apps/server/src/cli/import*",
  "apps/server/src/bd/cutover/",
  "apps/server/src/bd/legacyProjectFile.ts",
  "packages/shared/src/legacyThreadLink.ts",
  "packages/shared/src/legacyMcpServerName.ts",
  // Inside the source.
  "patches/",
  ".repos/",
  "third-party-licenses/",
  "third-party-licenses.config.json",
  "pnpm-lock.yaml",
];

export function isReplayTranscript(file: string): boolean {
  return (
    file.startsWith("apps/server/src/orchestration-v2/testkit/fixtures/") &&
    file.endsWith("_transcript.ndjson")
  );
}

export function keepsNames(file: string): boolean {
  if (isReplayTranscript(file)) return true;
  return NAMES_KEPT.some((entry) =>
    entry.endsWith("/") || entry.endsWith("*")
      ? file.startsWith(entry.replace(/\*$/, ""))
      : file === entry,
  );
}

/** The text with every rule applied, and how many names were renamed. */
export function renameUpstreamNames(text: string): {
  readonly text: string;
  readonly count: number;
} {
  let count = 0;
  let renamed = text;
  for (const rule of NAME_RULES) {
    renamed = renamed.replace(rule.pattern, () => {
      count += 1;
      return rule.to;
    });
  }
  return { text: renamed, count };
}

/** Every remaining upstream name as `file:line: match`, paths included, outside `NAMES_KEPT`. */
export function findUpstreamNames(root: string): string[] {
  const listed = NodeChildProcess.execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "-z"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  const found: string[] = [];
  for (const file of new Set(listed.split("\0"))) {
    if (file.length === 0 || keepsNames(file)) continue;
    const full = NodePath.join(root, file);
    // The index lists a path the rebrand has just moved until the move is staged.
    if (!NodeFS.existsSync(full)) continue;
    if (renameUpstreamNames(file).count > 0) found.push(`${file}: the path holds an upstream name`);
    let bytes: Buffer;
    try {
      if (!NodeFS.lstatSync(full).isFile()) continue;
      bytes = NodeFS.readFileSync(full);
    } catch {
      continue;
    }
    if (bytes.subarray(0, 8000).includes(0)) continue;
    const lines = bytes.toString("utf8").split("\n");
    lines.forEach((line, index) => {
      for (const rule of NAME_RULES) {
        for (const match of line.matchAll(rule.pattern)) {
          const end = (match.index ?? 0) + 40;
          found.push(`${file}:${index + 1}: ${rule.name}: ${line.slice(match.index, end).trim()}`);
        }
      }
    });
  }
  return found;
}

if (import.meta.main) {
  const found = findUpstreamNames(NodePath.resolve(import.meta.dirname, "..", ".."));
  for (const line of found) console.error(line);
  if (found.length > 0) {
    console.error(
      `${found.length} upstream name(s) outside bd/rebrand/names.ts NAMES_KEPT. Run node bd/rebrand/rebrand.ts.`,
    );
    process.exit(1);
  }
}
