/**
 * What the cutover rehearsal puts around the server it starts (bd/specs/rehearsal-isolation.md):
 * a minimal environment and PATH, a HOME that is not the user's, and a network namespace with
 * loopback only where the machine allows one without privileges. Each is detected, never assumed,
 * and the report says which were in force. The inert mode holds without them; they are depth.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { runProcess, shellQuote } from "../cutover/common.ts";

export const INERT_ENV = "BDCODE_INERT";

/** Where inside the scratch home the containment keeps the server's HOME and temp folders. */
export const CONTAINMENT_DIRS = { home: "containment/home", tmp: "containment/tmp" } as const;

export type NetworkNamespace =
  | {
      readonly kind: "namespace";
      readonly unshare: string;
      readonly ip: string;
      readonly shell: string;
    }
  | { readonly kind: "host"; readonly reason: string };

export interface Containment {
  /** The PATH the server sees: the directory of the node that runs this script, and nothing else. */
  readonly path: string;
  /** The server's HOME: a folder inside the scratch home, never the user's. */
  readonly home: string;
  readonly tmpdir: string;
  readonly xdgCacheHome: string;
  readonly network: NetworkNamespace;
}

/** The directories a containment binary is looked up in, by absolute path: never through PATH. */
const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] as const;

const firstExisting = (fs: FileSystem.FileSystem, path: Path.Path, name: string) =>
  Effect.forEach([...SYSTEM_DIRS], (dir) =>
    fs
      .exists(path.join(dir, name))
      .pipe(Effect.map((exists) => (exists ? path.join(dir, name) : undefined))),
  ).pipe(Effect.map((found) => found.find((candidate) => candidate !== undefined)));

/**
 * Whether an unprivileged network namespace can be made here: `unshare --user --map-root-user
 * --net true` must succeed, which needs user namespaces and the write of the uid map to be
 * allowed. Loopback comes down in a new namespace, so `ip` must be there to raise it.
 */
export const detectNetworkNamespace = Effect.fn("inert.detectNetworkNamespace")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const unshare = yield* firstExisting(fs, path, "unshare");
  const ip = yield* firstExisting(fs, path, "ip");
  const shell = yield* firstExisting(fs, path, "sh");
  if (unshare === undefined || ip === undefined || shell === undefined) {
    const missing = unshare === undefined ? "unshare" : ip === undefined ? "ip" : "sh";
    return {
      kind: "host",
      reason: `no ${missing} in ${SYSTEM_DIRS.join(", ")}`,
    } satisfies NetworkNamespace;
  }
  const probe = yield* runProcess({
    command: unshare,
    args: ["--user", "--map-root-user", "--net", "true"],
  });
  if (probe.code !== 0) {
    const last = probe.stderr.trim().split("\n").at(-1) ?? "";
    return {
      kind: "host",
      reason: `unshare --user --net is not permitted here${last === "" ? "" : ` (${last})`}`,
    } satisfies NetworkNamespace;
  }
  return { kind: "namespace", unshare, ip, shell } satisfies NetworkNamespace;
});

/** The environment the server is started with: nothing of this shell's but what it must have. */
export const containmentEnvironment = (
  containment: Containment,
): Readonly<Record<string, string>> => ({
  PATH: containment.path,
  HOME: containment.home,
  TMPDIR: containment.tmpdir,
  XDG_CACHE_HOME: containment.xdgCacheHome,
  [INERT_ENV]: "1",
  LANG: "C.UTF-8",
});

/** The shell that raises loopback inside the namespace, then execs the server in its place. */
const NAMESPACE_SCRIPT = 'ip link set lo up && exec "$0" "$@"';

/**
 * The command line that starts `command` with `args` under this containment: wrapped in
 * `unshare` when a namespace is available, direct otherwise.
 */
export const containmentArgv = (
  containment: Containment,
  command: string,
  args: ReadonlyArray<string>,
): { readonly command: string; readonly args: ReadonlyArray<string> } =>
  containment.network.kind === "namespace"
    ? {
        command: containment.network.unshare,
        args: [
          "--user",
          "--map-root-user",
          "--net",
          containment.network.shell,
          "-c",
          NAMESPACE_SCRIPT,
          command,
          ...args,
        ],
      }
    : { command, args };

export const describeContainment = (containment: Containment): string =>
  `Containment in force: PATH ${containment.path} (node's own directory: no provider executable is found); HOME, TMPDIR and XDG_CACHE_HOME inside the scratch home; ${INERT_ENV}=1; network ${
    containment.network.kind === "namespace"
      ? "namespace (unshare --user --net; loopback only)"
      : `the host's (${containment.network.reason})`
  }.`;

/** Builds the containment for a scratch home: its folders are made by {@link makeContainmentDirs}. */
export const makeContainment = Effect.fn("inert.makeContainment")(function* (input: {
  readonly scratchHome: string;
  readonly nodeExecPath: string;
  readonly network: NetworkNamespace;
}) {
  const path = yield* Path.Path;
  const home = path.join(input.scratchHome, CONTAINMENT_DIRS.home);
  const tmpdir = path.join(input.scratchHome, CONTAINMENT_DIRS.tmp);
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(home, { recursive: true });
  yield* fs.makeDirectory(tmpdir, { recursive: true });
  return {
    path: path.dirname(input.nodeExecPath),
    home,
    tmpdir,
    xdgCacheHome: path.join(home, ".cache"),
    network: input.network,
  } satisfies Containment;
});

export const describeCommand = (command: string, args: ReadonlyArray<string>): string =>
  [command, ...args].map(shellQuote).join(" ");
