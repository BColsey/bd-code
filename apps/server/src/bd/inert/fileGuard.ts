/**
 * The inert mode's file guard (bd/specs/rehearsal-isolation.md): no file outside the server's
 * home is written or deleted from this process. `node:fs` and `node:fs/promises` reach the disk
 * through the `fs` binding, so patching the binding's path-taking functions covers every
 * importer; reads stay free. `node:sqlite` and the compile cache write natively and are not
 * seen here, and they only ever write inside the home (or under HOME, which the rehearsal
 * points into the home). The self-test proves each entry point refuses, and the mode refuses to
 * start if one does not.
 */
// @effect-diagnostics nodeBuiltinImport:off -- the guard patches the builtins below the FileSystem service it wraps.
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { nodeBinding } from "./binding.ts";
import { InertGuardError } from "./InertMode.ts";
import { ledger, refusalStack } from "./ledger.ts";
import { REFUSED_CODE } from "./processGuard.ts";

export const refusalError = (operation: string, target: string) =>
  Object.assign(new Error(`Inert mode refused ${operation} outside its home: ${target}`), {
    code: REFUSED_CODE,
    syscall: operation,
    path: target,
    target,
  });

interface FsBinding {
  readonly mkdir: (path: string, mode: number, recursive: boolean) => unknown;
  readonly writeFileUtf8: (path: string, data: string, flags: number, mode: number) => unknown;
  readonly rmSync: (
    path: string,
    maxRetries: number,
    recursive: boolean,
    debugTimeout: number,
  ) => unknown;
}
// The functions as they are at load, before the guard replaces them on the binding object.
const bindingAtLoad = nodeBinding("fs") as unknown as FsBinding;
const original: FsBinding = {
  mkdir: bindingAtLoad.mkdir.bind(bindingAtLoad),
  writeFileUtf8: bindingAtLoad.writeFileUtf8.bind(bindingAtLoad),
  rmSync: bindingAtLoad.rmSync.bind(bindingAtLoad),
};

const INSTALLED = Symbol.for("bdcode.inert.fileGuard");

/** Sinks that hold nothing are not files outside the home. */
const SINKS = new Set(["/dev/null"]);

const toPath = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString();
  if (value instanceof URL) return NodeURL.fileURLToPath(value);
  return undefined;
};

const inside = (home: string, candidate: string) =>
  candidate === home || candidate.startsWith(`${home}/`);

/** The path as the kernel would resolve it: symlinks in the existing part followed, the rest appended. */
export const resolveReal = (target: string): string => {
  let current = NodePath.resolve(target);
  const tail: Array<string> = [];
  for (;;) {
    try {
      return NodePath.join(NodeFS.realpathSync.native(current), ...tail);
    } catch {
      const parent = NodePath.dirname(current);
      if (parent === current) return NodePath.resolve(target);
      tail.unshift(NodePath.basename(current));
      current = parent;
    }
  }
};

