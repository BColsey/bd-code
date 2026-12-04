import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { Command, Flag } from "effect/cli";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  followTraceLog,
  lastRecords,
  readRecords,
  renderRecord,
  traceFiles,
} from "@bdcode/kit/trace/read";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import { resolveBaseDir } from "../os-jank.ts";
import { baseDirFlag } from "./config.ts";
import { configuredHome } from "./home.ts";
import { printJson } from "./thread.ts";

/** Readers list any rotated file present, even one more than today's limit keeps. */
const READ_MAX_FILES = 9;
const DEFAULT_LINES = 200;
const TAIL_LINES = 50;

const linesFlag = Flag.Int("lines").pipe(
  Flag.withDescription(
    "How many of the latest records to print. Default: 200 for show, 50 for tail.",
  ),
  Flag.optional,
);
const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print each record as it is stored, one JSON object a line."),
  Flag.withDefault(false),
);

/** The trace log of the home the other commands use: `--base-dir`, else BDCODE_HOME, else the default. */
const resolveLogFile = Effect.fn("cli.trace.resolveLogFile")(function* (
  baseDir: Option.Option<string>,
) {
  const explicit = Option.getOrUndefined(baseDir);
  const envHome = yield* configuredHome;
  const resolved = yield* resolveBaseDir(explicit ?? Option.getOrUndefined(envHome));
  const paths = yield* ServerConfig.deriveServerPaths(resolved, undefined, {});
  return `${paths.logsDir}/trace.log`;
});

const readAll = Effect.fn("cli.trace.readAll")(function* (filePath: string) {
  const files = yield* traceFiles({ filePath, maxFiles: READ_MAX_FILES });
  const { records, skipped } = yield* readRecords(files);
  return { records, skipped, files: files.length };
});

const traceShowCommand = Command.make("show", {
  baseDir: baseDirFlag,
  lines: linesFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Print the latest records of the local trace log."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const filePath = yield* resolveLogFile(flags.baseDir);
      const { records, skipped } = yield* readAll(filePath);
      if (records.length === 0) {
        yield* Console.log(`No trace log at ${filePath}. BD Code writes it while the server runs.`);
        return;
      }
      const latest = lastRecords(records, Option.getOrUndefined(flags.lines) ?? DEFAULT_LINES);
      for (const record of latest) {
        if (flags.json) yield* printJson(record);
        else yield* Console.log(renderRecord(record));
      }
      if (skipped > 0) yield* Console.error(`(${skipped} unreadable line(s) skipped)`);
    }),
  ),
);

const traceTailCommand = Command.make("tail", {
  baseDir: baseDirFlag,
  lines: linesFlag,
}).pipe(
  Command.withDescription(
    "Print the latest records of the local trace log, then new records as they are written, until Ctrl-C.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const filePath = yield* resolveLogFile(flags.baseDir);
      const { records } = yield* readAll(filePath);
      for (const record of lastRecords(records, Option.getOrUndefined(flags.lines) ?? TAIL_LINES)) {
        yield* Console.log(renderRecord(record));
      }
      return yield* followTraceLog({
        filePath,
        from: "end",
        onOpen: (file) => Console.error(`Following ${file}. Ctrl-C to stop.`),
        onRecords: (latest) =>
          Effect.forEach(latest, (record) => Console.log(renderRecord(record))),
      });
    }),
  ),
);

/** The user's home folder is a name; the rest of a path is what a reader needs. */
export const redactHome =
  (home: string) =>
  (text: string): string =>
    home === ""
      ? text
      : text === home
        ? "~"
        : text.replaceAll(`${home}/`, "~/").replaceAll(`${home}\\`, "~\\");

const traceExportCommand = Command.make("export", {
  baseDir: baseDirFlag,
  out: Flag.String("out").pipe(
    Flag.withDescription(
      "Where to write the records. Default: bdcode-trace-<timestamp>.ndjson in the working directory.",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Write every record of the trace log, oldest first, into one file to share.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const filePath = yield* resolveLogFile(flags.baseDir);
      const { records, skipped } = yield* readAll(filePath);
      const fs = yield* FileSystem.FileSystem;
      const tilde = redactHome(yield* HostProcess.HomeDirectory);
      const exportedAt = DateTime.formatIso(DateTime.nowUnsafe());
      const out =
        Option.getOrUndefined(flags.out) ??
        `bdcode-trace-${exportedAt.replaceAll(":", "-").replaceAll(".", "-")}.ndjson`;
      const header = {
        type: "bdcode-trace-export",
        version: packageJson.version,
        exportedAt,
        source: tilde(filePath),
        records: records.length,
        ...(skipped > 0 ? { skippedLines: skipped } : {}),
      };
      const lines = [header, ...records].map((entry) => tilde(JSON.stringify(entry)));
      yield* fs.writeFileString(out, `${lines.join("\n")}\n`);
      yield* Console.log(`Wrote ${String(records.length)} record(s) to ${out}.`);
      yield* Console.log(
        "Read it before sharing: it names operations, projects and errors, with credentials removed as it was written.",
      );
    }),
  ),
);

export const traceCommand = Command.make("trace").pipe(
  Command.withDescription(
    "Read the local trace log: what BD Code recorded about its own runs, errors and slow operations.",
  ),
  Command.withSubcommands([traceShowCommand, traceTailCommand, traceExportCommand]),
);
