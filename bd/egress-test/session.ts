import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  allowedHosts,
  type Analysis,
  checkoutRoot,
  failures,
  load,
  readAllowList,
  render,
  type Setting,
  SETTING_NAMES,
  stateLabel,
} from "./analyze.ts";
import { ALLOWED_VARIABLE, LOG_VARIABLE } from "./hook.mjs";
import { startProxy } from "./proxy.ts";

/**
 * The scripted session of the egress test (bd/specs/egress-test.md): the scenario harness runs
 * `scripts/scenarios/egress-session.e2e.ts` with the hook in every Node process and the browser
 * behind the recording proxy, once with every setting off and once with each setting on, and the
 * logs are analysed after the harness stopped the app.
 */
export const Environment = Context.Reference<Readonly<Record<string, string | undefined>>>(
  "@bdcode/kit/egress-test/Environment",
  { defaultValue: () => process.env },
);

/** The setting the run has on, read by the egress scenario, which hands it to the analyzer. */
export const SETTING_VARIABLE = "BD_EGRESS_SETTING";
/**
 * Every setting's value for the run, as JSON. `prepareHome` in `scripts/scenarios/start-app.ts`
 * writes them into settings.json before the server starts, so the app runs in the same setting.
 */
export const SETTINGS_VARIABLE = "BD_EGRESS_SETTINGS";
/** Where the browser sends its traffic; the scenario reads it, the app never does. */
export const PROXY_VARIABLE = "BD_EGRESS_PROXY";
export const PROXY_LOG_VARIABLE = "BD_EGRESS_PROXY_LOG";
/** The names e2e passes from this process's environment to the app it starts. */
const INHERITED = [
  LOG_VARIABLE,
  ALLOWED_VARIABLE,
  "NODE_OPTIONS",
  SETTING_VARIABLE,
  SETTINGS_VARIABLE,
];
const SCENARIO = "scenarios/egress-session.e2e.ts";

/** Entry scripts the session expects the hook to reach; a missing one means the hook did not get there. */
const REQUIRED_PROCESSES: ReadonlyArray<{ readonly name: string; readonly entry: string }> = [
  { name: "the server", entry: "apps/server/src/bin.ts" },
  { name: "the Replay (dev) provider child", entry: "dev-replay-agent" },
];

export interface SessionResult {
  readonly setting: Setting;
  readonly directory: string;
  /** The scenario harness's exit code: non-zero when the session itself failed, apart from egress. */
  readonly exitCode: number;
  readonly analysis: Analysis;
  /** Processes the hook did not reach, by name. */
  readonly unreachable: ReadonlyArray<string>;
}

const encodeSettingsJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
/** What the app's settings.json gets for a run, as JSON: the setting it has on, every other one off. */
export const settingsJson = (setting: Setting): string =>
  encodeSettingsJson(Object.fromEntries(SETTING_NAMES.map((name) => [name, name === setting])));

