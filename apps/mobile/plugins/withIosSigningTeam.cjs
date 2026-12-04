"use strict";

// BD Code: the Apple team is the owner's, read at build time from a variable with no default
// (bd/specs/relay-and-mobile.md, 2.5). Without this check `expo run:ios` signs a device build with
// whichever identity it finds in the keychain, and Xcode's own error does not name the variable.

const { IOSConfig, withXcodeProject } = require("expo/config-plugins");

const PHASE_NAME = "BD Code: require the Apple team";

function teamCheckScript(teamSetting) {
  return [
    "# A simulator build needs no team. A device build without one stops here rather than use another's.",
    `if [ "$PLATFORM_NAME" = "iphoneos" ] && [ -z "$${teamSetting}" ]; then`,
    `  echo "error: ${teamSetting} is not set. An iOS device build is signed by your Apple Developer team."`,
    `  echo "error: Set ${teamSetting} to its team ID, run expo prebuild again, then build."`,
    "  exit 1",
    "fi",
    "",
  ].join("\n");
}

/**
 * Copies `ios.appleTeamId` into a build setting of our own on every target, and adds a first build
 * phase that fails a device build when it is empty. `DEVELOPMENT_TEAM` is not used for the check:
 * `expo run:ios` passes it on the command line from a keychain identity when the project has none.
 */
function withIosSigningTeam(config, { teamSetting }) {
  return withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const team = mod.ios?.appleTeamId?.trim() || "";
    for (const [, target] of IOSConfig.Target.getNativeTargets(project)) {
      for (const [, buildConfig] of IOSConfig.XcodeUtils.getBuildConfigurationsForListId(
        project,
        target.buildConfigurationList,
      )) {
        const settings = buildConfig.buildSettings;
        if (team) settings[teamSetting] = team;
        else delete settings[teamSetting];
      }
    }
    const [targetKey, target] = IOSConfig.Target.findFirstNativeTarget(project);
    target.buildPhases = target.buildPhases.filter((phase) => phase.comment !== PHASE_NAME);
    project.addBuildPhase([], "PBXShellScriptBuildPhase", PHASE_NAME, targetKey, {
      shellPath: "/bin/sh",
      shellScript: teamCheckScript(teamSetting),
      inputPaths: [],
      outputPaths: [],
    });
    target.buildPhases.unshift(target.buildPhases.pop());
    return mod;
  });
}

module.exports = withIosSigningTeam;
