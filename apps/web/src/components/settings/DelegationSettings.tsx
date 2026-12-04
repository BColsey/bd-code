import { msg, T, useGT, useMessages } from "gt-react";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const limits = [
  { key: "assessmentConcurrency", label: msg("Concurrent assessments"), max: 32, min: 1 },
  { key: "implementationConcurrency", label: msg("Concurrent implementations"), max: 32, min: 1 },
  { key: "assessmentTaskBudget", label: msg("Assessment task budget"), max: 10000, min: 0 },
  { key: "implementationTaskBudget", label: msg("Implementation task budget"), max: 10000, min: 0 },
] as const;

export function DelegationSettings({ readOnly }: { readonly readOnly: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const settings = usePrimarySettings();
  const update = useUpdatePrimarySettings();
  return (
    <SettingsSection title={gt("Delegation")}>
      <SettingsRow
        title={gt("Queue delegated tasks")}
        description={gt(
          "Apply separate concurrency limits and task budgets to each coordinator thread. Existing queued tasks retain their limits when this is turned off.",
        )}
        control={
          <Switch
            aria-label={gt("Queue delegated tasks")}
            checked={settings.delegation.enabled}
            disabled={readOnly}
            onCheckedChange={(enabled) => update({ delegation: { enabled } })}
          />
        }
      />
      {limits.map((limit) => (
        <SettingsRow
          key={limit.key}
          title={m(limit.label)}
          control={
            <IntervalSecondsField
              labels={{
                input: m(limit.label),
                decrease: gt("Decrease {limit}", { limit: m(limit.label) }),
                increase: gt("Increase {limit}", { limit: m(limit.label) }),
              }}
              value={settings.delegation[limit.key]}
              min={limit.min}
              max={limit.max}
              step={1}
              disabled={readOnly}
              onCommit={(value, options) => update({ delegation: { [limit.key]: value } }, options)}
            />
          }
        />
      ))}
      <p className="px-3 pb-3 text-xs leading-normal text-muted-foreground sm:px-4">
        <T>
          Budgets count accepted tasks over a coordinator thread’s lifetime, including cancelled
          tasks. Zero prevents new tasks of that kind. These are not spending caps or read-only
          permissions. Queue reasons and ownership appear on task cards. Use separate worktrees for
          parallel writers.
        </T>
      </p>
    </SettingsSection>
  );
}
