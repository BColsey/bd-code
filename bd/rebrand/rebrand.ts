import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { BD_IDENTITY as id } from "./identity.ts";

/**
 * Rewrites the upstream product name and identity to BD Code's. Idempotent: run it on a fresh
 * checkout and again after every upstream merge (`node bd/rebrand/rebrand.ts`, `--check` to
 * verify). Every identity edit is an exact anchor, so an upstream change that moves one fails the
 * run and names the file instead of being skipped.
 */

/** Files that keep upstream's names: legal text, attribution and this tool's own inputs. */
const KEEP_UPSTREAM_NAMES = [
  "LICENSE",
  "TRADEMARK.md",
  "MIA_CHANGELOG.md",
  "README.md",
  "AGENTS.md",
  "third-party-licenses.config.json",
  "pnpm-lock.yaml",
  "bd/",
  ".repos/",
  "third-party-licenses/",
];

interface Anchor {
  readonly file: string;
  readonly from: string;
  readonly to: string;
}

interface Sweep {
  readonly scope: readonly string[];
  readonly from: string;
  readonly to: string;
}

const lines = (...parts: string[]) => parts.join("\n");
const inFiles = (files: readonly string[], from: string, to: string): Anchor[] =>
  files.map((file) => ({ file, from, to }));

const UNINSTALL_FILES = [
  "apps/desktop/src/app/DesktopUninstall.ts",
  "apps/server/src/cli/uninstall.ts",
];
// Only names BD Code itself creates. T3 Code and M3 Code keep their own profiles, caches and
// services when BD Code is uninstalled beside them.
const UNINSTALL_LISTS: Anchor[] = [
  ...inFiles(
    UNINSTALL_FILES,
    lines(
      "const APP_DATA_PROFILE_NAMES = [",
      '  "t3code-v2",',
      '  "t3code-dev",',
      '  "t3code",',
      '  "M3 Code",',
      '  "M3 Code (Beta)",',
      '  "M3 Code (Nightly)",',
      '  "M3 Code (Dev)",',
      '  "T3 Code (Alpha)",',
      '  "T3 Code (Dev)",',
      "] as const;",
    ),
    lines(
      "const APP_DATA_PROFILE_NAMES = [",
      `  "${id.cliBinary}",`,
      `  "${id.cliBinary}-dev",`,
      `  "${id.productName}",`,
      `  "${id.productName} (Beta)",`,
      `  "${id.productName} (Nightly)",`,
      `  "${id.productName} (Dev)",`,
      "] as const;",
    ),
  ),
  ...inFiles(
    UNINSTALL_FILES,
    lines(
      "const MAC_CACHE_NAMES = [",
      '  "com.m3code.m3code",',
      '  "com.m3code.m3code.ShipIt",',
      '  "M3 Code",',
      '  "M3 Code (Beta)",',
      '  "M3 Code (Nightly)",',
      '  "M3 Code (Dev)",',
      '  "com.t3tools.t3code",',
      '  "com.t3tools.t3code.ShipIt",',
      "] as const;",
    ),
    lines(
      "const MAC_CACHE_NAMES = [",
      `  "${id.appId}",`,
      `  "${id.productName}",`,
      `  "${id.productName} (Beta)",`,
      `  "${id.productName} (Nightly)",`,
      `  "${id.productName} (Dev)",`,
      "] as const;",
    ),
  ),
  ...inFiles(
    UNINSTALL_FILES,
    lines(
      "const MAC_PREFERENCE_FILES = [",
      '  "com.m3code.m3code.plist",',
      '  "com.m3code.m3code.helper.plist",',
      '  "com.t3tools.t3code.plist",',
      "] as const;",
    ),
    lines(
      "const MAC_PREFERENCE_FILES = [",
      `  "${id.appId}.plist",`,
      `  "${id.appId}.helper.plist",`,
      "] as const;",
    ),
  ),
  ...inFiles(
    UNINSTALL_FILES,
    lines(
      "const MAC_SAVED_STATE_DIRS = [",
      '  "com.m3code.m3code.savedState",',
      '  "com.t3tools.t3code.savedState",',
      "] as const;",
    ),
    `const MAC_SAVED_STATE_DIRS = ["${id.appId}.savedState"] as const;`,
  ),
  ...inFiles(
    UNINSTALL_FILES,
    lines(
      "const MAC_LOG_DIRS = [",
      '  "M3 Code",',
      '  "M3 Code (Beta)",',
      '  "M3 Code (Nightly)",',
      '  "M3 Code (Dev)",',
      '  "t3code-v2",',
      "] as const;",
    ),
    lines(
      "const MAC_LOG_DIRS = [",
      `  "${id.productName}",`,
      `  "${id.productName} (Beta)",`,
      `  "${id.productName} (Nightly)",`,
      `  "${id.productName} (Dev)",`,
      `  "${id.cliBinary}",`,
      "] as const;",
    ),
  ),
  ...inFiles(
    UNINSTALL_FILES,
    'const MAC_BUNDLE_STORAGE_IDS = ["com.m3code.m3code", "com.t3tools.t3code"] as const;',
    `const MAC_BUNDLE_STORAGE_IDS = ["${id.appId}"] as const;`,
  ),
  ...inFiles(
    UNINSTALL_FILES,
    'const LINUX_CACHE_NAMES = ["m3code", "M3 Code", "t3code", "t3code-v2"] as const;',
    `const LINUX_CACHE_NAMES = ["${id.cliBinary}", "${id.productName}"] as const;`,
  ),
  ...inFiles(
    UNINSTALL_FILES,
    lines(
      "const WINDOWS_LOCAL_APP_DATA_NAMES = [",
      '  "M3 Code",',
      '  "m3code-updater",',
      '  "t3code-updater",',
      '  "Programs\\\\M3 Code",',
      "] as const;",
    ),
    lines(
      "const WINDOWS_LOCAL_APP_DATA_NAMES = [",
      `  "${id.productName}",`,
      `  "Programs\\\\${id.productName}",`,
      "] as const;",
    ),
  ),
];

