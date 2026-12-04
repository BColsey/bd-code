import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";

import {
  notificationEnvironmentKnown,
  resolveApsEnvironment,
  resolvePushRegistrationSettings,
} from "./pushRegistration";

vi.mock("./androidNotifications", () => ({
  supportsAndroidAgentNotifications: vi.fn(() => true),
  configureAndroidAgentNotifications: vi.fn(),
  clearAndroidAgentNotifications: vi.fn(),
}));

vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "1.0.0", extra: {} } },
}));

vi.mock("expo-notifications", () => ({
  getPermissionsAsync: vi.fn(() => Promise.resolve({ granted: true })),
  getDevicePushTokenAsync: vi.fn(() => Promise.resolve({ type: "ios", data: "apns-token" })),
  addPushTokenListener: vi.fn(() => ({ remove: vi.fn() })),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios", Version: "18.0" },
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));

// The driver and the connection runtime need the native stack; the decisions under test do not.
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: Symbol("mobilePreferencesAtom"),
  saveMobilePreferences: {},
}));
vi.mock("../../lib/runtime", () => ({ runtime: {} }));

const catalogState = vi.hoisted(() => ({
  current: {
    atom: null as symbol | null,
    isReady: true,
    entries: new Map<string, unknown>(),
  },
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (atom: unknown) => {
      if (atom === catalogState.current.atom) {
        return { isReady: catalogState.current.isReady, entries: catalogState.current.entries };
      }
      return undefined;
    },
  },
}));
vi.mock("../../connection/catalog", async () => {
  const atom = Symbol("catalogValueAtom") as symbol;
  catalogState.current.atom = atom;
  return { environmentCatalog: { catalogValueAtom: atom } };
});

const baseSources = {
  enabled: true,
  permission: "granted" as const,
  pushSupported: true,
  platform: "ios" as const,
  bundleId: "io.github.bcolsey.bdcode",
  appVariant: "production",
};

describe("resolveApsEnvironment", () => {
  it("matches the expo-notifications mode of each variant", () => {
    expect(resolveApsEnvironment("development")).toBe("sandbox");
    expect(resolveApsEnvironment("preview")).toBe("production");
    expect(resolveApsEnvironment("production")).toBe("production");
    expect(resolveApsEnvironment(undefined)).toBe("production");
  });
});

describe("resolvePushRegistrationSettings", () => {
  beforeEach(() => {
    Constants.expoConfig!.extra = {};
    vi.mocked(Notifications.getDevicePushTokenAsync).mockClear();
  });

  it("reads no token and registers nowhere without the switch and the OS permission", async () => {
    const readToken = vi.fn(() => Promise.resolve("apns-token"));
    for (const source of [
      { ...baseSources, enabled: false },
      { ...baseSources, permission: "denied" as const },
      { ...baseSources, permission: "checking" as const },
      { ...baseSources, pushSupported: false },
    ]) {
      expect(await resolvePushRegistrationSettings({ ...source, readToken })).toEqual({
        settings: { input: null },
        tokenUnavailable: false,
      });
    }
    expect(readToken).not.toHaveBeenCalled();
  });

  it("sends iOS the APNs environment of the build and Android the package name", async () => {
    const token = vi.fn(() => Promise.resolve("apns-token"));
    expect(
      await resolvePushRegistrationSettings({
        ...baseSources,
        appVariant: "development",
        readToken: token,
      }),
    ).toEqual({
      settings: {
        input: {
          platform: "ios",
          deviceToken: "apns-token",
          bundleId: "io.github.bcolsey.bdcode",
          apnsEnvironment: "sandbox",
        },
      },
      tokenUnavailable: false,
    });
    expect(
      await resolvePushRegistrationSettings({
        ...baseSources,
        platform: "android",
        bundleId: "io.github.bcolsey.bdcode",
        readToken: token,
      }),
    ).toEqual({
      settings: {
        input: {
          platform: "android",
          deviceToken: "apns-token",
          bundleId: "io.github.bcolsey.bdcode",
        },
      },
      tokenUnavailable: false,
    });
  });

  it("says notifications are unavailable when the device cannot produce a token", async () => {
    const readToken = vi.fn(() => Promise.resolve(null));
    expect(await resolvePushRegistrationSettings({ ...baseSources, readToken })).toEqual({
      settings: { input: null },
      tokenUnavailable: true,
    });
    expect(
      await resolvePushRegistrationSettings({
        ...baseSources,
        bundleId: "  ",
        readToken: () => Promise.resolve("apns-token"),
      }),
    ).toEqual({ settings: { input: null }, tokenUnavailable: true });
  });
});

describe("notificationEnvironmentKnown", () => {
  beforeEach(() => {
    catalogState.current = {
      ...catalogState.current,
      isReady: true,
      entries: new Map([["environment-1", {}]]),
    };
  });

  it("opens a thread only in an environment this phone has saved", () => {
    expect(notificationEnvironmentKnown("environment-1")).toBe(true);
    expect(notificationEnvironmentKnown("environment-2")).toBe(false);
  });

  it("leaves the decision to the thread route until the catalog has loaded", () => {
    catalogState.current = { ...catalogState.current, isReady: false, entries: new Map() };
    expect(notificationEnvironmentKnown("environment-2")).toBe(true);
  });
});
