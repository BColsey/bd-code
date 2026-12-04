// bd/specs/trace.md: reading the local trace log, for `bdcode trace` and for tests.
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";

import { decodeRecord, type TraceRecord } from "./records.ts";
import { DEFAULT_TRACE_LOG_FILES, TRACE_LOG_FILE } from "./TraceLog.ts";

/** `logs/trace.log` under a state folder, as `deriveServerPaths` names the folders. */
export const traceLogFile = (logsDir: string): string => `${logsDir}/${TRACE_LOG_FILE}`;

/**
 * The files that hold records, oldest first: `trace.log.<maxFiles>` down to `trace.log.1`, then
 * `trace.log`, those that exist. `maxFiles` counts rotated files, as the sink does.
 */
export const traceFiles = Effect.fn("trace.traceFiles")(function* (options: {
  readonly filePath: string;
  readonly maxFiles?: number;
}) {
  const fs = yield* FileSystem.FileSystem;
  const maxFiles = options.maxFiles ?? DEFAULT_TRACE_LOG_FILES;
  const files: Array<string> = [];
  for (let index = maxFiles; index >= 1; index -= 1) {
    const rotated = `${options.filePath}.${index}`;
    if (yield* fs.exists(rotated)) files.push(rotated);
  }
  if (yield* fs.exists(options.filePath)) files.push(options.filePath);
  return files;
});

export interface ReadRecords {
  readonly records: ReadonlyArray<TraceRecord>;
  /** Lines that did not decode: a torn last line, or a foreign line. */
  readonly skipped: number;
}

/** Every record of every file, oldest first. A bad line is counted and skipped, not fatal. */
export const readRecords = Effect.fn("trace.readRecords")(function* (
  files: ReadonlyArray<string>,
): Effect.fn.Return<ReadRecords, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const records: Array<TraceRecord> = [];
  let skipped = 0;
  for (const file of files) {
    const text = new TextDecoder().decode(yield* fs.readFile(file));
    const lines = text.split("\n");
    // A file that ends mid-line is being written; its last piece is not a record yet.
    const complete = text.endsWith("\n") ? lines : lines.slice(0, -1);
    for (const line of complete) {
      if (line.trim() === "") continue;
      const decoded = yield* decodeRecord(line).pipe(Effect.result);
      if (decoded._tag === "Success") records.push(decoded.success);
      else skipped += 1;
    }
  }
  return { records, skipped };
});

/** The last `lines` records; all of them for a negative number. */
export const lastRecords = (
  records: ReadonlyArray<TraceRecord>,
  lines: number,
): ReadonlyArray<TraceRecord> => (lines < 0 ? records : records.slice(-lines));

/** One record as `show` and `tail` print it. */
export const renderRecord = (record: TraceRecord): string => {
  const lines: Array<string> = [];
  if (record.type === "span") {
    lines.push(
      `${record.time} SPAN ${record.name} ${String(record.durationMs)}ms ${record.exit} (${record.reason})`,
    );
  } else if (record.type === "log") {
    lines.push(`${record.time} ${record.level.toUpperCase().padEnd(8)}${record.message}`);
  } else {
    lines.push(
      `${record.time} EVENT  ${record.event}${record.detail === undefined ? "" : ` ${record.detail}`}`,
    );
  }
  if (record.type !== "lifecycle" && record.attributes !== undefined) {
    const text = JSON.stringify(record.attributes);
    lines.push(`      ${text.length > 400 ? `${text.slice(0, 400)}…` : text}`);
  }
  if (record.type === "lifecycle") return lines.join("\n");
  if (record.cause !== undefined) {
    for (const line of record.cause.split("\n").slice(0, 12)) lines.push(`      ${line}`);
  }
  return lines.join("\n");
};

/** Lines that ended since the last read; a partial last line waits for the rest. */
const splitComplete = (
  text: string,
): { readonly lines: ReadonlyArray<string>; readonly rest: string } => {
  const lines = text.split("\n");
  const rest = lines.pop() ?? "";
  return { lines: lines.filter((line) => line.trim() !== ""), rest };
};

const decodeLines = (lines: ReadonlyArray<string>): ReadonlyArray<TraceRecord> => {
  const records: Array<TraceRecord> = [];
  for (const line of lines) {
    const decoded = Effect.runSync(Effect.result(decodeRecord(line)));
    if (decoded._tag === "Success") records.push(decoded.success);
  }
  return records;
};

export interface FollowOptions {
  readonly filePath: string;
  /** Where to start: the end of the current file, or a byte offset. */
  readonly from: "end" | number;
  readonly onRecords: (records: ReadonlyArray<TraceRecord>) => Effect.Effect<void>;
  /** Called when a file is open and about to be read, so a caller can say it is following. */
  readonly onOpen?: ((file: string) => Effect.Effect<void>) | undefined;
  readonly pollMs?: number;
}

const notFound = (error: PlatformError.PlatformError) =>
  error._tag === "PlatformError" && error.reason._tag === "NotFound";

/**
 * Follows the log like `tail -f`: new records of the current file, then, after a rotation, the
 * records of the next file from its start. Runs until interrupted. A file that does not exist yet
 * is waited for and read from its start when it appears.
 */
export const followTraceLog = Effect.fn("trace.followTraceLog")(function* (options: FollowOptions) {
  const fs = yield* FileSystem.FileSystem;
  const pollMs = options.pollMs ?? 500;
  let first = true;
  // Reads one file to its end and past a rename, until a different file takes its place.
  const followOneFile = Effect.fn("trace.followOneFile")(function* (startAt: "end" | number) {
    const file = yield* fs.open(options.filePath);
    const info = yield* file.stat;
    const ino = info.ino;
    if (options.onOpen) yield* options.onOpen(options.filePath);
    let position = startAt === "end" ? ByteSize.toNumberUnsafe(info.size) : startAt;
    let rest = "";
    for (;;) {
      const size = ByteSize.toNumberUnsafe((yield* file.stat).size);
      if (size > position) {
        const chunk = yield* file.readAlloc(size - position, { position: BigInt(position) });
        if (Option.isSome(chunk)) {
          position += chunk.value.length;
          const split = splitComplete(`${rest}${new TextDecoder().decode(chunk.value)}`);
          rest = split.rest;
          if (split.lines.length > 0) yield* options.onRecords(decodeLines(split.lines));
        }
      }
      const current = yield* fs
        .stat(options.filePath)
        .pipe(Effect.catchIf(notFound, () => Effect.succeed(null)));
      // The file at the path is another one now: the rest of this one is read, so the next is new.
      if (
        current !== null &&
        Option.isSome(ino) &&
        Option.isSome(current.ino) &&
        current.ino.value !== ino.value &&
        rest === ""
      ) {
        return;
      }
      yield* Effect.sleep(pollMs);
    }
  }, Effect.scoped);
  for (;;) {
    if (!(yield* fs.exists(options.filePath))) {
      first = false;
      yield* Effect.sleep(pollMs);
      continue;
    }
    yield* followOneFile(first ? options.from : 0);
    first = false;
  }
});