const ANCHORS: Anchor[] = [
  ...UNINSTALL_LISTS,

  // The desktop app never adopts T3 Code's or M3 Code's Chromium profile.
  {
    file: "apps/desktop/src/app/DesktopUserData.ts",
    from: lines(
      "    const names = input.isDevelopment",
      '      ? { current: "t3code-dev", legacy: "T3 Code (Dev)" }',
      '      : { current: "t3code-v2", legacy: "T3 Code (Alpha)" };',
    ),
    to: lines(
      "    // BD Code has no earlier profile to adopt, so `legacy` names the current directory.",
      "    const names = input.isDevelopment",
      `      ? { current: "${id.cliBinary}-dev", legacy: "${id.cliBinary}-dev" }`,
      `      : { current: "${id.cliBinary}", legacy: "${id.cliBinary}" };`,
    ),
  },
  {
    file: "apps/desktop/src/app/DesktopUserData.ts",
    from: '      : path.join(input.appDataDirectory, "t3code", "Local State");',
    to: `      : path.join(input.appDataDirectory, "${id.cliBinary}", "Local State");`,
  },

  // Linux service and desktop-entry names.
  {
    file: "apps/desktop/src/app/DesktopUninstall.ts",
    from: lines(
      "const MAC_LAUNCH_AGENT_LABELS = [",
      '  "com.m3code.m3code.service",',
      '  "com.t3tools.t3code.service",',
      "] as const;",
    ),
    to: `const MAC_LAUNCH_AGENT_LABELS = ["${id.appId}.service"] as const;`,
  },
  {
    file: "apps/desktop/src/app/DesktopUninstall.ts",
    from: 'const LINUX_SYSTEMD_UNITS = ["m3code.service", "t3code.service"] as const;',
    to: `const LINUX_SYSTEMD_UNITS = ["${id.cliBinary}.service"] as const;`,
  },
  {
    file: "apps/desktop/src/app/DesktopUninstall.ts",
    from: lines(
      '      path.join(input.linuxApplicationsDir, "m3code-url-handler.desktop"),',
      '      path.join(input.linuxApplicationsDir, "t3code-url-handler.desktop"),',
    ),
    to: `      path.join(input.linuxApplicationsDir, "${id.cliBinary}-url-handler.desktop"),`,
  },
  {
    file: "apps/desktop/src/app/DesktopUninstall.ts",
    from: '      if (base.includes("m3 code") || base.includes("m3code") || base.includes("t3 code")) {',
    to: `      if (base.includes("${id.productName.toLowerCase()}") || base.includes("${id.cliBinary}")) {`,
  },
  {
    file: "apps/server/src/cli/uninstall.ts",
    from: lines(
      "const DESKTOP_CLI_SHIM_MARKERS = [",
      '  "Written by M3 Code: runs the desktop app\'s bundled t3 CLI.",',
      '  "Written by T3 Code: runs the desktop app\'s bundled t3 CLI.",',
      "] as const;",
    ),
    to: `const DESKTOP_CLI_SHIM_MARKERS = ["Written by ${id.productName}: runs the desktop app's bundled ${id.cliBinary} CLI."] as const;`,
  },

  // Desktop package identity.
  {
    file: "scripts/build-desktop-artifact.ts",
    from: 'const DESKTOP_APP_ID = "com.t3tools.t3code";',
    to: `const DESKTOP_APP_ID = "${id.appId}";`,
  },
  {
    file: "packages/shared/src/cliRelease.ts",
    from: 'const CLI_RELEASE_REPOSITORY = "MiaAI-Lab/m3code";',
    to: `const CLI_RELEASE_REPOSITORY = "${id.releasesRepository}";`,
  },

  // The Windows installer asks the user to close a running copy of this app, not of another one.
  {
    file: "apps/desktop/resources/installer.nsh",
    from: lines(
      '      ${If} $1 == "T3 Code (Alpha)"',
      '      ${OrIf} $1 == "T3 Code (Beta)"',
      '      ${OrIf} $1 == "T3 Code (Nightly)"',
    ),
    to: lines(
      '      ${If} $1 == "' + id.productName + ' (Beta)"',
      '      ${OrIf} $1 == "' + id.productName + ' (Nightly)"',
      '      ${OrIf} $1 == "' + id.productName + ' (Dev)"',
    ),
  },
  {
    file: "apps/desktop/resources/installer.nsh",
    from: "Where-Object { $$_ -in 'T3 Code (Alpha)', 'T3 Code (Beta)', 'T3 Code (Nightly)' }",
    to: `Where-Object { $$_ -in '${id.productName} (Beta)', '${id.productName} (Nightly)', '${id.productName} (Dev)' }`,
  },
  {
    file: "scripts/build-desktop-artifact.ts",
    from: '          StartupWMClass: "com.t3tools.T3Code",',
    to: `          StartupWMClass: "${id.linuxDesktopStem}",`,
  },
  {
    file: "scripts/build-desktop-artifact.ts",
    from: '      executableName: "t3code",',
    to: `      executableName: "${id.cliBinary}",`,
  },
  {
    file: "scripts/build-desktop-artifact.ts",
    from: "/usr/share/doc/t3code/copyright",
    to: `/usr/share/doc/${id.cliBinary}/copyright`,
  },
  {
    file: "apps/desktop/resources/linux/io.github.bcolsey.bdcode.metainfo.xml",
    from: '<developer id="com.t3tools">',
    to: '<developer id="io.github.bcolsey">',
  },

  // Link schemes, bundle ids and desktop entry names.
  ...inFiles(
    ["apps/desktop/src/electron/ElectronProtocol.ts"],
    'const DESKTOP_PRODUCTION_SCHEME = "t3code";',
    `const DESKTOP_PRODUCTION_SCHEME = "${id.urlScheme}";`,
  ),
  ...inFiles(
    ["apps/desktop/src/electron/ElectronProtocol.ts"],
    'const DESKTOP_DEVELOPMENT_SCHEME = "t3code-dev";',
    `const DESKTOP_DEVELOPMENT_SCHEME = "${id.devUrlScheme}";`,
  ),
  {
    file: "apps/desktop/scripts/electron-launcher.mjs",
    from: lines(
      "const APP_BUNDLE_ID = isDevelopment",
      '  ? `com.t3tools.t3code.dev.${devBundleIdSuffix || "local"}`',
      '  : "com.t3tools.t3code";',
    ),
    to: lines(
      "const APP_BUNDLE_ID = isDevelopment",
      `  ? \`${id.appId}.dev.\${devBundleIdSuffix || "local"}\``,
      `  : "${id.appId}";`,
    ),
  },
  {
    file: "apps/desktop/scripts/electron-launcher.mjs",
    from: 'const APP_PROTOCOL_SCHEMES = isDevelopment ? ["t3code-dev"] : ["t3code"];',
    to: `const APP_PROTOCOL_SCHEMES = isDevelopment ? ["${id.devUrlScheme}"] : ["${id.urlScheme}"];`,
  },
  {
    file: "apps/desktop/src/app/DesktopEnvironment.ts",
    from: '      isDevelopment ? "com.t3tools.t3code.dev" : "com.t3tools.t3code",',
    to: `      isDevelopment ? "${id.appId}.dev" : "${id.appId}",`,
  },
  {
    file: "apps/desktop/src/app/DesktopEarlyElectronStartup.ts",
    from: '  isDevelopment ? "com.t3tools.T3Code.Development.desktop" : "com.t3tools.T3Code.desktop";',
    to: `  isDevelopment ? "${id.linuxDesktopStem}.Development.desktop" : "${id.linuxDesktopStem}.desktop";`,
  },
  {
    file: "apps/desktop/src/snapShot/KdeSnapShot.ts",
    from: 'const DESKTOP_FILE = "com.t3tools.T3Code.KdeCapture.desktop";',
    to: `const DESKTOP_FILE = "${id.linuxDesktopStem}.KdeCapture.desktop";`,
  },
  ...inFiles(
    ["apps/server/src/httpCors.ts"],
    'export const DESKTOP_RENDERER_ORIGINS = ["t3code://app", "t3code-dev://app"] as const;',
    'export const DESKTOP_RENDERER_ORIGINS = ["bdcode://app", "bdcode-dev://app"] as const;',
  ),

  // Mobile identity. Signing and associated domains stay T3's until milestone 7.
  {
    file: "apps/mobile/app.config.ts",
    from: '    scheme: "t3code-dev",',
    to: `    scheme: "${id.devUrlScheme}",`,
  },
  {
    file: "apps/mobile/app.config.ts",
    from: '    scheme: "t3code-preview",',
    to: `    scheme: "${id.previewUrlScheme}",`,
  },
  {
    file: "apps/mobile/app.config.ts",
    from: '    scheme: "t3code",',
    to: `    scheme: "${id.urlScheme}",`,
  },
  {
    file: "apps/mobile/app.config.ts",
    from: '  slug: "t3-code",',
    to: `  slug: "${id.mobileSlug}",`,
  },

  // Links out of the app.
  {
    file: "apps/web/src/branding.ts",
    from: 'export const DESKTOP_DOWNLOAD_URL = "https://t3.codes/download";',
    to: `export const DESKTOP_DOWNLOAD_URL = "https://github.com/${id.releasesRepository}/releases";`,
  },
  {
    file: "apps/web/src/branding.ts",
    from: 'export const MOBILE_APP_URL = "https://t3.codes/mobile";',
    to: `export const MOBILE_APP_URL = "https://github.com/${id.releasesRepository}/releases";`,
  },
  {
    file: "apps/desktop/src/app/DesktopStartupRecovery.ts",
    from: 'const RELEASES_URL = "https://github.com/pingdotgg/t3code/releases";',
    to: `const RELEASES_URL = "https://github.com/${id.releasesRepository}/releases";`,
  },

  // Data folder. Internal names and the T3CODE_* variables are left alone.
  {
    file: "apps/server/src/os-jank.ts",
    from: '    return join(yield* HostProcess.HomeDirectory, ".t3");',
    to: `    return join(yield* HostProcess.HomeDirectory, "${id.dataDir}");`,
  },
  {
    file: "apps/server/src/cli/browser.ts",
    from: "/** Under sudo, an unspecified home uses the invoking user's ~/.t3. */",
    to: `/** Under sudo, an unspecified home uses the invoking user's ~/${id.dataDir}. */`,
  },
  {
    file: "apps/server/src/cli/browser.ts",
    from: '  return home ? path.join(home, ".t3") : yield* resolveBaseDir(undefined);',
    to: `  return home ? path.join(home, "${id.dataDir}") : yield* resolveBaseDir(undefined);`,
  },
  {
    file: "packages/shared/src/devHome.ts",
    from: "/** Worktrees use isolated .t3 state; ambient T3CODE_HOME could otherwise select the live userdata database. */",
    to: `/** Worktrees use isolated ${id.dataDir} state; ambient ${id.homeEnv} could otherwise select the live userdata database. */`,
  },
  {
    file: "packages/shared/src/devHome.ts",
    from: '  return path.join(worktreePath, ".t3");',
    to: `  return path.join(worktreePath, "${id.dataDir}");`,
  },
  {
    file: "apps/desktop/src/app/DesktopStatePaths.ts",
    from: '    input.joinPath(input.homeDirectory, ".t3"),',
    to: `    input.joinPath(input.homeDirectory, "${id.dataDir}"),`,
  },
  {
    file: "apps/server/src/device/SshDeviceHost.ts",
    from: '        `cd "$HOME/.t3/device/hosts/${owner}" && exec ${[command, ...args].map(quoteRemoteArg).join(" ")}`',
    to: `        \`cd "$HOME/${id.dataDir}/device/hosts/\${owner}" && exec \${[command, ...args].map(quoteRemoteArg).join(" ")}\``,
  },
  {
    file: "apps/server/src/project/AgentSessionScanner.ts",
    from: '    normalized.includes("/.t3/worktrees/")',
    to: `    normalized.includes("/${id.dataDir}/worktrees/")`,
  },
  {
    file: "apps/desktop/src/wsl/DesktopWslEnvironment.ts",
    from: `    ? 'runtime_parent="$HOME/.t3/wsl-runtime"'`,
    to: `    ? 'runtime_parent="$HOME/${id.dataDir}/wsl-runtime"'`,
  },

  // Checkpoint commits carry the product name.
  ...inFiles(
    ["apps/server/src/vcs/GitVcsDriver.ts"],
    '    GIT_AUTHOR_NAME: "T3 Code",',
    `    GIT_AUTHOR_NAME: "${id.gitIdentity.name}",`,
  ),
  ...inFiles(
    ["apps/server/src/vcs/GitVcsDriver.ts"],
    '    GIT_COMMITTER_NAME: "T3 Code",',
    `    GIT_COMMITTER_NAME: "${id.gitIdentity.name}",`,
  ),

  // Visible "T3 Code" strings. Factual comments about upstream keep the name.
  {
    file: "apps/web/src/components/workflows/WorkflowsPage.tsx",
    from: '$context: "a T3 Code server to pick"',
    to: `$context: "a ${id.productName} server to pick"`,
  },
];

