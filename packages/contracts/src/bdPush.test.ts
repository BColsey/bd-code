import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { PushDeviceListOutput, PushDeviceRegisterInput } from "./bdPush.ts";

const isRegisterInput = Schema.is(PushDeviceRegisterInput);
const encodeRegisterInput = Schema.encodeUnknownSync(PushDeviceRegisterInput);
const encodeListOutput = Schema.encodeSync(PushDeviceListOutput);
const IOS_TOKEN = "af0e1c2d3b4a5f6e7d8c9b0a1f2e3d4c5b6a7f8e9d0c1b2a3f4e5d6c7b8a9d0c";

describe("PushDeviceRegisterInput", () => {
  it("takes an iOS token with its bundle id and APNs environment", () => {
    expect(
      isRegisterInput({
        platform: "ios",
        deviceToken: IOS_TOKEN,
        bundleId: "io.github.bcolsey.bdcode",
        apnsEnvironment: "production",
      }),
    ).toBe(true);
    expect(
      isRegisterInput({
        platform: "ios",
        deviceToken: IOS_TOKEN,
        bundleId: "io.github.bcolsey.bdcode.dev",
      }),
    ).toBe(false);
  });

  it("takes an Android token and drops an APNs environment sent with it", () => {
    const android = {
      platform: "android",
      deviceToken: "dQw4w9WgXcQ:APA91bH-unregister-test-token",
      bundleId: "io.github.bcolsey.bdcode",
    };
    expect(isRegisterInput(android)).toBe(true);
    const encoded = encodeRegisterInput({
      ...android,
      apnsEnvironment: "production",
    });
    expect(encoded).toEqual(android);
    expect(JSON.stringify(encoded)).not.toContain("apnsEnvironment");
  });

  it("refuses a token with whitespace, an empty one and a blob", () => {
    for (const deviceToken of ["", "   ", "abc def", "abc\n", "x".repeat(513)]) {
      expect(
        isRegisterInput({
          platform: "android",
          deviceToken,
          bundleId: "io.github.bcolsey.bdcode",
        }),
      ).toBe(false);
    }
  });

  it("refuses an app identifier that is not reverse-DNS", () => {
    for (const bundleId of [
      "",
      "bdcode",
      "io.github..bdcode",
      "io.github.bcolsey.bdcode.",
      "a b.c",
    ]) {
      expect(isRegisterInput({ platform: "android", deviceToken: "token", bundleId })).toBe(false);
    }
  });
});

describe("PushDeviceRegistration", () => {
  it("carries no token to the client, even when one is added to the value", () => {
    const registeredAt = DateTime.makeUnsafe("2026-12-04T10:00:00.000Z");
    const encoded = encodeListOutput({
      registrations: [
        {
          platform: "ios",
          bundleId: "io.github.bcolsey.bdcode",
          apnsEnvironment: "sandbox",
          registeredAt,
          updatedAt: registeredAt,
          // @ts-expect-error: a registration has no token; the encoder must drop it.
          deviceToken: IOS_TOKEN,
        },
      ],
    });
    expect(encoded.registrations[0]).toEqual({
      platform: "ios",
      bundleId: "io.github.bcolsey.bdcode",
      apnsEnvironment: "sandbox",
      registeredAt,
      updatedAt: registeredAt,
    });
    expect(JSON.stringify(encoded)).not.toContain(IOS_TOKEN);
    expect(JSON.stringify(encoded)).not.toContain("deviceToken");
  });
});
