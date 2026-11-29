import { useNavigate } from "@tanstack/react-router";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelSelection, modelFallbackChainKey } from "@t3tools/shared/model";
import { T, useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import {
  addFallbackChainPrimary,
  fallbackRankCount,
  listFallbackChainRows,
  removeFallbackCell,
  removeFallbackChain,
  setFallbackCell,
  type FallbackChains,
} from "../../modelFallbackChains";
import {
  NO_PROVIDER_MODEL_SELECTION,
  type ProviderInstanceEntry,
  providerInstanceEntriesFor,
} from "../../providerInstances";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type FallbackMode = "switch" | "resume" | "handoff";

function ordinal(rank: number): string {
  const number = rank + 1;
  const suffix =
    number % 10 === 1 && number % 100 !== 11
      ? "st"
      : number % 10 === 2 && number % 100 !== 12
        ? "nd"
        : number % 10 === 3 && number % 100 !== 13
          ? "rd"
          : "th";
  return `${number}${suffix}`;
}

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

/** One row per primary model, with one column for each fallback rank. */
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
  const rows = listFallbackChainRows(chains).filter(
    (row) =>
      instanceEntries.find((entry) => entry.instanceId === row.primary.instanceId)?.enabled !==
      false,
  );
  const rankCount = fallbackRankCount(rows);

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
    readonly highlight: ModelSelection;
    readonly triggerLabel?: string;
    readonly ariaLabel: string;
    readonly disabledReason?: DisabledReason;
    readonly onChange: (selection: ModelSelection) => void;
  }) => {
    const activeInstanceId = input.selection?.instanceId ?? input.highlight.instanceId;
    const activeModel = input.selection?.model ?? "";
    return (
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={activeInstanceId}
        model={activeModel}
        lockedProvider={null}
        instanceEntries={instanceEntries}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          settings,
          providers,
          input.selection?.instanceId,
          input.selection?.model,
        )}
        disabled={readOnly}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        {...(input.triggerLabel !== undefined ? { triggerLabel: input.triggerLabel } : {})}
        triggerAriaLabel={input.ariaLabel}
        onOpenProviderSetup={openProviderSetup}
        {...(input.disabledReason ? { getModelDisabledReason: input.disabledReason } : {})}
        onInstanceModelChange={(instanceId, model) =>
          input.onChange(createModelSelection(instanceId, model))
        }
      />
    );
  };

  const cellDisabledReason =
    (row: (typeof rows)[number], rank: number): DisabledReason =>
    (instanceId, model) =>
      instanceId === row.primary.instanceId && model === row.primary.model
        ? gt("Primary model")
        : row.chain.some(
              (candidate, candidateIndex) =>
                candidateIndex !== rank &&
                candidate.instanceId === instanceId &&
                candidate.model === model,
            )
          ? gt("Already in this chain")
          : null;

  const addPrimary = (selection: ModelSelection) =>
    writeChains(addFallbackChainPrimary(chains, selection));

  return (
    <SettingsSection {...searchableSetting("model-fallback")}>
      <SettingsRow
        title={gt("Primary models")}
        description={gt(
          "Each primary model has an ordered list of fallbacks. When a turn fails because a model is overloaded, out of capacity, or hitting server errors before it has done any work, the same message runs on the next fallback in order.",
        )}
      />
      <div className="max-w-full overflow-hidden rounded-md border">
        <Table className="min-w-[48rem]">
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 z-10 min-w-56">{gt("Primary model")}</TableHead>
              {Array.from({ length: rankCount }, (_, rank) => (
                <TableHead key={rank} className="min-w-52">
                  {gt("{ordinal} fallback", { ordinal: ordinal(rank) })}
                </TableHead>
              ))}
              <TableHead className="w-10">
                <span className="sr-only">{gt("Actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={rankCount + 2}>
                  <div className="py-6 text-center text-xs text-muted-foreground">
                    {gt("No fallbacks configured yet. Pick a primary model to start a chain.")}
                  </div>
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map((row) => {
              const primaryLabel = selectionLabel(row.primary);
              const primaryDisabledReason: DisabledReason = (instanceId, model) => {
                const nextKey = modelFallbackChainKey(createModelSelection(instanceId, model));
                return nextKey !== row.key && chains[nextKey] !== undefined
                  ? gt("Already has a chain")
                  : null;
              };
              return (
                <TableRow key={row.key} data-testid={`fallback-row-${row.key}`}>
                  <TableCell className="sticky left-0 z-10 min-w-56 align-top">
                    {pickerFor({
                      selection: row.primary,
                      highlight: row.primary,
                      ariaLabel: gt("Primary model {model}", { model: primaryLabel }),
                      disabledReason: primaryDisabledReason,
                      onChange: (selection) => {
                        const nextKey = modelFallbackChainKey(selection);
                        if (nextKey === row.key || chains[nextKey] !== undefined) return;
                        const nextChains = { ...chains };
                        delete nextChains[row.key];
                        nextChains[nextKey] = row.chain;
                        writeChains(nextChains);
                      },
                    })}
                  </TableCell>
                  {Array.from({ length: rankCount }, (_, rank) => {
                    const cell = row.chain[rank];
                    const entryLabel = gt("{ordinal} fallback for {model}", {
                      ordinal: ordinal(rank),
                      model: primaryLabel,
                    });
                    const addFallback = rank === row.chain.length;
                    return (
                      <TableCell key={rank} className="align-top">
                        {cell ? (
                          <div className="flex items-start gap-1.5">
                            <div className="min-w-0 flex-1 space-y-1">
                              {pickerFor({
                                selection: cell,
                                highlight: row.primary,
                                ariaLabel: entryLabel,
                                disabledReason: cellDisabledReason(row, rank),
                                onChange: (selection) =>
                                  writeChains(setFallbackCell(chains, row.key, rank, selection)),
                              })}
                              <p className="text-2xs leading-tight text-muted-foreground">
                                <FallbackModeLabel
                                  mode={fallbackMode(row.primary, cell, instanceEntries)}
                                />
                              </p>
                            </div>
                            <Button
                              variant="ghost-muted"
                              size="icon-micro"
                              disabled={readOnly}
                              aria-label={gt("Remove {entry}", { entry: entryLabel })}
                              onClick={() => writeChains(removeFallbackCell(chains, row.key, rank))}
                            >
                              <XIcon />
                            </Button>
                          </div>
                        ) : addFallback ? (
                          pickerFor({
                            selection: undefined,
                            highlight: row.primary,
                            triggerLabel: gt("Add fallback"),
                            ariaLabel: gt("Add a fallback for {model}", { model: primaryLabel }),
                            disabledReason: cellDisabledReason(row, rank),
                            onChange: (selection) =>
                              writeChains(setFallbackCell(chains, row.key, rank, selection)),
                          })
                        ) : null}
                      </TableCell>
                    );
                  })}
                  <TableCell className="align-top">
                    <Button
                      variant="ghost-muted"
                      size="icon-micro"
                      disabled={readOnly}
                      aria-label={gt("Remove fallbacks for {model}", { model: primaryLabel })}
                      onClick={() => writeChains(removeFallbackChain(chains, row.key))}
                    >
                      <XIcon />
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
            <TableRow>
              <TableCell className="sticky left-0 z-10 min-w-56">
                <div className="flex items-center gap-2">
                  <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  {pickerFor({
                    selection: undefined,
                    highlight: createModelSelection(
                      instanceEntries[0]?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId,
                      "",
                    ),
                    triggerLabel: gt("Add primary model"),
                    ariaLabel: gt("Add a primary model"),
                    disabledReason: (instanceId, model) =>
                      chains[modelFallbackChainKey(createModelSelection(instanceId, model))] !==
                      undefined
                        ? gt("Already has a chain")
                        : null,
                    onChange: addPrimary,
                  })}
                </div>
              </TableCell>
              <TableCell colSpan={rankCount + 1}>
                <div className="text-xs text-muted-foreground">
                  {gt("Pick a model to add a row.")}
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </SettingsSection>
  );
}