/** Token replacements limited to files where every occurrence is identity. */
const SWEEPS: Sweep[] = [
  {
    scope: ["apps/desktop/", "scripts/build-desktop-artifact.ts"],
    from: "com.t3tools.t3code",
    to: id.appId,
  },
  {
    scope: ["apps/desktop/", "scripts/build-desktop-artifact.ts"],
    from: "com.t3tools.T3Code",
    to: id.linuxDesktopStem,
  },
  {
    scope: ["apps/mobile/app.config.ts", "apps/mobile/app.config.test.ts"],
    from: "com.m3tools.m3code",
    to: id.appId,
  },
];

/**
 * Apps with translated copy. A catalog key hashes the source text, so renaming the product in a
 * string gives it a new key; the old key's translations are moved rather than translated again.
 * `generate` is the same offline source scan `vp run i18n:check` runs.
 */
const I18N_APPS = [
  { dir: "apps/web", generate: ["node_modules/.bin/gt", "generate"] },
  { dir: "apps/mobile", generate: ["node_modules/.bin/gt", "generate"] },
  { dir: "apps/desktop", generate: ["node", "scripts/i18n-generate.mjs"] },
] as const;

type Catalog = Record<string, unknown>;

interface CatalogPlan {
  readonly app: (typeof I18N_APPS)[number];
  readonly catalogDir: string;
  readonly sourcePath: string;
  /** Keys of the source catalog whose entry the rules rewrote. */
  readonly changed: ReadonlyArray<string>;
  readonly files: ReadonlyArray<string>;
  readonly renames: Map<string, string>;
}

