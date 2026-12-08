import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const { getConfig } = require("expo/config");
const APP_DIR = NodePath.resolve(import.meta.dirname);

// Keep config parsing independent of local env files, but let the test set the build variables.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => name.startsWith("BDCODE_")),
    ),
  }),
}));

const BD_TEAM_ID = "ARK85ZXQ4Z";
const OWNER_TEAM_ID = "A1B2C3D4E5";

beforeEach(() => {
  vi.stubEnv("BDCODE_IOS_APPLE_TEAM_ID", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "io.github.bcolsey.bdcode"],
  ["development", "io.github.bcolsey.bdcode.dev"],
  ["preview", "io.github.bcolsey.bdcode.preview"],
  ["production", "io.github.bcolsey.bdcode"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
});

describe("no host of T3's", () => {
  it.each(["development", "preview", "production"])(
    "APP_VARIANT=%s declares no associated domain, no verified Android link and no team",
    async (variant) => {
      const config = await loadConfig(variant);
      // Links open the app through its scheme; no domain of ours answers Apple's or
      // Android's checks yet (bd/specs/relay-and-mobile.md, 2.5).
      expect(config.ios?.associatedDomains).toBeUndefined();
      expect(config.android?.intentFilters).toBeUndefined();
      expect(config.ios?.appleTeamId).toBeUndefined();
      expect(config.plugins).toContainEqual([
        "./plugins/withIosSigningTeam.cjs",
        { teamSetting: "BDCODE_IOS_APPLE_TEAM_ID" },
      ]);
    },
  );

  it.each(["development", "preview", "production"])(
    "APP_VARIANT=%s makes the agent-alerts channel the notifications plugin's default",
    async (variant) => {
      const config = await loadConfig(variant);
      // The channel the app creates for agent alerts (bd/push/payload.ts), so an FCM alert that
      // names no channel is not shown in the SDK's fallback channel.
      expect(config.plugins).toContainEqual([
        "expo-notifications",
        expect.objectContaining({ defaultChannel: "agent-alerts" }),
      ]);
    },
  );

  it.each(["development", "preview", "production"])(
    "the resolved APP_VARIANT=%s config names neither t3.codes nor T3's team",
    async (variant) => {
      vi.stubEnv("APP_VARIANT", variant);
      const { exp } = getConfig(APP_DIR, { skipSDKVersionRequirement: true });
      const json = JSON.stringify(exp);
      expect(json).not.toContain("t3.codes");
      expect(json).not.toContain(BD_TEAM_ID);
      expect(json).not.toContain("associatedDomains");
      expect(json).not.toContain("autoVerify");
      expect(exp.ios?.appleTeamId).toBeUndefined();
    },
  );
});

describe("the Apple team", () => {
  it("comes from BDCODE_IOS_APPLE_TEAM_ID and nowhere else", async () => {
    const config = await loadConfig("production");
    expect(config.ios?.appleTeamId).toBeUndefined();

    vi.stubEnv("BDCODE_IOS_APPLE_TEAM_ID", ` ${OWNER_TEAM_ID} `);
    const signed = await loadConfig("production");
    expect(signed.ios?.appleTeamId).toBe(OWNER_TEAM_ID);

    vi.stubEnv("BDCODE_IOS_APPLE_TEAM_ID", "");
    vi.stubEnv("BDCODE_APPLE_TEAM_ID", OWNER_TEAM_ID);
    vi.stubEnv("APPLE_TEAM_ID", OWNER_TEAM_ID);
    expect((await loadConfig("production")).ios?.appleTeamId).toBeUndefined();
  });

  it.each(["A1B2C3D4", "a1b2c3d4e5", "A1B2C3D4E5F", "A1B2 C3D4"])(
    "rejects a malformed team ID %j",
    async (value) => {
      vi.stubEnv("BDCODE_IOS_APPLE_TEAM_ID", value);
      await expect(loadConfig("production")).rejects.toThrow(
        "BDCODE_IOS_APPLE_TEAM_ID must be the ten-character Apple Developer team ID, or unset.",
      );
    },
  );
});

describe("google-services.json", () => {
  it("comes from BDCODE_ANDROID_GOOGLE_SERVICES_FILE, not BDCODE_ANDROID_GOOGLE_SERVICES_FILE", async () => {
    vi.stubEnv("BDCODE_ANDROID_GOOGLE_SERVICES_FILE", "/tmp/google-services.json");
    expect((await loadConfig("development")).android?.googleServicesFile).toBe(
      "/tmp/google-services.json",
    );

    vi.stubEnv("BDCODE_ANDROID_GOOGLE_SERVICES_FILE", "");
    vi.stubEnv("BDCODE_ANDROID_GOOGLE_SERVICES_FILE", "/tmp/google-services.json");
    expect((await loadConfig("development")).android?.googleServicesFile).toBeUndefined();
  });
});
