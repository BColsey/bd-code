// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- a synchronous scan CI runs on the files a release ships.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { NAME_RULES, namePattern } from "../bd/rebrand/names.ts";

interface ReleaseRule {
  readonly name: string;
  readonly pattern: RegExp;
}

/**
 * What the scan of release 1.0.0-release-1 found (bd/specs/no-upstream-names.md, section 2): the
 * names `names.ts` renames in the source, and the strings that had no rule there.
 */
export const RELEASE_RULES: readonly ReleaseRule[] = [
  ...NAME_RULES,
  { name: "product name", pattern: namePattern(String.raw`\w`, String.raw`[TM]3 Code\b`) },
  { name: "upstream site", pattern: namePattern(String.raw`\w`, String.raw`t3\.codes\b`) },
  {
    name: "upstream app id",
    pattern: namePattern(String.raw`\w`, String.raw`com\.t3tools\.t3code\b`),
  },
  { name: "plugin SDK", pattern: namePattern(String.raw`\w`, String.raw`M3Plugin\b`) },
  { name: "plugin route", pattern: namePattern(String.raw`\w`, String.raw`m3-plugins\b`) },
];

/** The compatibility names a release keeps on purpose (section 4, and item 6 of section 3.3). */
export const NAMES_SHIPPED: readonly string[] = [
  // A project with only its old settings file, and the thread links stored before the rename.
  '"t3.json"',
  '"t3-thread"',
  // The client's minifier quotes strings with backticks.
  "`t3-thread`",
  // The plugin host's version 1 aliases.
  "window.M3Plugin = window.BDPlugin",
  "window.BDPlugin || window.M3Plugin",
  '"/api/m3-plugins"',
  '"/api/m3-plugins/*"',
  // The server names stored threads were recorded under (packages/shared/src/legacyMcpServerName.ts).
  '"t3-code-direct"',
  '"t3_code_direct"',
  "`t3-code`",
  "`t3_code`",
  "`t3code`",
  "`t3-code-direct`",
  "`t3_code_direct`",
];

const CONTEXT = 40;

/** Each name in `text` as `<where>: <rule>: <match in context>`, after the kept names are blanked. */
export function findReleaseNames(where: string, text: string): string[] {
  let scanned = text;
  for (const kept of NAMES_SHIPPED) scanned = scanned.replaceAll(kept, "\n");
  const found: string[] = [];
  for (const rule of RELEASE_RULES) {
    for (const match of scanned.matchAll(rule.pattern)) {
      const at = match.index ?? 0;
      const start = Math.max(scanned.lastIndexOf("\n", at) + 1, at - CONTEXT);
      const newline = scanned.indexOf("\n", at);
      const end = Math.min(newline === -1 ? scanned.length : newline, at + CONTEXT);
      found.push(`${where}: ${rule.name}: ${scanned.slice(start, end).trim()}`);
    }
  }
  return found;
}

/** The executable's printable strings, one run per line, as `strings` would list them. */
const printable = (bytes: Buffer) => bytes.toString("latin1").replace(/[^\x20-\x7e\t]+/g, "\n");

const filesIn = (dir: string): string[] =>
  NodeFS.readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((entry) => NodeFS.statSync(NodePath.join(dir, entry)).isFile())
    .toSorted();

const isExecutable = (file: string) => /^bdcode(?:\.exe)?$/.test(NodePath.basename(file));
const inClient = (file: string) =>
  file.split(NodePath.sep).includes("client") && !file.endsWith(".map");

/** A runtime folder: every file name, the web client's files, and the executable's strings. */
function scanFolder(dir: string, label: string): string[] {
  const found: string[] = [];
  for (const file of filesIn(dir)) {
    const where = NodePath.join(label, file);
    for (const hit of findReleaseNames(where, file)) found.push(`${hit} (file name)`);
    if (isExecutable(file))
      found.push(
        ...findReleaseNames(where, printable(NodeFS.readFileSync(NodePath.join(dir, file)))),
      );
    else if (inClient(file))
      found.push(...findReleaseNames(where, NodeFS.readFileSync(NodePath.join(dir, file), "utf8")));
  }
  return found;
}

function scanArchive(archive: string): string[] {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-release-names-"));
  try {
    if (archive.endsWith(".zip"))
      NodeChildProcess.execFileSync("unzip", ["-q", archive, "-d", dir]);
    else NodeChildProcess.execFileSync("tar", ["-xzf", archive, "-C", dir]);
    return scanFolder(dir, NodePath.basename(archive));
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

/** Scans a CLI archive, a runtime folder, or an executable on its own. */
export function scanRelease(target: string): string[] {
  const full = NodePath.resolve(target);
  if (NodeFS.statSync(full).isDirectory())
    return scanFolder(full, NodePath.relative(process.cwd(), full) || ".");
  if (/\.(?:tar\.gz|tgz|zip)$/.test(full)) return scanArchive(full);
  return findReleaseNames(target, printable(NodeFS.readFileSync(full)));
}

if (import.meta.main) {
  const targets = process.argv.slice(2);
  if (targets.length === 0) {
    console.error(
      "Usage: node scripts/check-release-names.ts <archive | runtime folder | executable>...",
    );
    process.exit(2);
  }
  const found = targets.flatMap(scanRelease);
  for (const line of found) console.error(line);
  if (found.length > 0) {
    console.error(
      `${found.length} upstream name(s) in the release. Rename them, or keep one in NAMES_SHIPPED with its reason.`,
    );
    process.exit(1);
  }
  console.log(`No upstream names in ${targets.join(", ")}.`);
}
