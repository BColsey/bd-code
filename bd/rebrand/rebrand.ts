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
import { keepsNames, renameUpstreamNames } from "./names.ts";

/**
 * Rewrites the upstream identity to BD Code's through exact anchors, then the names in `names.ts`
 * in every file and path. Idempotent: run it after every upstream merge (`--check` to verify). An
 * anchor that upstream moved fails the run and names the file instead of being skipped.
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

interface Generated {
  readonly file: string;
  readonly render: () => string;
}

const lines = (...parts: string[]) => parts.join("\n");
const slug = (name: string) => name.toLowerCase().replaceAll(" ", "-");
const firstWord = (name: string) => slug(name).split("-")[0] ?? "";
const inFiles = (files: readonly string[], from: string, to: string): Anchor[] =>
  files.map((file) => ({ file, from, to }));

const GNOME_EXTENSION_UUID = `snap-shot@${id.appId.split(".").toReversed().join(".")}`;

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
    file: "apps/server/src/cli/uninstall.ts",
    from: lines(
      '      path.join(xdgDataHome, "applications", "m3code-url-handler.desktop"),',
      '      path.join(xdgDataHome, "applications", "t3code-url-handler.desktop"),',
    ),
    to: `      path.join(xdgDataHome, "applications", "${id.cliBinary}-url-handler.desktop"),`,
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
  // packages/shared/src/cliRelease.ts carries no release repository any more (bd/adr/0009): the
  // guard script refuses one, so there is nothing here to rename.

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
  // The packaged app registers its link schemes with the OS (Info.plist and the desktop entry).
  ...inFiles(
    ["scripts/build-desktop-artifact.ts"],
    'schemes: ["t3code", "t3code-dev"],',
    `schemes: ["${id.urlScheme}", "${id.devUrlScheme}"],`,
  ),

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
  // The synthetic Origin the comment names is built from those schemes (getDesktopOrigin).
  ...inFiles(
    ["apps/desktop/src/window/RemoteRequestHeaders.ts"],
    lines(
      " * Strips Electron's synthetic `Origin` (`t3code://app`) and `Sec-Fetch-*` headers on outbound",
      " * main-window requests so origin-checking reverse proxies treat Desktop like native T3 clients.",
    ),
    lines(
      ` * Strips Electron's synthetic \`Origin\` (\`${id.urlScheme}://app\`) and \`Sec-Fetch-*\` headers on outbound`,
      ` * main-window requests so origin-checking reverse proxies treat Desktop like native ${id.productName} clients.`,
    ),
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

  // Mobile identity. The schemes, bundle ids and slug above are upstream's lines rewritten; the
  // block below is BD Code's own (J3, bd/specs/relay-and-mobile.md): no domain of T3's, no team
  // of T3's, no EAS. Signing belongs to the owner at build time, with no default.
  // The adaptive icon sits on the brand kit's panel colour (bd/brand/colour/tokens.json).
  ...inFiles(
    ["apps/mobile/app.config.ts"],
    'androidAdaptiveBackgroundColor: "#222423",',
    'androidAdaptiveBackgroundColor: "#171C26",',
  ),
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
  // The Apple team is read at build time from a variable named with the prefix of `homeEnv`, and
  // nothing of T3's signs, links or verifies the app.
  {
    file: "apps/mobile/app.config.ts",
    from: lines(
      'import { loadRepoEnv } from "../../scripts/lib/public-config.ts";',
      "",
      "type AppVariant",
    ),
    to: lines(
      'import { loadRepoEnv } from "../../scripts/lib/public-config.ts";',
      `import { BD_BUILD_ENV_PREFIX } from "../../bd/rebrand/identity.ts";`,
      `import { ANDROID_ALERT_CHANNEL_ID } from "../../bd/push/payload.ts";`,
      "",
      "type AppVariant",
    ),
  },
  {
    file: "apps/mobile/app.config.ts",
    // The message line above the anchor is upstream's own; the closing `);\n}` of our block would
    // otherwise match `from` again once the formatter reflows our `throw`.
    from: lines(
      '    "T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID must be a reverse-DNS identifier such as com.example.t3code when T3CODE_IOS_PERSONAL_TEAM=1.",',
      "  );",
      "}",
      "",
      "const DEVELOPMENT_ASSETS = {",
    ),
    to: lines(
      '    "T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID must be a reverse-DNS identifier such as com.example.t3code when T3CODE_IOS_PERSONAL_TEAM=1.",',
      "  );",
      "}",
      "",
      "// The Apple team is the owner's, given at build time and never defaulted. A device build without it",
      "// fails in plugins/withIosSigningTeam.cjs; a simulator build needs none.",
      `const APPLE_TEAM_ID_VARIABLE = \`\${BD_BUILD_ENV_PREFIX}IOS_APPLE_TEAM_ID\`;`,
      `const GOOGLE_SERVICES_FILE_VARIABLE = \`\${BD_BUILD_ENV_PREFIX}ANDROID_GOOGLE_SERVICES_FILE\`;`,
      "const appleTeamId = repoEnv[APPLE_TEAM_ID_VARIABLE]?.trim();",
      "if (appleTeamId && !/^[A-Z0-9]{10}$/.test(appleTeamId)) {",
      "  throw new Error(",
      "    `${APPLE_TEAM_ID_VARIABLE} must be the ten-character Apple Developer team ID, or unset.`,",
      "  );",
      "}",
      "",
      "const DEVELOPMENT_ASSETS = {",
    ),
  },
  ...inFiles(
    ["apps/mobile/app.config.ts"],
    lines('    relyingParty: "clerk.t3.codes",', "    assets: DEVELOPMENT_ASSETS,"),
    "    assets: DEVELOPMENT_ASSETS,",
  ),
  ...inFiles(
    ["apps/mobile/app.config.ts"],
    lines('    relyingParty: "clerk.t3.codes",', "    assets: PREVIEW_ASSETS,"),
    "    assets: PREVIEW_ASSETS,",
  ),
  ...inFiles(
    ["apps/mobile/app.config.ts"],
    lines('    relyingParty: "clerk.t3.codes",', "    assets: RELEASE_ASSETS,"),
    "    assets: RELEASE_ASSETS,",
  ),
  {
    file: "apps/mobile/app.config.ts",
    from: lines(
      "const variant = VARIANT_CONFIG[APP_VARIANT];",
      "// Copied thread links open the app. app.t3.codes/.well-known lists every variant's identifiers.",
      'const HOSTED_APP_HOST = "app.t3.codes";',
      "const iosBundleIdentifier = isIosPersonalTeamBuild",
    ),
    to: lines(
      "const variant = VARIANT_CONFIG[APP_VARIANT];",
      "const iosBundleIdentifier = isIosPersonalTeamBuild",
    ),
  },
  {
    file: "apps/mobile/app.config.ts",
    from: lines(
      "    bundleIdentifier: iosBundleIdentifier,",
      "    // Avoid Personal Team fallback: it cannot sign App Groups, Apple sign-in or push entitlements.",
      '    appleTeamId: "ARK85ZXQ4Z",',
      "    associatedDomains: [",
      "      `applinks:${variant.relyingParty}`,",
      "      `webcredentials:${variant.relyingParty}`,",
      "      `applinks:${HOSTED_APP_HOST}`,",
      "    ],",
      "    entitlements: {",
    ),
    to: lines(
      "    bundleIdentifier: iosBundleIdentifier,",
      "    ...(appleTeamId ? { appleTeamId } : {}),",
      "    entitlements: {",
    ),
  },
  {
    file: "apps/mobile/app.config.ts",
    from: lines(
      "    ...(repoEnv.T3CODE_ANDROID_GOOGLE_SERVICES_FILE",
      "      ? { googleServicesFile: repoEnv.T3CODE_ANDROID_GOOGLE_SERVICES_FILE }",
      "      : {}),",
    ),
    to: lines(
      "    ...(repoEnv[GOOGLE_SERVICES_FILE_VARIABLE]",
      "      ? { googleServicesFile: repoEnv[GOOGLE_SERVICES_FILE_VARIABLE] }",
      "      : {}),",
    ),
  },
  {
    file: "apps/mobile/app.config.ts",
    from: lines(
      '    blockedPermissions: ["android.permission.ACTIVITY_RECOGNITION"],',
      "    intentFilters: [",
      "      {",
      '        action: "VIEW",',
      "        autoVerify: true,",
      '        data: [{ scheme: "https", host: HOSTED_APP_HOST, pathPrefix: "/threads/" }],',
      '        category: ["BROWSABLE", "DEFAULT"],',
      "      },",
      "    ],",
      "  },",
    ),
    to: lines('    blockedPermissions: ["android.permission.ACTIVITY_RECOGNITION"],', "  },"),
  },
  {
    file: "apps/mobile/app.config.ts",
    from: lines(
      '    "./plugins/withAndroidTabletOrientation.cjs",',
      '    ...(isIosPersonalTeamBuild ? ["./plugins/withoutIosPersonalTeamCapabilities.cjs"] : []),',
      "  ],",
    ),
    to: lines(
      '    "./plugins/withAndroidTabletOrientation.cjs",',
      '    ...(isIosPersonalTeamBuild ? ["./plugins/withoutIosPersonalTeamCapabilities.cjs"] : []),',
      '    ["./plugins/withIosSigningTeam.cjs", { teamSetting: APPLE_TEAM_ID_VARIABLE }],',
      "  ],",
    ),
  },
  // Legal documents are the repository's, where the privacy policy, the security policy and the
  // licence live; there is no marketing site of BD Code's.
  {
    file: "apps/mobile/src/features/settings/lib/legal-document-url.ts",
    from: 'const DEFAULT_MARKETING_SITE_URL = "https://t3.codes";',
    to: `const REPOSITORY_URL = "https://github.com/${id.releasesRepository}";`,
  },

  // Links out of the app. The privacy policy is the repository's PRIVACY.md, as the phone's is.
  {
    file: "apps/web/src/legalLinks.ts",
    from: 'export const PRIVACY_POLICY_URL = "https://t3.codes/privacy-policy";',
    to: lines(
      "// BD Code's legal documents are the repository's own: the rebrand tool writes the repository in.",
      `const REPOSITORY_URL = "https://github.com/${id.releasesRepository}";`,
      "export const PRIVACY_POLICY_URL = `${REPOSITORY_URL}/blob/main/PRIVACY.md`;",
    ),
  },
  // The bare `t3` command in the phone's pairing hints, which no sweep covers.
  ...inFiles(
    ["apps/mobile/src/features/connection/ConnectionsNewRouteScreen.tsx"],
    "`t3 auth pairing create`, and enter it here.",
    `\`${id.cliBinary} auth pairing create\`, and enter it here.`,
  ),
  ...inFiles(
    ["apps/mobile/src/features/connection/ConnectionsNewRouteScreen.tsx"],
    'command: "t3 pair",',
    `command: "${id.cliBinary} pair",`,
  ),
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
  // The resolver's test names the folder it answers with, in its title and its assertion.
  ...inFiles(
    ["packages/shared/src/devHome.test.ts"],
    'it.effect("answers with .t3 before the dev runner creates it", () =>',
    `it.effect("answers with ${id.dataDir} before the dev runner creates it", () =>`,
  ),
  ...inFiles(
    ["packages/shared/src/devHome.test.ts"],
    'assert.equal(home, NodePath.join(NodePath.resolve(root), ".t3"));',
    `assert.equal(home, NodePath.join(NodePath.resolve(root), "${id.dataDir}"));`,
  ),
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
    // The closing line is part of both sides: without it the search text would be a prefix of
    // its own replacement, and the tool could never tell the anchor had been applied.
    from: lines('    normalized.includes("/.t3/worktrees/")', "  );"),
    // Both apps' managed worktrees are sandboxes: BD Code installs beside T3 Code.
    to: lines(
      '    normalized.includes("/.t3/worktrees/") ||',
      `    normalized.includes("/${id.dataDir}/worktrees/")`,
      "  );",
    ),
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

  // Identity runtime (bd/specs/identity-runtime.md). The command is named for what the user types,
  // and nothing of ours points at another install's home. The variables themselves are renamed by
  // GLOBAL_RULES. Left alone: the npm package `t3` and the layout `runtime/versions/<version>/t3`.
  {
    file: "scripts/dev-runner.ts",
    from: '"Explicit M3 Code data directory; runtime state is stored under userdata (equivalent to T3CODE_HOME). Inside a git worktree this defaults to that worktree\'s own .t3 so dev state stays off the shared home.",',
    to: `"Explicit ${id.productName} data directory; runtime state is stored under userdata (equivalent to ${id.homeEnv}). Inside a git worktree this defaults to that worktree's own ${id.dataDir} so dev state stays off the shared home.",`,
  },

  {
    file: "apps/desktop/src/wsl/DesktopWslEnvironment.ts",
    from: "    // A null t3Home means the distro's login shell has no absolute T3CODE_HOME, so ~/.t3 applies.",
    to: `    // A null t3Home means the distro's login shell has no absolute ${id.homeEnv}, so ~/${id.dataDir} applies.`,
  },

  // The command name: the package bin, the CLI's own name in help, the shim the desktop app
  // writes and the uninstaller looks for, the launchers `install` and the install scripts write,
  // and the messages that tell the user what to run next.
  {
    file: "apps/server/package.json",
    from: '    "t3": "./dist/bin.mjs"',
    to: `    "${id.cliBinary}": "./dist/bin.mjs"`,
  },
  ...inFiles(
    ["apps/server/src/binCli.ts"],
    'Command.make("t3", { ...sharedServerCommandFlags }).pipe(',
    `Command.make("${id.cliBinary}", { ...sharedServerCommandFlags }).pipe(`,
  ),
  ...inFiles(
    ["apps/server/src/binCli.ts"],
    "To use it from your other devices, run `t3 up`.",
    `To use it from your other devices, run \`${id.cliBinary} up\`.`,
  ),
  ...inFiles(
    ["apps/server/src/binCli.ts"],
    'commandPath: ["t3"',
    `commandPath: ["${id.cliBinary}"`,
  ),
  // Deep links and tool labels still name upstream's app; the mobile app now carries our id.
  ...inFiles(
    ["apps/mobile/scripts/measure-renders.mts"],
    'entry.appId.startsWith("com.t3tools.t3code")',
    `entry.appId.startsWith("${id.appId}")`,
  ),
  ...inFiles(
    ["apps/web/src/components/mcp/mcpApps.ts"],
    "M3%20Code",
    encodeURIComponent(id.productName),
  ),
  ...inFiles(
    ["packages/shared/src/t3McpToolPresentation.ts"],
    "(?:t3|m3)[-_ ]?code",
    `(?:t3|m3|${firstWord(id.productName)})[-_ ]?code`,
  ),
  // In files the sweep above must skip, the lines that do name the command.
  ...inFiles(
    ["apps/server/src/preview/PreviewBrowserHost.ts"],
    "`t3 browser setup` cannot fix root sandboxing.",
    `\`${id.cliBinary} browser setup\` cannot fix root sandboxing.`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/servicePreflight.ts"],
    "\\`which -a t3\\` lists no older t3 (such as an npm or nvm install) first, then run \\`~/.local/bin/t3 service install\\`",
    `\\\`which -a ${id.cliBinary}\\\` lists no older ${id.cliBinary} (such as an npm or nvm install) first, then run \\\`~/.local/bin/${id.cliBinary} service install\\\``,
  ),
  // The user doc on updating names BD Code's releases page, from identity.
  ...inFiles(
    ["docs/user/updating.md"],
    "https://github.com/pingdotgg/t3code/releases",
    `https://github.com/${id.releasesRepository}/releases`,
  ),
  // The recovery step names the script in the release, never a hosted installer (bd/adr/0009:
  // BD Code has none, and the step once pointed at another project's).
  ...inFiles(
    ["apps/server/src/cloud/servicePreflight.ts"],
    "On the server machine, install this exact CLI: \\`curl -fsSL https://t3.codes/install.sh | T3CODE_VERSION=${version} sh\\`.",
    "On the server machine, install release ${version} by hand: run \\`scripts/install.sh\\` from the release with T3CODE_VERSION=${version}, or unpack the release archive under <home>/runtime/versions/${version}/.",
  ),
  ...inFiles(
    ["apps/server/src/cloud/servicePreflight.ts"],
    "Updating the desktop app does not update this CLI, and \\`t3 service update\\` only repairs the service with whichever CLI runs it.",
    "BD Code does not update itself: install the release by hand, then run `bdcode service install` to repair the service with it.",
  ),
  ...inFiles(
    ["apps/server/src/triage/triagePrompt.ts"],
    "the version of the \\`t3\\` that ran \\`t3 triage\\`.",
    `the version of the \\\`${id.cliBinary}\\\` that ran \\\`${id.cliBinary} triage\\\`.`,
  ),
  // A linked worktree keeps its own state in this folder, as it did in upstream's.
  {
    file: ".gitignore",
    from: lines("release-mock/", ".t3", ".idea/"),
    to: lines("release-mock/", ".t3", id.dataDir, ".idea/"),
  },
  // The cleanup test models a linked worktree's dev home by this folder's name.
  {
    file: "apps/server/src/storageCleanup.test.ts",
    from: lines("const baseDir = worktreeHome ? `${checkout}/.t3` : config.baseDir;"),
    to: lines(`const baseDir = worktreeHome ? \`\${checkout}/${id.dataDir}\` : config.baseDir;`),
  },
  // The single executable carries this app's command name, like the npm binary.
  ...inFiles(
    ["apps/server/scripts/cli.ts"],
    'outputPath: path.join(serverDir, "dist-exe/t3"),',
    `outputPath: path.join(serverDir, "dist-exe/${id.cliBinary}"),`,
  ),
  ...inFiles(
    ["apps/server/scripts/cli.ts"],
    '"[cli] Built dist-exe/t3 (expects client/',
    `"[cli] Built dist-exe/${id.cliBinary} (expects client/`,
  ),
  ...inFiles(
    ["apps/server/vite.config.ts"],
    '"1" builds dist-exe/t3 from the bootstrap.',
    `"1" builds dist-exe/${id.cliBinary} from the bootstrap.`,
  ),
  ...inFiles(
    [".github/workflows/ci.yml"],
    "apps/server/dist-exe/t3 --version",
    `apps/server/dist-exe/${id.cliBinary} --version`,
  ),
  // The executable is bdcode wherever it is a file (bd/specs/identity-runtime.md, section 2): the
  // build output, the archive's member, <home>/runtime/versions/<version>/<exe>, and every script
  // or launcher that runs it. The archive's own file name is a rule in `names.ts`.
  ...inFiles(["apps/server/vite.config.ts"], 'fileName: "t3",', `fileName: "${id.cliBinary}",`),
  ...inFiles(
    ["scripts/build-cli-archive.ts"],
    'const executableName = input.platform === "win" ? "t3.exe" : "t3";',
    `const executableName = input.platform === "win" ? "${id.cliBinary}.exe" : "${id.cliBinary}";`,
  ),
  ...inFiles(
    ["scripts/build-cli-archive.ts"],
    '    `t3-${targetKey}${input.platform === "win" ? ".exe" : ""}`,',
    `    \`${id.cliBinary}-\${targetKey}\${input.platform === "win" ? ".exe" : ""}\`,`,
  ),
  ...inFiles(
    ["scripts/build-cli-archive.ts"],
    "[cli-archive] Notarized t3 (",
    `[cli-archive] Notarized ${id.cliBinary} (`,
  ),
  ...inFiles(
    ["scripts/build-cli-archive.ts"],
    '".notarize-t3.zip"',
    `".notarize-${id.cliBinary}.zip"`,
  ),
  ...inFiles(
    ["scripts/build-cli-archive.ts"],
    "[cli-archive] Submitted t3 for notarization",
    `[cli-archive] Submitted ${id.cliBinary} for notarization`,
  ),
  ...inFiles(
    ["scripts/build-cli-archive.ts"],
    "Signed t3.exe (Azure",
    `Signed ${id.cliBinary}.exe (Azure`,
  ),
  ...inFiles(
    ["scripts/build-cli-archive.ts"],
    '"Invoke-TrustedSigning t3.exe",',
    `"Invoke-TrustedSigning ${id.cliBinary}.exe",`,
  ),
  ...inFiles(
    ["scripts/build-cli-archive.ts"],
    "Package the t3 single-executable",
    `Package the ${id.cliBinary} single-executable`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    '    entryPath: path.join(versionDir, platform === "win32" ? "t3.exe" : "t3"),',
    `    entryPath: path.join(versionDir, platform === "win32" ? "${id.cliBinary}.exe" : "${id.cliBinary}"),`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    "/** Whether `candidate` is a version's own executable, `<versionsDir>/<version>/t3[.exe]`. */",
    `/** Whether \`candidate\` is a version's own executable, \`<versionsDir>/<version>/${id.cliBinary}[.exe]\`. */`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    "  // On another Windows drive, relative() returns the absolute path, like `D:\\t3.exe`.",
    `  // On another Windows drive, relative() returns the absolute path, like \`D:\\${id.cliBinary}.exe\`.`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    "  return !path.isAbsolute(relative) && /^(?!\\.\\.)[^\\\\/]+[\\\\/]t3(?:\\.exe)?$/i.test(relative);",
    `  return !path.isAbsolute(relative) && /^(?!\\.\\.)[^\\\\/]+[\\\\/]${id.cliBinary}(?:\\.exe)?$/i.test(relative);`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    '        path.resolve(cwd, directory || ".", "t3"),',
    `        path.resolve(cwd, directory || ".", "${id.cliBinary}"),`,
  ),
  {
    file: "apps/server/src/cloud/pinnedRuntime.ts",
    from: lines(
      "      path.join(",
      '        environment["T3CODE_INSTALL_BIN_DIR"] ||',
      '          path.join(yield* HostProcess.HomeDirectory, ".local", "bin"),',
      '        "t3",',
    ),
    to: lines(
      "      path.join(",
      '        environment["T3CODE_INSTALL_BIN_DIR"] ||',
      '          path.join(yield* HostProcess.HomeDirectory, ".local", "bin"),',
      `        "${id.cliBinary}",`,
    ),
  },
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    '  const launcherName = platform === "win32" ? "t3.cmd" : "t3";',
    `  const launcherName = platform === "win32" ? "${id.cliBinary}.cmd" : "${id.cliBinary}";`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    "    // It is named as `versions/<version>/t3`, and neither it nor its directory is a link.",
    `    // It is named as \`versions/<version>/${id.cliBinary}\`, and neither it nor its directory is a link.`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    " * has no symlink launcher, and its `t3.cmd` shim runs the absolute path, so command lines do there.",
    ` * has no symlink launcher, and its \`${id.cliBinary}.cmd\` shim runs the absolute path, so command lines do there.`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.ts"],
    "const PINNED_RUNTIME_ENTRY = /^(.*)\\/runtime\\/versions\\/[^/]+\\/t3$/;",
    `const PINNED_RUNTIME_ENTRY = /^(.*)\\/runtime\\/versions\\/[^/]+\\/${id.cliBinary}$/;`,
  ),
  ...inFiles(
    ["apps/server/src/serviceLauncher.ts"],
    '  const executableName = process.platform === "win32" ? "t3.exe" : "t3";',
    `  const executableName = process.platform === "win32" ? "${id.cliBinary}.exe" : "${id.cliBinary}";`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/serviceLauncherClient.ts"],
    '    if (installBinDir !== undefined) candidates.add(path.join(installBinDir, "t3"));',
    `    if (installBinDir !== undefined) candidates.add(path.join(installBinDir, "${id.cliBinary}"));`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/serviceLauncherClient.ts"],
    '      const candidate = path.join(directory || cwd, "t3");',
    `      const candidate = path.join(directory || cwd, "${id.cliBinary}");`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/serviceLauncherClient.ts"],
    '"Could not check the t3 command on PATH"',
    `"Could not check the ${id.cliBinary} command on PATH"`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/serviceLauncherClient.ts"],
    '"Could not move the t3 command to the updated version"',
    `"Could not move the ${id.cliBinary} command to the updated version"`,
  ),
  // apps/server/src/cli/update.ts is a stub with no executable or unit name in it (bd/adr/0009).
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    "/** `<T3 home>/runtime/versions/<version>/t3`: the layout the install scripts and npm launcher share. */",
    "/** `<home>/runtime/versions/<version>/" +
      id.cliBinary +
      "`: the layout the install scripts and npm launcher share. */",
  ),
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    '    message: "Install the t3 command? Then you can run `bdcode` directly.",',
    `    message: "Install the ${id.cliBinary} command? Then you can run \`${id.cliBinary}\` directly.",`,
  ),
  ...inFiles(
    ["apps/server/src/cli/uninstall.ts"],
    "/** Whether `launcher` is a link, unedited `bdcode` script, or unedited `t3.cmd` into this home's runtime/versions. */",
    "/** Whether `launcher` is a link, unedited `" +
      id.cliBinary +
      "` script, or unedited `" +
      id.cliBinary +
      ".cmd` into this home's runtime/versions. */",
  ),
  ...inFiles(
    ["scripts/install.sh"],
    '  "${staging}/t3" --version >/dev/null || fail "the downloaded executable does not run"',
    '  "${staging}/' +
      id.cliBinary +
      '" --version >/dev/null || fail "the downloaded executable does not run"',
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "# Exactly <versions>/<version>/t3 ($1 under $2), never another program inside a version.",
    `# Exactly <versions>/<version>/${id.cliBinary} ($1 under $2), never another program inside a version.`,
  ),
  ...inFiles(["scripts/install.sh"], "version_t3", `version_${id.cliBinary}`),
  ...inFiles(
    ["scripts/install.sh"],
    '  case "${1#"$2"/}" in */*/*) return 1 ;; */t3) return 0 ;; *) return 1 ;; esac',
    '  case "${1#"$2"/}" in */*/*) return 1 ;; */' +
      id.cliBinary +
      ") return 0 ;; *) return 1 ;; esac",
  ),
  ...inFiles(
    ["scripts/install.sh"],
    'launcher_script "${target_dir}/t3" > "$launcher_tmp"',
    'launcher_script "${target_dir}/' + id.cliBinary + '" > "$launcher_tmp"',
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '    & (Join-Path $staging "t3.exe") --version | Out-Null',
    `    & (Join-Path $staging "${id.cliBinary}.exe") --version | Out-Null`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "  # Only a shim exactly as written here counts; a user's wrapper that also runs t3.exe does not.",
    `  # Only a shim exactly as written here counts; a user's wrapper that also runs ${id.cliBinary}.exe does not.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "  # Exactly <version>\\t3.exe, never another program inside a version.",
    `  # Exactly <version>\\${id.cliBinary}.exe, never another program inside a version.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    `    ($existingTarget.Substring($ownedPrefix.Length) -match '^[^\\\\/]+\\\\t3\\.exe$')`,
    `    ($existingTarget.Substring($ownedPrefix.Length) -match '^[^\\\\/]+\\\\${id.cliBinary}\\.exe$')`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "or run $(Join-Path $targetDir 't3.exe') directly.",
    `or run $(Join-Path $targetDir '${id.cliBinary}.exe') directly.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '"@echo off`r`n`"$(Join-Path $targetDir \'t3.exe\')`" %*"',
    '"@echo off`r`n`"$(Join-Path $targetDir \'' + id.cliBinary + '.exe\')`" %*"',
  ),
  ...inFiles(
    ["scripts/npm-launcher/t3.mjs"],
    '      path.join(staging, process.platform === "win32" ? "t3.exe" : "t3"),',
    `      path.join(staging, process.platform === "win32" ? "${id.cliBinary}.exe" : "${id.cliBinary}"),`,
  ),
  ...inFiles(
    ["scripts/npm-launcher/t3.mjs"],
    '    path.join(dir, process.platform === "win32" ? "t3.exe" : "t3"),',
    `    path.join(dir, process.platform === "win32" ? "${id.cliBinary}.exe" : "${id.cliBinary}"),`,
  ),
  ...inFiles(
    ["scripts/build-desktop-artifact.ts"],
    "    const requiredMembers = [`${stem}/t3`, `${stem}/client`, `${stem}/node_modules`];",
    `    const requiredMembers = [\`\${stem}/${id.cliBinary}\`, \`\${stem}/client\`, \`\${stem}/node_modules\`];`,
  ),
  ...inFiles(
    ["apps/desktop/src/backend/DesktopBackendConfiguration.ts"],
    '          runtime: { kind: "executable", entryPath: `${runtime.linuxAppRoot}/t3` },',
    `          runtime: { kind: "executable", entryPath: \`\${runtime.linuxAppRoot}/${id.cliBinary}\` },`,
  ),
  ...inFiles(["apps/desktop/src/wsl/DesktopWslEnvironment.ts"], '"$1/t3"', `"$1/${id.cliBinary}"`),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    '"$T3_RUNTIME_DIR/t3"',
    `"$T3_RUNTIME_DIR/${id.cliBinary}"`,
  ),
  ...inFiles(["packages/ssh/src/tunnel.ts"], '"$T3_STAGING/t3"', `"$T3_STAGING/${id.cliBinary}"`),
  // The SSH runner's home on the remote host is BD Code's own (bd/specs/identity-runtime.md,
  // rule 1): nothing it writes goes under ~/.t3, so a T3 Code install there is left alone.
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    '"$HOME/.t3/runtime/versions/$V/t3"',
    `"$HOME/${id.dataDir}/runtime/versions/$V/${id.cliBinary}"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'T3_RUNTIME_DIR="$HOME/.t3/runtime/versions/$T3_ARCHIVE_VERSION"',
    `T3_RUNTIME_DIR="$HOME/${id.dataDir}/runtime/versions/$T3_ARCHIVE_VERSION"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'DEFAULT_SERVER_HOME="$HOME/.t3"',
    `DEFAULT_SERVER_HOME="$HOME/${id.dataDir}"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'STATE_DIR="$HOME/.t3/ssh-launch/$STATE_KEY"',
    `STATE_DIR="$HOME/${id.dataDir}/ssh-launch/$STATE_KEY"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'STATE_DIR="$HOME/.t3/ssh-launch/@@T3_STATE_KEY@@"',
    `STATE_DIR="$HOME/${id.dataDir}/ssh-launch/@@T3_STATE_KEY@@"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'if [ -L "$HOME/.t3" ] && [ ! -e "$HOME/.t3" ]; then',
    `if [ -L "$HOME/${id.dataDir}" ] && [ ! -e "$HOME/${id.dataDir}" ]; then`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    '(cd "$HOME" && mkdir -p "$(readlink .t3)")',
    `(cd "$HOME" && mkdir -p "$(readlink ${id.dataDir})")`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'mkdir -p "$HOME/.t3/runtime/versions"',
    `mkdir -p "$HOME/${id.dataDir}/runtime/versions"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'T3_LOCK="$HOME/.t3/runtime/versions/.$T3_ARCHIVE_VERSION.install.lock"',
    `T3_LOCK="$HOME/${id.dataDir}/runtime/versions/.$T3_ARCHIVE_VERSION.install.lock"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'T3_STAGING="$(mktemp -d "$HOME/.t3/runtime/versions/.staging-XXXXXX")"',
    `T3_STAGING="$(mktemp -d "$HOME/${id.dataDir}/runtime/versions/.staging-XXXXXX")"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'T3_UPLOAD="$HOME/.t3/runtime/uploads/$T3_ARCHIVE"',
    `T3_UPLOAD="$HOME/${id.dataDir}/runtime/uploads/$T3_ARCHIVE"`,
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'd="$HOME/.t3/runtime/uploads"',
    `d="$HOME/${id.dataDir}/runtime/uploads"`,
  ),
  // The SSH runner also reuses a bdcode already on the remote host, at exactly the version it
  // would download; it finds it by name and by what `--version` prints.
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    'T3_SYSTEM_EXECUTABLE="$(command -v t3 2>/dev/null || true)"',
    'T3_SYSTEM_EXECUTABLE="$(command -v ' + id.cliBinary + ' 2>/dev/null || true)"',
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.ts"],
    '[ "$T3_SYSTEM_VERSION" = "t3 v$T3_ARCHIVE_VERSION" ]; then',
    '[ "$T3_SYSTEM_VERSION" = "' + id.cliBinary + ' v$T3_ARCHIVE_VERSION" ]; then',
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.test.ts"],
    'echo "t3 v${installed}"; exit ${status} ;; *) echo "host t3 $*" ;; esac\\n`',
    'echo "' +
      id.cliBinary +
      ' v${installed}"; exit ${status} ;; *) echo "host ' +
      id.cliBinary +
      ' $*" ;; esac\\n`',
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.test.ts"],
    '"reuses a host t3 only at exactly the requested version: installed $installed, status $status"',
    '"reuses a host ' +
      id.cliBinary +
      ' only at exactly the requested version: installed $installed, status $status"',
  ),
  ...inFiles(
    ["packages/ssh/src/tunnel.test.ts"],
    'assert.equal(result.stdout, "host t3 serve\\n");',
    'assert.equal(result.stdout, "host ' + id.cliBinary + ' serve\\n");',
  ),
  // The SSH test's home on the remote is BD Code's (bd/specs/identity-runtime.md, rule 1).
  ...inFiles(
    ["packages/ssh/src/tunnel.test.ts"],
    'NodePath.join(home, ".t3", "ssh-launch", yield* remoteStateKey(target))',
    `NodePath.join(home, "${id.dataDir}", "ssh-launch", yield* remoteStateKey(target))`,
  ),
  // The service launcher repoints a unit by rewriting the executable's path in it, and CI's
  // smoke test extracts the archive and runs what it finds: both name the same file.
  ...inFiles(
    ["apps/server/src/serviceLauncher.ts"],
    '([\\\\/]t3)(?=["\\s])/m,',
    `([\\\\/]${id.cliBinary})(?=["\\s])/m,`,
  ),
  ...inFiles(
    ["apps/server/src/serviceLauncher.ts"],
    "([\\\\/]t3<\\/string>",
    `([\\\\/]${id.cliBinary}<\\/string>`,
  ),
  ...inFiles(
    ["apps/server/src/serviceLauncher.ts"],
    '([\\\\/]t3\\.exe" "__service-launcher")',
    `([\\\\/]${id.cliBinary}\\.exe" "__service-launcher")`,
  ),
  ...inFiles(
    ["scripts/smoke-cli-archive.ts"],
    'const executable = path.join(contentDir, platform === "win32" ? "t3.exe" : "t3");',
    `const executable = path.join(contentDir, platform === "win32" ? "${id.cliBinary}.exe" : "${id.cliBinary}");`,
  ),
  // The npm package keeps its `t3` name and launcher file; the binary it declares is bdcode, so
  // that is what a global install links and what the CLI recognises as its own global install.
  ...inFiles(
    ["apps/server/src/cli/invocation.ts"],
    "  bin: Schema.optionalKey(Schema.Struct({ t3: Schema.String })),",
    `  bin: Schema.optionalKey(Schema.Struct({ ${id.cliBinary}: Schema.String })),`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.ts"],
    "  const bin = yield* fs.realPath(path.join(packageRoot, manifest.bin.t3));",
    `  const bin = yield* fs.realPath(path.join(packageRoot, manifest.bin.${id.cliBinary}));`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.ts"],
    '  const globalBin = yield* fs.realPath(path.join(prefix, "bin/t3"));',
    `  const globalBin = yield* fs.realPath(path.join(prefix, "bin/${id.cliBinary}"));`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.test.ts"],
    '      yield* fs.symlink(launcher, path.join(prefix, "bin/t3"));',
    `      yield* fs.symlink(launcher, path.join(prefix, "bin/${id.cliBinary}"));`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.test.ts"],
    '`{"name":"t3","version":"${version}","bin":{"t3":"./bin/t3.mjs"}}`,',
    `\`{"name":"t3","version":"\${version}","bin":{"${id.cliBinary}":"./bin/t3.mjs"}}\`,`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.test.ts"],
    '          `{"name":"t3","version":"${packageJson.version}","bin":{"t3":"./bin/t3.mjs"}}`,',
    `          \`{"name":"t3","version":"\${packageJson.version}","bin":{"${id.cliBinary}":"./bin/t3.mjs"}}\`,`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.test.ts"],
    '      const globalBin = path.join(prefix, "bin/t3");',
    `      const globalBin = path.join(prefix, "bin/${id.cliBinary}");`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.test.ts"],
    '        \'{"name":"t3","version":"0.0.45","bin":{"t3":"./dist/bin.mjs"}}\',',
    `        '{"name":"t3","version":"0.0.45","bin":{"${id.cliBinary}":"./dist/bin.mjs"}}',`,
  ),
  ...inFiles(
    ["packages/ssh/src/launcherTestHarness.ts"],
    '        NodePath.join(version, "t3"),',
    `        NodePath.join(version, "${id.cliBinary}"),`,
  ),
  // The service `bdcode service install` writes is bdcode's on every manager: the systemd unit,
  // the launchd label, the Windows task. It then sits beside T3 Code's unit on one machine instead
  // of overwriting it, and the desktop app's uninstaller, which looks for these names, finds it.
  ...inFiles(
    ["apps/server/src/cloud/bootService.ts"],
    'const BOOT_SERVICE_NAME = "t3code";',
    `const BOOT_SERVICE_NAME = "${id.cliBinary}";`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/bootService.ts"],
    "// (com.t3tools.t3code), so launchd and TCC records never collide.",
    `// (${id.appId}), so launchd and TCC records never collide.`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/bootService.ts"],
    'export const BOOT_SERVICE_LAUNCHD_LABEL = "com.t3tools.t3code.service";',
    `export const BOOT_SERVICE_LAUNCHD_LABEL = "${id.appId}.service";`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/bootService.ts"],
    '  path.join(localAppData, "t3code", BOOT_SERVICE_TASK_FILE);',
    `  path.join(localAppData, "${id.cliBinary}", BOOT_SERVICE_TASK_FILE);`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/bootService.ts"],
    "Check the service log (on Linux, also \\`systemctl --user status t3code.service\\`)",
    `Check the service log (on Linux, also \\\`systemctl --user status ${id.cliBinary}.service\\\`)`,
  ),
  ...inFiles(
    ["apps/server/src/serviceLauncher.ts"],
    "export const serviceTaskName = (domain: string, userName: string) => `t3code-${domain}-${userName}`;",
    `export const serviceTaskName = (domain: string, userName: string) => \`${id.cliBinary}-\${domain}-\${userName}\`;`,
  ),
  // The evals rebuild the device prompt from this checkout, whose heading now names this app.
  ...inFiles(
    ["evals/mcp-tool-use/run.test.ts"],
    'assert.include(t3SystemAppend("claude-sonnet-5-5"), "## T3 Code devices");',
    `assert.include(t3SystemAppend("claude-sonnet-5-5"), "## ${id.productName} devices");`,
  ),
  // Codex replay fixtures record the `initialize` frame the product sends, and one the wrapper
  // on a delegated message, so they name the product like the code that sends them. Recorded
  // provider content keeps upstream's name.
  ...inFiles(
    [
      "apps/server/src/orchestration-v2/testkit/fixtures/codex_model_reroute/codex_transcript.ndjson",
      "apps/server/src/orchestration-v2/testkit/fixtures/command_output_streaming/codex_transcript.ndjson",
      "apps/server/src/orchestration-v2/testkit/fixtures/delegated_task_status/codex_transcript.ndjson",
    ],
    '"clientInfo":{"name":"T3 Code","title":"T3 Code"',
    `"clientInfo":{"name":"${id.productName}","title":"${id.productName}"`,
  ),
  ...inFiles(
    [
      "apps/server/src/orchestration-v2/testkit/fixtures/delegated_task_status/codex_transcript.ndjson",
    ],
    "[T3 Code: the agent in T3 thread",
    `[${id.productName}: the agent in T3 thread`,
  ),
  // Troubleshooting sections link to headings of the user guide, which now name this app.
  ...inFiles(
    [
      "packages/contracts/src/environmentHttp.ts",
      "packages/client-runtime/src/connection/diagnosis.ts",
    ],
    "the-tunnel-works-but-t3-code-does-not-answer",
    `the-tunnel-works-but-${slug(id.productName)}-does-not-answer`,
  ),
  ...inFiles(
    [
      "packages/contracts/src/environmentHttp.ts",
      "packages/client-runtime/src/connection/diagnosis.ts",
    ],
    "the-host-runs-an-older-t3-code",
    `the-host-runs-an-older-${slug(id.productName)}`,
  ),
  // The bare `t3` command is renamed only by anchors, so this pairing hint needs one of its own.
  ...inFiles(
    ["packages/client-runtime/src/connection/diagnosis.ts"],
    "Or run `t3 auth connect-device approve {code}` on {host}.",
    `Or run \`${id.cliBinary} auth connect-device approve {code}\` on {host}.`,
  ),
  // The triage playbook mirrors the prompt byte for byte; a test holds them together.
  ...inFiles(
    [".github/triage/PLAYBOOK.md"],
    "# T3 Code triage playbook",
    `# ${id.productName} triage playbook`,
  ),
  ...inFiles(
    [".github/triage/PLAYBOOK.md"],
    "You are a support engineer for T3 Code (",
    `You are a support engineer for ${id.productName} (`,
  ),
  ...inFiles(
    [".github/triage/PLAYBOOK.md"],
    "the version of the `t3` that ran `t3 triage`.",
    "the version of the `" + id.cliBinary + "` that ran `" + id.cliBinary + " triage`.",
  ),
  ...inFiles(
    [".github/triage/PLAYBOOK.md"],
    "- How is T3 Code running on this machine",
    `- How is ${id.productName} running on this machine`,
  ),
  ...inFiles(
    [".github/triage/PLAYBOOK.md"],
    "Do not patch the T3 Code source",
    `Do not patch the ${id.productName} source`,
  ),
  ...inFiles(
    ["apps/server/src/cloud/pinnedRuntime.ts"],
    "/** The executable a `t3.cmd` shim written by the install script or `t3 update` runs. */",
    "/** The executable a shim written by the install script runs. */",
  ),
  // The fork's own `bdcode import` is registered beside the other commands.
  ...inFiles(
    ["apps/server/src/binCli.ts"],
    lines(
      'import { authCommand } from "./cli/auth.ts";',
      'import { environmentCommand } from "./cli/environment.ts";',
    ),
    lines(
      'import { authCommand } from "./cli/auth.ts";',
      'import { importCommand } from "./cli/import.ts";',
      'import { environmentCommand } from "./cli/environment.ts";',
    ),
  ),
  ...inFiles(
    ["apps/server/src/binCli.ts"],
    lines("      authCommand,", "      environmentCommand,"),
    lines("      authCommand,", "      importCommand,", "      environmentCommand,"),
  ),
  {
    file: "apps/desktop/src/app/DesktopCliShim.ts",
    from: 'export const MARKER = "Written by M3 Code: runs the desktop app\'s bundled t3 CLI.";',
    to: `export const MARKER = "Written by ${id.productName}: runs the desktop app's bundled ${id.cliBinary} CLI.";`,
  },
  ...inFiles(
    ["apps/desktop/src/app/DesktopCliShim.ts"],
    '    environment.platform === "win32" ? "t3.cmd" : "t3",',
    `    environment.platform === "win32" ? "${id.cliBinary}.cmd" : "${id.cliBinary}",`,
  ),
  ...inFiles(
    ["apps/desktop/src/app/DesktopCliShim.ts"],
    '"leaving a t3 launcher the app did not write"',
    `"leaving a ${id.cliBinary} launcher the app did not write"`,
  ),
  ...inFiles(
    ["apps/desktop/src/app/DesktopCliShim.ts"],
    '"installed t3 launcher"',
    `"installed ${id.cliBinary} launcher"`,
  ),
  ...inFiles(
    ["apps/desktop/src/app/DesktopCliShim.ts"],
    '"could not install t3 launcher"',
    `"could not install ${id.cliBinary} launcher"`,
  ),
  ...inFiles(
    ["apps/server/src/cli/uninstall.ts"],
    'const names = platform === "win32" ? ["m3.cmd", "t3.cmd"] : ["m3", "t3"];',
    `const names = platform === "win32" ? ["${id.cliBinary}.cmd"] : ["${id.cliBinary}"];`,
  ),
  // Fork: BD Code has no hosted installer and publishes no npm package (bd/adr/0009), so the
  // hint names the release archive and the install scripts it carries.
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    "    reason: `Only the standalone t3 can install itself. Use \\`${script}\\`, or Settings in the desktop app.",
    "    reason: `Only the standalone " +
      id.cliBinary +
      " can install itself. Download the release from https://github.com/" +
      id.releasesRepository +
      "/releases and run its scripts/install.ps1 on Windows or scripts/install.sh elsewhere, or use Settings in the desktop app.`",
  ),
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    "      reason: `A t3.cmd cannot run ${executable}, because the path has % or non-ASCII characters. Keep using npx t3.`,",
    `      reason: \`A ${id.cliBinary}.cmd cannot run \${executable}, because the path has % or non-ASCII characters. Run it from a folder whose path has neither.\`,`,
  ),
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    '  const name = windows ? "t3.cmd" : "t3";',
    `  const name = windows ? "${id.cliBinary}.cmd" : "${id.cliBinary}";`,
  ),
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    '      for (const name of windows ? ["t3.cmd", "t3.exe"] : ["t3"]) {',
    `      for (const name of windows ? ["${id.cliBinary}.cmd", "${id.cliBinary}.exe"] : ["${id.cliBinary}"]) {`,
  ),
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    '  const names = windows ? ["t3.cmd", "t3.exe"] : ["t3"];',
    `  const names = windows ? ["${id.cliBinary}.cmd", "${id.cliBinary}.exe"] : ["${id.cliBinary}"];`,
  ),
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    '    path.join(path.dirname(runtimeDir), "bin", windows ? "t3.cmd" : "t3"),',
    `    path.join(path.dirname(runtimeDir), "bin", windows ? "${id.cliBinary}.cmd" : "${id.cliBinary}"),`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.ts"],
    '  const onPath = yield* resolveCommandPath("t3");',
    `  const onPath = yield* resolveCommandPath("${id.cliBinary}");`,
  ),
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    "      reason: `Another t3 is already at ${link}.",
    `      reason: \`Another ${id.cliBinary} is already at \${link}.`,
  ),
  ...inFiles(
    ["apps/server/src/cli/install.ts"],
    "      `Another t3 at ${installed.shadowedBy} runs first,",
    `      \`Another ${id.cliBinary} at \${installed.shadowedBy} runs first,`,
  ),
  ...inFiles(
    ["apps/server/src/cli/invocation.ts"],
    "    return `t3 ${input.subcommand}`;",
    `    return \`${id.cliBinary} \${input.subcommand}\`;`,
  ),
  ...inFiles(
    ["apps/server/src/cli/theme.ts"],
    '    return "Provide a theme id or file, or run `t3 theme clear` to remove the theme.";',
    `    return "Provide a theme id or file, or run \`${id.cliBinary} theme clear\` to remove the theme.";`,
  ),
  ...inFiles(
    ["apps/server/src/cli/pair.ts"],
    '    label: Option.getOrElse(input.label, () => "t3 pair"),',
    `    label: Option.getOrElse(input.label, () => "${id.cliBinary} pair"),`,
  ),
  ...inFiles(
    ["apps/server/src/cli/up.ts"],
    '    { command: "t3 ',
    `    { command: "${id.cliBinary} `,
  ),
  ...inFiles(
    ["apps/server/src/cloud/bootService.ts"],
    '    install: "t3 service install",\n    restart: "t3 service restart",',
    `    install: "${id.cliBinary} service install",\n    restart: "${id.cliBinary} service restart",`,
  ),
  {
    file: "apps/server/src/serverOwnership.ts",
    from: "try \\`t3 update\\` and let it restart (or run \\`t3 service restart\\` if the update is already installed). If the older launcher cannot update, run \\`t3 service uninstall\\`, then reinstall with \\`t3 service install\\` from a current CLI.",
    // BD Code does not update itself (bd/adr/0009): the step installs the release by hand.
    to: `install the current release by hand (BD Code does not update itself), then run \\\`${id.cliBinary} service install\\\` and \\\`${id.cliBinary} service restart\\\`. If the older launcher cannot be repaired, run \\\`${id.cliBinary} service uninstall\\\`, then reinstall with \\\`${id.cliBinary} service install\\\` from a current CLI.`,
  },
  ...inFiles(
    ["scripts/build-npm-launcher.ts"],
    '    bin: { t3: "./bin/t3.mjs" },',
    `    bin: { ${id.cliBinary}: "./bin/t3.mjs" },`,
  ),
  {
    file: "scripts/npm-launcher/t3.mjs",
    from: lines(
      '  const raw = (process.env.T3CODE_HOME || "").trim();',
      '  if (raw === "") return path.join(os.homedir(), ".t3");',
    ),
    to: lines(
      `  const raw = (process.env.${id.homeEnv} || "").trim();`,
      `  if (raw === "") return path.join(os.homedir(), "${id.dataDir}");`,
    ),
  },
  ...inFiles(
    ["scripts/npm-launcher/t3.mjs"],
    '"https://github.com/pingdotgg/t3code/releases/download"',
    `"https://github.com/${id.releasesRepository}/releases/download"`,
  ),
  ...inFiles(
    ["scripts/npm-launcher/t3.mjs"],
    '"The desktop app is at https://github.com/pingdotgg/t3code/releases",',
    `"The desktop app is at https://github.com/${id.releasesRepository}/releases",`,
  ),
  ...inFiles(
    ["scripts/npm-launcher/t3.mjs"],
    "      `another t3 is installing ${version}.",
    `      \`another ${id.cliBinary} is installing \${version}.`,
  ),
  {
    file: "scripts/npm-launcher/t3.mjs",
    from: "\\r\\x1b[2Kt3: downloading M3 Code ${version}",
    to: `\\r\\x1b[2K${id.cliBinary}: downloading ${id.productName} \${version}`,
  },
  ...inFiles(
    ["scripts/npm-launcher/t3.mjs"],
    "  process.stderr.write(`t3: ${error.message}\\n`);",
    `  process.stderr.write(\`${id.cliBinary}: \${error.message}\\n\`);`,
  ),

  // Install scripts: the command they set up and the home they use. The archive they fetch is
  // unchanged, and it comes from this fork's releases, never another project's.
  ...inFiles(
    ["scripts/install.sh"],
    "#   T3CODE_HOME              T3 home directory (default: ~/.t3)",
    `#   ${id.homeEnv}              ${id.productName} data directory (default: ~/${id.dataDir})`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "#   T3CODE_INSTALL_BIN_DIR   where the `t3` command goes (default: ~/.local/bin)",
    `#   T3CODE_INSTALL_BIN_DIR   where the \`${id.cliBinary}\` command goes (default: ~/.local/bin)`,
  ),
  ...inFiles(["scripts/install.sh"], 'repo="pingdotgg/t3code"', `repo="${id.releasesRepository}"`),
  ...inFiles(
    ["scripts/install.sh"],
    't3_home="${T3CODE_HOME:-$HOME/.t3}"',
    `t3_home="\${${id.homeEnv}:-$HOME/${id.dataDir}}"`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "  printf '\\nt3 install: %s\\n' \"$1\" >&2",
    `  printf '\\n${id.cliBinary} install: %s\\n' "$1" >&2`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    'fail "there is no t3 CLI for Intel Macs.',
    `fail "there is no ${id.cliBinary} CLI for Intel Macs.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    '      "t3 ${version} is a preview build." \\',
    `      "${id.cliBinary} \${version} is a preview build." \\`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    'fail "t3 ${version} has no release archive for ${platform}-${arch}; releases before the self-contained CLI can only be installed with \\`npm install -g t3@${version}\\`"',
    `fail "${id.cliBinary} \${version} has no release archive for \${platform}-\${arch}"`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    'step "Setting up the t3 command..."',
    `step "Setting up the ${id.cliBinary} command..."`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "# helpers beside it. t3 update and t3 install write the same script.",
    `# helpers beside it. ${id.cliBinary} update and ${id.cliBinary} install write the same script.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "# Replace only this home's own t3 launchers: into its versions, or the desktop app's launcher.",
    `# Replace only this home's own ${id.cliBinary} launchers: into its versions, or the desktop app's launcher.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    '[ "$existing" = "${t3_home}/bin/t3" ]',
    `[ "$existing" = "\${t3_home}/bin/${id.cliBinary}" ]`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    'fail "another t3 is already at ${bin_dir}/t3.',
    `fail "another ${id.cliBinary} is already at \${bin_dir}/${id.cliBinary}.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "or run ${target_dir}/t3 directly.",
    `or run \${target_dir}/${id.cliBinary} directly.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    'launcher="$(CDPATH=\'\' cd -P -- "$bin_dir" && pwd)/t3"',
    `launcher="$(CDPATH='' cd -P -- "$bin_dir" && pwd)/${id.cliBinary}"`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "# A command to paste for zsh, Linux bash, or fish, like `t3 install` prints.",
    `# A command to paste for zsh, Linux bash, or fish, like \`${id.cliBinary} install\` prints.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    'first_t3="$(command -v t3 2>/dev/null | tr -s / || true)"',
    `first_t3="$(command -v ${id.cliBinary} 2>/dev/null | tr -s / || true)"`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    '"" | "${bin_dir}/t3") first_t3= ;; esac',
    `"" | "\${bin_dir}/${id.cliBinary}") first_t3= ;; esac`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "  printf '  Another t3 at %s runs first, so run %s%s/t3%s to use this one.\\n\\n'",
    `  printf '  Another ${id.cliBinary} at %s runs first, so run %s%s/${id.cliBinary}%s to use this one.\\n\\n'`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "# same layout `t3 service install` uses, so the service reuses this download",
    `# same layout \`${id.cliBinary} service install\` uses, so the service reuses this download`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "# Trailing slashes would put `//` in the paths the t3 command guard compares.",
    `# Trailing slashes would put \`//\` in the paths the ${id.cliBinary} command guard compares.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "  # Last on PATH, so it never shadows another t3.",
    `  # Last on PATH, so it never shadows another ${id.cliBinary}.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "# A t3 earlier on PATH runs instead; the PATH command adds this folder last.",
    `# A ${id.cliBinary} earlier on PATH runs instead; the PATH command adds this folder last.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "# A PATH entry with a trailing slash gives `dir//t3`.",
    `# A PATH entry with a trailing slash gives \`dir//${id.cliBinary}\`.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "printf '  Run %st3%s to use M3 Code here, or %st3 up%s to use it from your other devices.\\n\\n'",
    `printf '  Run %s${id.cliBinary}%s to use ${id.productName} here, or %s${id.cliBinary} up%s to use it from your other devices.\\n\\n'`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "Then open a new terminal and run %st3%s.",
    `Then open a new terminal and run %s${id.cliBinary}%s.`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "printf '  Add %s to your PATH, then run %st3%s.",
    `printf '  Add %s to your PATH, then run %s${id.cliBinary}%s.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "# Installs the T3 Code CLI from a GitHub Release archive on Windows.",
    `# Installs the ${id.productName} CLI from a GitHub Release archive on Windows.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "#   T3CODE_HOME              T3 home directory (default: ~\\.t3)",
    `#   ${id.homeEnv}              ${id.productName} data directory (default: ~\\${id.dataDir})`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "#   T3CODE_INSTALL_BIN_DIR   where t3.exe is linked (default: ~\\.local\\bin)",
    `#   T3CODE_INSTALL_BIN_DIR   where the ${id.cliBinary} command goes (default: ~\\.local\\bin)`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "# same layout `t3 service install` uses, so the service reuses this download.",
    `# same layout \`${id.cliBinary} service install\` uses, so the service reuses this download.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '$repo = "pingdotgg/t3code"',
    `$repo = "${id.releasesRepository}"`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '$t3Home = if ($env:T3CODE_HOME) { $env:T3CODE_HOME } else { Join-Path $HOME ".t3" }',
    `$t3Home = if ($env:${id.homeEnv}) { $env:${id.homeEnv} } else { Join-Path $HOME "${id.dataDir}" }`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '  Write-Error "t3 install: $message"',
    `  Write-Error "${id.cliBinary} install: $message"`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '"     ${bold}T3 Code$reset"',
    `"     \${bold}${id.productName}$reset"`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    'Write-Warning "t3 $version is a preview build.',
    `Write-Warning "${id.cliBinary} $version is a preview build.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "Installing$reset T3 Code $bold$version$reset",
    `Installing$reset ${id.productName} $bold$version$reset`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "Fail \"t3 $version has no release archive for win32-$arch; releases before the self-contained CLI can only be installed with 'npm install -g t3@$version'\"",
    `Fail "${id.cliBinary} $version has no release archive for win32-$arch"`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '    Step "Extracting T3 Code..."',
    `    Step "Extracting ${id.productName}..."`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    'WriteLine("  ${green}Installed T3 Code $version$reset`n")',
    `WriteLine("  \${green}Installed ${id.productName} $version$reset\`n")`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    'Step "Setting up the t3 command..."',
    `Step "Setting up the ${id.cliBinary} command..."`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '$shim = Join-Path $binDir "t3.cmd"',
    `$shim = Join-Path $binDir "${id.cliBinary}.cmd"`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "# Replace only a shim that runs a version in this home; never the desktop app's or another t3.",
    `# Replace only a shim that runs a version in this home; never the desktop app's or another ${id.cliBinary}.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '    Fail "another t3 is already at $shim.',
    `    Fail "another ${id.cliBinary} is already at $shim.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "  # `irm | iex` runs in the user's own session, so t3 works in this window right away.",
    `  # \`irm | iex\` runs in the user's own session, so ${id.cliBinary} works in this window right away.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "  # Last, so it never shadows another t3.",
    `  # Last, so it never shadows another ${id.cliBinary}.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "  # A t3 earlier on PATH runs instead, so name this one in full.",
    `  # A ${id.cliBinary} earlier on PATH runs instead, so name this one in full.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "  $first = Get-Command t3 -CommandType Application",
    `  $first = Get-Command ${id.cliBinary} -CommandType Application`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '    Write-Host "  Another t3 at $($first.Source) runs first,',
    `    Write-Host "  Another ${id.cliBinary} at $($first.Source) runs first,`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '    Write-Host "  Run ${bold}t3$reset to get started.',
    `    Write-Host "  Run \${bold}${id.cliBinary}$reset to get started.`,
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    '    Write-Host "  Run ${bold}t3$reset to use T3 Code here, or ${bold}t3 up$reset to use it from your other devices.`n"',
    `    Write-Host "  Run \${bold}${id.cliBinary}$reset to use ${id.productName} here, or \${bold}${id.cliBinary} up$reset to use it from your other devices.\`n"`,
  ),

  // Dev tooling seeds from this fork's own home, never T3 Code's.
  ...inFiles(
    ["apps/server/scripts/migrate-dev-db.ts"],
    '    return "Not inside a linked git worktree. Pass --base-dir to target an isolated .t3 directory.";',
    `    return "Not inside a linked git worktree. Pass --base-dir to target an isolated ${id.dataDir} directory.";`,
  ),
  ...inFiles(
    ["apps/server/scripts/migrate-dev-db.ts", "apps/server/scripts/t3-sqlite-state.ts"],
    "~/.t3 database.",
    `~/${id.dataDir} database.`,
  ),
  ...inFiles(
    [
      "apps/server/scripts/migrate-dev-db.ts",
      "apps/server/scripts/t3-sqlite-state.ts",
      "scripts/dev-runner.ts",
    ],
    'NodeOS.homedir(), ".t3")',
    `NodeOS.homedir(), "${id.dataDir}")`,
  ),
  ...inFiles(
    ["apps/server/scripts/migrate-dev-db.ts"],
    'Flag.withDescription("Isolated .t3 directory. Defaults to the current worktree\'s .t3."),',
    `Flag.withDescription("Isolated ${id.dataDir} directory. Defaults to the current worktree's ${id.dataDir}."),`,
  ),
  ...inFiles(
    ["apps/server/scripts/migrate-dev-db.ts"],
    'Flag.withDescription("Source database. Defaults to ~/.t3/userdata/statev2.sqlite."),',
    `Flag.withDescription("Source database. Defaults to ~/${id.dataDir}/userdata/statev2.sqlite."),`,
  ),
  ...inFiles(
    ["apps/server/scripts/migrate-dev-db.ts"],
    '"Rebuild the worktree dev database from a pruned snapshot of the real ~/.t3 data, then run migrations.",',
    `"Rebuild the worktree dev database from a pruned snapshot of the real ~/${id.dataDir} data, then run migrations.",`,
  ),
  ...inFiles(
    ["apps/server/scripts/t3-sqlite-state.ts"],
    'Flag.withDescription("Explicit T3 base directory containing userdata/statev2.sqlite."),',
    `Flag.withDescription("Explicit ${id.productName} data directory containing userdata/statev2.sqlite."),`,
  ),
  ...inFiles(
    ["apps/server/scripts/t3-sqlite-state.ts"],
    '"Inspect or seed an isolated T3 SQLite database with automatic backups for writes.",',
    `"Inspect or seed an isolated ${id.productName} SQLite database with automatic backups for writes.",`,
  ),
  ...inFiles(
    ["scripts/dev-runner.ts"],
    lines(
      "  // The server stores an explicit home's state in userdata, which for ~/.t3 is the live",
      "  // install. Left implicit, dev state goes to ~/.t3/dev.",
      '  const isLiveHome = resolvedBaseDir === path.join(yield* HostProcess.HomeDirectory, ".t3");',
    ),
    lines(
      `  // The server stores an explicit home's state in userdata, which for ~/${id.dataDir} is the live`,
      `  // install. Left implicit, dev state goes to ~/${id.dataDir}/dev.`,
      `  const isLiveHome = resolvedBaseDir === path.join(yield* HostProcess.HomeDirectory, "${id.dataDir}");`,
    ),
  ),
  ...inFiles(
    ["scripts/dev-runner.ts"],
    '    const source = path.join(yield* HostProcess.HomeDirectory, ".t3", "userdata", "statev2.sqlite");',
    `    const source = path.join(yield* HostProcess.HomeDirectory, "${id.dataDir}", "userdata", "statev2.sqlite");`,
  ),
  ...inFiles(
    ["scripts/dev-runner.ts"],
    "  // (gitignored) `.t3` — see @t3tools/shared/devHome for why this must",
    `  // (gitignored) \`${id.dataDir}\` — see @t3tools/shared/devHome for why this must`,
  ),
  ...inFiles(
    ["scripts/dev-runner.ts"],
    '"Seed an empty worktree database from ~/.t3 on first start',
    `"Seed an empty worktree database from ~/${id.dataDir} on first start`,
  ),

  // Install hints and links: nothing in BD Code points a user at another product's installer,
  // repository, site or npm package (bd/specs/privacy-closeout.md, item 3). BD Code has no hosted
  // installer and publishes no npm package, so a hint names the release archive it ships in.
  ...inFiles(
    ["apps/web/src/components/InstallT3Commands.tsx"],
    lines(
      '      <CommandBlock command="curl -fsSL https://t3.codes/install.sh | sh" />',
      '      <p className="text-xs text-muted-foreground">Windows (PowerShell)</p>',
      '      <CommandBlock command="irm https://t3.codes/install.ps1 | iex" />',
    ),
    lines(
      '      <p className="text-xs text-muted-foreground">',
      "        <T>",
      "          Install " +
        id.productName +
        ' on that computer first: download the release for its platform from{" "}',
      '          <a href="https://github.com/' +
        id.releasesRepository +
        '/releases" target="_blank" rel="noreferrer">',
      "            GitHub Releases",
      "          </a>",
      '          , unpack the archive and run <code className="font-mono">scripts/install.sh</code>{" "}',
      '          (Windows: <code className="font-mono">scripts/install.ps1</code>) from it. ' +
        id.productName +
        " has no",
      "          hosted installer and is not on npm.",
      "        </T>",
      "      </p>",
    ),
  ),
  ...inFiles(
    ["apps/web/src/lib/bootError.ts"],
    'const DOWNLOAD_URL = "https://t3.codes/download";',
    `const DOWNLOAD_URL = "https://github.com/${id.releasesRepository}/releases";`,
  ),
  ...inFiles(
    ["apps/web/src/lib/bootError.ts"],
    'const ISSUE_URL = "https://github.com/pingdotgg/t3code/issues/new";',
    `const ISSUE_URL = "https://github.com/${id.repository}/issues/new";`,
  ),
  ...inFiles(
    ["apps/web/src/lib/bootError.ts", "apps/web/src/hooks/useStartTriage.ts"],
    '"npx t3 triage"',
    `"${id.cliBinary} triage"`,
  ),
  ...inFiles(
    ["apps/mobile/src/features/triage/useStartTriage.ts"],
    '"npx t3 triage"',
    `"${id.cliBinary} triage"`,
  ),
  // The pairing hint for a server on another protocol names the release to install by hand.
  ...inFiles(
    ["apps/server/src/cli/pair.ts"],
    "          pairCommand: `npx t3@${target.descriptor.serverVersion} pair${baseDirArgs}`,",
    "          pairCommand: `" + id.cliBinary + " pair${baseDirArgs}`,",
  ),
  ...inFiles(
    ["apps/server/src/cli/pair.ts"],
    "      `Pair with the matching CLI instead: \\`${this.pairCommand}\\`.`.",
    lines(
      "      // " +
        id.productName +
        " has no npm package, so the matching release is installed by hand (bd/adr/0009).",
      "      `Install release ${this.serverVersion} by hand (scripts/install.sh with T3CODE_VERSION=${this.serverVersion}), then pair with it: \\\`${this.pairCommand}\\\`.`",
    ),
  ),
  // The desktop's "another server owns this home" messages once sent the user to update commands
  // and npm; they now say how to reinstall the service from a release (bd/adr/0009).
  ...inFiles(
    ["apps/desktop/src/backend/DesktopHomeOwner.ts"],
    "Stop that server or try \\`t3 update\\`. If the older launcher cannot update, run \\`t3 service uninstall\\` and optionally reinstall with \\`t3 service install\\` from a current CLI. Use \\`npx t3@latest\\` if \\`t3\\` is missing or outdated, and pass \\`--base-dir\\` with the service's T3 home to each command. Then reopen BD Code. You can also set a separate T3CODE_HOME and pair with the running server.",
    "Stop that server, or remove the old service with `" +
      id.cliBinary +
      " service uninstall` and reinstall it with `" +
      id.cliBinary +
      " service install` from a current release: " +
      id.productName +
      " does not update itself, so install the release by hand first. Pass `--base-dir` with the service's " +
      id.productName +
      " home to each command. Then reopen " +
      id.productName +
      ". You can also set a separate " +
      id.homeEnv +
      " and pair with the running server.",
  ),
  ...inFiles(
    ["apps/desktop/src/wsl/DesktopWslBackend.ts"],
    "Stop that server or pair with it, or try \\`t3 update\\` in the distro. If the older launcher cannot update, run \\`t3 service uninstall\\` and optionally reinstall with \\`t3 service install\\` from a current CLI in the distro. Use \\`npx t3@latest\\` if \\`t3\\` is missing or outdated, and pass \\`--base-dir\\` with the service's T3 home to each command.",
    "Stop that server or pair with it, or remove the old service with `" +
      id.cliBinary +
      " service uninstall` and reinstall it with `" +
      id.cliBinary +
      " service install` from a current release in the distro: " +
      id.productName +
      " does not update itself, so install the release by hand first. Pass `--base-dir` with the service's " +
      id.productName +
      " home to each command.",
  ),
  ...inFiles(
    ["apps/desktop/src/wsl/DesktopWslBackend.ts"],
    "this distro's T3 home",
    `this distro's ${id.productName} home`,
  ),
  ...inFiles(
    ["apps/server/src/project/ManagedProjectFolders.ts"],
    '    "Created in [T3 Code](https://t3.codes).",',
    `    "Created in [${id.productName}](https://github.com/${id.repository}).",`,
  ),
  ...inFiles(
    ["apps/server/package.json"],
    '"url": "https://github.com/pingdotgg/t3code"',
    `"url": "https://github.com/${id.repository}"`,
  ),
  ...inFiles(
    ["apps/desktop/resources/linux/" + id.appId + ".metainfo.xml"],
    '  <url type="homepage">https://t3.codes</url>',
    `  <url type="homepage">https://github.com/${id.releasesRepository}/releases</url>`,
  ),
  ...inFiles(
    ["apps/desktop/resources/linux/" + id.appId + ".metainfo.xml"],
    '  <url type="bugtracker">https://github.com/pingdotgg/t3code/issues</url>',
    `  <url type="bugtracker">https://github.com/${id.repository}/issues</url>`,
  ),
  ...inFiles(
    ["apps/desktop/resources/linux/" + id.appId + ".metainfo.xml"],
    '  <url type="vcs-browser">https://github.com/pingdotgg/t3code</url>',
    `  <url type="vcs-browser">https://github.com/${id.repository}</url>`,
  ),
  ...inFiles(
    [".github/ISSUE_TEMPLATE/bug_report.yml", ".github/ISSUE_TEMPLATE/config.yml"],
    "https://github.com/pingdotgg/t3code/discussions/categories/ideas",
    `https://github.com/${id.repository}/discussions/categories/ideas`,
  ),
  ...inFiles(
    ["docs/user/workflows.md"],
    "https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md",
    `https://github.com/${id.repository}/blob/main/skills/t3-workflows/SKILL.md`,
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "#   curl -fsSL https://t3.codes/install.sh | sh",
    "#   T3CODE_VERSION=<version> sh scripts/install.sh    (from a checkout or the release archive)",
  ),
  ...inFiles(
    ["scripts/install.ps1"],
    "#   irm https://t3.codes/install.ps1 | iex",
    '#   From a checkout or the release archive:  $env:T3CODE_VERSION = "<version>"; .\\scripts\\install.ps1',
  ),
  ...inFiles(
    ["packages/source-control-github/src/server/githubStackRebase.ts"],
    '    GIT_CONFIG_VALUE_2: "noreply@t3.codes",',
    `    GIT_CONFIG_VALUE_2: "${id.gitIdentity.email}",`,
  ),
  // The connect troubleshooting page is gone with T3 Connect; "More info" opens the relay guide.
  ...inFiles(
    ["packages/contracts/src/environmentHttp.ts"],
    "  return `https://github.com/pingdotgg/t3code/blob/main/docs/user/t3-connect-troubleshooting.md#${section}`;",
    lines("  void section;", `  return T3_CONNECT_TROUBLESHOOTING_DOC;`),
  ),
  ...inFiles(
    ["packages/contracts/src/environmentHttp.ts"],
    " * Sections of docs/user/t3-connect-troubleshooting.md. Each is the GitHub anchor of a",
    " * The sections of upstream's connect troubleshooting page. That page is gone in this fork, and",
  ),
  // Development docs clone this repository and document no forge mirror of another project's.
  ...inFiles(
    ["docs/operations/00_development.md"],
    "git clone -c core.longpaths=true https://github.com/pingdotgg/t3code.git",
    `git clone -c core.longpaths=true https://github.com/${id.repository}.git`,
  ),
  ...inFiles(
    ["docs/operations/00_development.md"],
    "GitHub is the source of truth; [source.tanstack.com/@pingdotgg/t3code](https://source.tanstack.com/@pingdotgg/t3code) is a two-way mirror for parallel agent work:",
    "BD Code has none. GitHub is the source of truth, and `gh` is the forge CLI",
  ),
  // The install guide: no hosted installer, no npm package, no package-manager or store listings.
  ...inFiles(
    ["docs/user/install.md"],
    lines("```bash", "curl -fsSL https://t3.codes/install.sh | sh", "```"),
    lines(
      "BD Code has no hosted installer and is not on npm: `npx t3` and `npm i -g t3` name another",
      "product. Download the release archive for your platform from",
      "[GitHub Releases](https://github.com/" +
        id.releasesRepository +
        "/releases), then either run the install",
      "script it carries, or unpack it by hand.",
      "",
      "```bash",
      "T3CODE_VERSION=<version> sh scripts/install.sh",
      "```",
    ),
  ),
  ...inFiles(
    ["docs/user/install.md"],
    lines("To try BD Code once without installing it, run `npx t3@latest` instead (needs"),
    lines(
      "To try a release once without installing it, unpack the archive anywhere and run its `" +
        id.cliBinary +
        "`",
    ),
  ),
  ...inFiles(
    ["docs/user/install.md"],
    "git clone https://github.com/pingdotgg/t3code",
    `git clone https://github.com/${id.repository}`,
  ),
  ...inFiles(
    ["docs/user/install.md"],
    "cd t3code && vp i && vp run build:desktop",
    `cd ${id.cliBinary} && vp i && vp run build:desktop`,
  ),
  ...inFiles(
    ["docs/user/install.md"],
    lines(
      "Download a release from [GitHub Releases](https://github.com/pingdotgg/t3code/releases),",
      "or use a package manager:",
    ),
    lines(
      "Download the desktop build for your platform from",
      "[GitHub Releases](https://github.com/" +
        id.releasesRepository +
        "/releases). There is no package-manager",
      "or store distribution.",
    ),
  ),
  ...inFiles(
    ["docs/user/install.md"],
    "`T3-Code.AppImage`",
    `\`${id.productName.split(" ")[0]}-Code.AppImage\``,
  ),
  ...inFiles(
    ["docs/user/install.md"],
    "**t3 command** in **Settings → About**",
    `**${id.cliBinary} command** in **Settings → About**`,
  ),
  ...inFiles(["docs/user/triage.md"], "npx t3 triage", `${id.cliBinary} triage`),
  // Links into the repository's own docs, and its own stars.
  ...inFiles(
    [
      "apps/web/src/components/GitHubStarPrompt.tsx",
      "apps/web/src/components/desktopUpdate.logic.ts",
      "apps/web/src/components/settings/MultipleAccountsNote.tsx",
      "apps/web/src/components/workflows/WorkflowRunsView.tsx",
    ],
    "pingdotgg/t3code",
    id.repository,
  ),
  // Package metadata, installer text, dev tooling defaults and the project-file schema's
  // documentation pointer name BD Code, never another product.
  ...inFiles(
    ["scripts/build-desktop-artifact.ts"],
    '      maintainer: "T3 Tools <hello@t3.codes>",',
    `      maintainer: "${id.productName} <${id.gitIdentity.email}>",`,
  ),
  ...inFiles(
    ["scripts/build-desktop-artifact.ts"],
    lines('    homepage: "https://t3.codes",', '    author: "T3 Tools",'),
    lines(
      `    homepage: "https://github.com/${id.releasesRepository}/releases",`,
      `    author: "${id.productName}",`,
    ),
  ),
  ...inFiles(
    ["scripts/install.sh"],
    "Install the desktop app from https://t3.codes/download, or run a server",
    "Install the desktop app from https://github.com/${repo}/releases, or run a server",
  ),
  ...inFiles(
    ["packages/contracts/src/t3ProjectFile.ts"],
    "See https://t3.codes for documentation.",
    `See https://github.com/${id.repository}/blob/main/docs/user/project-settings.md for documentation.`,
  ),
  ...inFiles(
    ["scripts/mobile-native-client.ts"],
    'environment.T3_NATIVE_CLIENT_REPOSITORY ?? "pingdotgg/t3code"',
    `environment.T3_NATIVE_CLIENT_REPOSITORY ?? "${id.repository}"`,
  ),
  ...inFiles(
    ["scripts/mobile-showcase-environment.ts"],
    'repositoryUrl: "https://github.com/pingdotgg/t3code.git"',
    `repositoryUrl: "https://github.com/${id.repository}.git"`,
  ),
  ...inFiles(
    [
      "apps/web/src/components/GitHubStarPrompt.test.ts",
      "apps/web/src/components/desktopUpdate.logic.test.ts",
    ],
    "pingdotgg/t3code",
    id.repository,
  ),
  ...inFiles(["apps/web/src/lib/bootError.test.ts"], '"npx t3 triage"', `"${id.cliBinary} triage"`),
  ...inFiles(
    ["apps/mobile/README.md"],
    "`pingdotgg/t3code` and HEAD is pushed",
    `\`${id.repository}\` and HEAD is pushed`,
  ),
  ...inFiles(
    ["docs/user/faq.md"],
    " [Tracking issue](https://github.com/pingdotgg/t3code/issues/24649)",
    "",
  ),

  // Upstream's bare name left in what a person reads (the "T3 tools" field title, the resource
  // monitor, CLI output, server errors and logs). Each names the product, so it follows identity.
  ...inFiles(
    ["apps/web/src/components/chat/McpAppFrame.tsx"],
    'message: "T3 could not ask for approval here."',
    `message: "${id.productName} could not ask for approval here."`,
  ),
  ...inFiles(
    ["apps/web/src/components/chat/ThreadDetailsUsage.tsx"],
    "<T>Measured by T3&apos;s gateway</T>",
    `<T>Measured by ${id.productName}&apos;s gateway</T>`,
  ),
  ...inFiles(
    ["apps/web/src/components/usage/UsageLocalCompute.tsx"],
    "No requests through T3 in the last ",
    `No requests through ${id.productName} in the last `,
  ),
  ...inFiles(
    ["packages/client-runtime/src/state/inferencePresentation.ts"],
    "`T3 sends up to ${config.maxConcurrency}`",
    "`" + id.productName + " sends up to ${config.maxConcurrency}`",
  ),
  ...inFiles(
    ["apps/mobile/src/features/pull-requests/pullRequestAgentTasks.ts"],
    "using T3's pull request watch.",
    `using ${id.productName}'s pull request watch.`,
  ),
  ...inFiles(
    ["packages/provider-omp/src/settings.ts", "packages/provider-pi/src/settings.ts"],
    'title: "T3 tools",',
    `title: "${id.productName} tools",`,
  ),
  ...inFiles(
    ["apps/server/src/project/ManagedProjectFolders.ts"],
    "otherwise point T3CODE_HOME (or --base-dir) at a folder outside it.",
    `otherwise point ${id.homeEnv} (or --base-dir) at a folder outside it.`,
  ),
  ...inFiles(
    ["apps/server/src/preview/PreviewBrowser.ts"],
    "`T3 could not install its headless browser: ${this.detail} Try again.`",
    "`" + id.productName + " could not install its headless browser: ${this.detail} Try again.`",
  ),
  ...inFiles(
    ["apps/server/src/preview/PreviewBrowser.ts"],
    "`T3 is installing its headless browser (${progress}). Try again in a minute.`",
    "`" +
      id.productName +
      " is installing its headless browser (${progress}). Try again in a minute.`",
  ),
  ...inFiles(
    ["apps/server/src/preview/PreviewBrowser.ts"],
    "`T3's headless browser is not available on ${this.platform}-${this.arch}:",
    "`" + id.productName + "'s headless browser is not available on ${this.platform}-${this.arch}:",
  ),
  ...inFiles(
    ["apps/server/src/preview/PreviewBrowser.ts"],
    "Check free disk space in T3's home directory.",
    `Check free disk space in ${id.productName}'s home directory.`,
  ),
  ...inFiles(
    ["apps/server/src/preview/PreviewBrowser.ts"],
    "Could not save the browser in T3's home directory.",
    `Could not save the browser in ${id.productName}'s home directory.`,
  ),
  ...inFiles(
    ["apps/server/src/cli/browser.ts"],
    'Command.withDescription("Manage T3\'s headless browser on this host."),',
    `Command.withDescription("Manage ${id.productName}'s headless browser on this host."),`,
  ),
  ...inFiles(
    ["apps/server/src/inference/InferenceGateway.ts"],
    '"T3\'s gateway does not forward this route."',
    `"${id.productName}'s gateway does not forward this route."`,
  ),
  ...inFiles(
    ["apps/server/src/environment/ServerEnvironmentLabel.ts"],
    '?? "T3 environment"',
    `?? "${id.productName} environment"`,
  ),
  ...inFiles(
    ["apps/server/src/provider/CodexManagedRuntime.ts"],
    "Restart T3 and retry.",
    `Restart ${id.productName} and retry.`,
  ),
  ...inFiles(
    ["apps/server/src/provider/AcpRegistrySessions.ts"],
    "Could not create a T3 thread for the ACP session.",
    `Could not create a ${id.productName} thread for the ACP session.`,
  ),
  ...inFiles(
    ["apps/server/src/provider/antigravityAuthSupport.ts"],
    "The T3 runtime path cannot be used to suppress Antigravity browser launches.",
    `The ${id.productName} runtime path cannot be used to suppress Antigravity browser launches.`,
  ),
  ...inFiles(
    ["apps/server/src/ws.ts"],
    "Delete the imported T3 thread before deleting its native ACP session.",
    `Delete the imported ${id.productName} thread before deleting its native ACP session.`,
  ),
  ...inFiles(
    ["apps/server/src/provider/CodexAuthCallbackPage.ts"],
    '<div class="brand"><strong>T3</strong> Code</div>',
    `<div class="brand"><strong>${firstWord(id.productName)}</strong> ${id.productName.slice(firstWord(id.productName).length + 1)}</div>`,
  ),
  // The fork never links T3 Connect (bd/specs/relay-and-mobile.md, 1.4): without a relay, this
  // line is what the server log shows on every start, and it names a feature BD Code does not have.
  ...inFiles(
    ["apps/server/src/relay/AgentAwarenessRelay.ts"],
    '"agent activity publishing standby; waiting for T3 Connect link reconciliation"',
    '"agent activity publishing to a relay is standby: no relay is configured. Phone notifications do not depend on it"',
  ),
  ...inFiles(
    ["apps/server/src/relay/AgentAwarenessRelay.ts"],
    '"agent activity publishing disabled by T3 Connect configuration"',
    '"agent activity publishing to the relay is off in its configuration"',
  ),
  ...inFiles(
    ["apps/server/src/binCli.ts"],
    '"T3 Connect commands are unavailable: this build is missing T3 Connect public configuration."',
    '"The connect commands are unavailable: BD Code has no T3 Connect. Reach this environment from other devices through its routes under Settings → Sharing & access, or through a relay of your own."',
  ),
  // `bdcode up` ships; its help used to offer a tunnel BD Code does not have.
  ...inFiles(
    ["apps/server/src/cli/up.ts"],
    '"Allow access through T3 Connect with your T3 account. Turn off with --no-connect.",',
    '"BD Code has no T3 Connect, so this flag only reports that. Other devices reach this machine over your network; see Settings → Sharing & access.",',
  ),
  ...inFiles(
    ["apps/server/src/cli/up.ts"],
    "a new machine gets T3 Connect. A restart stops running agent turns.",
    "a new machine gets local network access. A restart stops running agent turns.",
  ),
  ...inFiles(
    ["apps/server/src/cli/up.ts"],
    '    { command: "bdcode up --connect", description: "Turn on T3 Connect. Keep other settings." },\n',
    "",
  ),
  ...inFiles(
    ["apps/server/src/cloud/bootService.ts"],
    "do not run T3 with sudo.",
    `do not run ${id.productName} with sudo.`,
  ),
  // Where BD Code keeps its data, as the user docs say it.
  ...inFiles(
    ["apps/server/src/auth/McpOAuth.ts"],
    "in its T3 home (~/.t3 by default).",
    `in its ${id.productName} home (~/${id.dataDir} by default).`,
  ),
  ...inFiles(
    ["packages/provider-acp/src/server/AcpSessionRuntime.ts"],
    '"Cannot identify the current T3 process group"',
    `"Cannot identify the current ${id.productName} process group"`,
  ),
  ...inFiles(
    ["apps/server/src/cli/up.ts"],
    '"on · your T3 account"',
    '"on · your T3 Connect account"',
  ),
  ...inFiles(
    ["apps/server/src/cli/up.ts"],
    '"T3 Connect is unavailable in this build.",',
    '"BD Code has no T3 Connect. Other devices reach this machine over your network; see Settings → Sharing & access.",',
  ),
  ...inFiles(
    ["apps/server/src/binCli.ts"],
    'Command.withDescription("T3 Connect is unavailable in builds without public configuration."),',
    'Command.withDescription("Unavailable: BD Code has no T3 Connect."),',
  ),
  ...inFiles(
    ["packages/contracts/src/guestShare.ts"],
    'connect_unavailable: "Guest links need a running T3 Connect tunnel.",',
    'connect_unavailable: "Guest links need this environment to have a relay address, and it has none.",',
  ),
  ...inFiles(
    ["packages/contracts/src/t3ProjectFile.ts"],
    'title: "T3 project file",',
    `title: "${id.productName} project file",`,
  ),
  ...inFiles(
    ["packages/contracts/src/t3ProjectFile.ts"],
    '"When true, T3 stops this action\'s terminal and child processes when its thread settles.",',
    `"When true, ${id.productName} stops this action's terminal and child processes when its thread settles.",`,
  ),
  // The schema address named upstream's site; no schema is checked in here, so there is none.
  ...inFiles(
    ["packages/contracts/src/t3ProjectFile.ts"],
    lines(
      'export const T3_PROJECT_FILE_NAME = "t3.json";',
      "",
      'export const T3_PROJECT_FILE_SCHEMA_URL = "https://t3.codes/schema/t3.json";',
    ),
    'export const T3_PROJECT_FILE_NAME = "t3.json";',
  ),
  ...inFiles(
    ["packages/contracts/src/t3ProjectFile.ts"],
    'description: `URL of the JSON Schema for this file, typically "${T3_PROJECT_FILE_SCHEMA_URL}".`,',
    'description: "URL of the JSON Schema for this file.",',
  ),
  ...inFiles(
    ["packages/shared/src/t3ProjectFile.ts"],
    'import { T3ProjectFile, T3_PROJECT_FILE_SCHEMA_URL } from "@t3tools/contracts";',
    'import { T3ProjectFile } from "@t3tools/contracts";',
  ),
  ...inFiles(
    ["packages/shared/src/t3ProjectFile.ts"],
    lines(
      '    $schema: "https://json-schema.org/draft/2020-12/schema",',
      "    $id: T3_PROJECT_FILE_SCHEMA_URL,",
    ),
    '    $schema: "https://json-schema.org/draft/2020-12/schema",',
  ),
  // Managed policy is BD Code's own: an administrator's policy for T3 Code does not apply to it.
  ...inFiles(
    ["packages/shared/src/managedPolicyFile.ts"],
    '  "/Library/Managed Preferences/com.t3tools.t3code.plist";',
    `  "/Library/Managed Preferences/${id.appId}.plist";`,
  ),
  ...inFiles(
    ["packages/shared/src/managedPolicyFile.ts"],
    'const WINDOWS_POLICY_SUBKEY = "SOFTWARE\\\\Policies\\\\T3Tools\\\\T3Code";',
    `const WINDOWS_POLICY_SUBKEY = "SOFTWARE\\\\Policies\\\\BDCode";`,
  ),
  ...inFiles(
    ["apps/server/src/policy/policyTemplates.ts"],
    '    <target prefix="t3code" namespace="T3Tools.Policies.T3Code" />',
    `    <target prefix="${id.cliBinary}" namespace="BDCode.Policies" />`,
  ),
  ...inFiles(
    ["apps/server/src/policy/policyTemplates.ts"],
    "/** A device configuration profile that installs `document` for `com.t3tools.t3code`. */",
    `/** A device configuration profile that installs \`document\` for \`${id.appId}\`. */`,
  ),
  ...inFiles(
    ["apps/server/src/policy/policyTemplates.ts"],
    "        PayloadIdentifier: `com.t3tools.t3code.policy.${uuids.payload}`,",
    `        PayloadIdentifier: \`${id.appId}.policy.\${uuids.payload}\`,`,
  ),
  ...inFiles(
    ["apps/server/src/policy/policyTemplates.ts"],
    '        PayloadType: "com.t3tools.t3code",',
    `        PayloadType: "${id.appId}",`,
  ),
  ...inFiles(
    ["apps/server/src/policy/policyTemplates.ts"],
    "    PayloadIdentifier: `com.t3tools.t3code.policy`,",
    `    PayloadIdentifier: \`${id.appId}.policy\`,`,
  ),
  // The GNOME extension BD Code installs is its own, so it neither replaces nor collides with
  // T3 Code's: a UUID under BD Code's own domain and a D-Bus name of its own.
  ...inFiles(
    ["apps/desktop/gnome-extension/metadata.json", "apps/desktop/gnome-extension/bundle.json"],
    '  "uuid": "snap-shot@t3.codes",',
    `  "uuid": "${GNOME_EXTENSION_UUID}",`,
  ),
  ...inFiles(
    ["apps/desktop/gnome-extension/metadata.json"],
    '  "url": "https://github.com/pingdotgg/t3code"',
    `  "url": "https://github.com/${id.repository}"`,
  ),
  ...inFiles(
    ["apps/server/src/cli/uninstall.ts"],
    'const GNOME_SNAPSHOT_EXTENSION_UUID = "snap-shot@t3.codes";',
    `const GNOME_SNAPSHOT_EXTENSION_UUID = "${GNOME_EXTENSION_UUID}";`,
  ),
  ...inFiles(
    ["apps/desktop/gnome-extension/extension.js", "apps/desktop/src/snapShot/LinuxSnapShot.ts"],
    '"org.gnome.Shell.Extensions.T3SnapShot";',
    '"org.gnome.Shell.Extensions.BDSnapShot";',
  ),
  ...inFiles(
    ["apps/desktop/gnome-extension/extension.js", "apps/desktop/src/snapShot/LinuxSnapShot.ts"],
    '"/org/gnome/Shell/Extensions/T3SnapShot";',
    '"/org/gnome/Shell/Extensions/BDSnapShot";',
  ),
  // The About page's store links went to T3 Code's mobile app. BD Code publishes none, so the row
  // and its search entry are gone (and MobileAppSettingsRow.tsx with them).
  ...inFiles(
    ["apps/web/src/components/settings/SettingsPanels.tsx"],
    lines(
      'import { MobileAppSettingsRow } from "./MobileAppSettingsRow";',
      'import { UninstallSettingsSection } from "./UninstallSettingsSection";',
    ),
    'import { UninstallSettingsSection } from "./UninstallSettingsSection";',
  ),
  ...inFiles(
    ["apps/web/src/components/settings/SettingsPanels.tsx"],
    lines("        <MobileAppSettingsRow />", "        {primaryEnvironmentId === null ? null : ("),
    "        {primaryEnvironmentId === null ? null : (",
  ),
  ...inFiles(
    ["apps/web/src/components/settings/settingsSearch.ts"],
    lines(
      "  {",
      '    id: "mobile-app",',
      '    title: msg("Mobile app"),',
      '    to: "/settings/about",',
      '    searchTerms: [msg("phone tablet iPhone iPad iOS Android App Store Google Play QR")],',
      "  },",
      "  {",
      '    id: "welcome-page",',
    ),
    lines("  {", '    id: "welcome-page",'),
  ),
  // Comments in the server's source ship inside its executable.
  ...inFiles(
    ["packages/shared/src/FeatureFlags.ts"],
    "  /** The public client ID of the T3 Code for GitHub app; unset turns its sign-in off. */",
    "  /** The public client ID of the GitHub app to sign in with; unset turns its sign-in off. */",
  ),
];

