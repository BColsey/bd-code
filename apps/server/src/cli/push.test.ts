// @effect-diagnostics nodeBuiltinImport:off -- The fixtures are throwaway keys from node:crypto in a temporary home; no real credential is used.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as NodeEffectCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stdio from "effect/Stdio";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { Command } from "effect/cli";
import * as TestConsole from "effect/testing/TestConsole";

import { captureTelemetry } from "@bdcode/kit/push/testing";

import { cli } from "../binCli.ts";

const TEAM_ID = "A1B2C3D4E5";
const KEY_ID = "ABC123DEFG";

const pem = (key: NodeCrypto.KeyObject): string =>
  key.export({ type: "pkcs8", format: "pem" }).toString();
const p256 = pem(NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey);
const rsa = pem(NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey);
/** The base64 body of each PEM, which must never reach the output, a log or a span. */
const body = (key: string): string => key.split("\n")[1]!;
const KEY_BYTES = [body(p256), body(rsa)];

const serviceAccountJson = JSON.stringify({
  type: "service_account",
  project_id: "my-project",
  private_key_id: "0123456789abcdef0123",
  private_key: rsa,
  client_email: "sender@my-project.iam.gserviceaccount.com",
  client_id: "117000000000000000000",
  token_uri: "https://oauth2.googleapis.com/token",
});

interface Home {
  readonly root: string;
  readonly baseDir: string;
  /** Fixtures live outside the home, so a scan of the home sees only what the commands wrote. */
  readonly fixtures: string;
  /** Where a run without `--base-dir` would put things if it ignored BDCODE_HOME. */
  readonly defaultHome: string;
  readonly secretsDir: string;
  readonly apnsSecret: string;
  readonly fcmSecret: string;
  readonly settingsPath: string;
}

const makeHome = Effect.sync((): Home => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bdcode-push-cli-"));
  const baseDir = NodePath.join(root, "home");
  const fixtures = NodePath.join(root, "fixtures");
  NodeFS.mkdirSync(fixtures);
  const userdata = NodePath.join(baseDir, "userdata");
  return {
    root,
    baseDir,
    fixtures,
    defaultHome: NodePath.join(root, "default-home"),
    secretsDir: NodePath.join(userdata, "secrets"),
    apnsSecret: NodePath.join(userdata, "secrets", "push-apns-key.bin"),
    fcmSecret: NodePath.join(userdata, "secrets", "push-fcm-service-account.bin"),
    settingsPath: NodePath.join(userdata, "settings.json"),
  };
});

const removeHome = (home: Home) =>
  Effect.sync(() => NodeFS.rmSync(home.root, { recursive: true, force: true }));

/** Every regular file under a directory, with its text. */
const filesUnder = (
  directory: string,
): ReadonlyArray<{ readonly path: string; readonly text: string }> => {
  const out: Array<{ path: string; text: string }> = [];
  const walk = (current: string) => {
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const path = NodePath.join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push({ path, text: NodeFS.readFileSync(path, "utf8") });
    }
  };
  if (NodeFS.existsSync(directory)) walk(directory);
  return out;
};

const writeFixture = (home: Home, name: string, text: string) => {
  const path = NodePath.join(home.fixtures, name);
  NodeFS.writeFileSync(path, text);
  return path;
};

interface Output {
  /** What this run printed to stdout and stderr. */
  readonly log: ReadonlyArray<string>;
  readonly error: ReadonlyArray<string>;
}

const lines = Effect.map(
  Effect.all([TestConsole.logLines, TestConsole.errorLines]),
  ([log, error]) => [log.map(String), error.map(String)] as const,
);

/** Runs the real CLI against a temporary home; stdout, stderr, logs and spans are captured. */
const makeHarness = () => {
  const telemetry = captureTelemetry();
  const layerCli = Layer.mergeAll(
    NodeServices.layer,
    NodeEffectCrypto.layer,
    NetService.layer,
    TestConsole.layer,
    telemetry.layer,
  );
  const run = (
    args: ReadonlyArray<string>,
    options: { readonly stdin?: string; readonly env?: Record<string, string> } = {},
  ) =>
    Effect.gen(function* () {
      const before = yield* lines;
      yield* Command.runWith(cli, { version: "0.0.0" })(args).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerCli,
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} })),
            // A run without --base-dir resolves BDCODE_HOME; a stray default would land here.
            Layer.succeed(HostProcess.HomeDirectory, "<no-default-home>"),
            ...(options.stdin === undefined
              ? []
              : [
                  Stdio.layerTest({
                    stdin: Stream.make(new TextEncoder().encode(options.stdin)),
                  }),
                ]),
          ),
        ),
      );
      const after = yield* lines;
      return {
        log: after[0].slice(before[0].length),
        error: after[1].slice(before[1].length),
      };
    });
  return {
    run,
    /** Everything logged so far, for a run that failed and printed nothing. */
    logLinesSoFar: Effect.map(lines, (current) => current[0]),
    errorLinesSoFar: Effect.map(lines, (current) => current[1]),
    /** Everything the loggers and spans recorded. */
    recorded: telemetry.recorded,
  };
};

