// Fork (bd/adr/0009): the desktop app neither checks for nor downloads an update. The service keeps
// its interface so the rest of the app compiles; every action reports "unavailable" with the reason
// below, the state is always `disabled`, and `configure` sets no feed and starts no poller. To
// update, a person installs the new build (docs/user/updating.md).
import type {
  DesktopRuntimeInfo,
  DesktopUpdateActionResult,
  DesktopUpdateChannel,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import { createInitialDesktopUpdateState } from "./updateMachine.ts";

/** Why the desktop updater is unavailable, shown wherever an update action would be. */
export const NO_SELF_UPDATE_REASON =
  "BD Code does not check for or download updates. Install the new release by hand.";

export class DesktopUpdateChannelManagedError extends Schema.TaggedError<DesktopUpdateChannelManagedError>()(
  "DesktopUpdateChannelManagedError",
  {
    channel: Schema.String,
    policyMessage: Schema.String,
  },
) {
  override get message(): string {
    return `${this.policyMessage} The ${this.channel} channel is not available.`;
  }
}

export type DesktopUpdateSetChannelError = DesktopUpdateChannelManagedError;

export class DesktopUpdates extends Context.Service<
  DesktopUpdates,
  {
    readonly getState: Effect.Effect<DesktopUpdateState>;
    readonly isActionActive: Effect.Effect<boolean>;
    readonly isInstallActive: Effect.Effect<boolean>;
    readonly subscribe: Effect.Effect<
      {
        readonly latest: DesktopUpdateState;
        readonly changes: Stream.Stream<DesktopUpdateState>;
      },
      never,
      Scope.Scope
    >;
    readonly emitState: Effect.Effect<void>;
    readonly disabledReason: Effect.Effect<Option.Option<string>>;
    /** Publishes the disabled state and turns off update actions. No feed, no poller. */
    readonly configure: Effect.Effect<void, never, Scope.Scope>;
    readonly setChannel: (
      channel: DesktopUpdateChannel,
      options?: { readonly minimumVersion?: string | undefined },
    ) => Effect.Effect<DesktopUpdateState, DesktopUpdateSetChannelError>;
    readonly check: (
      reason: string,
      options?: { readonly allowDowngrade?: boolean },
    ) => Effect.Effect<DesktopUpdateCheckResult>;
    readonly download: Effect.Effect<DesktopUpdateActionResult>;
    readonly install: Effect.Effect<DesktopUpdateActionResult>;
    readonly installPrepared: (
      expectedVersion: string,
    ) => Effect.Effect<DesktopUpdateActionResult & { readonly failed: boolean }>;
  }
>()("@t3tools/desktop/updates/DesktopUpdates") {}

const disabledState = (
  appVersion: string,
  runtimeInfo: DesktopRuntimeInfo,
  channel: DesktopUpdateChannel,
): DesktopUpdateState => ({
  ...createInitialDesktopUpdateState(appVersion, runtimeInfo, channel),
  enabled: false,
  status: "disabled",
  message: NO_SELF_UPDATE_REASON,
});

/** @public */
export const make = Effect.gen(function* () {
  const desktopState = yield* DesktopState.DesktopState;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;

  const stateRef = yield* Ref.make(
    disabledState(
      environment.appVersion,
      environment.runtimeInfo,
      environment.defaultDesktopSettings.updateChannel,
    ),
  );
  const stateChanges = yield* PubSub.sliding<DesktopUpdateState>(16);

  const emitState = Ref.get(stateRef).pipe(
    Effect.flatMap((state) => electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, state)),
  );
  const setState = (state: DesktopUpdateState) =>
    Ref.set(stateRef, state).pipe(
      Effect.andThen(PubSub.publish(stateChanges, state)),
      Effect.andThen(emitState),
    );

  return DesktopUpdates.of({
    getState: Ref.get(stateRef),
    isActionActive: Effect.succeed(false),
    isInstallActive: Effect.succeed(false),
    subscribe: Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(stateChanges);
      return { latest: yield* Ref.get(stateRef), changes: Stream.fromSubscription(subscription) };
    }),
    emitState,
    disabledReason: Effect.succeedSome(NO_SELF_UPDATE_REASON),
    configure: Effect.gen(function* () {
      yield* Ref.set(desktopState.canInstallUpdates, false);
      yield* setState(
        disabledState(
          environment.appVersion,
          environment.runtimeInfo,
          environment.defaultDesktopSettings.updateChannel,
        ),
      );
    }),
    // A saved track is the user's preference and may outlive this build, so it is kept; the
    // request still fails, since nothing is ever offered on any track.
    setChannel: Effect.fn("DesktopUpdates.setChannel")((channel) =>
      Ref.get(stateRef).pipe(
        Effect.flatMap((state) => setState({ ...state, channel })),
        Effect.andThen(
          new DesktopUpdateChannelManagedError({ channel, policyMessage: NO_SELF_UPDATE_REASON }),
        ),
      ),
    ),
    check: Effect.fn("DesktopUpdates.check")((reason) =>
      Ref.get(stateRef).pipe(
        Effect.tap(() => Effect.annotateCurrentSpan({ reason, checked: false })),
        Effect.map((state) => ({ checked: false, state })),
      ),
    ),
    download: Ref.get(stateRef).pipe(
      Effect.map((state) => ({ accepted: false, completed: false, state })),
    ),
    install: Ref.get(stateRef).pipe(
      Effect.map((state) => ({ accepted: false, completed: false, state })),
    ),
    installPrepared: Effect.fn("DesktopUpdates.installPrepared")((expectedVersion) =>
      Ref.get(stateRef).pipe(
        Effect.tap(() => Effect.annotateCurrentSpan({ expectedVersion, accepted: false })),
        Effect.map((state) => ({ accepted: false, completed: false, failed: false, state })),
      ),
    ),
  });
});

export const layer = Layer.effect(DesktopUpdates, make);