/**
 * Files written whole from identity. `--check` fails when one differs, and the run rewrites it, so
 * a fork-only file keeps in step where an anchor (upstream's text to ours) could only report.
 */
const GENERATED: readonly Generated[] = [
  {
    file: "packages/shared/src/appLinkSchemes.ts",
    render: () =>
      lines(
        "// Generated from bd/rebrand/identity.ts by bd/rebrand/rebrand.ts; run the tool instead of editing.",
        "/**",
        " * The schemes this app's channels answer links on: production, development and preview.",
        " * Clients import them from here; no other file writes a scheme as a literal (ADR-0003).",
        " */",
        `export const APP_LINK_SCHEMES = ["${id.urlScheme}", "${id.devUrlScheme}", "${id.previewUrlScheme}"] as const;`,
        "export const APP_LINK_SCHEME = APP_LINK_SCHEMES[0];",
        "export const APP_LINK_DEV_SCHEME = APP_LINK_SCHEMES[1];",
        "",
      ),
  },
];

/** Token replacements limited to files where every occurrence is identity. */
/** Files whose every "T3 home" is the data folder a person reads about, catalogs included. */
const T3_HOME_FILES = [
  "apps/web/src/components/settings/LabsSettingsPanel.tsx",
  "apps/web/src/components/settings/StorageSettings.tsx",
  "apps/server/src/serverOwnership.ts",
  "apps/server/src/serviceLauncher.ts",
  "apps/server/src/cli/service.ts",
  "apps/server/src/cli/uninstall.ts",
  "apps/server/src/cli/up.ts",
  "apps/server/src/cli/policy.ts",
  "apps/server/src/workflows/Workflows.ts",
  "apps/server/src/project/ManagedProjectFolders.ts",
  "apps/server/src/serviceLauncher.test.ts",
  "apps/server/src/serverRuntimeState.test.ts",
  "apps/server/src/cli/uninstall.test.ts",
  "apps/server/src/cloud/bootService.ts",
  "apps/server/src/auth/McpOAuth.ts",
  "apps/desktop/src/app/DesktopApp.ts",
  "apps/desktop/src/backend/DesktopBackendPool.ts",
  "apps/desktop/src/backend/DesktopHomeOwner.ts",
  "apps/web/src/i18n/translations/",
  "apps/desktop/src/i18n/translations/",
];

