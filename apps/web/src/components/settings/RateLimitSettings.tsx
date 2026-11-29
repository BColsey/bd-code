import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function RateLimitSettings({ readOnly }: { readonly readOnly: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();

  return (
    <SettingsSection {...searchableSetting("rate-limits")}>
      <SettingsRow
        title={gt("Retries per turn")}
        description={gt(
          "When a provider rate-limits a turn before it has done any work, BD Code waits and runs it again on the same model before it moves to a fallback.",
        )}
        control={
          <IntervalSecondsField
            labels={{
              decrease: gt("Decrease retries per turn"),
              input: gt("Retries per turn"),
              increase: gt("Increase retries per turn"),
            }}
            value={settings.rateLimitRetries}
            min={0}
            step={1}
            disabled={readOnly}
            onCommit={(value) => updateSettings({ rateLimitRetries: value })}
          />
        }
      >
        <p className="text-xs text-muted-foreground">
          <T>0 turns retries off.</T>
        </p>
      </SettingsRow>
      <SettingsRow
        title={gt("Wait at most")}
        description={gt("Stop retrying when this much time has passed for the turn.")}
        control={
          <div className="flex shrink-0 items-center gap-2">
            <IntervalSecondsField
              labels={{
                decrease: gt("Decrease maximum wait"),
                input: gt("Wait at most in seconds"),
                increase: gt("Increase maximum wait"),
              }}
              value={settings.rateLimitMaxWaitSeconds}
              min={1}
              step={1}
              disabled={readOnly}
              onCommit={(value) => updateSettings({ rateLimitMaxWaitSeconds: value })}
            />
            <span className="text-xs text-muted-foreground">
              <T>seconds</T>
            </span>
          </div>
        }
      />
      <p className="px-3 pb-3 text-xs leading-normal text-muted-foreground sm:px-4">
        <T>
          A thread whose usage limit has a reset time can resume itself then when that is turned on
          under <Link to="/settings/threads">Settings → Threads</Link>.
        </T>
      </p>
    </SettingsSection>
  );
}
