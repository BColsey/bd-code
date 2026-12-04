import { T, useGT } from "gt-react";

import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts";
import { SettingsRow, SettingResetButton } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { ScopedSwitch } from "./ScopedSwitch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** BD Code's own push (bd/specs/relay-and-mobile.md, J8): two server settings, both off by default. */
export function PushNotificationSettings() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const enabled = useScopedSettings((settings) => settings.enablePushNotifications);
  const includeTitles = useScopedSettings((settings) => settings.pushNotificationIncludeTitles);
  const updateSettings = useUpdateScopedSettings();

  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["enablePushNotifications"]}
        {...setting("push-notifications")}
        description={
          <T>
            Sent through Apple or Google to each phone registered with this server when a thread
            needs your approval or input, finishes or fails. Says which one and which thread to
            open; never message text.
          </T>
        }
        resetAction={
          enabled !== DEFAULT_UNIFIED_SETTINGS.enablePushNotifications ? (
            <SettingResetButton
              ariaLabel={gt("Reset push notifications to default")}
              onClick={() =>
                updateSettings({
                  enablePushNotifications: DEFAULT_UNIFIED_SETTINGS.enablePushNotifications,
                })
              }
            />
          ) : null
        }
        control={
          <ScopedSwitch
            settingKeys={["enablePushNotifications"]}
            checked={enabled}
            onCheckedChange={(checked) =>
              updateSettings({ enablePushNotifications: Boolean(checked) })
            }
            aria-label={gt("Push notifications")}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["pushNotificationIncludeTitles"]}
        {...setting("push-notification-titles")}
        description={
          <T>
            Add the thread title and the project title to each push notification. Apple and Google
            can read whatever is sent. Message text is never included.
          </T>
        }
        resetAction={
          includeTitles !== DEFAULT_UNIFIED_SETTINGS.pushNotificationIncludeTitles ? (
            <SettingResetButton
              ariaLabel={gt("Reset push notification titles to default")}
              onClick={() =>
                updateSettings({
                  pushNotificationIncludeTitles:
                    DEFAULT_UNIFIED_SETTINGS.pushNotificationIncludeTitles,
                })
              }
            />
          ) : null
        }
        control={
          <ScopedSwitch
            settingKeys={["pushNotificationIncludeTitles"]}
            checked={includeTitles}
            disabled={!enabled}
            onCheckedChange={(checked) =>
              updateSettings({ pushNotificationIncludeTitles: Boolean(checked) })
            }
            aria-label={gt("Include titles in push notifications")}
          />
        }
      />
    </>
  );
}