/**
 * Each locale's own words for the renamed strings, by catalog file: the phrases a translation used
 * for upstream's name where the English changed, so a merge that brings upstream's catalogs back
 * carries the fix again. Scoped to one file, where each phrase occurs once.
 */
const T3_TRANSLATIONS: Record<string, ReadonlyArray<readonly [string, string]>> = {
  "apps/web/src/i18n/translations/de.json": [
    ["T3-Home", `${id.productName}-Home`],
    ["T3-Server", `${id.productName}-Server`],
    ["als T3-Threads", `als ${id.productName}-Threads`],
    ["T3 Desktop für", `${id.productName} Desktop für`],
    ["T3-Prozess", `${id.productName}-Prozess`],
    ["Systembedarf von T3", `Systembedarf von ${id.productName}`],
    ["bekannte T3-Vorgänge", `bekannte ${id.productName}-Vorgänge`],
  ],
  "apps/web/src/i18n/translations/es.json": [
    ["carpeta de inicio de T3", `carpeta de inicio de ${id.productName}`],
    ["directorio T3 de este servidor", `directorio ${id.productName} de este servidor`],
    ["servidor de T3", `servidor de ${id.productName}`],
    ["como hilos de T3.", `como hilos de ${id.productName}.`],
    ["Usa T3 para escritorio", `Usa ${id.productName} para escritorio`],
    ["Proceso de T3", `Proceso de ${id.productName}`],
    ["Huella del sistema de T3", `Huella del sistema de ${id.productName}`],
    ["operaciones conocidas de T3", `operaciones conocidas de ${id.productName}`],
  ],
  "apps/web/src/i18n/translations/fr.json": [
    ["répertoire T3 de ce serveur", `répertoire ${id.productName} de ce serveur`],
    ["serveur T3", `serveur ${id.productName}`],
    ["sous forme de fils T3.", `sous forme de fils ${id.productName}.`],
    ["Utilisez T3 desktop pour", `Utilisez l'application ${id.productName} pour`],
    ["Processus T3", `Processus ${id.productName}`],
    ["Empreinte système de T3", `Empreinte système de ${id.productName}`],
    ["opérations T3 connues", `opérations ${id.productName} connues`],
  ],
  "apps/web/src/i18n/translations/ja.json": [
    ["T3 ホーム", `${id.productName} ホーム`],
    ["T3 サーバー", `${id.productName} サーバー`],
    ["T3 のスレッドとして", `${id.productName} のスレッドとして`],
    ["T3 デスクトップを", `${id.productName} デスクトップを`],
    ["T3 プロセス", `${id.productName} プロセス`],
    ["T3 のシステム使用量", `${id.productName} のシステム使用量`],
    ["既知の T3 の操作", `既知の ${id.productName} の操作`],
  ],
  "apps/web/src/i18n/translations/ko.json": [
    ["T3 홈", `${id.productName} 홈`],
    ["T3 서버", `${id.productName} 서버`],
    ["T3 스레드로", `${id.productName} 스레드로`],
    ["T3 데스크톱을", `${id.productName} 데스크톱을`],
    ["T3 프로세스", `${id.productName} 프로세스`],
    ["T3 시스템 사용량", `${id.productName} 시스템 사용량`],
    ["알려진 T3 작업", `알려진 ${id.productName} 작업`],
  ],
  "apps/web/src/i18n/translations/pt-BR.json": [
    ["servidor T3", `servidor ${id.productName}`],
    ["pasta T3 deste servidor", `pasta ${id.productName} deste servidor`],
    ["como threads do T3.", `como threads do ${id.productName}.`],
    ["o T3 para desktop", `o ${id.productName} para desktop`],
    ["Processo do T3", `Processo do ${id.productName}`],
    ["Consumo do sistema T3", `Consumo do sistema ${id.productName}`],
    ["operações conhecidas do T3", `operações conhecidas do ${id.productName}`],
  ],
  "apps/web/src/i18n/translations/ru.json": [
    ["домашней папке T3", `домашней папке ${id.productName}`],
    ["домашнюю папку T3", `домашнюю папку ${id.productName}`],
    ["домашней папки T3", `домашней папки ${id.productName}`],
    ["сервера T3", `сервера ${id.productName}`],
    ["как треды T3.", `как треды ${id.productName}.`],
    ["десктопный T3 для", `десктопное приложение ${id.productName} для`],
    ["Процесс T3", `Процесс ${id.productName}`],
    ["Ресурсы системы T3", `Ресурсы системы ${id.productName}`],
    ["операции T3,", `операции ${id.productName},`],
  ],
  "apps/web/src/i18n/translations/sv.json": [
    ["T3-hemmappen", `${id.productName}-hemmappen`],
    ["T3-hemkatalog", `${id.productName}-hemkatalog`],
    ["T3-servern", `${id.productName}-servern`],
    ["som T3-trådar.", `som ${id.productName}-trådar.`],
    ["T3-skrivbordsappen", `${id.productName}-skrivbordsappen`],
    ["T3-process", `${id.productName}-process`],
    ["T3:s systemavtryck", `${id.productName}s systemavtryck`],
    ["kända T3-åtgärder", `kända ${id.productName}-åtgärder`],
  ],
  "apps/web/src/i18n/translations/zh.json": [
    ["T3 主目录", `${id.productName} 主目录`],
    ["T3 服务器", `${id.productName} 服务器`],
    ["导入 T3 会话并继续", `导入 ${id.productName} 会话并继续`],
    ["T3 桌面版", `${id.productName} 桌面版`],
    ["T3 进程", `${id.productName} 进程`],
    ["T3 系统资源占用", `${id.productName} 系统资源占用`],
    ["已知的 T3 操作", `已知的 ${id.productName} 操作`],
  ],
  "apps/desktop/src/i18n/translations/de.json": [["T3-Home", `${id.productName}-Home`]],
  "apps/desktop/src/i18n/translations/es.json": [
    ["Este directorio de T3", `Este directorio de ${id.productName}`],
  ],
  "apps/desktop/src/i18n/translations/fr.json": [["Ce home T3", `Ce home ${id.productName}`]],
  "apps/desktop/src/i18n/translations/ja.json": [["T3 ホーム", `${id.productName} ホーム`]],
  "apps/desktop/src/i18n/translations/ko.json": [["T3 홈", `${id.productName} 홈`]],
  "apps/desktop/src/i18n/translations/ru.json": [
    ["Этот домашний каталог T3", `Этот домашний каталог ${id.productName}`],
  ],
  "apps/desktop/src/i18n/translations/sv.json": [["T3-hemkatalog", `${id.productName}-hemkatalog`]],
  "apps/desktop/src/i18n/translations/zh.json": [["T3 主目录", `${id.productName} 主目录`]],
};

