import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { COORDINATOR_SKILL, checkSkill, reviewedSkillText } from "../skillCheck.ts";
import {
  type KitArgs,
  type KitState,
  MARKER_FILE,
  type Step,
  type Verify,
  markerText,
  plan,
  profilePath,
} from "./plan.ts";

/** The kit stops here: a step failed, or could not be confirmed. Earlier steps stay done. */
export class KitStopped extends Schema.TaggedError<KitStopped>()("KitStopped", {
  message: Schema.String,
}) {}

export interface RunOptions {
  /** False prints each step and reads settings only. The default. */
  readonly apply: boolean;
  /** Standard input and output are a terminal, so an interactive Hermes step may run here. */
  readonly interactive: boolean;
  /** The environment every Hermes call starts from, before `HERMES_HOME` is set. */
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface RunResult {
  /** What the kit printed, in order. */
  readonly lines: ReadonlyArray<string>;
  /** Why it stopped, or null when every step went through. */
  readonly stopped: string | null;
}

type RunContext = ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path;

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** `HERMES_HOME` selects the root; a gateway URL would make the create happen on another machine. */
export const hermesEnv = (
  env: RunOptions["env"],
  hermesHome: string,
): Record<string, string | undefined> => {
  const rest: Record<string, string | undefined> = { ...env };
  delete rest["HERMES_TUI_GATEWAY_URL"];
  return { ...rest, HERMES_HOME: hermesHome };
};

/** A command line a person can paste. */
export const quote = (argv: ReadonlyArray<string>) =>
  argv.map((arg) => (/^[a-z0-9_./:@+=-]+$/iu.test(arg) ? arg : JSON.stringify(arg))).join(" ");

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

interface Spawned {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/** A file it could not read or write, or a process it could not start, stops the kit with the reason. */
const io = <A, R>(effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
  effect.pipe(
    Effect.mapError(
      (error) => new KitStopped({ message: `BD Code could not read, write or start: ${error}` }),
    ),
  );

const spawn = Effect.fn("bd.hermes.setup.spawn")(function* (
  command: string,
  argv: ReadonlyArray<string>,
  env: Record<string, string | undefined>,
  interactive: boolean,
): Effect.fn.Return<Spawned, KitStopped, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const stdio = (interactive ? "inherit" : "pipe") as "inherit" | "pipe";
  return yield* io(
    Effect.scoped(
      spawner
        .spawn(
          ChildProcess.make(command, [...argv], {
            env,
            stdin: stdio,
            stdout: stdio,
            stderr: stdio,
          }),
        )
        .pipe(
          Effect.flatMap((child) =>
            Effect.all([collect(child.stdout), collect(child.stderr), child.exitCode], {
              concurrency: "unbounded",
            }),
          ),
          Effect.map(([stdout, stderr, code]) => ({ stdout, stderr, exitCode: Number(code) })),
        ),
    ),
  );
});

export const run = Effect.fn("bd.hermes.setup.run")(function* (
  args: KitArgs,
  options: RunOptions,
): Effect.fn.Return<RunResult, KitStopped, RunContext> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lines: Array<string> = [];
  const say = (line: string) =>
    Effect.sync(() => {
      lines.push(line);
    });
  const env = hermesEnv(options.env, args.hermesHome);
  const dryRun = !options.apply;
  const profileDir = profilePath(args.hermesHome, args.profile);
  const hermesLine = (argv: ReadonlyArray<string>) => `${args.hermes} ${quote(argv)}`;
  const call = (argv: ReadonlyArray<string>, interactive = false) =>
    spawn(args.hermes, argv, env, interactive);
  const inProfile = (rest: ReadonlyArray<string>) => ["-p", args.profile, ...rest];

  const readSetting = Effect.fn("bd.hermes.setup.readSetting")(function* (key: string) {
    const result = yield* call(inProfile(["config", "get", key, "--json"]));
    if (result.exitCode !== 0) return null;
    return yield* decodeJson(result.stdout.trim()).pipe(Effect.orElseSucceed(() => null));
  });

  /** Reads only: the version, the profile folder and two settings. */
  const inspect = Effect.fn("bd.hermes.setup.inspect")(function* (): Effect.fn.Return<
    KitState,
    KitStopped,
    RunContext
  > {
    const version = yield* call(["--version"]);
    if (version.exitCode !== 0) {
      return yield* new KitStopped({
        message: `${hermesLine(["--version"])} exited with ${version.exitCode}: ${version.stderr.trim()}`,
      });
    }
    yield* say(version.stdout.trim().split("\n")[0] ?? "");
    if (!(yield* io(fs.exists(profileDir)))) {
      return { profile: "absent", bdcodeServerUrl: null, eventsPublicUrl: null };
    }
    if (!(yield* io(fs.exists(path.join(profileDir, MARKER_FILE))))) {
      return { profile: "foreign", bdcodeServerUrl: null, eventsPublicUrl: null };
    }
    const url = yield* readSetting("mcp_servers.bdcode.url");
    const publicUrl = yield* readSetting("platforms.webhook.extra.public_url");
    return {
      profile: "ours",
      bdcodeServerUrl: typeof url === "string" ? url : null,
      eventsPublicUrl:
        typeof publicUrl === "string" && /^https:\/\/\S+$/u.test(publicUrl) ? publicUrl : null,
    };
  });

  const verify = Effect.fn("bd.hermes.setup.verify")(function* (stepId: string, check: Verify) {
    const result = yield* call(inProfile(["config", "get", check.key, "--json"]));
    if (result.exitCode !== 0 || result.stdout.trim() !== check.equals) {
      return yield* new KitStopped({
        message: `Step ${stepId}: ${check.key} reads back as ${result.stdout.trim() || "(not set)"}, not ${check.equals}. Check it with: ${hermesLine(inProfile(["config", "get", check.key]))}. Edit the profile's config.yaml by hand if it is wrong, then run this kit again.`,
      });
    }
  });

  const one = Effect.fn("bd.hermes.setup.step")(function* (
    step: Step,
  ): Effect.fn.Return<void, KitStopped, RunContext> {
    switch (step.kind) {
      case "note":
        return yield* say(step.text);
      case "stop":
        if (dryRun) return yield* say(`would stop here: ${step.text}`);
        return yield* new KitStopped({ message: step.text });
      case "marker": {
        if (dryRun) return yield* say(`would write ${MARKER_FILE} into the profile`);
        return yield* io(
          fs.writeFileString(
            path.join(profileDir, MARKER_FILE),
            markerText(args.profile, args.hermesHome),
          ),
        );
      }
      case "install-skill": {
        const target = path.join(profileDir, "skills", COORDINATOR_SKILL, "SKILL.md");
        if (dryRun) return yield* say(`would copy the reviewed skill to ${target}`);
        yield* io(fs.makeDirectory(path.dirname(target), { recursive: true }));
        yield* io(fs.writeFileString(target, reviewedSkillText));
        const result = yield* checkSkill(profileDir).pipe(
          Effect.mapError((error) => new KitStopped({ message: `The installed skill: ${error}` })),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        );
        if (result.status !== "same") {
          return yield* new KitStopped({
            message: `Step ${step.id}: the installed skill reads back as ${result.status}.`,
          });
        }
        return;
      }
      case "hermes": {
        yield* say(`${dryRun ? "would run" : "running"}: ${hermesLine(step.call.argv)}`);
        if (dryRun) {
          return step.verify === undefined
            ? undefined
            : yield* say(
                `then check: ${hermesLine(inProfile(["config", "get", step.verify.key]))}`,
              );
        }
        if (step.interactive === true && !options.interactive) {
          return yield* new KitStopped({
            message: `Step ${step.id} needs a terminal. Run it yourself, then this kit again: ${hermesLine(step.call.argv)}`,
          });
        }
        const result = yield* call(step.call.argv, step.interactive === true);
        if (result.exitCode !== 0) {
          return yield* new KitStopped({
            message: `Step ${step.id} exited with ${result.exitCode}. ${result.stderr.trim()}`,
          });
        }
        if (step.verify !== undefined) yield* verify(step.id, step.verify);
        return;
      }
    }
  });

  const through = Effect.gen(function* () {
    const steps = yield* inspect().pipe(Effect.map((state) => plan(args, state).steps));
    yield* Effect.forEach(steps, one);
  });
  return yield* through.pipe(
    Effect.as({ lines, stopped: null }),
    Effect.catchTags({
      KitStopped: (error) =>
        Effect.succeed({ lines: [...lines, error.message], stopped: error.message }),
    }),
  );
});
