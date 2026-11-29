import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  settings: null as UnifiedSettings | null,
  update: vi.fn(),
}));

vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  usePrimarySettings: () => state.settings,
  useUpdatePrimarySettings: () => state.update,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("./settingsSearch", () => ({
  useSearchableSetting: () => (id: string) => ({ id, title: id }),
}));
vi.mock("./settingsLayout", () => ({
  SETTINGS_PICKER_TRIGGER_CLASSNAME: "",
  SettingsSection: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SettingsRow: ({
    children,
    description,
    title,
  }: {
    children?: ReactNode;
    description?: ReactNode;
    title: ReactNode;
  }) => (
    <div>
      <h2>{title}</h2>
      {description}
      {children}
    </div>
  ),
}));
vi.mock("../chat/ProviderModelPicker", () => ({
  ProviderModelPicker: (props: {
    activeInstanceId: ProviderInstanceId;
    model: string;
    getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
    triggerAriaLabel?: string;
    triggerLabel?: string;
    onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  }) => {
    const selection =
      props.triggerLabel === "Add primary model"
        ? { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet" }
        : props.triggerAriaLabel?.startsWith("Primary model")
          ? { instanceId: ProviderInstanceId.make("codex"), model: "gpt" }
          : props.triggerAriaLabel?.includes("2nd fallback")
            ? { instanceId: ProviderInstanceId.make("claude_work"), model: "claude-haiku" }
            : { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
    const selfReferenceReason = props.getModelDisabledReason?.(
      ProviderInstanceId.make("claude"),
      "claude-sonnet",
    );
    const repeatReason = props.getModelDisabledReason?.(
      ProviderInstanceId.make("claude"),
      "claude-haiku",
    );
    return (
      <span>
        <button
          type="button"
          aria-label={props.triggerAriaLabel ?? props.triggerLabel ?? props.model}
          onClick={() => props.onInstanceModelChange(selection.instanceId, selection.model)}
        >
          {props.triggerLabel ?? props.model}
        </button>
        {selfReferenceReason ? (
          <span data-testid="self-reference-disabled">{selfReferenceReason}</span>
        ) : null}
        {repeatReason ? <span data-testid="repeat-disabled">{repeatReason}</span> : null}
      </span>
    );
  },
}));

import { ModelFallbackSettings } from "./ModelFallbackSettings";

const environmentId = EnvironmentId.make("primary");
const claudeId = ProviderInstanceId.make("claude");
const claudeWorkId = ProviderInstanceId.make("claude_work");
const codexId = ProviderInstanceId.make("codex");
const disabledId = ProviderInstanceId.make("disabled");
const primaryKey = "claude::claude-sonnet";
const claudeFallback = { instanceId: claudeId, model: "claude-haiku" };
const resumeFallback = { instanceId: claudeWorkId, model: "claude-haiku" };
const handoffFallback = { instanceId: codexId, model: "gpt" };

function provider(
  instanceId: ProviderInstanceId,
  driver: "claudeAgent" | "codex",
  model: string,
  groupKey: string,
  enabled = true,
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make(driver),
    enabled,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    continuation: { groupKey },
    models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  };
}

const providers = [
  provider(claudeId, "claudeAgent", "claude-sonnet", "claude"),
  provider(claudeWorkId, "claudeAgent", "claude-haiku", "claude"),
  provider(codexId, "codex", "gpt", "codex"),
];

const configuredProviderInstances = {
  [claudeId]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
  [claudeWorkId]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
  [codexId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
  [disabledId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
};

function panel() {
  return (
    <ModelFallbackSettings environmentId={environmentId} providers={providers} readOnly={false} />
  );
}

function setup(chains: UnifiedSettings["modelFallbackChains"] = {}) {
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    modelFallbackChains: chains,
    providerInstances: configuredProviderInstances,
  };
  state.update.mockReset();
}

it("adds a primary row from the matrix affordance", async () => {
  setup();
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: "Add a primary model" }));

  expect(state.update).toHaveBeenCalledWith({ modelFallbackChains: { [primaryKey]: [] } });
});

