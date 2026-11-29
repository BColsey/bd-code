import { useNavigate } from "@tanstack/react-router";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelSelection, modelFallbackChainKey } from "@t3tools/shared/model";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import {
  addFallbackChainPrimary,
  listFallbackChainRows,
  moveFallbackCell,
  removeFallbackCell,
  removeFallbackChain,
  setFallbackCell,
  type FallbackChains,
} from "../../modelFallbackChains";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  NO_PROVIDER_MODEL_SELECTION,
  type ProviderInstanceEntry,
  providerInstanceEntriesFor,
  shouldShowInstanceBadge,
} from "../../providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { Button } from "../ui/button";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type FallbackMode = "switch" | "resume" | "handoff";

/**
 * Mirrors the server's switch plan: the same instance switches the model in place, another
 * instance with the same driver and continuation key resumes the native thread, and anything
 * else moves the thread with a summary.
 */
function fallbackMode(
  primary: ModelSelection,
  entry: ModelSelection,
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>,
): FallbackMode {
  if (primary.instanceId === entry.instanceId) return "switch";
  const from = instanceEntries.find((candidate) => candidate.instanceId === primary.instanceId);
  const to = instanceEntries.find((candidate) => candidate.instanceId === entry.instanceId);
  const groupKey = from?.continuationGroupKey;
  if (!from || !to || groupKey === undefined) return "handoff";
  return to.driverKind === from.driverKind && to.continuationGroupKey === groupKey
    ? "resume"
    : "handoff";
}

function FallbackModeLabel({ mode }: { readonly mode: FallbackMode }) {
  switch (mode) {
    case "switch":
      return <T>Switches model in this conversation</T>;
    case "resume":
      return <T>Resumes on another account</T>;
    case "handoff":
      return <T>Moves the thread to another provider</T>;
  }
}

type DisabledReason = (instanceId: ProviderInstanceId, model: string) => string | null;