const SWEEPS: Sweep[] = [
  // The desktop app's first-launch command setup names the launcher in its messages, logs and
  // lookups; `@t3tools` imports are the only other `t3` in the file.
  ...(
    [
      ['"t3"', `"${id.cliBinary}"`],
      ["t3.cmd", `${id.cliBinary}.cmd`],
      ["t3.exe", `${id.cliBinary}.exe`],
      ["`t3`", `\`${id.cliBinary}\``],
      [" t3 ", ` ${id.cliBinary} `],
      [" t3.", ` ${id.cliBinary}.`],
      [' t3"', ` ${id.cliBinary}"`],
    ] as const
  ).map(([from, to]): Sweep => ({
    scope: ["apps/desktop/src/app/DesktopCliCommand.ts"],
    from,
    to,
  })),
  // The CLI names itself in its own messages, help and tests: `t3 <command>` and `t3` are the
  // command. Package specs (`t3@latest`, `npx t3`) and `t3_` storage names carry no backtick. The
  // vcs driver's `t3 checkpoint` commit messages, the AppArmor profile's writer marker and a test's
  // `t3` branch are identifiers, so those files are not swept.
  {
    scope: [
      "apps/server/src/cli/",
      "apps/server/src/cloud/",
      "apps/server/src/mcp/",
      "apps/server/src/triage/",
      "apps/server/src/workflows/",
      "apps/server/src/policy/",
      "apps/server/src/peer/",
      "apps/server/src/relay/",
      "apps/server/src/startupAccess.ts",
      "apps/server/src/serviceLauncher.ts",
      "apps/server/src/serviceLauncher.test.ts",
      "apps/server/src/orchestration-v2/DelegatedCompletionDelivery.test.ts",
      "apps/server/src/orchestration-v2/ThreadSearch.test.ts",
      "apps/server/src/orchestration-v2/messageSearchIndex.ts",
    ],
    from: "`t3 ",
    to: `\`${id.cliBinary} `,
  },
  {
    scope: ["apps/server/src/cli/", "apps/server/src/cloud/"],
    from: "`t3`",
    to: `\`${id.cliBinary}\``,
  },
  // Tests of the background service name its unit, plist and task as the code does. The label goes
  // first: it contains the unit's name.
  ...(
    [
      ["com.t3tools.t3code.service", `${id.appId}.service`],
      ["t3code.service", `${id.cliBinary}.service`],
      ["t3code-task.xml", `${id.cliBinary}-task.xml`],
      ['"AppData", "Local", "t3code",', `"AppData", "Local", "${id.cliBinary}",`],
      ["/TN t3code-PC-theo", `/TN ${id.cliBinary}-PC-theo`],
    ] as const
  ).map(([from, to]): Sweep => ({
    scope: [
      "apps/server/src/cloud/bootService.test.ts",
      "apps/server/src/cloud/selfUpdate.test.ts",
      "apps/server/src/cloud/serviceProtection.test.ts",
      "apps/server/src/cli/service.test.ts",
      "apps/server/src/cli/up.test.ts",
      "apps/server/src/cli/update.test.ts",
      "apps/server/src/cli/uninstall.test.ts",
      "apps/server/src/cli/up.connect.test.ts",
      "apps/server/src/serverRuntimeState.test.ts",
    ],
    from,
    to,
  })),
  // The launcher the install script writes, when upstream's own `~/.local/bin/t3` path returns.
  {
    scope: ["scripts/install.sh"],
    from: "${bin_dir}/t3",
    to: `\${bin_dir}/${id.cliBinary}`,
  },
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
    // The bundle id, in the app config, its plugins' fixtures, and every script or skill that
    // launches the dev or showcase build by package name.
    scope: [
      "apps/mobile/app.config.ts",
      "apps/mobile/app.config.test.ts",
      "apps/mobile/plugins/",
      "scripts/",
      ".agents/skills/test-t3-mobile/",
    ],
    from: "com.m3tools.m3code",
    to: id.appId,
  },
  // The dev client starts under its own channel's scheme (bd/specs/relay-and-mobile.md, J2).
  ...(
    [
      ["--scheme t3code-dev", `--scheme ${id.devUrlScheme}`],
      ["--scheme t3code-preview", `--scheme ${id.previewUrlScheme}`],
      ['--scheme t3code"', `--scheme ${id.urlScheme}"`],
      ['"t3code-dev",', `"${id.devUrlScheme}",`],
    ] as const
  ).map(([from, to]): Sweep => ({
    scope: ["apps/mobile/package.json", "scripts/mobile-e2e.ts", "scripts/scenarios/start-app.ts"],
    from,
    to,
  })),
  // The web client calls the command by its name in the Settings row, its search index and its
  // state messages; upstream's bare `t3` there is a rename leftover.
  ...(
    [
      ["install t3", `install ${id.cliBinary}`],
      ["remove t3", `remove ${id.cliBinary}`],
      ["add t3 to PATH", `add ${id.cliBinary} to PATH`],
      ["Another t3 at", `Another ${id.cliBinary} at`],
      ["`t3`", `\`${id.cliBinary}\``],
      ["t3 command", `${id.cliBinary} command`],
      ["The t3 command", `The ${id.cliBinary} command`],
    ] as const
  ).map(([from, to]): Sweep => ({
    scope: [
      "apps/web/src/components/settings/CliCommandSettingsRow.tsx",
      "apps/web/src/components/settings/settingsSearch.ts",
      "apps/web/src/state/desktopCliCommand.ts",
    ],
    from,
    to,
  })),
  // Triage looks at BD Code's own repository, never another project's (bd/specs/privacy-closeout.md,
  // item 2): the source the server clones, the playbook the agent fetches, the issues it searches
  // and the tracker it files into. The playbook and its embedded copy must stay byte-identical.
  {
    scope: [
      "apps/server/src/triage/",
      ".github/triage/",
      "apps/server/src/triage/TriageService.ts",
    ],
    from: "pingdotgg/t3code",
    to: id.repository,
  },
  // Device tooling launches the development build and opens its links.
  {
    scope: [
      "scripts/mobile-behavior/device.ts",
      "scripts/mobile-e2e/device.ts",
      "scripts/mobile-e2e/journey.ts",
      "scripts/mobile-native-client.ts",
      "scripts/scenarios/t3-mobile.ts",
    ],
    from: "t3code-dev",
    to: id.devUrlScheme,
  },

  // Upstream's bare name in copy a person reads, where one phrase covers every place it appears.
  // The catalogs are in scope too: a swept English entry is what lets the catalog step carry each
  // locale's translation to its new key, and a locale that kept the English words follows along.
  ...([["T3 home", `${id.productName} home`]] as const).map(([from, to]): Sweep => ({
    scope: T3_HOME_FILES,
    from,
    to,
  })),
  ...(
    [
      ["T3 server", `${id.productName} server`],
      ["T3 Server", `${id.productName} Server`],
    ] as const
  ).map(([from, to]): Sweep => ({
    scope: [
      "apps/web/src/components/settings/DiagnosticsSettings.tsx",
      "apps/web/src/connection/platform.ts",
      "apps/web/src/components/settings/SavedEnvironmentRows.tsx",
      "apps/server/src/process/processLauncherWorker.ts",
      "apps/server/src/cloud/ConnectReachability.ts",
      "apps/server/src/device/DeviceToolchain.ts",
      "apps/server/src/diagnostics/ProcessDiagnostics.ts",
      "apps/server/src/preview/PreviewBrowser.ts",
      "apps/server/src/cli/browser.ts",
      "apps/server/src/preview/PreviewBrowserHost.ts",
      "apps/server/src/preview/PreviewBrowserHost.test.ts",
      "apps/server/src/device/DeviceService.test.ts",
      "packages/contracts/src/device.ts",
      "packages/provider-muse/src/server/status.ts",
      "packages/provider-muse/src/server/textGeneration.ts",
      "packages/provider-muse/src/server/textGeneration.test.ts",
      "packages/ssh/src/tunnel.ts",
      "packages/ssh/src/tunnel.test.ts",
      "apps/web/src/i18n/translations/",
    ],
    from,
    to,
  })),
  // Web copy that names the product in a translated string: the source and every catalog, so the
  // key follows the new English and each locale's own words follow too (see T3_TRANSLATIONS).
  ...(
    [
      [
        "T3 process",
        `${id.productName} process`,
        "apps/web/src/components/settings/ResourceMonitorDiagnostics.tsx",
      ],
      [
        "T3 system footprint",
        `${id.productName} system footprint`,
        "apps/web/src/components/settings/ResourceMonitorDiagnostics.tsx",
      ],
      [
        "known T3 operations",
        `known ${id.productName} operations`,
        "apps/web/src/components/settings/ResourceMonitorDiagnostics.tsx",
      ],
      [
        "Use T3 desktop for automatic return",
        `Use the ${id.productName} desktop app for automatic return`,
        "apps/web/src/components/settings/CodexSetupSection.tsx",
      ],
      [
        "Resume agent-owned conversations as T3 threads.",
        `Resume agent-owned conversations as ${id.productName} threads.`,
        "apps/web/src/components/settings/AcpSessionManagementSection.tsx",
      ],
    ] as const
  ).map(([from, to, file]): Sweep => ({
    scope: [file, "apps/web/src/i18n/translations/"],
    from,
    to,
  })),
  {
    scope: ["apps/web/src/i18n/translations/"],
    from: "Measured by T3's gateway",
    to: `Measured by ${id.productName}'s gateway`,
  },
  // How each locale said the old name inside the strings above. One phrase, one meaning.
  ...Object.entries(T3_TRANSLATIONS).flatMap(([file, pairs]): Sweep[] =>
    pairs.map(([from, to]): Sweep => ({ scope: [file], from, to })),
  ),
  // The way out of a shared data folder names BD Code's own variable, as the user docs do.
  {
    scope: ["apps/desktop/src/backend/DesktopHomeOwner.ts", "apps/desktop/src/i18n/translations/"],
    from: "set a separate T3CODE_HOME and pair",
    to: `set a separate ${id.homeEnv} and pair`,
  },
  {
    scope: [
      "apps/server/src/cli/browser.ts",
      "apps/server/src/cli/browser.test.ts",
      "apps/server/src/preview/PreviewBrowserHost.ts",
      "apps/server/src/preview/ServerBrowser.ts",
    ],
    from: "T3's browser",
    to: `${id.productName}'s browser`,
  },
  {
    scope: ["apps/server/src/device/SimlockDeviceHost.ts"],
    from: "an answer T3 could not read",
    to: `an answer ${id.productName} could not read`,
  },
  {
    scope: ["packages/provider-acp/src/server/adapter.ts"],
    from: "The active T3 runtime policy",
    to: `The active ${id.productName} runtime policy`,
  },
  {
    scope: ["packages/provider-pi/src/server/adapter.ts"],
    from: "outside an active T3 turn",
    to: `outside an active ${id.productName} turn`,
  },
  {
    scope: [
      "apps/server/src/provider/codexGateway.ts",
      "packages/provider-opencode/src/server/gateway.ts",
    ],
    from: " (T3)`",
    to: ` (${id.productName})\``,
  },
  {
    scope: [
      "apps/server/src/provider/codexGateway.test.ts",
      "packages/provider-opencode/src/server/gateway.test.ts",
    ],
    from: '(T3)"',
    to: `(${id.productName})"`,
  },
  {
    scope: ["apps/server/src/preview/PreviewBrowser.test.ts"],
    from: "T3 could not install its headless browser",
    to: `${id.productName} could not install its headless browser`,
  },
  {
    scope: [
      "apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts",
      "packages/provider-core/src/server/failure.ts",
    ],
    from: "T3 could not confirm",
    to: `${id.productName} could not confirm`,
  },
];

