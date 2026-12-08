import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import {
  collectDesktopUninstallCandidates,
  isSafeRemovalPath,
  resolveMacAppBundlePath,
} from "./DesktopUninstall.ts";

it.layer(NodeServices.layer)("DesktopUninstall path resolution", (it) => {
  it.effect("resolves the enclosing macOS .app bundle from an executable path", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      assert.equal(
        resolveMacAppBundlePath(path, "/Applications/BD Code (Beta).app/Contents/MacOS/BD Code"),
        "/Applications/BD Code (Beta).app",
      );
      assert.isNull(resolveMacAppBundlePath(path, "/usr/local/bin/node"));
    }),
  );

  it.effect(
    "refuses to mark root, home, or shared OS container directories as safe to remove",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const home = "/Users/alice";
        const appData = "/Users/alice/Library/Application Support";
        for (const unsafe of [
          "/",
          home,
          "/Applications",
          `${home}/Applications`,
          `${home}/Library`,
          appData,
          `${home}/Library/Caches`,
          `${home}/Library/Preferences`,
          `${home}/Library/LaunchAgents`,
          `${home}/.config`,
          `${home}/.cache`,
        ]) {
          assert.isFalse(
            isSafeRemovalPath({
              path,
              candidate: unsafe,
              homeDirectory: home,
              appDataDirectory: appData,
            }),
            `expected ${unsafe} to be rejected`,
          );
        }
        assert.isTrue(
          isSafeRemovalPath({
            path,
            candidate: `${home}/.bdcode`,
            homeDirectory: home,
            appDataDirectory: appData,
          }),
        );
        assert.isTrue(
          isSafeRemovalPath({
            path,
            candidate: "/Applications/BD Code (Beta).app",
            homeDirectory: home,
            appDataDirectory: appData,
          }),
        );
      }),
  );

  it.effect(
    "collects macOS packaged bundle, baseDir, userData, caches, preferences, and launch agent",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const home = "/Users/alice";
        const appData = `${home}/Library/Application Support`;
        const result = collectDesktopUninstallCandidates({
          path,
          platform: "darwin",
          isPackaged: true,
          executablePath: "/Applications/BD Code (Beta).app/Contents/MacOS/BD Code",
          homeDirectory: home,
          appDataDirectory: appData,
          baseDir: `${home}/.bdcode`,
          userDataPath: `${appData}/bdcode`,
          linuxApplicationsDir: `${home}/.local/share/applications`,
          linuxDesktopEntryName: "io.github.bcolsey.BDCode.desktop",
          appImagePath: Option.none(),
          env: {},
        });

        assert.equal(result.appBundlePath, "/Applications/BD Code (Beta).app");
        assert.include(result.paths, "/Applications/BD Code (Beta).app");
        assert.include(result.paths, `${home}/.bdcode`);
        assert.include(result.paths, `${appData}/bdcode`);
        assert.include(result.paths, `${home}/Library/Caches/io.github.bcolsey.bdcode`);
        assert.include(result.paths, `${home}/Library/Preferences/io.github.bcolsey.bdcode.plist`);
        assert.include(
          result.paths,
          `${home}/Library/Saved Application State/io.github.bcolsey.bdcode.savedState`,
        );
        assert.include(
          result.paths,
          `${home}/Library/LaunchAgents/io.github.bcolsey.bdcode.service.plist`,
        );
      }),
  );

  it.effect("never includes an app bundle in development mode", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const home = "/Users/alice";
      const appData = `${home}/Library/Application Support`;
      const result = collectDesktopUninstallCandidates({
        path,
        platform: "darwin",
        isPackaged: false,
        executablePath:
          "/repo/apps/desktop/.electron-runtime/BD Code (Dev).app/Contents/MacOS/Electron",
        homeDirectory: home,
        appDataDirectory: appData,
        baseDir: `${home}/.bdcode`,
        userDataPath: `${appData}/bdcode-dev`,
        linuxApplicationsDir: `${home}/.local/share/applications`,
        linuxDesktopEntryName: "io.github.bcolsey.BDCode.desktop",
        appImagePath: Option.none(),
        env: {},
      });

      assert.isNull(result.appBundlePath);
      assert.notInclude(result.paths, "/repo/apps/desktop/.electron-runtime/BD Code (Dev).app");
    }),
  );

  it.effect(
    "collects Linux AppImage, caches, desktop entries, GNOME extension, and systemd unit",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const home = "/home/alice";
        const appData = `${home}/.config`;
        const result = collectDesktopUninstallCandidates({
          path,
          platform: "linux",
          isPackaged: true,
          executablePath: "/tmp/.mount_m3code/m3code",
          homeDirectory: home,
          appDataDirectory: appData,
          baseDir: `${home}/.bdcode`,
          userDataPath: `${appData}/bdcode`,
          linuxApplicationsDir: `${home}/.local/share/applications`,
          linuxDesktopEntryName: "io.github.bcolsey.BDCode.desktop",
          appImagePath: Option.some(`${home}/Applications/M3Code.AppImage`),
          env: {},
        });

        assert.equal(result.appBundlePath, `${home}/Applications/M3Code.AppImage`);
        assert.include(result.paths, `${home}/Applications/M3Code.AppImage`);
        assert.include(result.paths, `${home}/.bdcode`);
        assert.include(result.paths, `${home}/.cache/bdcode`);
        assert.include(result.paths, `${home}/.config/systemd/user/bdcode.service`);
        assert.include(
          result.paths,
          `${home}/.local/share/applications/io.github.bcolsey.BDCode.desktop`,
        );
        assert.include(
          result.paths,
          `${home}/.local/share/gnome-shell/extensions/snap-shot@bdcode.bcolsey.github.io`,
        );
      }),
  );

  it.effect("silently filters out unsafe baseDir equal to homeDirectory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "m3-uninstall-safe-" });
      const result = collectDesktopUninstallCandidates({
        path,
        platform: "linux",
        isPackaged: false,
        executablePath: "/usr/bin/node",
        homeDirectory: home,
        appDataDirectory: path.join(home, ".config"),
        baseDir: home,
        userDataPath: path.join(home, ".config", "bdcode"),
        linuxApplicationsDir: path.join(home, ".local", "share", "applications"),
        linuxDesktopEntryName: "io.github.bcolsey.BDCode.desktop",
        appImagePath: Option.none(),
        env: {},
      });
      assert.notInclude(result.paths, path.resolve(home));
    }),
  );
});