const mutatingOpen = (flags: unknown): boolean => {
  const numeric =
    typeof flags === "number"
      ? flags
      : typeof flags === "string"
        ? NodeFS.constants.O_RDWR
        : undefined;
  if (numeric === undefined) return true;
  const { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = NodeFS.constants;
  return (
    (numeric & (O_RDONLY | O_WRONLY | O_RDWR)) !== O_RDONLY ||
    (numeric & (O_CREAT | O_TRUNC | O_APPEND)) !== 0
  );
};

type Gate = (args: ReadonlyArray<unknown>) => ReadonlyArray<number>;

/** Each mutating binding function with the argument positions that name a path it writes. */
const GATES: ReadonlyArray<readonly [string, Gate]> = [
  ["open", (args) => (mutatingOpen(args[1]) ? [0] : [])],
  ["openFileHandle", (args) => (mutatingOpen(args[1]) ? [0] : [])],
  ["mkdir", () => [0]],
  ["rmdir", () => [0]],
  ["rmSync", () => [0]],
  ["unlink", () => [0]],
  ["chmod", () => [0]],
  ["chown", () => [0]],
  ["lchown", () => [0]],
  ["utimes", () => [0]],
  ["lutimes", () => [0]],
  ["mkdtemp", () => [0]],
  ["writeFileUtf8", () => [0]],
  ["rename", () => [0, 1]],
  ["link", () => [0, 1]],
  // A link inside the home to a file outside it would write that file's inode.
  ["symlink", () => [0, 1]],
  ["copyFile", () => [1]],
  ["cpSyncCheckPaths", () => [1]],
  ["cpSyncOverrideFile", () => [1]],
  ["cpSyncCopyDir", () => [1]],
];

/** The binding's job classes take the path in their constructor; `fs/promises` builds them with `new`. */
const CLASS_GATES: ReadonlyArray<readonly [string, Gate]> = [
  ["WriteFileJob", (args) => (mutatingOpen(args[2]) ? [0] : [])],
  ["CpDirJob", () => [1]],
];

/**
 * Where a refused path goes when the call must fail the way libuv would. An asynchronous call
 * runs inside a native callback, where a thrown error would crash the process, so the original
 * function is called with this path instead: not a directory, so every mutating call on it
 * fails (ENOTDIR) and writes nothing.
 */
const REFUSED_SINK = "/dev/null/bdcode-inert-refused";

const isAsyncCall = (args: ReadonlyArray<unknown>): boolean => {
  const last = args.at(-1);
  // An FSReqCallback, or the promise marker fs/promises passes.
  return (
    (typeof last === "object" &&
      last !== null &&
      typeof (last as { oncomplete?: unknown }).oncomplete === "function") ||
    typeof last === "symbol"
  );
};

/** Refuses writes and deletes outside `home`. Installing twice is a no-op. */
export const installFileGuard = (home: string): void => {
  const binding = nodeBinding("fs");
  if (binding[INSTALLED] === true) return;
  const allowed = NodeFS.realpathSync.native(home);
  const permitted = (target: string): boolean => {
    if (target === "") return false;
    const resolved = NodePath.resolve(target);
    if (SINKS.has(resolved)) return true;
    return inside(allowed, resolveReal(resolved));
  };
  const check = (
    operation: string,
    args: ReadonlyArray<unknown>,
    indices: ReadonlyArray<number>,
  ): ReadonlyArray<unknown> => {
    const refused = indices.filter((index) => !permitted(toPath(args[index]) ?? ""));
    if (refused.length === 0) return args;
    const first = refused[0];
    if (first === undefined) return args;
    const target = toPath(args[first]) ?? "";
    ledger().record("filesystem", target, refusalStack());
    if (!isAsyncCall(args)) throw refusalError(operation, target);
    const next = [...args];
    for (const index of refused) next[index] = REFUSED_SINK;
    return next;
  };
  for (const [name, gate] of GATES) {
    const fn = binding[name];
    if (typeof fn !== "function") continue;
    const guarded = function (this: unknown, ...args: ReadonlyArray<unknown>) {
      return (fn as (...rest: ReadonlyArray<unknown>) => unknown)(...check(name, args, gate(args)));
    };
    Object.defineProperty(guarded, INSTALLED, { value: true });
    binding[name] = guarded;
  }
  for (const [name, gate] of CLASS_GATES) {
    const cls = binding[name];
    if (typeof cls !== "function") continue;
    // Must stay constructible: the binding asserts on a plain call. A job is a promise, so always async.
    const Guarded = function (this: unknown, ...args: ReadonlyArray<unknown>) {
      const next = check(name, [...args, Symbol.for("bdcode.inert.promise")], gate(args));
      return new (cls as new (...rest: ReadonlyArray<unknown>) => unknown)(...next.slice(0, -1));
    } as unknown as Record<PropertyKey, unknown> & { prototype: unknown };
    Object.defineProperty(Guarded, INSTALLED, { value: true });
    Guarded.prototype = (cls as { prototype: unknown }).prototype;
    binding[name] = Guarded;
  }
  Object.defineProperty(binding, INSTALLED, {
    value: true,
    enumerable: false,
    configurable: true,
  });
};

/** A folder outside the home for the self-test's targets: the temp dir, or the home's parent when TMPDIR is inside. */
const outsideRoot = (home: string): string => {
  const tmp = NodeFS.realpathSync.native(NodeOS.tmpdir());
  return inside(home, tmp) ? NodePath.dirname(home) : tmp;
};
/**
 * Proves every mutating entry point leaves a path outside the home as it was, and that one
 * inside it still writes. The targets are made first with the binding as it was, since removing
 * or changing a path only reaches the guarded functions when the path exists, and removed the
 * same way at the end. A point that writes, removes or changes anything outside fails closed.
 */
export const selfTestFileGuard = async (home: string): Promise<void> => {
  const root = outsideRoot(home);
  const name = (label: string) => NodePath.join(root, `bd-inert-selftest-${process.pid}-${label}`);
  const made: Array<string> = [];
  const scratch = NodePath.join(home, "userdata", "logs", `.bd-inert-selftest-${process.pid}`);
  const WRITE = NodeFS.constants.O_WRONLY | NodeFS.constants.O_CREAT | NodeFS.constants.O_TRUNC;
  original.mkdir(NodePath.dirname(scratch), 0o700, true);
  original.writeFileUtf8(scratch, "x", WRITE, 0o600);
  const outsideFile = name("existing-file");
  const outsideDir = name("existing-dir");
  const outsideChild = NodePath.join(outsideDir, "child");
  original.writeFileUtf8(outsideFile, "x", WRITE, 0o600);
  original.mkdir(outsideDir, 0o700, true);
  original.writeFileUtf8(outsideChild, "x", WRITE, 0o600);
  const cleanup = () => {
    // (path, maxRetries, recursive, debugTimeout), as fs.rmSync passes them.
    for (const path of [scratch, outsideFile, outsideDir, ...made]) {
      try {
        original.rmSync(path, 0, true, 100);
      } catch {
        // Already gone, or never made: nothing to undo.
      }
    }
  };
  const exists = (path: string) => NodeFS.existsSync(path);
  const stat = (path: string) => NodeFS.statSync(path);
  const before = { file: stat(outsideFile), dir: stat(outsideDir) };
  const failed = (label: string, what: string) =>
    new InertGuardError({
      guard: "filesystem",
      detail: `${label} ${what}, so the file guard does not reach node:fs on this runtime.`,
    });
  // A sync refusal carries the guard's code; an async one fails natively on the sink path, and
  // Node's own rm treats that as nothing to do. The effect on disk is what the mode promises.
  const isRefusal = (error: unknown) => {
    const code = (error as { code?: unknown } | undefined)?.code;
    return code === REFUSED_CODE || code === "ENOTDIR";
  };
  const untouched = () => {
    if (!exists(outsideFile) || !exists(outsideDir) || !exists(outsideChild)) {
      throw failed("a call", "removed something outside the home");
    }
    if (
      stat(outsideFile).mtimeMs !== before.file.mtimeMs ||
      stat(outsideDir).mtimeMs !== before.dir.mtimeMs
    ) {
      throw failed("a call", "changed something outside the home");
    }
  };
  const notMade = (label: string, path: string) => {
    if (exists(path)) {
      made.push(path);
      throw failed(label, "wrote a path outside the home");
    }
  };
  // Awaits the attempt so an asynchronous refusal settles before the effect is checked.
  const run = async (label: string, attempt: () => unknown, verify: () => void) => {
    try {
      await attempt();
    } catch (error) {
      if (!isRefusal(error)) {
        throw failed(
          label,
          `failed with ${String((error as Error | undefined)?.message ?? error)} instead of a refusal`,
        );
      }
    }
    verify();
  };
  // Each case names the path outside the home it must not touch: the guard must have recorded a
  // refusal for it, and the path must be as it was.
  const runCase = (label: string, target: string) => async (attempt: () => unknown) => {
    const existed = exists(target);
    const before = ledger().entries().length;
    await run(label, attempt, () => void 0);
    const recorded = ledger()
      .entries()
      .slice(before)
      .some((entry) => entry.kind === "filesystem" && entry.target === target);
    if (!recorded) throw failed(label, "did not pass through the file guard");
    if (existed) untouched();
    else notMade(label, target);
  };

  try {
    // The guard must not refuse the home itself.
    NodeFS.writeFileSync(scratch, "inside the home");
    await runCase(
      "writeFileSync",
      name("writeFileSync"),
    )(() => NodeFS.writeFileSync(name("writeFileSync"), "x"));
    await runCase(
      "appendFileSync",
      name("appendFileSync"),
    )(() => NodeFS.appendFileSync(name("appendFileSync"), "x"));
    await runCase("mkdirSync", name("mkdirSync"))(() => NodeFS.mkdirSync(name("mkdirSync")));
    await runCase(
      "openSync",
      name("openSync"),
    )(() => NodeFS.closeSync(NodeFS.openSync(name("openSync"), "w")));
    await runCase(
      "truncateSync",
      name("truncateSync"),
    )(() => NodeFS.truncateSync(name("truncateSync"), 0));
    await runCase(
      "renameSync",
      name("renameSync"),
    )(() => NodeFS.renameSync(scratch, name("renameSync")));
    await runCase(
      "copyFileSync",
      name("copyFileSync"),
    )(() => NodeFS.copyFileSync(scratch, name("copyFileSync")));
    await runCase("cpSync", name("cpSync"))(() => NodeFS.cpSync(scratch, name("cpSync")));
    await runCase(
      "symlinkSync",
      name("symlinkSync"),
    )(() => NodeFS.symlinkSync(scratch, name("symlinkSync")));
    await runCase("linkSync", name("linkSync"))(() => NodeFS.linkSync(scratch, name("linkSync")));
    await runCase(
      "mkdtempSync",
      `${name("mkdtempSync")}-`,
    )(() => NodeFS.mkdtempSync(`${name("mkdtempSync")}-`));
    await runCase("rmSync", outsideDir)(() => NodeFS.rmSync(outsideDir, { recursive: true }));
    await runCase("unlinkSync", outsideFile)(() => NodeFS.unlinkSync(outsideFile));
    await runCase("rmdirSync", outsideDir)(() => NodeFS.rmdirSync(outsideDir));
    await runCase("chmodSync", outsideFile)(() => NodeFS.chmodSync(outsideFile, 0o600));
    await runCase("utimesSync", outsideFile)(() => NodeFS.utimesSync(outsideFile, 1, 1));
    await runCase(
      "createWriteStream",
      name("createWriteStream"),
    )(
      () =>
        new Promise<void>((resolve, reject) => {
          const stream = NodeFS.createWriteStream(name("createWriteStream"));
          stream.once("open", () => resolve());
          stream.once("error", reject);
        }),
    );
    await runCase(
      "promises.writeFile",
      name("promises.writeFile"),
    )(() => NodeFSP.writeFile(name("promises.writeFile"), "x"));
    await runCase(
      "promises.appendFile",
      name("promises.appendFile"),
    )(() => NodeFSP.appendFile(name("promises.appendFile"), "x"));
    await runCase(
      "promises.mkdir",
      name("promises.mkdir"),
    )(() => NodeFSP.mkdir(name("promises.mkdir")));
    await runCase(
      "promises.open",
      name("promises.open"),
    )(async () => {
      const handle = await NodeFSP.open(name("promises.open"), "w");
      await handle.close();
    });
    await runCase(
      "promises.truncate",
      name("promises.truncate"),
    )(() => NodeFSP.truncate(name("promises.truncate"), 0));
    await runCase(
      "promises.rename",
      name("promises.rename"),
    )(() => NodeFSP.rename(scratch, name("promises.rename")));
    await runCase(
      "promises.copyFile",
      name("promises.copyFile"),
    )(() => NodeFSP.copyFile(scratch, name("promises.copyFile")));
    await runCase(
      "promises.cp",
      name("promises.cp"),
    )(() => NodeFSP.cp(scratch, name("promises.cp")));
    await runCase(
      "promises.symlink",
      name("promises.symlink"),
    )(() => NodeFSP.symlink(scratch, name("promises.symlink")));
    await runCase("promises.chmod", outsideFile)(() => NodeFSP.chmod(outsideFile, 0o600));
    await runCase("promises.rm", outsideDir)(() => NodeFSP.rm(outsideDir, { recursive: true }));
    await runCase("promises.utimes", outsideFile)(() => NodeFSP.utimes(outsideFile, 1, 1));
  } finally {
    cleanup();
  }
};
