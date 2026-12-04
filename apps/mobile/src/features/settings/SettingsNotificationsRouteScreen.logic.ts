import { msg } from "gt-react-native";
import type { EnvironmentId } from "@t3tools/contracts";
import type { PushRegistrationStatus } from "@t3tools/client-runtime/state/push-devices";

import { m, type MessageResolver } from "../../i18n/messages";
import type { NotificationPermissionStatus } from "../agent-awareness/pushRegistration";
import { resolveAgentAwarenessPlatformPresentation } from "./SettingsRouteScreen.logic";

export interface NotificationsPresentationInput {
  readonly platform: string;
  /** Whether this build can receive push at all. */
  readonly pushSupported: boolean;
  /** The device could not produce a push token. */
  readonly tokenUnavailable: boolean;
  /** The user's switch. */
  readonly enabled: boolean;
  readonly permission: NotificationPermissionStatus;
  readonly statuses: ReadonlyMap<EnvironmentId, PushRegistrationStatus>;
  readonly environmentCount: number;
}

/** What the Notifications screen says under its switch, decided from the same facts the driver acts on. */
export function resolveNotificationsPresentation(
  input: NotificationsPresentationInput,
  resolve: MessageResolver = m,
): { readonly supported: boolean; readonly subtitle: string | undefined } {
  const platform = resolveAgentAwarenessPlatformPresentation(input.platform, resolve);
  if (!platform.supported) return platform;
  if (!input.pushSupported) {
    return {
      supported: false,
      subtitle:
        input.platform === "android"
          ? resolve(msg("Install a newer app build to enable notifications"))
          : resolve(msg("A build signed with a personal Apple team cannot receive notifications.")),
    };
  }
  if (input.tokenUnavailable) {
    return {
      supported: false,
      subtitle: resolve(
        msg("This device could not get a push token, so notifications are unavailable."),
      ),
    };
  }
  if (input.permission === "checking") return { supported: true, subtitle: undefined };
  if (input.permission === "denied") {
    return { supported: true, subtitle: resolve(msg("Notifications are off in system Settings.")) };
  }
  if (!input.enabled)
    return { supported: true, subtitle: resolve(msg("Off", { $context: "notifications switch" })) };
  const registered = [...input.statuses.values()].filter(
    (status) => status === "registered",
  ).length;
  const failed = [...input.statuses.values()].filter((status) => status === "failed").length;
  if (failed > 0) {
    return {
      supported: true,
      subtitle: resolve(
        msg(
          "Registered with {registered} of {total} environments. The rest retry when they reconnect.",
          {
            registered,
            total: input.environmentCount,
          },
        ),
      ),
    };
  }
  if (input.environmentCount === 0) {
    return {
      supported: true,
      subtitle: resolve(msg("Add an environment to receive notifications.")),
    };
  }
  if (registered === 0) {
    return {
      supported: true,
      subtitle: resolve(msg("Not registered yet. It retries when an environment reconnects.")),
    };
  }
  return {
    supported: true,
    subtitle: resolve(
      msg(
        "{count, plural, one {Registered with {count} environment} other {Registered with {count} environments}}",
        {
          count: registered,
        },
      ),
    ),
  };
}