export const session = Effect.fn("egress.session")(function* (input: {
  readonly setting: Setting;
  readonly directory: string;
}) {
  const root = yield* checkoutRoot;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const env = yield* Environment;
  const directory = path.join(input.directory, input.setting);
  yield* fs.makeDirectory(directory, { recursive: true });
  const hookLog = path.join(directory, "hook.jsonl");
  const proxyLog = path.join(directory, "proxy.jsonl");
  yield* fs.remove(hookLog, { force: true });
  yield* fs.remove(proxyLog, { force: true });

  const allowed = [...allowedHosts(yield* readAllowList(), input.setting)];
  const proxy = yield* Effect.acquireRelease(
    Effect.promise(() => startProxy(proxyLog)),
    (started) => Effect.promise(() => started.close()),
  );
  const hook = path.join(root, "bd", "egress-test", "hook.mjs");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(
      "./node_modules/.bin/e2e",
      // e2e keeps its report and artifacts inside the project root it runs in.
      [
        "run",
        SCENARIO,
        "--target",
        "web",
        "--no-cache",
        "--output",
        path.join(root, "scripts", ".e2e", "egress", input.setting),
      ],
      {
        cwd: path.join(root, "scripts"),
        env: {
          ...env,
          NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${hook}`]
            .filter((part) => part !== undefined && part !== "")
            .join(" "),
          [LOG_VARIABLE]: hookLog,
          [ALLOWED_VARIABLE]: allowed.join(","),
          [SETTING_VARIABLE]: input.setting,
          [SETTINGS_VARIABLE]: settingsJson(input.setting),
          [PROXY_VARIABLE]: proxy.url,
          [PROXY_LOG_VARIABLE]: proxyLog,
          T3_SCENARIO_INHERIT_ENV: INHERITED.join(","),
          // e2e's own telemetry and update notice are the test tool's traffic, not BD Code's.
          E2E_TELEMETRY_DISABLED: "1",
        },
        extendEnv: false,
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      },
    ),
  );
  const exitCode = yield* child.exitCode;
  const analysis = yield* load({ hook: hookLog, proxy: proxyLog, setting: input.setting });
  const unreachable = REQUIRED_PROCESSES.filter(
    (required) => !analysis.processes.some((process) => process.entry.includes(required.entry)),
  ).map((required) => required.name);
  return {
    setting: input.setting,
    directory,
    exitCode,
    analysis,
    unreachable,
  } satisfies SessionResult;
}, Effect.scoped);

const verdict = (result: SessionResult): string => {
  const failed = failures(result.analysis).length;
  const problems = [
    failed > 0 ? `${failed} attempt(s) off the allow-list` : "",
    result.unreachable.length > 0
      ? `the hook did not reach ${result.unreachable.join(" or ")}`
      : "",
    result.exitCode !== 0 ? `the session itself exited with ${result.exitCode}` : "",
  ].filter((problem) => problem !== "");
  return problems.length === 0 ? "PASS" : `FAIL: ${problems.join("; ")}`;
};

export const report = (results: ReadonlyArray<SessionResult>): string =>
  results
    .map(
      (result) => `${stateLabel(result.setting)}: ${verdict(result)} (logs in ${result.directory})`,
    )
    .join("\n");

export class EgressSessionFailed extends Schema.TaggedError<EgressSessionFailed>()(
  "EgressSessionFailed",
  { message: Schema.String },
) {}

const ALL = "all" as const;

const sessionCommand = Command.make(
  "egress",
  {
    setting: Flag.Literals("setting", ["off", ...SETTING_NAMES, ALL]).pipe(
      Flag.withDescription(
        "Run the session with every setting off, with one setting on, or all of these (default).",
      ),
      Flag.withDefault(ALL),
    ),
    "log-dir": Flag.optional(
      Flag.String("log-dir").pipe(
        Flag.withDescription(
          "Where the logs go, one folder per setting; default: .t3/egress in the checkout.",
        ),
      ),
    ),
  },
  ({ setting, "log-dir": logDir }) =>
    Effect.gen(function* () {
      const root = yield* checkoutRoot;
      const path = yield* Path.Path;
      const directory = logDir._tag === "Some" ? logDir.value : path.join(root, ".t3", "egress");
      const settings: ReadonlyArray<Setting> =
        setting === ALL ? ["off", ...SETTING_NAMES] : [setting];
      const results: Array<SessionResult> = [];
      for (const each of settings) {
        const result = yield* session({ setting: each, directory });
        yield* Console.log(`\n=== ${stateLabel(each)}: ${verdict(result)} ===`);
        yield* Console.log(render(result.analysis, { root }));
        results.push(result);
      }
      yield* Console.log(`\nEgress session (${settings.length} run(s)):`);
      yield* Console.log(report(results));
      const failed = results.filter((result) => !verdict(result).startsWith("PASS"));
      if (failed.length > 0)
        return yield* new EgressSessionFailed({
          message: `${failed.length} of ${results.length} run(s) failed: ${report(failed)}`,
        });
    }),
);

if (import.meta.main) {
  Command.run(sessionCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
