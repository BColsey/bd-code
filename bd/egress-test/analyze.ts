import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import { isLoopback } from "./hook.mjs";

/**
 * The settings an allow-list entry can name. A session runs with one of them on and the rest
 * off, or with every one off (bd/specs/egress-test.md). To add one, name it here and give it
 * its label: PRIVACY.md's rows use the same words.
 */
export const SETTING_NAMES = ["enableProviderUpdateChecks", "enablePushNotifications"] as const;
export type SettingName = (typeof SETTING_NAMES)[number];
/** What PRIVACY.md calls each setting. */
export const SETTING_LABELS: Readonly<Record<SettingName, string>> = {
  enableProviderUpdateChecks: "Provider update checks",
  enablePushNotifications: "Push notifications",
};

/**
 * The setting a run has on: every setting off, or one of them on and the rest off. Merges the
 * hook log and the proxy log and compares every off-loopback attempt with the allow-list for it.
 * A host that is not listed fails, and so does a host whose setting is not the one that is on.
 */
export const Setting = Schema.Literals(["off", ...SETTING_NAMES]);
export type Setting = typeof Setting.Type;

/** What PRIVACY.md calls the setting; `None` for an entry no setting stops. */
export const settingLabel = (setting: string | null): string => {
  if (setting === null) return "None";
  const name = SETTING_NAMES.find((candidate) => candidate === setting);
  return name === undefined ? setting : SETTING_LABELS[name];
};
/** How a report names a run's setting. */
export const stateLabel = (setting: Setting): string =>
  setting === "off" ? "every setting off" : `${settingLabel(setting)} on`;
/** The settings that are on in a run's setting: the one it names, or none. */
export const settingsOn = (setting: Setting): ReadonlySet<SettingName> =>
  setting === "off" ? new Set() : new Set([setting]);

export const AllowListEntry = Schema.Struct({
  host: Schema.String,
  purpose: Schema.String,
  trigger: Schema.String,
  setting: Schema.NullOr(Schema.Literals([...SETTING_NAMES])),
  source: Schema.String,
});
export type AllowListEntry = typeof AllowListEntry.Type;
/** A request whose host the user chooses, so the egress session never allows it. */
export const UserConfiguredEntry = Schema.Struct({
  setting: Schema.String,
  purpose: Schema.String,
  trigger: Schema.String,
  source: Schema.String,
});
export type UserConfiguredEntry = typeof UserConfiguredEntry.Type;

/** A request a person starts by hand, outside the scripted session; its host is allowed in no run. */
export const UserActionEntry = Schema.Struct({
  host: Schema.String,
  purpose: Schema.String,
  trigger: Schema.String,
  source: Schema.String,
});
export type UserActionEntry = typeof UserActionEntry.Type;

export const AllowList = Schema.Struct({
  entries: Schema.Array(AllowListEntry),
  userConfigured: Schema.optionalKey(Schema.Array(UserConfiguredEntry)),
  userActions: Schema.optionalKey(Schema.Array(UserActionEntry)),
});
export type AllowList = typeof AllowList.Type;
/** The user-configured requests, as a list even when the file has none. */
export const userConfiguredEntries = (allowList: AllowList): ReadonlyArray<UserConfiguredEntry> =>
  allowList.userConfigured ?? [];
/** The requests a person starts by hand, as a list even when the file has none. */
export const userActionEntries = (allowList: AllowList): ReadonlyArray<UserActionEntry> =>
  allowList.userActions ?? [];

/** The hosts a run allows besides loopback: the entries whose setting is on, and the ungated ones. */
export const allowedHosts = (allowList: AllowList, setting: Setting): ReadonlySet<string> => {
  const on = settingsOn(setting);
  return new Set(
    allowList.entries
      .filter((entry) => entry.setting === null || on.has(entry.setting))
      .map((entry) => entry.host),
  );
};