/** Rows that list, reorder, add and remove the fallback chain of each primary model. */
export function ModelFallbackSettings({
  environmentId,
  providers,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly readOnly: boolean;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const navigate = useNavigate();
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const labelOptions = getCustomModelOptionsByInstance(settings, providers);
  const chains: FallbackChains = settings.modelFallbackChains ?? {};
  const rows = listFallbackChainRows(chains);

  const writeChains = (next: FallbackChains) =>
    updateSettings({ modelFallbackChains: { ...next } });

  const openProviderSetup = (instanceId: ProviderInstanceId) => {
    void navigate({ to: "/settings/providers", search: { environmentId, instanceId } });
  };

  const entryFor = (selection: ModelSelection) =>
    instanceEntries.find((candidate) => candidate.instanceId === selection.instanceId);
  const modelDisplayName = (selection: ModelSelection) => {
    const option = labelOptions
      .get(selection.instanceId)
      ?.find((candidate) => candidate.slug === selection.model);
    return option
      ? getTriggerDisplayModelName(option, entryFor(selection)?.driverKind)
      : selection.model;
  };
  const selectionLabel = (selection: ModelSelection) => {
    const entry = entryFor(selection);
    return entry
      ? `${entry.displayName}: ${modelDisplayName(selection)}`
      : `${selection.instanceId}/${selection.model}`;
  };

  const pickerFor = (input: {
    readonly selection: ModelSelection | undefined;
    readonly activeInstanceId: ProviderInstanceId;
    readonly triggerLabel?: string;
    readonly ariaLabel: string;
    readonly getModelDisabledReason?: DisabledReason;
    readonly onChange: (selection: ModelSelection) => void;
  }) => {
    const selection = input.selection;
    return (
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={selection?.instanceId ?? input.activeInstanceId}
        model={selection?.model ?? ""}
        lockedProvider={null}
        instanceEntries={instanceEntries}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          settings,
          providers,
          selection?.instanceId,
          selection?.model,
        )}
        disabled={readOnly}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        {...(input.triggerLabel !== undefined ? { triggerLabel: input.triggerLabel } : {})}
        triggerAriaLabel={input.ariaLabel}
        onOpenProviderSetup={openProviderSetup}
        {...(input.getModelDisabledReason
          ? { getModelDisabledReason: input.getModelDisabledReason }
          : {})}
        onInstanceModelChange={(instanceId, model) =>
          input.onChange(createModelSelection(instanceId, model))
        }
      />
    );
  };

  const addPicker = (input: {
    readonly activeInstanceId: ProviderInstanceId;
    readonly triggerLabel: string;
    readonly ariaLabel: string;
    readonly getModelDisabledReason?: DisabledReason;
    readonly onChange: (selection: ModelSelection) => void;
  }) =>
    pickerFor({
      selection: undefined,
      activeInstanceId: input.activeInstanceId,
      triggerLabel: input.triggerLabel,
      ariaLabel: input.ariaLabel,
      onChange: input.onChange,
      ...(input.getModelDisabledReason
        ? { getModelDisabledReason: input.getModelDisabledReason }
        : {}),
    });

  return (
    <SettingsSection
      {...searchableSetting("model-fallback")}
      headerAction={
        !readOnly ? (
          <span className="flex items-center gap-1.5">
            <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {addPicker({
              activeInstanceId:
                instanceEntries[0]?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId,
              triggerLabel: gt("Add primary model"),
              ariaLabel: gt("Add a primary model"),
              getModelDisabledReason: (instanceId, model) =>
                chains[modelFallbackChainKey(createModelSelection(instanceId, model))] !== undefined
                  ? gt("Already has a chain")
                  : null,
              onChange: (selection) => writeChains(addFallbackChainPrimary(chains, selection)),
            })}
          </span>
        ) : undefined
      }
    >
      <SettingsRow
        title={gt("Primary models")}
        description={gt(
          "Each primary model has an ordered list of fallbacks. When a turn fails because a model is overloaded, out of capacity, or hitting server errors before it has done any work, the same message runs on the next fallback in order.",
        )}
        {...(rows.length === 0
          ? { status: gt("No fallbacks configured yet. Pick a primary model to start a chain.") }
          : {})}
      />
      {rows.map((row) => {
        const primary = row.primary;
        const primaryEntry = entryFor(primary);
        const primaryLabel = selectionLabel(primary);
        // The primary itself is never its own fallback, and a chain never repeats an entry.
        const cellDisabledReason =
          (index: number | null): DisabledReason =>
          (instanceId, model) =>
            instanceId === primary.instanceId && model === primary.model
              ? gt("Primary model")
              : row.chain.some(
                    (candidate, candidateIndex) =>
                      candidateIndex !== index &&
                      candidate.instanceId === instanceId &&
                      candidate.model === model,
                  )
                ? gt("Already in this chain")
                : null;
        return (
          <SettingsRow
            key={row.key}
            title={
              <span className="inline-flex min-w-0 items-center gap-2.5">
                {primaryEntry ? (
                  <ProviderInstanceIcon
                    driverKind={primaryEntry.driverKind}
                    displayName={primaryEntry.displayName}
                    accentColor={primaryEntry.accentColor}
                    acpRegistryAgentId={primaryEntry.acpRegistryAgentId}
                    acpRegistryIconUrl={primaryEntry.acpRegistryIconUrl}
                    showBadge={shouldShowInstanceBadge(primaryEntry, instanceEntries)}
                    className="size-4"
                  />
                ) : null}
                <span className="min-w-0 truncate">{modelDisplayName(primary)}</span>
              </span>
            }
            description={primaryEntry?.displayName ?? primary.instanceId}
            control={
              !readOnly ? (
                <Button
                  variant="ghost-muted"
                  size="icon-micro"
                  aria-label={gt("Remove fallbacks for {model}", { model: primaryLabel })}
                  onClick={() => writeChains(removeFallbackChain(chains, row.key))}
                >
                  <XIcon />
                </Button>
              ) : undefined
            }
          >
            <ol
              aria-label={gt("Fallbacks for {model}", { model: primaryLabel })}
              className="space-y-1.5"
            >
              {row.chain.map((entry, index) => {
                const position = index + 1;
                const entryLabel = gt("Fallback {position} for {model}", {
                  position,
                  model: primaryLabel,
                });
                return (
                  <li
                    key={modelFallbackChainKey(entry)}
                    className="flex flex-wrap items-center gap-2"
                  >
                    {pickerFor({
                      selection: entry,
                      activeInstanceId: primary.instanceId,
                      ariaLabel: entryLabel,
                      getModelDisabledReason: cellDisabledReason(index),
                      onChange: (next) =>
                        writeChains(setFallbackCell(chains, row.key, index, next)),
                    })}
                    <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                      <FallbackModeLabel mode={fallbackMode(primary, entry, instanceEntries)} />
                    </span>
                    <span className="flex items-center gap-0.5">
                      <Button
                        variant="ghost-muted"
                        size="icon-xs"
                        disabled={readOnly || index === 0}
                        aria-label={gt("Move {entry} up", { entry: entryLabel })}
                        onClick={() =>
                          writeChains(moveFallbackCell(chains, row.key, index, index - 1))
                        }
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        variant="ghost-muted"
                        size="icon-xs"
                        disabled={readOnly || index === row.chain.length - 1}
                        aria-label={gt("Move {entry} down", { entry: entryLabel })}
                        onClick={() =>
                          writeChains(moveFallbackCell(chains, row.key, index, index + 1))
                        }
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        variant="ghost-muted"
                        size="icon-xs"
                        disabled={readOnly}
                        aria-label={gt("Remove {entry}", { entry: entryLabel })}
                        onClick={() => writeChains(removeFallbackCell(chains, row.key, index))}
                      >
                        <XIcon />
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ol>
            {!readOnly ? (
              <div className="mt-1.5">
                {addPicker({
                  activeInstanceId: primary.instanceId,
                  triggerLabel: gt("Add fallback"),
                  ariaLabel: gt("Add a fallback for {model}", { model: primaryLabel }),
                  getModelDisabledReason: cellDisabledReason(null),
                  onChange: (selection) =>
                    writeChains(setFallbackCell(chains, row.key, row.chain.length, selection)),
                })}
              </div>
            ) : null}
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}