/** Names of packaged artifacts that carry no space, so the product-name sweep cannot see them. */
const ARTIFACT_NAMES: Sweep = {
  scope: ["scripts/build-desktop-artifact.ts"],
  from: "M3-Code",
  to: "BD-Code",
};

const METAINFO_OLD = "apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml";
const METAINFO_NEW = `apps/desktop/resources/linux/${id.appId}.metainfo.xml`;

/** Files upstream names after T3 that BD Code renames. Anchors use the new path. */
const RENAMES = [{ from: METAINFO_OLD, to: METAINFO_NEW }] as const;

interface Change {
  readonly file: string;
  readonly rule: string;
  readonly count: number;
}

interface FileText {
  /** What is on disk. */
  readonly disk: string;
  /** What the rules produced so far. */
  text: string;
}

class RebrandProblem extends Schema.TaggedError<RebrandProblem>()("RebrandProblem", {
  problems: Schema.Array(Schema.String),
}) {
  override get message() {
    return `The rebrand could not be completed:\n${this.problems.map((problem) => `  - ${problem}`).join("\n")}`;
  }
}

const RepositoryRoot = Effect.map(Path.Path, (path) =>
  path.resolve(import.meta.dirname, "..", ".."),
);

const collectOutput = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

const runGit = Effect.fn("rebrand.runGit")(function* (args: ReadonlyArray<string>) {
  const root = yield* RepositoryRoot;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [stdout, exitCode] = yield* Effect.scoped(
    spawner.spawn(ChildProcess.make("git", args, { cwd: root })).pipe(
      Effect.flatMap((child) =>
        Effect.all([collectOutput(child.stdout), collectOutput(child.stderr), child.exitCode], {
          concurrency: "unbounded",
        }),
      ),
      Effect.map(([out, , code]) => [out, Number(code)] as const),
    ),
  );
  if (exitCode !== 0) {
    return yield* new RebrandProblem({
      problems: [`git ${args.join(" ")} exited with ${exitCode}`],
    });
  }
  return stdout;
});

