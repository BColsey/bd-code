/**
 * What the server in the inert mode and the cutover rehearsal share (bd/specs/rehearsal-isolation.md):
 * how the mode is switched on, the lines the server logs, and the format of the ledger every
 * refusal is written to. Plain Effect and Schema only: the rehearsal runs from a bare checkout.
 */
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/** The CLI flag, the environment variable, and the marker file that switch the mode on. */
export const INERT_FLAG = "inert";
export const INERT_ENV = "BDCODE_INERT";
export const INERT_MARKER = "bd-inert-home";

/**
 * Set by the cutover's release step on an inert server it starts and stops (`--runs interrupt`):
 * when that server stops it writes what its own shutdown reconciliation writes, and no restart
 * continuation, so nothing resumes on the first live start (bd/specs/rehearsal-isolation.md, section 5).
 */
export const INERT_INTERRUPT_ENV = "BDCODE_INERT_INTERRUPT";

/** The ledger of refusals, under the server's logs folder. */
export const LEDGER_FILE = "inert-ledger.jsonl";

/** The warning the server logs at start; the rehearsal looks for it. */
export const INERT_LOG_LINE =
  "INERT MODE: this BD Code server recovers, resumes and starts nothing, starts no process, leaves loopback for nothing, writes nothing outside its home, and refuses requests that start work.";

/** The notice a client shows while connected to an inert server. */
export const INERT_BANNER =
  "This BD Code server is inert: it recovers and starts no work, starts no process, makes no connection off this machine, and writes nothing outside its own home. Requests that would start work are refused.";

/** What a client is told when it asks for work. */
export const INERT_REFUSAL_MESSAGE =
  "This BD Code server is inert, so it starts no work here. To run threads, tasks, terminals or tools, start a server on a home that is not inert.";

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

/** The ledger lines a rehearsal reports: every refusal while the server ran, most recent last. */
export const runPhaseEntries = (entries: ReadonlyArray<InertRefusal>): Array<InertRefusal> =>
  entries.filter((entry) => entry.phase === "run");
