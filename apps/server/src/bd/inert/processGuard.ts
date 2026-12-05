/**
 * The inert mode's process guard (bd/specs/rehearsal-isolation.md): in this process, no child
 * can be started. `child_process`'s asynchronous entry points (`spawn`, `exec`, `execFile`,
 * `fork`) all go through `ChildProcess.prototype.spawn`, and the synchronous ones through the
 * `spawn_sync` binding, so a prototype patch and a binding patch reach every importer, ESM and
 * CommonJS alike; patching the module's named exports would not (ESM copies them at load).
 *
 * A refused start behaves as one of an executable that cannot run: the command is swapped for
 * a path that fails to exec, so the caller gets Node's own `error` event or `result.error`
 * rather than a throw it may not expect. Processes the server would start through the launcher
 * process or a worker thread (ProcessLauncher.ts, SpawnWorker.ts) are stopped at the Effect
 * spawner instead, in InertMode.ts; node-pty forks natively and is refused at its adapter.
 */
// @effect-diagnostics nodeBuiltinImport:off -- the guard patches the builtins below the Effect runtime.
import * as NodeChildProcess from "node:child_process";

import { nodeBinding } from "./binding.ts";
import { InertGuardError } from "./InertMode.ts";
import { ledger, refusalStack } from "./ledger.ts";

/** The error's code when the guard reports a refusal itself; a swapped start fails with an errno. */
export const REFUSED_CODE = "BDCODE_INERT_REFUSED";

/**
 * Where a refused command points instead: a device file, which exec refuses with EACCES, an
 * errno Node reports through the child's `error` event. (ENOTDIR and the like it rethrows.)
 */
export const REFUSED_SINK = "/dev/null";

export const refusalError = (target: string) =>
  Object.assign(new Error(`Inert mode refused to start a process: ${target}`), {
    code: REFUSED_CODE,
    syscall: "spawn",
    target,
  });

const INSTALLED = Symbol.for("bdcode.inert.processGuard");

const commandOf = (options: { file?: unknown } | undefined) => String(options?.file ?? "<unknown>");

const isInstalled = (fn: unknown): boolean =>
  typeof fn === "function" && (fn as unknown as Record<PropertyKey, unknown>)[INSTALLED] === true;

const markInstalled = <F extends (...args: ReadonlyArray<any>) => unknown>(fn: F): F => {
  Object.defineProperty(fn, INSTALLED, { value: true });
  return fn;
};

/** Refuses every process start in this process and records the attempt. Installing twice is a no-op. */
export const installProcessGuard = (): void => {
  const prototype = NodeChildProcess.ChildProcess.prototype as unknown as Record<
    PropertyKey,
    unknown
  >;
  if (!isInstalled(prototype.spawn)) {
    const original = prototype.spawn as (this: unknown, options: { file?: string }) => unknown;
    prototype.spawn = markInstalled(function (this: unknown, options: { file?: string }) {
      const target = commandOf(options);
      ledger().record("process", target, refusalStack());
      return original.call(this, { ...options, file: REFUSED_SINK });
    });
  }
  // `spawnSync`, `execSync` and `execFileSync` call the binding directly.
  const binding = nodeBinding("spawn_sync");
  if (!isInstalled(binding.spawn)) {
    const original = binding.spawn as (options: { file?: string }) => unknown;
    binding.spawn = markInstalled(function (this: unknown, options: { file?: string }) {
      const target = commandOf(options);
      ledger().record("process", target, refusalStack());
      return original.call(this, { ...options, file: REFUSED_SINK });
    });
  }
};

const refused = (error: { code?: unknown } | undefined | null): boolean =>
  error?.code === REFUSED_CODE || error?.code === "EACCES";

/** Proves the guard on this runtime; fails closed when any entry point still starts a process. */
export const selfTestProcessGuard = async (): Promise<void> => {
  const failed = (label: string, what: string) =>
    new InertGuardError({
      guard: "process",
      detail: `${label} ${what}, so the process guard does not reach child_process on this runtime and the inert mode cannot be kept.`,
    });
  const started = await new Promise<unknown>((resolve) => {
    const child = NodeChildProcess.spawn("true", [], { stdio: "ignore" });
    child.once("error", (error) => resolve(error));
    child.once("exit", (code) => resolve({ code: `exit ${code}` }));
  });
  if (!refused(started as { code?: unknown })) throw failed("spawn", "started a process");
  const synced = NodeChildProcess.spawnSync("true", [], { stdio: "ignore", timeout: 1_000 });
  if (synced.status !== null || !refused(synced.error as { code?: unknown } | undefined)) {
    throw failed("spawnSync", "started a process");
  }
  try {
    NodeChildProcess.execFileSync("true", [], { stdio: "ignore", timeout: 1_000 });
  } catch (error) {
    if (refused(error as { code?: unknown })) return;
    throw failed(
      "execFileSync",
      `failed with ${String((error as Error | undefined)?.message ?? error)} instead of a refusal`,
    );
  }
  throw failed("execFileSync", "started a process");
};