type RebrandContext = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;
type RebrandError = RebrandProblem | PlatformError.PlatformError | Schema.SchemaError;

const JsonObjectSchema = Schema.Record(Schema.String, Schema.Unknown);
const GtConfigSchema = Schema.Struct({
  defaultLocale: Schema.String,
  files: Schema.Struct({ gt: Schema.Struct({ output: Schema.String }) }),
  src: Schema.optional(Schema.Array(Schema.String)),
});
const JsonStringSchema = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObjectSchema));
const decodeGtConfig = Schema.decodeUnknownEffect(GtConfigSchema);
const stringifyJson = Schema.encodeSync(JsonStringSchema);

/** Every tracked or untracked file that is a regular file. Symlinks and directories are left out. */
const listRegularFiles: Effect.Effect<
  ReadonlySet<string>,
  RebrandProblem | PlatformError.PlatformError,
  RebrandContext
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* RepositoryRoot;
  const out = yield* runGit(["ls-files", "-co", "--exclude-standard", "-z"]);
  const listed = [...new Set(out.split("\0"))].filter((file) => file.length > 0).sort();
  const regular = yield* Effect.scoped(
    Effect.forEach(
      listed,
      (file) =>
        fs.lstat(path.join(root, file)).pipe(
          Effect.map((info) => (info.type === "File" ? Option.some(file) : Option.none<string>())),
          Effect.orElseSucceed(() => Option.none<string>()),
        ),
      { concurrency: "unbounded" },
    ),
  );
  return new Set(regular.filter(Option.isSome).map((file) => file.value));
});

