import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";
import type { PushRegistrationStatus } from "@t3tools/client-runtime/state/push-devices";

import { resolveNotificationsPresentation } from "./SettingsNotificationsRouteScreen.logic";

const base = {
  platform: "ios",
  pushSupported: true,
  tokenUnavailable: false,
  enabled: true,
  permission: "granted" as const,
  statuses: new Map<EnvironmentId, PushRegistrationStatus>(),
  environmentCount: 0,
};

const statuses = (...entries: ReadonlyArray<readonly [string, PushRegistrationStatus]>) =>
  new Map<EnvironmentId, PushRegistrationStatus>(
    entries.map(([environmentId, value]) => [EnvironmentId.make(environmentId), value]),
  );

describe("resolveNotificationsPresentation", () => {
  it("disables the switch for a build or device that cannot receive push", () => {
    expect(resolveNotificationsPresentation({ ...base, pushSupported: false })).toEqual({
      supported: false,
      subtitle: "A build signed with a personal Apple team cannot receive notifications.",
    });
    expect(
      resolveNotificationsPresentation({ ...base, platform: "android", pushSupported: false }),
    ).toEqual({ supported: false, subtitle: "Install a newer app build to enable notifications" });
    expect(resolveNotificationsPresentation({ ...base, platform: "web" }).supported).toBe(false);
    expect(resolveNotificationsPresentation({ ...base, tokenUnavailable: true })).toEqual({
      supported: false,
      subtitle: "This device could not get a push token, so notifications are unavailable.",
    });
  });

  it("says when the OS permission or the switch is off", () => {
    expect(resolveNotificationsPresentation({ ...base, permission: "denied" })).toEqual({
      supported: true,
      subtitle: "Notifications are off in system Settings.",
    });
    expect(resolveNotificationsPresentation({ ...base, permission: "checking" })).toEqual({
      supported: true,
      subtitle: undefined,
    });
    expect(resolveNotificationsPresentation({ ...base, enabled: false })).toEqual({
      supported: true,
      subtitle: "Off",
    });
  });

  it("counts the environments this phone is registered with", () => {
    expect(
      resolveNotificationsPresentation({
        ...base,
        statuses: statuses(["a", "registered"], ["b", "registered"]),
        environmentCount: 2,
      }).subtitle,
    ).toBe("Registered with 2 environments");
    expect(
      resolveNotificationsPresentation({
        ...base,
        statuses: statuses(["a", "registered"]),
        environmentCount: 1,
      }).subtitle,
    ).toBe("Registered with 1 environment");
    expect(resolveNotificationsPresentation({ ...base }).subtitle).toBe(
      "Add an environment to receive notifications.",
    );
    expect(
      resolveNotificationsPresentation({
        ...base,
        statuses: statuses(["a", "registering"]),
        environmentCount: 1,
      }).subtitle,
    ).toBe("Not registered yet. It retries when an environment reconnects.");
    expect(
      resolveNotificationsPresentation({
        ...base,
        statuses: statuses(["a", "registered"], ["b", "failed"]),
        environmentCount: 3,
      }).subtitle,
    ).toBe("Registered with 1 of 3 environments. The rest retry when they reconnect.");
  });
});