export const HookRecord = Schema.Struct({
  time: Schema.String,
  pid: Schema.Number,
  ppid: Schema.Number,
  entry: Schema.String,
  kind: Schema.Literals(["start", "connect", "lookup"]),
  node: Schema.optionalKey(Schema.String),
  allowed: Schema.optionalKey(Schema.Array(Schema.String)),
  host: Schema.optionalKey(Schema.String),
  port: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  refused: Schema.optionalKey(Schema.Boolean),
  permitted: Schema.optionalKey(Schema.Boolean),
  stack: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type HookRecord = typeof HookRecord.Type;

export const ProxyEntry = Schema.Struct({
  time: Schema.String,
  kind: Schema.Literals(["tunnel", "refused"]),
  method: Schema.NullOr(Schema.String),
  host: Schema.String,
  port: Schema.NullOr(Schema.Number),
  url: Schema.String,
});
export type ProxyEntry = typeof ProxyEntry.Type;

/** One attempted connection or lookup off loopback, from the hook or the proxy. */
export interface Attempt {
  readonly source: "hook" | "proxy";
  readonly time: string;
  /** server, provider child, web client, browser or a harness process, as the entry names it. */
  readonly process: string;
  readonly pid: number | null;
  readonly host: string;
  readonly port: number | null;
  /** The URL the browser asked for, when it did. */
  readonly url: string | null;
  readonly stack: ReadonlyArray<string>;
  /** What was attempted: a connection or a name lookup by the hook, a browser tunnel or a refused request. */
  readonly kind: "connect" | "lookup" | "tunnel" | "refused";
}

export type Verdict =
  | { readonly ok: true; readonly entry: AllowListEntry }
  | { readonly ok: false; readonly reason: "unlisted"; readonly entry: null }
  | { readonly ok: false; readonly reason: "setting-off"; readonly entry: AllowListEntry };

export interface Analysis {
  readonly setting: Setting;
  readonly allowList: AllowList;
  readonly attempts: ReadonlyArray<Attempt & { readonly verdict: Verdict }>;
  /** Every process the hook reached, by entry script, with its pids. */
  readonly processes: ReadonlyArray<{
    readonly entry: string;
    readonly process: string;
    readonly pids: ReadonlyArray<number>;
  }>;
}

/** Frames outside Node's own modules and the hook itself, where the request came from. */
export const appFrames = (stack: ReadonlyArray<string>, limit = 6): ReadonlyArray<string> => {
  const own = stack.filter(
    (frame) => !/^at (?:async )?node:/.test(frame) && !/\((?:node:|.*\/hook\.mjs)/.test(frame),
  );
  return (own.length > 0 ? own : stack).slice(0, limit);
};

/** Which process an entry script belongs to. */
export const labelProcess = (entry: string): string => {
  const name = entry.replaceAll("\\", "/");
  if (name.includes("dev-replay-agent")) return "provider child (Replay (dev))";
  if (name.includes("/apps/server/")) return "server";
  if (name.includes("/vite-plus/") || name.includes("warm-dep-cache")) return "dev runner";
  if (name.includes("/vite/") || name.includes("/apps/web/")) return "web client";
  if (name.includes("scenarios/start-app") || name.includes("dev-runner"))
    return "scenario harness";
  if (name.includes("/e2e/")) return "scenario harness (e2e)";
  const last = name.lastIndexOf("/");
  return `node (${last === -1 ? name : name.slice(last + 1)})`;
};

const judge = (host: string, allowList: AllowList, on: ReadonlySet<SettingName>): Verdict => {
  const entry = allowList.entries.find((candidate) => candidate.host === host.toLowerCase());
  if (entry === undefined) return { ok: false, reason: "unlisted", entry: null };
  if (entry.setting !== null && !on.has(entry.setting))
    return { ok: false, reason: "setting-off", entry };
  return { ok: true, entry };
};

export const analyze = (input: {
  readonly hook: ReadonlyArray<HookRecord>;
  readonly proxy: ReadonlyArray<ProxyEntry>;
  readonly allowList: AllowList;
  readonly setting: Setting;
}): Analysis => {
  const processes = new Map<string, number[]>();
  const attempts: Array<Attempt & { verdict: Verdict }> = [];
  const on = settingsOn(input.setting);
  for (const record of input.hook) {
    if (record.kind === "start") {
      processes.set(record.entry, [...(processes.get(record.entry) ?? []), record.pid]);
      continue;
    }
    if (record.host === undefined) continue;
    attempts.push({
      source: "hook",
      time: record.time,
      process: labelProcess(record.entry),
      pid: record.pid,
      host: record.host,
      port: record.port ?? null,
      url: null,
      stack: record.stack ?? [],
      kind: record.kind,
      verdict: judge(record.host, input.allowList, on),
    });
  }
  for (const entry of input.proxy) {
    // The proxy tunnels loopback like the hook lets it through: none of it leaves the machine.
    if (isLoopback(entry.host)) continue;
    attempts.push({
      source: "proxy",
      time: entry.time,
      process: "browser",
      pid: null,
      host: entry.host,
      port: entry.port,
      url: entry.url,
      stack: [],
      kind: entry.kind,
      verdict: judge(entry.host, input.allowList, on),
    });
  }
  return {
    setting: input.setting,
    allowList: input.allowList,
    attempts: attempts.toSorted((a, b) => a.time.localeCompare(b.time)),
    processes: [...processes].map(([entry, pids]) => ({
      entry,
      process: labelProcess(entry),
      pids,
    })),
  };
};

export type FailedAttempt = Attempt & { readonly verdict: Extract<Verdict, { ok: false }> };

export const failures = (analysis: Analysis): ReadonlyArray<FailedAttempt> =>
  analysis.attempts.filter((attempt): attempt is FailedAttempt => !attempt.verdict.ok);

/** The report the run prints: every failure with its frames or URL, then what was contacted. */
export const render = (analysis: Analysis, options: { readonly root?: string } = {}): string => {
  const relative = (path: string) => {
    const root = options.root?.replaceAll("\\", "/").replace(/\/$/, "");
    const name = path.replaceAll("\\", "/").replace(/^file:\/\//, "");
    return root !== undefined && name.startsWith(`${root}/`) ? name.slice(root.length + 1) : path;
  };
  const lines: Array<string> = [];
  const failed = failures(analysis);
  lines.push(
    `Egress: ${analysis.attempts.length} attempt(s) off loopback with ${stateLabel(analysis.setting)}: ${failed.length} failure(s).`,
  );
  for (const { verdict, ...attempt } of failed) {
    const why =
      verdict.reason === "unlisted"
        ? "not on the allow-list"
        : `stopped by ${verdict.entry.setting}, which is off`;
    lines.push(
      `FAIL ${attempt.time} ${attempt.process}${attempt.pid === null ? "" : ` (pid ${attempt.pid})`} ${attempt.host}${attempt.kind === "lookup" ? " (lookup)" : `:${attempt.port ?? "?"}`} [${attempt.source}: ${attempt.kind}] ${why}`,
    );
    if (attempt.url !== null && attempt.url !== "") lines.push(`     ${attempt.url}`);
    for (const frame of appFrames(attempt.stack)) lines.push(`     ${frame.trim()}`);
  }
  const contacted = new Map<string, number>();
  for (const { verdict } of analysis.attempts)
    if (verdict.ok) contacted.set(verdict.entry.host, (contacted.get(verdict.entry.host) ?? 0) + 1);
  const never = analysis.allowList.entries
    .filter((entry) => !contacted.has(entry.host))
    .map((entry) => entry.host);
  lines.push(
    `Allow-listed hosts attempted: ${[...contacted].map(([host, count]) => `${host} (${count})`).join(", ") || "none"}`,
  );
  lines.push(`Allow-listed hosts never attempted: ${never.join(", ") || "none"}`);
  lines.push(`Processes the hook reached (${analysis.processes.length}):`);
  for (const { entry, process, pids } of analysis.processes)
    lines.push(`  ${process}: ${relative(entry)} (pid ${pids.join(", ")})`);
  return lines.join("\n");
};

/** Each JSON line of a log, decoded; a missing file is an empty log. */
const missing = (error: PlatformError.PlatformError) =>
  error._tag === "PlatformError" && error.reason._tag === "NotFound";

export const readLog = <A, E, R>(
  file: string,
  decode: (line: string) => Effect.Effect<A, E, R>,
): Effect.Effect<ReadonlyArray<A>, PlatformError.PlatformError | E, FileSystem.FileSystem | R> =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(file)),
    Effect.catchIf(missing, () => Effect.succeed("")),
    Effect.map((text) => text.split("\n").filter((line) => line.trim() !== "")),
    Effect.flatMap((lines) => Effect.forEach(lines, (line) => decode(line))),
  );

export class EgressLogProblem extends Schema.TaggedError<EgressLogProblem>()("EgressLogProblem", {
  message: Schema.String,
}) {}

const decodeAllowList = Schema.decodeUnknownEffect(Schema.fromJsonString(AllowList));
const decodeHookRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(HookRecord));
const decodeProxyEntry = Schema.decodeUnknownEffect(Schema.fromJsonString(ProxyEntry));

const here = Effect.gen(function* () {
  const path = yield* Path.Path;
  return yield* path.fromFileUrl(new URL(".", import.meta.url));
});
/** The repository root: `bd/egress-test` is two levels below it. */
export const checkoutRoot = Effect.gen(function* () {
  const path = yield* Path.Path;
  const dir = yield* here;
  return path.resolve(dir, "../..");
});

/** The allow-list file beside analyze.ts, unless a run names another. */
export const readAllowList = Effect.fn("egress.readAllowList")(function* (file?: string) {
  const path = yield* Path.Path;
  const allowListFile = file ?? path.join(yield* here, "allow-list.json");
  return yield* FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(allowListFile)),
    Effect.flatMap(decodeAllowList),
    Effect.mapError(
      (cause) =>
        new EgressLogProblem({
          message: `${allowListFile} is not an allow-list: ${String(cause)}`,
        }),
    ),
  );
});