it("writes a selected fallback to its rank", async () => {
  setup({ [primaryKey]: [claudeFallback, handoffFallback] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /^2nd fallback for/ }));

  expect(state.update).toHaveBeenCalledWith({
    modelFallbackChains: { [primaryKey]: [claudeFallback, resumeFallback] },
  });
});

it("appends when the first empty cell is selected", async () => {
  setup({ [primaryKey]: [claudeFallback] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /Add a fallback for/ }));

  expect(state.update).toHaveBeenCalledWith({
    modelFallbackChains: { [primaryKey]: [claudeFallback, handoffFallback] },
  });
});

it("uses the longest chain plus one rank column", async () => {
  setup({ [primaryKey]: [claudeFallback, handoffFallback] });
  await using _screen = await render(panel());

  expect(document.querySelectorAll('[data-slot="table-head"]')).toHaveLength(5);
});

it("caps the rank column count", async () => {
  setup({ [primaryKey]: Array.from({ length: 10 }, () => claudeFallback) });
  await using _screen = await render(panel());

  expect(document.querySelectorAll('[data-slot="table-head"]')).toHaveLength(8);
});

it("removes a cell and shifts later fallbacks left", async () => {
  setup({ [primaryKey]: [claudeFallback, handoffFallback] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /Remove 1st fallback for/ }));

  expect(state.update).toHaveBeenCalledWith({
    modelFallbackChains: { [primaryKey]: [handoffFallback] },
  });
});

it("removes the row when its last fallback is removed", async () => {
  setup({ [primaryKey]: [claudeFallback] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /Remove 1st fallback for/ }));

  expect(state.update).toHaveBeenCalledWith({ modelFallbackChains: {} });
});

it("deletes a complete chain from its row action", async () => {
  setup({ [primaryKey]: [claudeFallback] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /Remove fallbacks for/ }));

  expect(state.update).toHaveBeenCalledWith({ modelFallbackChains: {} });
});

it("rekeys a chain when its primary model changes", async () => {
  setup({ [primaryKey]: [claudeFallback] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /Primary model/ }));

  expect(state.update).toHaveBeenCalledWith({
    modelFallbackChains: { "codex::gpt": [claudeFallback] },
  });
});

it("labels the three fallback modes and disables self-references and repeats", async () => {
  setup({ [primaryKey]: [claudeFallback, resumeFallback, handoffFallback] });
  await using _screen = await render(panel());

  await expect
    .element(page.getByText("Switches model in this conversation", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Resumes on another account", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Moves the thread to another provider", { exact: true }))
    .toBeVisible();
  expect(
    document.querySelectorAll('[data-testid="self-reference-disabled"]').length,
  ).toBeGreaterThan(0);
  expect(document.querySelectorAll('[data-testid="repeat-disabled"]').length).toBeGreaterThan(0);
});

it("keeps chains but hides rows whose primary instance is disabled", async () => {
  const disabledKey = "disabled::disabled-model";
  setup({
    [primaryKey]: [claudeFallback],
    [disabledKey]: [handoffFallback],
  });
  const disabledProviders = [
    ...providers,
    provider(disabledId, "codex", "disabled-model", "disabled", false),
  ];
  state.settings = {
    ...state.settings!,
    providerInstances: {
      ...state.settings!.providerInstances,
      [disabledId]: { driver: ProviderDriverKind.make("codex"), enabled: false },
    },
  };
  await using _screen = await render(
    <ModelFallbackSettings
      environmentId={environmentId}
      providers={disabledProviders}
      readOnly={false}
    />,
  );

  await expect.element(page.getByTestId(`fallback-row-${disabledKey}`)).not.toBeInTheDocument();
  await expect.element(page.getByTestId(`fallback-row-${primaryKey}`)).toBeInTheDocument();
  expect(state.settings?.modelFallbackChains?.[disabledKey]).toEqual([handoffFallback]);
});
