import * as Credentials from "@bdcode/kit/push/credentials";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as CliError from "effect/cli/CliError";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import { Command, Flag } from "effect/cli";

import * as PushCredentialStore from "../bd/pushCredentialStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { expandHomePath } from "../os-jank.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { readServerSettingsFromDisk } from "../serverSettings.ts";
import { baseDirFlag, resolveCliAuthConfig } from "./config.ts";

export class PushSourceUnreadableError extends Schema.TaggedError<PushSourceUnreadableError>()(
  "PushSourceUnreadableError",
  { source: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Could not read ${this.source}. Give the path of a file this user can read, or - for standard input.`;
  }
}

/** A refused input, an unreadable file or an unusable store is an expected outcome: print its message, not a stack. */
const CredentialFailureSchema = Schema.Union([
  Credentials.PushCredentialInvalidError,
  Credentials.PushCredentialError,
  PushSourceUnreadableError,
]);
const toUserError = (error: { readonly message: string }) =>
  Effect.fail(new CliError.UserError({ cause: error, userMessage: error.message }));

interface PushRunInput {
  readonly credentials: Credentials.PushCredentials["Service"];
  readonly config: ServerConfig.ServerConfig["Service"];
}

/**
 * The credentials live in this environment's secret store, so the commands work whether or not its
 * server is running. The home is the one every command uses: `--base-dir`, else BDCODE_HOME, else
 * the default. The three credential failures leave as user messages, not stack traces.
 */
const runWithPushCredentials = Effect.fn("cli.push.runWithPushCredentials")(function* <
  A,
  E extends { readonly message: string },
  R,
>(baseDir: Option.Option<string>, run: (input: PushRunInput) => Effect.Effect<A, E, R>) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig({ baseDir }, logLevel);
  return yield* Credentials.PushCredentials.pipe(
    Effect.map((credentials) => ({ credentials, config })),
    Effect.flatMap(run),
    Effect.catchIf(Schema.is(CredentialFailureSchema), toUserError),
    Effect.provide(
      Credentials.layer.pipe(
        Layer.provide(PushCredentialStore.layer),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
      ),
    ),
  );
});

/** Key material comes from a file or from standard input, never from an argument: arguments are
 * visible in the process list and the shell history. */ const readSource = Effect.fn(
  "cli.push.readSource",
)(function* (source: string) {
  if (source === "-") {
    const stdio = yield* Stdio.Stdio;
    return yield* stdio.stdin.pipe(
      Stream.decodeText(),
      Stream.mkString,
      Effect.mapError(() => new PushSourceUnreadableError({ source: "standard input" })),
    );
  }
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(yield* expandHomePath(source.trim()))
    .pipe(Effect.mapError((cause) => new PushSourceUnreadableError({ source, cause })));
});

const describe = <Value>(
  result: Result.Result<Value | null, Credentials.PushCredentialError>,
  set: (value: Value) => string,
): string =>
  Result.isFailure(result)
    ? "unreadable (set it again)"
    : result.success === null
      ? "not set"
      : `set (${set(result.success)})`;

const apnsSetCommand = Command.make("set", {
  baseDir: baseDirFlag,
  keyFile: Flag.String("key-file").pipe(
    Flag.withDescription(
      "Path to the .p8 key Apple issued, or - to read it from standard input. The key is never taken as an argument value.",
    ),
  ),
  keyId: Flag.String("key-id").pipe(
    Flag.withDescription("The key's 10-character id, as Apple shows it on the key's page."),
  ),
  teamId: Flag.String("team-id").pipe(
    Flag.withDescription("Your 10-character Apple Developer team id."),
  ),
}).pipe(
  Command.withDescription(
    "Store the APNs signing key this environment signs its push notifications with for iPhones. It replaces any key stored before.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      // Read first: a path that cannot be read fails before the home is touched.
      const keyPem = yield* readSource(flags.keyFile);
      yield* runWithPushCredentials(flags.baseDir, ({ credentials }) =>
        Effect.gen(function* () {
          yield* credentials.setApns({ teamId: flags.teamId, keyId: flags.keyId, keyPem });
          yield* Console.log(
            `Stored the APNs key (key id ${flags.keyId}, team id ${flags.teamId}). Nothing is sent until Push notifications is on in Settings → Notifications.\n`,
          );
        }),
      );
    }),
  ),
);

const apnsClearCommand = Command.make("clear", { baseDir: baseDirFlag }).pipe(
  Command.withDescription(
    "Remove the stored APNs key. Nothing is sent to iPhones until one is stored again.",
  ),
  Command.withHandler((flags) =>
    runWithPushCredentials(flags.baseDir, ({ credentials }) =>
      Effect.gen(function* () {
        // Read before clearing, so the message says whether anything was stored; unreadable counts as stored.
        const before = yield* Effect.result(credentials.apns);
        yield* credentials.clearApns();
        const stored = Result.isFailure(before) || before.success !== null;
        yield* Console.log(
          stored
            ? "Cleared the APNs key. Nothing is sent to iPhones until one is stored again.\n"
            : "No APNs key was stored.\n",
        );
      }),
    ),
  ),
);

const fcmSetCommand = Command.make("set", {
  baseDir: baseDirFlag,
  serviceAccountFile: Flag.String("service-account-file").pipe(
    Flag.withDescription(
      "Path to a Firebase service-account key file (JSON), or - to read it from standard input.",
    ),
  ),
}).pipe(
  Command.withDescription(
    "Store the Firebase service account this environment sends push notifications with for Android phones. It replaces any stored before.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      // Read first: a path that cannot be read fails before the home is touched.
      const serviceAccountJson = yield* readSource(flags.serviceAccountFile);
      yield* runWithPushCredentials(flags.baseDir, ({ credentials }) =>
        Effect.gen(function* () {
          yield* credentials.setFcm(serviceAccountJson);
          yield* Console.log(
            "Stored the FCM service account. Nothing is sent until Push notifications is on in Settings → Notifications.\n",
          );
        }),
      );
    }),
  ),
);

const fcmClearCommand = Command.make("clear", { baseDir: baseDirFlag }).pipe(
  Command.withDescription(
    "Remove the stored Firebase service account. Nothing is sent to Android phones until one is stored again.",
  ),
  Command.withHandler((flags) =>
    runWithPushCredentials(flags.baseDir, ({ credentials }) =>
      Effect.gen(function* () {
        // Read before clearing, so the message says whether anything was stored; unreadable counts as stored.
        const before = yield* Effect.result(credentials.fcm);
        yield* credentials.clearFcm();
        const stored = Result.isFailure(before) || before.success !== null;
        yield* Console.log(
          stored
            ? "Cleared the FCM service account. Nothing is sent to Android phones until one is stored again.\n"
            : "No FCM service account was stored.\n",
        );
      }),
    ),
  ),
);

const apnsCommand = Command.make("apns").pipe(
  Command.withDescription("The APNs signing key, for iPhones."),
  Command.withSubcommands([apnsSetCommand, apnsClearCommand]),
);

const fcmCommand = Command.make("fcm").pipe(
  Command.withDescription("The Firebase service account, for Android phones."),
  Command.withSubcommands([fcmSetCommand, fcmClearCommand]),
);

const pushStatusCommand = Command.make("status", { baseDir: baseDirFlag }).pipe(
  Command.withDescription(
    "Show which push credentials are stored and whether Push notifications is on. No key material is shown.",
  ),
  Command.withHandler((flags) =>
    runWithPushCredentials(flags.baseDir, ({ credentials, config }) =>
      Effect.gen(function* () {
        const settings = yield* readServerSettingsFromDisk.pipe(
          Effect.provide(
            Layer.mergeAll(
              ServerConfig.layer(config),
              ManagedPolicy.layer.pipe(Layer.provide(ServerConfig.layer(config))),
            ),
          ),
        );
        const apns = yield* Effect.result(credentials.apns);
        const fcm = yield* Effect.result(credentials.fcm);
        yield* Console.log(
          [
            `APNs: ${describe(apns, (key) => `key id ${key.keyId}, team id ${key.teamId}`)}`,
            `FCM: ${describe(fcm, (account) => `project ${account.projectId}, service account ${account.clientEmail}`)}`,
            `Push notifications: ${settings.enablePushNotifications === true ? "on" : "off"}`,
          ].join("\n") + "\n",
        );
      }),
    ),
  ),
);

export const pushCommand = Command.make("push").pipe(
  Command.withDescription(
    "Store and inspect the keys this environment signs push notifications with. Values come from files on this machine and go straight into the server's secret store; nothing is printed or sent.",
  ),
  Command.withSubcommands([apnsCommand, fcmCommand, pushStatusCommand]),
);