export const load = Effect.fn("egress.load")(function* (input: {
  readonly hook: string;
  readonly proxy: string;
  readonly setting: Setting;
  readonly allowList?: string | undefined;
}) {
  const allowList = yield* readAllowList(input.allowList);
  const [hook, proxy] = yield* Effect.all([
    readLog(input.hook, decodeHookRecord).pipe(
      Effect.mapError(
        (cause) => new EgressLogProblem({ message: `${input.hook}: ${String(cause)}` }),
      ),
    ),
    readLog(input.proxy, decodeProxyEntry).pipe(
      Effect.mapError(
        (cause) => new EgressLogProblem({ message: `${input.proxy}: ${String(cause)}` }),
      ),
    ),
  ]);
  return analyze({ hook, proxy, allowList, setting: input.setting });
});

/** The run's verdict: the report is printed first, then the run fails on this. */
export class EgressFailures extends Schema.TaggedError<EgressFailures>()("EgressFailures", {
  message: Schema.String,
}) {}

const analyzeCommand = Command.make(
  "analyze",
  {
    hook: Argument.String("hook-log").pipe(
      Argument.withDescription("The hook's JSONL log (BD_EGRESS_LOG)."),
    ),
    proxy: Argument.String("proxy-log").pipe(
      Argument.withDescription("The recording proxy's JSONL log."),
    ),
    setting: Argument.Literals("setting", ["off", ...SETTING_NAMES]).pipe(
      Argument.withDescription("The setting that was on in the run, or off when none was."),
    ),
    "allow-list": Flag.optional(
      Flag.String("allow-list").pipe(
        Flag.withDescription(
          "The allow-list to compare with; default: allow-list.json beside analyze.ts.",
        ),
      ),
    ),
    root: Flag.optional(
      Flag.String("root").pipe(
        Flag.withDescription("Paths under it print relative to it; default: the checkout root."),
      ),
    ),
  },
  (input) =>
    Effect.gen(function* () {
      const analysis = yield* load({
        hook: input.hook,
        proxy: input.proxy,
        setting: input.setting,
        allowList: Option.getOrUndefined(input["allow-list"]),
      });
      const root = Option.getOrUndefined(input.root) ?? (yield* checkoutRoot);
      yield* Console.log(render(analysis, root === undefined ? {} : { root }));
      const count = failures(analysis).length;
      if (count > 0)
        return yield* new EgressFailures({
          message: `${count} attempt(s) off loopback that the allow-list does not cover`,
        });
    }),
);

if (import.meta.main) {
  Command.run(analyzeCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
