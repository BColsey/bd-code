import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult } from "effect/reactivity";
import { Linking, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import {
  isAtomCommandInterrupted,
  settleAsyncResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { environmentCatalog } from "../../connection/catalog";
import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { supportsAgentAwarenessPush } from "../agent-awareness/capabilities";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import {
  notificationPermissionStatusAtom,
  pushRegistrationStatusesAtom,
  pushTokenUnavailableAtom,
} from "../agent-awareness/pushRegistration";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { resolveNotificationsPresentation } from "./SettingsNotificationsRouteScreen.logic";

export function SettingsNotificationsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const permission = useAtomValue(notificationPermissionStatusAtom);
  const statuses = useAtomValue(pushRegistrationStatusesAtom);
  const tokenUnavailable = useAtomValue(pushTokenUnavailableAtom);
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const enabled =
    AsyncResult.isSuccess(preferencesResult) &&
    preferencesResult.value.pushNotificationsEnabled === true;
  const presentation = resolveNotificationsPresentation(
    {
      platform: Platform.OS,
      pushSupported: supportsAgentAwarenessPush(),
      tokenUnavailable,
      enabled,
      permission,
      statuses,
      environmentCount: catalog.isReady ? catalog.entries.size : 0,
    },
    m,
  );

  const save = async (enabled: boolean) => {
    const result = await settleAsyncResult(() =>
      Effect.runPromiseExit(
        saveMobilePreferences.run(appAtomRegistry, { pushNotificationsEnabled: enabled }),
      ),
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt("Notifications unavailable"),
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt("Could not save the notification setting."),
      );
    }
  };

  // The one place the OS prompt is asked: the user turned the switch on.
  const enable = async () => {
    const result = await settleAsyncResult(() =>
      runtime.runPromiseExit(requestAgentNotificationPermission),
    );
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(
          gt("Notifications unavailable"),
          errorDisplayMessage(squashAtomCommandFailure(result), m) ??
            gt("Could not request notification permission."),
        );
      }
      return;
    }
    if (result.value.type === "unsupported") {
      Dialog.alert(
        gt("Notifications unavailable"),
        gt("Agent notifications are unavailable on this platform."),
      );
      return;
    }
    if (result.value.type === "denied") {
      if (result.value.canAskAgain) {
        Dialog.alert(gt("Notifications disabled"), gt("Notifications were not enabled."));
        return;
      }
      Dialog.alert(
        gt("Notifications disabled"),
        gt("Notifications were denied for this app. Open Settings to enable them."),
        [
          { text: gt("Cancel"), style: "cancel" },
          { text: gt("Open Settings"), onPress: () => void Linking.openSettings() },
        ],
      );
      return;
    }
    appAtomRegistry.set(notificationPermissionStatusAtom, "granted");
    // The driver registers with every connected environment once it sees the switch on.
    await save(true);
  };

  return (
    <SettingsScreen title={gt("Notifications")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title={gt("Agent activity")}>
          <SettingsSwitchRow
            icon="bell.badge"
            label={gt("Device Notifications")}
            disabled={!presentation.supported || permission === "checking"}
            subtitle={presentation.subtitle}
            value={permission === "granted" && enabled}
            onValueChange={(enabled) => void (enabled ? enable() : save(false))}
          />
          {tokenUnavailable ? (
            <Text className="px-4 text-sm text-foreground-muted">
              {gt(
                "BD Code sends notifications through Apple or Google. This build or device cannot receive them.",
              )}
            </Text>
          ) : null}
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