/** Runs the app's catalog generator against the sources on disk and returns its source catalog. */
const generateCatalog = Effect.fn("rebrand.generateCatalog")(function* (
  app: (typeof I18N_APPS)[number],
  root: string,
): Effect.fn.Return<Catalog, RebrandError, RebrandContext> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const appDir = path.join(root, app.dir);
  const rawConfig = yield* decodeJson(
    yield* fs.readFileString(path.join(appDir, "gt.config.json")),
  );
  const { defaultLocale } = yield* decodeGtConfig(rawConfig);
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const tempDir = yield* fs.makeTempDirectoryScoped();
      const tempConfig = path.join(tempDir, "gt.config.json");
      yield* fs.writeFileString(
        tempConfig,
        stringifyJson({
          ...rawConfig,
          locales: [],
          files: { gt: { output: path.join(tempDir, "[locale].json") } },
        }),
      );
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const [stdout, stderr, exitCode] = yield* spawner
        .spawn(
          ChildProcess.make(app.generate[0], [...app.generate.slice(1), "--config", tempConfig], {
            cwd: appDir,
          }),
        )
        .pipe(
          Effect.flatMap((child) =>
            Effect.all([collectOutput(child.stdout), collectOutput(child.stderr), child.exitCode], {
              concurrency: "unbounded",
            }),
          ),
          Effect.map(([out, err, code]) => [out, err, Number(code)] as const),
        );
      if (exitCode !== 0) {
        return yield* new RebrandProblem({
          problems: [`${app.dir}: catalog generator exited with ${exitCode}\n${stdout}${stderr}`],
        });
      }
      return yield* decodeJson(
        yield* fs.readFileString(path.join(tempDir, `${defaultLocale}.json`)),
      );
    }),
  );
});

function keepsUpstreamNames(file: string): boolean {
  return KEEP_UPSTREAM_NAMES.some(
    (entry) => file === entry || (entry.endsWith("/") && file.startsWith(entry)),
  );
}

function inScope(file: string, scope: readonly string[]): boolean {
  return scope.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));
}

// Applying an anchor needs upstream's exact text, so a real change still fails. Recognising one
// that is already applied ignores whitespace and commas, which the formatter adds and removes
// when it rewraps a replacement or collapses a collection onto one line.
const tokens = (text: string) => text.replace(/[\s,]+/g, "");
const applies = (text: string, replacement: string) => tokens(text).includes(tokens(replacement));

