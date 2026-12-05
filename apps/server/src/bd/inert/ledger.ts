/**
 * What the inert mode refused (bd/specs/rehearsal-isolation.md). The process, network and file
 * guards are monkey patches on Node builtins and run outside Effect, so the one ledger they write
 * to is a module-level value; `open` installs it, and nothing is recorded before that.
 */
// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- the ledger is written from plain-JS guards, with Node's clock and the fs binding as it was at load, below the Effect runtime the guard wraps.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { nodeBinding } from "./binding.ts";

export const LEDGER_FILE = "inert-ledger.jsonl";

export const InertRefusalKind = Schema.Literals(["process", "network", "filesystem", "work"]);
export type InertRefusalKind = typeof InertRefusalKind.Type;

/** One refused attempt. `stack` names the caller so a rehearsal can tell its own probes from the server's work. */
export const InertRefusal = Schema.Struct({
  at: Schema.String,
  pid: Schema.Number,
  /** `self-test` entries are the mode proving its own guards at start, not attempts by the server. */
  phase: Schema.Literals(["self-test", "run"]),
  kind: InertRefusalKind,
  /** The command, host:port, path or RPC method refused. */
  target: Schema.String,
  stack: Schema.Array(Schema.String),
});
export type InertRefusal = typeof InertRefusal.Type;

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

/**
 * Installs the ledger the guards write to. The file is appended to through the fs binding as it
 * was when this module loaded, so the file guard, once installed, sees the ledger's own writes as
 * plain appends inside the home.
 */
// The binding functions as they are at load, before any guard replaces them: the ledger's own
// writes must never be refused.
const bindingAtLoad = nodeBinding("fs") as unknown as {
  mkdir: (path: string, mode: number, recursive: boolean) => void;
  writeFileUtf8: (path: string, data: string, flags: number, mode: number) => void;
};
const appendOnly = NodeFS.constants.O_APPEND | NodeFS.constants.O_CREAT | NodeFS.constants.O_WRONLY;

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
      bindingAtLoad.mkdir(NodePath.dirname(file), 0o700, true);
      bindingAtLoad.writeFileUtf8(file, `${JSON.stringify(entry)}\n`, appendOnly, 0o600);
    } catch {
      // A ledger that cannot be written is reported by the rehearsal's log check, not by throwing here.
    }
  };
  current = { record, entries: () => entries, setPhase: (next) => void (phase = next) };
  return current;
};

/** Parses a ledger file; lines that do not decode are skipped rather than failing the report. */
export const readLedgerFile = (contents: string): Array<InertRefusal> => {
  const decode = decodeJsonResult(InertRefusal);
  return contents
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      const result = decode(line);
      return Result.isSuccess(result) ? [result.success] : [];
    });
};

export const kindCounts = (
  entries: ReadonlyArray<InertRefusal>,
): Record<InertRefusalKind, number> => {
  const counts: Record<InertRefusalKind, number> = {
    process: 0,
    network: 0,
    filesystem: 0,
    work: 0,
  };
  for (const entry of entries) counts[entry.kind] += 1;
  return counts;
};
