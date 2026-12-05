// @effect-diagnostics nodeBuiltinImport:off - the source check reads the module itself.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";

// Fork (bd/adr/0009): the desktop updater is a stub. Its only dependencies are the state refs, the
// window and the environment, so there is no updater it could configure or poll through; these
// tests pin what every caller sees.

const NO_SELF_UPDATE_REASON = DesktopUpdates.NO_SELF_UPDATE_REASON;

const makeHarness = Effect.sync(function () {
  const sent: Array<{ readonly channel: string; readonly args: ReadonlyArray<unknown> }> = [];
  const electronWindow = {
    sendAll: (channel: string, ...args: ReadonlyArray<unknown>) =>
      Effect.sync(() => {
        sent.push({ channel, args });
      }),
  } as unknown as ElectronWindow.ElectronWindow["Service"];
  const environment = {
    appVersion: "1.2.3",
    runtimeInfo: { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
    defaultDesktopSettings: { updateChannel: "latest" },
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"];
  return {
    sent,
    layer: DesktopUpdates.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          DesktopState.layer,
          Layer.succeed(ElectronWindow.ElectronWindow, electronWindow),
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
        ),
      ),
    ),
  };
});

describe("DesktopUpdates (stub, bd/adr/0009)", () => {
  it.effect("configure disables updates and publishes the disabled state", () =>
    Effect.gen(function* () {
      const { sent, layer } = yield* makeHarness;
      const updates = yield* DesktopUpdates.DesktopUpdates.pipe(Effect.provide(layer));
      const state = yield* DesktopState.DesktopState.pipe(Effect.provide(layer));
      yield* updates.configure;
      assert.isFalse(yield* Ref.get(state.canInstallUpdates));
      const current = yield* updates.getState;
      assert.isFalse(current.enabled);
      assert.equal(current.status, "disabled");
      assert.equal(current.message, NO_SELF_UPDATE_REASON);
      assert.deepEqual(yield* updates.disabledReason, Option.some(NO_SELF_UPDATE_REASON));
      // The renderer learns the same thing, once on configure and again on emitState.
      yield* updates.emitState;
      assert.deepEqual(
        sent.map((entry) => entry.channel),
        [IpcChannels.UPDATE_STATE_CHANNEL, IpcChannels.UPDATE_STATE_CHANNEL],
      );
      assert.equal(sent[0]?.args[0], current);
    }).pipe(Effect.scoped),
  );

  it.effect("every action is refused and changes nothing", () =>
    Effect.gen(function* () {
      const { layer } = yield* makeHarness;
      const updates = yield* DesktopUpdates.DesktopUpdates.pipe(Effect.provide(layer));
      yield* updates.configure;
      const before = yield* updates.getState;

      const check = yield* updates.check("web-ui");
      assert.isFalse(check.checked);
      assert.deepEqual(check.state, before);

      const download = yield* updates.download;
      assert.isFalse(download.accepted);
      assert.isFalse(download.completed);
      assert.deepEqual(download.state, before);

      const install = yield* updates.install;
      assert.isFalse(install.accepted);
      assert.isFalse(install.completed);

      const prepared = yield* updates.installPrepared("9.9.9");
      assert.isFalse(prepared.accepted);
      assert.isFalse(prepared.completed);
      assert.isFalse(prepared.failed);

      const error = yield* Effect.flip(updates.setChannel("nightly"));
      assert.strictEqual(error._tag, "DesktopUpdateChannelManagedError");
      assert.include(error.message, NO_SELF_UPDATE_REASON);

      assert.isFalse(yield* updates.isActionActive);
      assert.isFalse(yield* updates.isInstallActive);
      // The saved track is kept as a preference; nothing is ever offered on it.
      assert.deepEqual(yield* updates.getState, { ...before, channel: "nightly" });
    }).pipe(Effect.scoped),
  );

  it("configures no feed, starts no poller and imports no updater", () => {
    const text = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "DesktopUpdates.ts"),
      "utf8",
    );
    assert.notInclude(text, "electron-updater");
    assert.notInclude(text, "setFeedURL");
    assert.notInclude(text, "checkForUpdates");
    assert.notInclude(text, "downloadUpdate");
    assert.notInclude(text, "quitAndInstall");
    assert.notInclude(text, "autoUpdater");
    assert.notInclude(text, "Effect.sleep");
    assert.notInclude(text, "Schedule.");
  });
});