const rebrand = Effect.fn("rebrand")(function* (
  checkOnly: boolean,
): Effect.fn.Return<void, RebrandError, RebrandContext> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* RepositoryRoot;
  const regularFiles = yield* listRegularFiles;
  const contents = new Map<string, FileText>();
  const changes: Change[] = [];
  const problems: string[] = [];

  // The path a canonical name is stored at, before and after its rename.
  const locate = (file: string): string => {
    if (regularFiles.has(file)) return file;
    const rename = RENAMES.find((candidate) => candidate.to === file);
    return rename && regularFiles.has(rename.from) ? rename.from : file;
  };

  const read = Effect.fn("rebrand.read")(function* (file: string) {
    const target = locate(file);
    const existing = contents.get(target);
    if (existing !== undefined) return existing.text;
    // Only regular files are rewritten. Symlinks are never followed: writing through one would
    // change its target, which may be a vendored reference or a file outside the repository.
    let disk = "";
    if (regularFiles.has(target)) {
      const bytes = yield* fs.readFile(path.join(root, target));
      if (!bytes.subarray(0, 8000).includes(0)) disk = new TextDecoder().decode(bytes);
    }
    contents.set(target, { disk, text: disk });
    return disk;
  });

  const replaceAll = Effect.fn("rebrand.replaceAll")(function* (
    file: string,
    from: string,
    to: string,
  ) {
    const before = yield* read(file);
    const count = before.split(from).length - 1;
    const entry = contents.get(locate(file));
    if (count > 0 && entry !== undefined) entry.text = before.split(from).join(to);
    return count;
  });

  for (const anchor of ANCHORS) {
    const text = yield* read(anchor.file);
    if (text.length === 0) {
      problems.push(`${anchor.file}: missing, so this anchor cannot be checked:\n${anchor.from}`);
      continue;
    }
    const count = yield* replaceAll(anchor.file, anchor.from, anchor.to);
    if (count > 0) {
      changes.push({ file: anchor.file, rule: "anchor", count });
    } else if (!applies(text, anchor.to)) {
      problems.push(
        `${anchor.file}: anchor not found. Upstream changed it; re-curate it:\n${anchor.from}`,
      );
    }
  }

  for (const sweep of [...SWEEPS, ARTIFACT_NAMES]) {
    for (const file of regularFiles) {
      if (!inScope(file, sweep.scope)) continue;
      const count = yield* replaceAll(file, sweep.from, sweep.to);
      if (count > 0) changes.push({ file, rule: `sweep ${sweep.from}`, count });
    }
  }

  for (const file of regularFiles) {
    if (keepsUpstreamNames(file)) continue;
    const count = yield* replaceAll(file, "M3 Code", id.productName);
    if (count > 0) changes.push({ file, rule: "product name", count });
  }

  const pendingRenames = RENAMES.filter((rename) => regularFiles.has(rename.from));

  // The source catalogs were rewritten in memory like any other file. Their keys, and the same
  // keys in every locale, now have to follow the new source text.
  const catalogPlans: CatalogPlan[] = [];
  for (const app of I18N_APPS) {
    const rawConfig = yield* decodeJson(yield* read(`${app.dir}/gt.config.json`));
    const { defaultLocale, files, src } = yield* decodeGtConfig(rawConfig);
    const catalogDir = `${app.dir}/${path.dirname(files.gt.output)}`;
    const sourcePath = `${catalogDir}/${defaultLocale}.json`;
    // `read` returns the rewritten text; the original is what tells which entries changed.
    const disk = yield* decodeJson(contents.get(sourcePath)?.disk ?? "");
    const swept = yield* decodeJson(contents.get(sourcePath)?.text ?? "");
    const changed = Object.keys(swept).filter(
      (key) => stringifyJson(swept[key]) !== stringifyJson(disk[key]),
    );
    // A key also hashes its translation context, so rewriting a source file can rekey a string
    // whose text did not change.
    const sourceDirs = (src ?? []).flatMap((glob) => {
      if (glob.startsWith("!")) return [];
      const directory = path.join(app.dir, glob.split("**")[0] ?? "");
      return [directory.endsWith("/") ? directory : `${directory}/`];
    });
    const sourcesTouched = changes.some((change) =>
      sourceDirs.some((directory) => change.file.startsWith(directory)),
    );
    if (changed.length === 0 && !sourcesTouched) continue;
    const locales = (yield* fs.readDirectory(path.join(root, catalogDir)))
      .filter((name) => name.endsWith(".json"))
      .map((name) => `${catalogDir}/${name}`);
    for (const file of locales) yield* read(file);
    catalogPlans.push({
      app,
      catalogDir,
      sourcePath,
      changed,
      files: locales,
      renames: new Map(),
    });
    if (checkOnly) {
      changes.push({ file: sourcePath, rule: "catalog keys", count: changed.length });
    }
  }

  if (!checkOnly && problems.length === 0) {
    // Sources go first: the catalog generators read them from disk to compute the new keys.
    const catalogFiles = new Set(catalogPlans.flatMap((plan) => plan.files));
    const pending = [...contents].filter(
      ([file, entry]) => !catalogFiles.has(file) && entry.text !== entry.disk,
    );
    for (const [file, entry] of pending) {
      yield* fs.writeFileString(path.join(root, file), entry.text);
    }

    for (const plan of catalogPlans) {
      const generated = yield* generateCatalog(plan.app, root);
      const diskSource = yield* decodeJson(contents.get(plan.sourcePath)?.disk ?? "{}");
      const source = yield* decodeJson(contents.get(plan.sourcePath)?.text ?? "{}");
      // A key that is gone from the regenerated catalog needs a new one, whether its text or only
      // its context changed. Keys upstream deleted have no replacement and are left to `gt
      // generate`.
      const newKeysByText = new Map<string, string[]>();
      for (const [key, value] of Object.entries(generated)) {
        if (key in diskSource) continue;
        const text = stringifyJson(value);
        newKeysByText.set(text, [...(newKeysByText.get(text) ?? []), key]);
      }
      const oldKeysByText = new Map<string, string[]>();
      for (const oldKey of Object.keys(diskSource)) {
        if (oldKey in generated) continue;
        const text = stringifyJson(source[oldKey]);
        oldKeysByText.set(text, [...(oldKeysByText.get(text) ?? []), oldKey]);
      }
      for (const [text, oldKeys] of oldKeysByText) {
        const newKeys = newKeysByText.get(text) ?? [];
        // One English string can sit under several keys. Pairing them in file order is only safe
        // when the translations agree, so a difference in any locale is left to a person.
        let translatable = true;
        for (const file of plan.files) {
          const locale = yield* decodeJson(contents.get(file)?.text ?? "{}");
          const reference = oldKeys[0] === undefined ? undefined : locale[oldKeys[0]];
          for (const oldKey of oldKeys) {
            if (stringifyJson(locale[oldKey]) !== stringifyJson(reference)) translatable = false;
          }
        }
        if (newKeys.length === 0) continue;
        if (newKeys.length !== oldKeys.length || !translatable) {
          problems.push(
            `${plan.sourcePath}: "${text}" has ${oldKeys.length} old key(s) and ${newKeys.length} new key(s)` +
              (translatable ? "" : ", and their translations differ"),
          );
          continue;
        }
        oldKeys.forEach((oldKey, index) => {
          const newKey = newKeys[index];
          if (newKey !== undefined && newKey !== oldKey) plan.renames.set(oldKey, newKey);
        });
      }
    }

    if (problems.length === 0) {
      for (const plan of catalogPlans) {
        for (const file of plan.files) {
          const entry = contents.get(file);
          if (entry === undefined) continue;
          let text = entry.text;
          let count = 0;
          for (const [oldKey, newKey] of plan.renames) {
            const needle = `"${oldKey}":`;
            if (!text.includes(needle)) continue;
            text = text.split(needle).join(`"${newKey}":`);
            count += 1;
          }
          entry.text = text;
          if (count > 0) changes.push({ file, rule: "catalog key", count });
        }
      }
      for (const plan of catalogPlans) {
        for (const file of plan.files) {
          const entry = contents.get(file);
          if (entry !== undefined && entry.text !== entry.disk) {
            yield* fs.writeFileString(path.join(root, file), entry.text);
          }
        }
      }
      for (const rename of pendingRenames) {
        yield* fs.rename(path.join(root, rename.from), path.join(root, rename.to));
      }
      yield* Console.log(`rebrand: ${changes.length} changes.`);
    }
  }

  for (const change of changes)
    yield* Console.log(`  ${change.rule}: ${change.file} (${change.count})`);

  const stale = changes.length > 0 || pendingRenames.length > 0 || !regularFiles.has(METAINFO_NEW);
  if (checkOnly && stale) {
    problems.push(
      `${changes.length + pendingRenames.length} pending change(s). Run node bd/rebrand/rebrand.ts.`,
    );
  }
  if (problems.length > 0) return yield* new RebrandProblem({ problems });
});

const rebrandCommand = Command.make(
  "rebrand",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Exit with an error if any change is pending; write nothing."),
      Flag.withDefault(false),
    ),
  },
  ({ check }) => rebrand(check),
).pipe(
  Command.withDescription(
    "Rewrite M3 Code's product name and identity to BD Code's. Safe to run more than once.",
  ),
);

if (import.meta.main) {
  Command.run(rebrandCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
