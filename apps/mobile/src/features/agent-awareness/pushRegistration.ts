/**
 * Wires the shared push-registration driver to this phone (bd/specs/relay-and-mobile.md, J10). The
 * notifications switch, the OS permission and the native token decide what every connected
 * environment receives. The token is read only once the user enabled notifications and the OS allows
 * them, so the prompt is never asked at launch, and it is never logged, persisted or shown.
 */
import { EnvironmentId, type PushDeviceRegisterInput } from "@t3tools/contracts";
import {
  createPushDeviceCommands,
  makePushRegistrationDriver,
  PUSH_REGISTRATION_OFF,
  pushRegistrationCommands,
  type PushRegistrationDriver,
  type PushRegistrationSettings,
  type PushRegistrationStatus,
} from "@t3tools/client-runtime/state/push-devices";
import { provideAtomRuntime, settlePromise } from "@t3tools/client-runtime/state/runtime";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { supportsAgentAwarenessPush } from "./capabilities";

export type NotificationPermissionStatus = "checking" | "granted" | "denied" | "unsupported";

/** The OS permission as the app last saw it, read when first mounted and again on each return to the foreground. */
export const notificationPermissionStatusAtom =
  makePermissionStatusAtom<NotificationPermissionStatus>({
    label: "mobile:notification-permission",
    initial: "checking",
    read: async () => {
      if (Platform.OS !== "ios" && Platform.OS !== "android") return "unsupported";
      const result = await settlePromise(() => Notifications.getPermissionsAsync());
      return result._tag === "Failure" || !result.value.granted ? "denied" : "granted";
    },
  });

/** What the driver settled on per environment, for the settings screen. Never a token. */
export const pushRegistrationStatusesAtom = Atom.make<
  ReadonlyMap<EnvironmentId, PushRegistrationStatus>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("mobile:push-registration-statuses"));

/** The device could not produce a push token (no entitlement, no FCM set-up): notifications are unavailable. */
export const pushTokenUnavailableAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:push-token-unavailable"),
);

/** Development-signed builds receive sandbox APNs tokens; the server must send to the sandbox host. */
export function resolveApsEnvironment(appVariant: unknown): "sandbox" | "production" {
  return appVariant === "development" ? "sandbox" : "production";
}

export interface PushRegistrationSources {
  /** The user's switch. */
  readonly enabled: boolean;
  readonly permission: NotificationPermissionStatus;
  /** Whether this build can receive push at all. */
  readonly pushSupported: boolean;
  readonly platform: "ios" | "android";
  /** The iOS bundle identifier, which is also the APNs topic, or the Android package name. */
  readonly bundleId: string | undefined;
  readonly appVariant: unknown;
  /** Reads the native token, or null when the device cannot produce one. */
  readonly readToken: () => Promise<string | null>;
}

export interface ResolvedPushRegistration {
  readonly settings: PushRegistrationSettings;
  readonly tokenUnavailable: boolean;
}

/** Decides what every connected environment gets. Without the switch and the OS permission, nothing is read. */
export async function resolvePushRegistrationSettings(
  source: PushRegistrationSources,
): Promise<ResolvedPushRegistration> {
  if (!source.enabled || source.permission !== "granted" || !source.pushSupported) {
    return { settings: PUSH_REGISTRATION_OFF, tokenUnavailable: false };
  }
  const token = await source.readToken();
  const bundleId = source.bundleId?.trim() || undefined;
  if (!token || !bundleId) return { settings: PUSH_REGISTRATION_OFF, tokenUnavailable: true };
  const input: PushDeviceRegisterInput =
    source.platform === "ios"
      ? {
          platform: "ios",
          deviceToken: token,
          bundleId,
          apnsEnvironment: resolveApsEnvironment(source.appVariant),
        }
      : { platform: "android", deviceToken: token, bundleId };
  return { settings: { input }, tokenUnavailable: false };
}

async function readNativeToken(): Promise<string | null> {
  try {
    const token = await Notifications.getDevicePushTokenAsync();
    return token.type === Platform.OS &&
      typeof token.data === "string" &&
      token.data.trim().length > 0
      ? token.data.trim()
      : null;
  } catch (error) {
    // The reason names the missing capability; a token was never issued, so there is none to leak.
    console.warn(
      "[push] Could not read the native push token.",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

function observedTokenFrom(event: {
  readonly type: string;
  readonly data: unknown;
}): string | null {
  return event.type === Platform.OS &&
    typeof event.data === "string" &&
    event.data.trim().length > 0
    ? event.data.trim()
    : null;
}

/** Whether a notification may open a thread in this environment: one this phone has saved. Before the catalog has loaded, the thread route's own unavailable state decides. */
export function notificationEnvironmentKnown(environmentId: string): boolean {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  return !catalog.isReady || catalog.entries.has(environmentId as EnvironmentId);
}

/**
 * Starts the driver for the life of the app and keeps its settings current: the switch, the OS
 * permission and each token rotation re-decide what every connected environment receives.
 */
export function installPushRegistration(): () => void {
  const commands = createPushDeviceCommands(connectionAtomRuntime);
  let driver: PushRegistrationDriver | null = null;
  let observedToken: string | null = null;
  // Only the newest decision applies: a slow token read must not undo a later switch-off.
  let decision = 0;
  const refresh = async (observed?: string | null): Promise<void> => {
    if (observed !== undefined) observedToken = observed;
    const current = ++decision;
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    const resolved = await resolvePushRegistrationSettings({
      enabled:
        AsyncResult.isSuccess(preferences) && preferences.value.pushNotificationsEnabled === true,
      permission: appAtomRegistry.get(notificationPermissionStatusAtom),
      pushSupported: supportsAgentAwarenessPush(),
      platform: Platform.OS === "android" ? "android" : "ios",
      bundleId:
        Platform.OS === "android"
          ? Constants.expoConfig?.android?.package
          : Constants.expoConfig?.ios?.bundleIdentifier,
      appVariant: Constants.expoConfig?.extra?.appVariant,
      readToken: observed !== undefined ? async () => observedToken : readNativeToken,
    });
    if (current !== decision || driver === null) return;
    appAtomRegistry.set(pushTokenUnavailableAtom, resolved.tokenUnavailable);
    await Effect.runPromise(driver.setSettings(resolved.settings));
  };
  const tokenSubscription = Notifications.addPushTokenListener((event) => {
    const observed = observedTokenFrom(event);
    if (observed !== null) void refresh(observed);
  });
  const unsubscribePreferences = appAtomRegistry.subscribe(
    mobilePreferencesAtom,
    () => void refresh(),
  );
  const unsubscribePermission = appAtomRegistry.subscribe(
    notificationPermissionStatusAtom,
    () => void refresh(),
    { immediate: true },
  );
  const fiber = Effect.runFork(
    Effect.scoped(
      Effect.gen(function* () {
        const started = yield* makePushRegistrationDriver(
          pushRegistrationCommands(commands, appAtomRegistry),
        );
        driver = started;
        yield* SubscriptionRef.changes(started.statuses).pipe(
          Stream.runForEach((statuses) =>
            Effect.sync(() => appAtomRegistry.set(pushRegistrationStatusesAtom, statuses)),
          ),
          Effect.forkScoped,
        );
        // Decisions taken before the driver existed were dropped; take one now that it can act.
        void refresh();
        return yield* Effect.never;
      }),
    ).pipe(provideAtomRuntime(appAtomRegistry, connectionAtomRuntime)),
  );
  return () => {
    tokenSubscription.remove();
    unsubscribePreferences();
    unsubscribePermission();
    Effect.runFork(Fiber.interrupt(fiber));
  };
}