type Harness = ReturnType<typeof makeHarness>;

const apnsSetArgs = (
  home: Home,
  keyFile: string,
  overrides: Partial<Record<"keyId" | "teamId", string>> = {},
) => [
  "push",
  "apns",
  "set",
  "--key-file",
  keyFile,
  "--key-id",
  overrides.keyId ?? KEY_ID,
  "--team-id",
  overrides.teamId ?? TEAM_ID,
  "--base-dir",
  home.baseDir,
];

const status = (harness: Harness, home: Home) =>
  harness.run(["push", "status", "--base-dir", home.baseDir]);

describe("bdcode push", () => {
  it.effect("takes key material only from a file or standard input: no flag carries a value", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      const flagsOf = (output: Output) => {
        const text = NodeUtil.stripVTControlCharacters(output.log.join("\n"));
        const section = text.slice(text.indexOf("\nFLAGS\n"), text.indexOf("\nGLOBAL FLAGS\n"));
        return [...section.matchAll(/^\s{2}(--[a-z-]+)/gm)].map((match) => match[1]).toSorted();
      };
      // Help is printed and the run ends with the help error, as the real binary handles it.
      const apns = yield* Effect.result(harness.run(["push", "apns", "set", "--help"]));
      const fcm = yield* Effect.result(harness.run(["push", "fcm", "set", "--help"]));
      assert.deepStrictEqual(
        [apns, fcm].map((result) =>
          Result.isSuccess(result) ? flagsOf(result.success) : "no help",
        ),
        [
          ["--base-dir", "--key-file", "--key-id", "--team-id"],
          ["--base-dir", "--service-account-file"],
        ],
      );
    }),
  );

  it.effect("set, status, clear and status again", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* Effect.addFinalizer(() => removeHome(home));
      const harness = makeHarness();
      const keyFile = writeFixture(home, "AuthKey.p8", p256);

      assert.deepStrictEqual((yield* harness.run(apnsSetArgs(home, keyFile))).log, [
        `Stored the APNs key (key id ${KEY_ID}, team id ${TEAM_ID}). Nothing is sent until Push notifications is on in Settings → Notifications.\n`,
      ]);
      assert.deepStrictEqual((yield* status(harness, home)).log, [
        `APNs: set (key id ${KEY_ID}, team id ${TEAM_ID})\nFCM: not set\nPush notifications: off\n`,
      ]);

      // The service account comes from standard input.
      assert.deepStrictEqual(
        (yield* harness.run(
          ["push", "fcm", "set", "--service-account-file", "-", "--base-dir", home.baseDir],
          {
            stdin: serviceAccountJson,
          },
        )).log,
        [
          "Stored the FCM service account. Nothing is sent until Push notifications is on in Settings → Notifications.\n",
        ],
      );
      assert.deepStrictEqual((yield* status(harness, home)).log, [
        `APNs: set (key id ${KEY_ID}, team id ${TEAM_ID})\nFCM: set (project my-project, service account sender@my-project.iam.gserviceaccount.com)\nPush notifications: off\n`,
      ]);

      const cleared = yield* Effect.all([
        harness.run(["push", "apns", "clear", "--base-dir", home.baseDir]),
        harness.run(["push", "fcm", "clear", "--base-dir", home.baseDir]),
      ]);
      assert.deepStrictEqual(
        cleared.flatMap((output) => output.log),
        [
          "Cleared the APNs key. Nothing is sent to iPhones until one is stored again.\n",
          "Cleared the FCM service account. Nothing is sent to Android phones until one is stored again.\n",
        ],
      );
      assert.deepStrictEqual((yield* status(harness, home)).log, [
        "APNs: not set\nFCM: not set\nPush notifications: off\n",
      ]);
      assert.equal(NodeFS.existsSync(home.apnsSecret), false);
      assert.equal(NodeFS.existsSync(home.fcmSecret), false);
      assert.deepStrictEqual(
        (yield* harness.run(["push", "apns", "clear", "--base-dir", home.baseDir])).log,
        ["No APNs key was stored.\n"],
      );
      assert.deepStrictEqual(yield* harness.errorLinesSoFar, []);
      for (const bytes of KEY_BYTES) assert.notInclude(harness.recorded(), bytes);
    }),
  );

  it.effect("stores the key only in the secret store, with the store's permissions", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* Effect.addFinalizer(() => removeHome(home));
      const harness = makeHarness();
      const keyFile = writeFixture(home, "AuthKey.p8", p256);
      yield* harness.run(apnsSetArgs(home, keyFile));

      const stored = JSON.parse(NodeFS.readFileSync(home.apnsSecret, "utf8")) as Record<
        string,
        string
      >;
      assert.deepStrictEqual(Object.keys(stored).toSorted(), ["keyId", "privateKey", "teamId"]);
      assert.strictEqual(stored.teamId, TEAM_ID);
      assert.strictEqual(stored.keyId, KEY_ID);
      assert.strictEqual(stored.privateKey, p256);
      if (HostProcess.Platform.defaultValue() !== "win32") {
        assert.strictEqual(NodeFS.statSync(home.apnsSecret).mode & 0o777, 0o600);
        assert.strictEqual(NodeFS.statSync(home.secretsDir).mode & 0o777, 0o700);
      }

      // Nothing else in the home holds the key: not settings.json, not a database, not a log.
      for (const file of filesUnder(home.baseDir)) {
        if (file.path === home.apnsSecret) continue;
        assert.notInclude(file.text, body(p256), file.path);
      }
      assert.equal(
        NodeFS.existsSync(NodePath.join(home.baseDir, "userdata", "statev2.sqlite")),
        false,
      );
      const settings = NodeFS.existsSync(home.settingsPath)
        ? (JSON.parse(NodeFS.readFileSync(home.settingsPath, "utf8")) as Record<string, unknown>)
        : {};
      assert.equal(
        Object.keys(settings).some((key) => /push|apns|fcm/i.test(key)),
        false,
      );

      yield* harness.run(["push", "apns", "clear", "--base-dir", home.baseDir]);
      for (const file of filesUnder(home.baseDir))
        assert.notInclude(file.text, body(p256), file.path);
    }),
  );

  it.effect.each([
    {
      name: "an RSA key where the P-256 key should be",
      fixture: rsa,
      overrides: {},
      message: "must hold an EC P-256 private key",
    },
    {
      name: "a key id that is not Apple's shape",
      fixture: p256,
      overrides: { keyId: "abc" },
      message: "key id must be 10 upper-case letters and digits",
    },
    {
      name: "a team id that is not Apple's shape",
      fixture: p256,
      overrides: { teamId: "A1B2C3D4E5X" },
      message: "team id must be 10 upper-case letters and digits",
    },
  ] as const)("refuses $name: stores nothing and says what is wrong without the key", (refused) =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* Effect.addFinalizer(() => removeHome(home));
      const harness = makeHarness();
      const keyFile = writeFixture(home, "AuthKey.p8", refused.fixture);
      const failure = yield* harness
        .run(apnsSetArgs(home, keyFile, refused.overrides))
        .pipe(Effect.flip);
      assert.include(String(failure), refused.message);
      assert.equal(NodeFS.existsSync(home.apnsSecret), false);
      assert.deepStrictEqual(yield* harness.logLinesSoFar, []);
      const text = [
        String(failure),
        harness.recorded(),
        (yield* harness.errorLinesSoFar).join("\n"),
      ].join("\n");
      for (const bytes of KEY_BYTES) assert.notInclude(text, bytes);
    }),
  );

  it.effect(
    "refuses a service account whose key is not RSA, a file that is not one, and a missing file",
    () =>
      Effect.gen(function* () {
        const home = yield* makeHome;
        yield* Effect.addFinalizer(() => removeHome(home));
        const harness = makeHarness();
        const ecKeyFile = writeFixture(
          home,
          "ec.json",
          JSON.stringify({
            project_id: "my-project",
            client_email: "sender@my-project.iam.gserviceaccount.com",
            private_key: p256,
          }),
        );
        const notJson = writeFixture(home, "not-json.json", "not json");
        const missing = NodePath.join(home.fixtures, "missing.json");
        const fcmSet = (file: string) => [
          "push",
          "fcm",
          "set",
          "--service-account-file",
          file,
          "--base-dir",
          home.baseDir,
        ];
        const failures = yield* Effect.forEach([ecKeyFile, notJson, missing], (file) =>
          harness.run(fcmSet(file)).pipe(Effect.flip),
        );
        assert.include(String(failures[0]), "private_key is not an RSA key");
        assert.include(String(failures[1]), "not a Google service-account key file");
        assert.include(String(failures[2]), `Could not read ${missing}`);
        assert.equal(NodeFS.existsSync(home.fcmSecret), false);
        assert.deepStrictEqual(yield* harness.logLinesSoFar, []);
        const text = [
          ...failures.map(String),
          harness.recorded(),
          (yield* harness.errorLinesSoFar).join("\n"),
        ].join("\n");
        for (const bytes of KEY_BYTES) assert.notInclude(text, bytes);
      }),
  );

  it.effect("setting a key does not turn push on, and status says whether it is on", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* Effect.addFinalizer(() => removeHome(home));
      const harness = makeHarness();
      const keyFile = writeFixture(home, "AuthKey.p8", p256);
      NodeFS.mkdirSync(NodePath.dirname(home.settingsPath), { recursive: true });
      const before = `${JSON.stringify({ enableProviderUpdateChecks: false, enablePushNotifications: true }, null, 2)}\n`;
      NodeFS.writeFileSync(home.settingsPath, before);

      yield* harness.run(apnsSetArgs(home, keyFile));
      assert.include((yield* status(harness, home)).log.join("\n"), "Push notifications: on");
      assert.strictEqual(NodeFS.readFileSync(home.settingsPath, "utf8"), before);

      NodeFS.writeFileSync(
        home.settingsPath,
        `${JSON.stringify({ enablePushNotifications: false })}\n`,
      );
      assert.include((yield* status(harness, home)).log.join("\n"), "Push notifications: off");
    }),
  );

  it.effect("resolves the home from BDCODE_HOME when no --base-dir is given", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* Effect.addFinalizer(() => removeHome(home));
      const harness = makeHarness();
      const keyFile = writeFixture(home, "AuthKey.p8", p256);
      yield* harness.run(
        ["push", "apns", "set", "--key-file", keyFile, "--key-id", KEY_ID, "--team-id", TEAM_ID],
        {
          env: { BDCODE_HOME: home.baseDir },
        },
      );
      assert.equal(NodeFS.existsSync(home.apnsSecret), true);
      assert.deepStrictEqual(
        (yield* harness.run(["push", "status"], { env: { BDCODE_HOME: home.baseDir } })).log,
        [
          `APNs: set (key id ${KEY_ID}, team id ${TEAM_ID})\nFCM: not set\nPush notifications: off\n`,
        ],
      );
    }),
  );

  it.effect(
    "status names a credential it cannot read without printing it, and clear removes it",
    () =>
      Effect.gen(function* () {
        const home = yield* makeHome;
        yield* Effect.addFinalizer(() => removeHome(home));
        const harness = makeHarness();
        NodeFS.mkdirSync(home.secretsDir, { recursive: true, mode: 0o700 });
        const garbage = `not what set wrote ${"x".repeat(40)}`;
        NodeFS.writeFileSync(home.apnsSecret, garbage, { mode: 0o600 });
        assert.deepStrictEqual((yield* status(harness, home)).log, [
          "APNs: unreadable (set it again)\nFCM: not set\nPush notifications: off\n",
        ]);
        assert.notInclude(harness.recorded(), garbage);
        assert.deepStrictEqual(
          (yield* harness.run(["push", "apns", "clear", "--base-dir", home.baseDir])).log,
          ["Cleared the APNs key. Nothing is sent to iPhones until one is stored again.\n"],
        );
        assert.equal(NodeFS.existsSync(home.apnsSecret), false);
      }),
  );

  it.effect(
    "a store that cannot be written says the provider and the operation, nothing of the key",
    () =>
      Effect.gen(function* () {
        const home = yield* makeHome;
        yield* Effect.addFinalizer(() => removeHome(home));
        const harness = makeHarness();
        // A directory where the secret should be: the store's rename onto it fails.
        NodeFS.mkdirSync(home.apnsSecret, { recursive: true });
        const keyFile = writeFixture(home, "AuthKey.p8", p256);
        const failure = yield* harness.run(apnsSetArgs(home, keyFile)).pipe(Effect.flip);
        assert.include(String(failure), "Failed to write the apns push credentials");
        const text = [
          String(failure),
          harness.recorded(),
          (yield* harness.errorLinesSoFar).join("\n"),
        ].join("\n");
        for (const bytes of KEY_BYTES) assert.notInclude(text, bytes);
      }),
  );
});
