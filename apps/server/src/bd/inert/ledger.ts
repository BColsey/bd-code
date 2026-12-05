/**
 * What the inert mode refused, in this process (bd/specs/rehearsal-isolation.md). The guards are
 * monkey patches on Node builtins and run outside Effect, so the ledger is a module-level value:
 * `open` installs it, and nothing is recorded before that.
 */
// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- the ledger is written from plain-JS guards, with Node's clock and the fs binding as it was at load, below the Effect runtime the guard wraps.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { type InertRefusal, type InertRefusalKind } from "@bdcode/kit/inert/shared";

import { nodeBinding } from "./binding.ts";

export type { InertRefusal, InertRefusalKind };

export interface Ledger {
  readonly record: (kind: InertRefusalKind, target: string, stack: ReadonlyArray<string>) => void;
  /** Every refusal so far, oldest first. */
  readonly entries: () => ReadonlyArray<InertRefusal>;
  /** Whether what is recorded next is the start-up self-test or the server running. */
  readonly setPhase: (phase: InertRefusal["phase"]) => void;
}

const nothing: Ledger = {
  record: () => {},
  entries: () => [],
  setPhase: () => {},
};

let current: Ledger = nothing;

/** The ledger the guards record to; `nothing` until {@link open}. */
export const ledger = (): Ledger => current;

/** Frames outside this folder and Node's own, for a refusal recorded from a plain-JS guard. */
export const refusalStack = (): Array<string> => stack(1);

const stack = (skip: number): Array<string> =>
  (new Error("inert").stack ?? "")
    .split("\n")
    .slice(1 + skip)
    .map((line) => line.trim())
    .filter((line) => !line.includes("/bd/inert/") && !line.includes("node:internal"))
    .slice(0, 12);

// The binding functions as they are at load, before any guard replaces them: the ledger's own
// writes must never be refused. Captured here, not looked up per call, since the guard patches the
// binding object in place.
const bindingAtLoad = nodeBinding("fs") as unknown as {
  mkdir: (path: string, mode: number, recursive: boolean) => void;
  writeFileUtf8: (path: string, data: string, flags: number, mode: number) => void;
};
const mkdirAtLoad: (path: string, mode: number, recursive: boolean) => void =
  bindingAtLoad.mkdir.bind(bindingAtLoad);
const appendAtLoad: (path: string, data: string, flags: number, mode: number) => void =
  bindingAtLoad.writeFileUtf8.bind(bindingAtLoad);
const appendOnly = NodeFS.constants.O_APPEND | NodeFS.constants.O_CREAT | NodeFS.constants.O_WRONLY;

/** Installs the ledger the guards write to: every entry appended to `file` as one JSON line. */
export const open = (file: string): Ledger => {
  const entries: Array<InertRefusal> = [];
  let phase: InertRefusal["phase"] = "self-test";
  const record = (kind: InertRefusalKind, target: string, frames: ReadonlyArray<string>) => {
    const entry: InertRefusal = {
      at: new Date().toISOString(),
      pid: process.pid,
      phase,
      kind,
      target,
      stack: [...frames],
    };
    entries.push(entry);
    try {
      mkdirAtLoad(NodePath.dirname(file), 0o700, true);
      appendAtLoad(file, `${JSON.stringify(entry)}\n`, appendOnly, 0o600);
    } catch {
      // A ledger that cannot be written is reported by the rehearsal's log check, not by throwing here.
    }
  };
  current = { record, entries: () => entries, setPhase: (next) => void (phase = next) };
  return current;
};
