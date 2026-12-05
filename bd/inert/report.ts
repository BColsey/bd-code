/**
 * The rehearsal's proof of its own inertness (bd/specs/rehearsal-isolation.md), from the ledger
 * the inert mode writes and the server's log: the mode was on and its guards proven at start;
 * nothing was recovered, resumed or dispatched; and what, if anything, tried and was refused.
 */
import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  INERT_LOG_LINE,
  kindCounts,
  type InertRefusal,
  readLedgerFile,
} from "@bdcode/kit/inert/shared";

/** Log lines that mean a worker ran: none may appear while the mode is on. */
const WORK_RAN =
  /(Imported legacy v1 thread shells|Hydrated legacy v1 thread transcripts|Automatic project pull completed|T3 Connect (managed tunnel|desired link|is delivering))/;

/** The recovery line as the inert mode logs it: skipped, nothing reconciled. */
const RECOVERY_SKIPPED = /V2 orchestration recovery completed \{\s*skipped: 'inert'\s*\}/;

export interface InertnessReport {
  /** `inert` when every check held; `refused-attempts` when the guards refused something; `failed` otherwise. */
  readonly verdict: "inert" | "refused-attempts" | "failed";
  readonly lines: ReadonlyArray<string>;
  readonly failures: ReadonlyArray<string>;
  readonly runPhase: ReadonlyArray<InertRefusal>;
}

const tally = (entries: ReadonlyArray<InertRefusal>): string =>
  [...new Set(entries.map((entry) => `${entry.kind} ${entry.target}`))]
    .map((target) => {
      const count = entries.filter((entry) => `${entry.kind} ${entry.target}` === target).length;
      return `${target}${count > 1 ? ` x${count}` : ""}`;
    })
    .join("; ");

export const assessInertness = Effect.fn("inert.assessInertness")(function* (input: {
  readonly ledgerPath: string;
  readonly serverLogPath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const failures: Array<string> = [];
  const lines: Array<string> = [];
  const ledger = yield* fs.readFileString(input.ledgerPath).pipe(
    Effect.map((contents) => Option.some(readLedgerFile(contents))),
    Effect.orElseSucceed(() => Option.none()),
  );
  const log = yield* fs.readFileString(input.serverLogPath).pipe(Effect.orElseSucceed(() => ""));

  let runPhase: ReadonlyArray<InertRefusal> = [];
  if (Option.isNone(ledger)) {
    failures.push(
      `no inert ledger at ${input.ledgerPath}: the server did not run in the inert mode, so its guards were neither installed nor proven.`,
    );
  } else {
    const entries = ledger.value;
    const selfTest = entries.filter((entry) => entry.phase === "self-test");
    runPhase = entries.filter((entry) => entry.phase === "run");
    const proven = kindCounts(selfTest);
    lines.push(
      `Inert mode: guards proven at start by ${selfTest.length} refusals (${proven.process} process, ${proven.filesystem} filesystem, ${proven.network} network); ledger ${input.ledgerPath}.`,
    );
    if (proven.process === 0 || proven.filesystem === 0 || proven.network === 0) {
      failures.push(
        `the ledger's self-test records no ${proven.process === 0 ? "process" : proven.filesystem === 0 ? "filesystem" : "network"} refusal: a guard did not prove itself on this runtime.`,
      );
    }
  }

  if (!log.includes(INERT_LOG_LINE)) {
    failures.push(
      `the server log has no "${INERT_LOG_LINE.split(":")[0]}" line: the mode was not announced.`,
    );
  }
  if (!RECOVERY_SKIPPED.test(log)) {
    failures.push(
      "the server log does not show the start-up recovery skipped: either the mode was off or a recovery ran.",
    );
  }
  const ran = WORK_RAN.exec(log);
  if (ran !== null) {
    failures.push(`the server log shows work done while the mode was on: "${ran[0]}".`);
  }

  if (runPhase.length > 0) {
    const counts = kindCounts(runPhase);
    const refused = counts.process + counts.network + counts.filesystem;
    lines.push(
      `Refused while the server ran: ${counts.process} process, ${counts.network} network, ${counts.filesystem} filesystem, ${counts.work} client requests (${tally(runPhase)}). The guards held; each process, network or filesystem entry is a worker the hooks did not switch off, worth closing at the source.`,
    );
    return {
      verdict: refused > 0 ? "refused-attempts" : "inert",
      lines,
      failures,
      runPhase,
    } satisfies InertnessReport;
  }
  lines.push(
    "Refused while the server ran: nothing. No process, connection or write was attempted beyond what the mode allows.",
  );
  return {
    verdict: failures.length === 0 ? "inert" : "failed",
    lines,
    failures,
    runPhase,
  } satisfies InertnessReport;
});