/** The upstream plugin host serves BD Code's address. `bd/plugin-host/httpHandler.ts` keeps the
 * old one as an alias. */
const PLUGIN_ROUTES: Sweep = {
  scope: [
    "m3/plugin-host/",
    "apps/server/src/m3PluginRoute.ts",
    "apps/server/src/m3PluginRoute.test.ts",
    "apps/web/src/components/M3PluginSlotHost.tsx",
  ],
  from: "/api/m3-plugins",
  to: "/api/bd-plugins",
};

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

/** Files upstream names after T3 that `names.ts` does not cover. Anchors use the new path. */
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

  const renames = [
    ...RENAMES,
    ...[...regularFiles]
      .filter((file) => !keepsNames(file))
      .map((file) => ({ from: file, to: renameUpstreamNames(file).text }))
      .filter((rename) => rename.to !== rename.from),
  ];
  const pendingRenames = renames.filter((rename) => regularFiles.has(rename.from));
  for (const rename of pendingRenames) {
    if (regularFiles.has(rename.to)) {
      problems.push(
        `${rename.from}: ${rename.to} exists too; merge them by hand and delete this one`,
      );
    }
  }

  // The path a canonical name is stored at, before and after its rename.
  const locate = (file: string): string => {
    if (regularFiles.has(file)) return file;
    const rename = renames.find((candidate) => candidate.to === file);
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

  for (const generated of GENERATED) {
    const disk = yield* read(generated.file);
    const entry = contents.get(generated.file);
    if (entry === undefined) continue;
    entry.text = generated.render();
    if (entry.text !== disk) changes.push({ file: generated.file, rule: "generated", count: 1 });
  }

  for (const anchor of ANCHORS) {
    // An anchor whose search text survives its own replacement can never be recognised as
    // applied, and applying it again would duplicate the block.
    if (anchor.to.includes(anchor.from)) {
      problems.push(
        `${anchor.file}: the anchor's replacement contains its search text; make the search text longer:\n${anchor.from}`,
      );
    }
    const text = yield* read(anchor.file);
    if (text.length === 0) {
      problems.push(`${anchor.file}: missing, so this anchor cannot be checked:\n${anchor.from}`);
      continue;
    }
    const count = yield* replaceAll(anchor.file, anchor.from, anchor.to);
    if (count > 0) {
      changes.push({ file: anchor.file, rule: "anchor", count });
    } else if (!applies(text, anchor.to) && !applies(text, renameUpstreamNames(anchor.to).text)) {
      problems.push(
        `${anchor.file}: anchor not found. Upstream changed it; re-curate it:\n${anchor.from}`,
      );
    }
  }

  for (const sweep of [...SWEEPS, ARTIFACT_NAMES, PLUGIN_ROUTES]) {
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

  for (const file of regularFiles) {
    if (keepsNames(file)) continue;
    const renamed = renameUpstreamNames(yield* read(file));
    const entry = contents.get(file);
    if (renamed.count > 0 && entry !== undefined) {
      entry.text = renamed.text;
      changes.push({ file, rule: "upstream names", count: renamed.count });
    }
  }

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
        yield* fs.makeDirectory(path.dirname(path.join(root, rename.to)), { recursive: true });
        yield* fs.rename(path.join(root, rename.from), path.join(root, rename.to));
        // A folder the rename emptied goes too, so it does not linger beside its new name.
        let directory = path.dirname(path.join(root, rename.from));
        while (directory !== root && (yield* fs.readDirectory(directory)).length === 0) {
          yield* fs.remove(directory, { recursive: true });
          directory = path.dirname(directory);
        }
      }
      yield* Console.log(`rebrand: ${changes.length} changes.`);
    }
  }

  for (const change of changes)
    yield* Console.log(`  ${change.rule}: ${change.file} (${change.count})`);
  for (const rename of pendingRenames)
    yield* Console.log(`  rename: ${rename.from} -> ${rename.to}`);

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
