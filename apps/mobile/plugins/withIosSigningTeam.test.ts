import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { IOSConfig, compileModsAsync } from "expo/config-plugins";
import { afterEach, describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const { getConfig } = require("expo/config");
// `xcode` is config-plugins' own parser, which pnpm keeps out of this package's node_modules.
const xcode = NodeModule.createRequire(
  NodeModule.createRequire(require.resolve("expo/package.json")).resolve(
    "@expo/config-plugins/package.json",
  ),
)("xcode");

const APP_DIR = NodePath.resolve(import.meta.dirname, "..");
const PHASE_NAME = "BD Code: require the Apple team";
const TEAM_SETTING = "BDCODE_IOS_APPLE_TEAM_ID";
const OWNER_TEAM_ID = "A1B2C3D4E5";

const template = NodeChildProcess.execFileSync(
  "tar",
  [
    "-xOf",
    NodePath.join(NodePath.dirname(require.resolve("expo/package.json")), "template.tgz"),
    "package/ios/HelloWorld.xcodeproj/project.pbxproj",
  ],
  { encoding: "utf8" },
);

const projectRoots: string[] = [];

afterEach(() => {
  for (const root of projectRoots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

const pbxprojPath = (projectRoot: string) =>
  NodePath.join(projectRoot, "ios/HelloWorld.xcodeproj/project.pbxproj");

/** Prebuild's ios.xcodeproj mods, on the Expo template, with the team the config declares. */
async function prebuildIosProject(appleTeamId: string | undefined, times = 1) {
  const projectRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ios-signing-team-"));
  projectRoots.push(projectRoot);
  NodeFS.mkdirSync(NodePath.dirname(pbxprojPath(projectRoot)), { recursive: true });
  NodeFS.writeFileSync(pbxprojPath(projectRoot), template);

  // The app's other xcodeproj mods need the rest of a native project; this one needs the template only.
  const withIosSigningTeam = require("./withIosSigningTeam.cjs");
  for (let attempt = 0; attempt < times; attempt += 1) {
    // Prebuild registers Expo's default plugins after the app's, so they run first (reverse order).
    const config = IOSConfig.DevelopmentTeam.withDevelopmentTeam(
      withIosSigningTeam(
        { name: "HelloWorld", slug: "hello-world", ios: { appleTeamId } },
        { teamSetting: TEAM_SETTING },
      ),
    );
    await compileModsAsync(config, { projectRoot, platforms: ["ios"] });
  }
  const project = xcode.project(pbxprojPath(projectRoot));
  project.parseSync();
  return project;
}

function buildSettingsOf(project: ReturnType<typeof xcode.project>, setting: string) {
  return IOSConfig.Target.getNativeTargets(project)
    .flatMap(([, target]) =>
      IOSConfig.XcodeUtils.getBuildConfigurationsForListId(
        project,
        target.buildConfigurationList,
      ).map(([, buildConfig]) => buildConfig.buildSettings[setting]),
    )
    .filter((value) => value !== undefined);
}

function teamPhase(project: ReturnType<typeof xcode.project>) {
  const [key, target] = IOSConfig.Target.findFirstNativeTarget(project);
  const phases = project.hash.project.objects.PBXShellScriptBuildPhase as Record<
    string,
    { name?: string; shellScript?: string } | string
  >;
  const phase = Object.entries(phases)
    .filter(([id]) => !id.endsWith("_comment"))
    .map(([, value]) => value as { name?: string; shellScript?: string })
    .find((value) => value.name?.replaceAll('"', "") === PHASE_NAME);
  return {
    targetKey: key,
    phaseOrder: (target.buildPhases as { comment: string }[]).map((entry) => entry.comment),
    phase,
  };
}

/** What Xcode runs: the pbxproj string with its quoting undone. */
function shellScriptOf(phase: { shellScript?: string }) {
  const raw = phase.shellScript ?? "";
  expect(raw.startsWith('"') && raw.endsWith('"')).toBe(true);
  return raw.slice(1, -1).replaceAll('\\"', '"');
}

function runPhaseScript(script: string, environment: Record<string, string>) {
  const result = NodeChildProcess.spawnSync("/bin/sh", ["-c", script], {
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...environment },
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("withIosSigningTeam", () => {
  it("is registered by app.config.ts with the team variable as the setting", () => {
    const { exp } = getConfig(APP_DIR, { isModdedConfig: true });
    expect(exp.plugins).toContainEqual([
      "./plugins/withIosSigningTeam.cjs",
      { teamSetting: TEAM_SETTING },
    ]);
  });

  it("writes the owner's team into DEVELOPMENT_TEAM and the team setting", async () => {
    const project = await prebuildIosProject(OWNER_TEAM_ID);
    expect(new Set(buildSettingsOf(project, "DEVELOPMENT_TEAM"))).toEqual(new Set([OWNER_TEAM_ID]));
    expect(new Set(buildSettingsOf(project, TEAM_SETTING))).toEqual(new Set([OWNER_TEAM_ID]));
  });

  it("leaves both out when no team is given, and puts its check first", async () => {
    const project = await prebuildIosProject(undefined);
    expect(buildSettingsOf(project, "DEVELOPMENT_TEAM")).toEqual([]);
    expect(buildSettingsOf(project, TEAM_SETTING)).toEqual([]);

    const { targetKey, phaseOrder, phase } = teamPhase(project);
    expect(targetKey).toBe(IOSConfig.Target.findFirstNativeTarget(project)[0]);
    expect(phaseOrder[0]).toBe(PHASE_NAME);
    const script = shellScriptOf(phase ?? {});
    expect(script).toContain(`[ -z "$${TEAM_SETTING}" ]`);
    expect(script).toContain(`error: ${TEAM_SETTING} is not set`);
  });

  it("adds the check once however often prebuild runs", async () => {
    const project = await prebuildIosProject(OWNER_TEAM_ID, 2);
    const { phaseOrder } = teamPhase(project);
    expect(phaseOrder.filter((name) => name === PHASE_NAME)).toHaveLength(1);
  });

  describe("the build phase", () => {
    const script = () =>
      prebuildIosProject(undefined).then((project) =>
        shellScriptOf(teamPhase(project).phase ?? {}),
      );

    it("lets a simulator build through without a team", async () => {
      const { status, output } = runPhaseScript(await script(), {
        PLATFORM_NAME: "iphonesimulator",
      });
      expect([status, output]).toEqual([0, ""]);
    });

    it("lets a device build through with the team", async () => {
      const { status, output } = runPhaseScript(await script(), {
        PLATFORM_NAME: "iphoneos",
        [TEAM_SETTING]: OWNER_TEAM_ID,
      });
      expect([status, output]).toEqual([0, ""]);
    });

    it.each([
      ["missing", {}],
      ["empty", { [TEAM_SETTING]: "" }],
    ])("fails a device build with a clear message when the team is %s", async (_, environment) => {
      const { status, output } = runPhaseScript(await script(), {
        PLATFORM_NAME: "iphoneos",
        ...environment,
      });
      expect(status).toBe(1);
      expect(output).toContain(`error: ${TEAM_SETTING} is not set.`);
      expect(output).toContain(
        "Set BDCODE_IOS_APPLE_TEAM_ID to its team ID, run expo prebuild again",
      );
    });
  });
});
