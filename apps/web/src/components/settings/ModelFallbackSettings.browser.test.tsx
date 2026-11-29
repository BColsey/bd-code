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
  SettingsSection: ({
    children,
    headerAction,
  }: {
    children: ReactNode;
    headerAction?: ReactNode;
  }) => (
    <section>
      {headerAction}
      {children}
    </section>
  ),
  SettingsRow: ({
    children,
    control,
    description,
    title,
  }: {
    children?: ReactNode;
    control?: ReactNode;
    description?: ReactNode;
    title: ReactNode;
  }) => (
    <div>
      <h2>{title}</h2>
      {description}
      {control}
      {children}
    </div>
  ),
}));
vi.mock("../chat/ProviderInstanceIcon", () => ({ ProviderInstanceIcon: () => null }));
vi.mock("../chat/ProviderModelPicker", () => ({
  ProviderModelPicker: (props: {
    activeInstanceId: ProviderInstanceId;
    model: string;
    triggerAriaLabel?: string;
    triggerLabel?: string;
    onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  }) => {
    const selection =
      props.triggerLabel === "Add primary model"
        ? { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet" }
        : props.triggerLabel === "Add fallback"
          ? { instanceId: ProviderInstanceId.make("codex"), model: "gpt" }
          : { instanceId: props.activeInstanceId, model: props.model };
    return (
      <button
        type="button"
        aria-label={props.triggerAriaLabel ?? props.triggerLabel ?? props.model}
        onClick={() => props.onInstanceModelChange(selection.instanceId, selection.model)}
      >
        {props.triggerLabel ?? props.model}
      </button>
    );
  },
}));

import { ModelFallbackSettings } from "./ModelFallbackSettings";

const environmentId = EnvironmentId.make("primary");
const claudeId = ProviderInstanceId.make("claude");
const claudeWorkId = ProviderInstanceId.make("claude_work");
const codexId = ProviderInstanceId.make("codex");
const primaryKey = "claude::claude-sonnet";
const claudeFallback = { instanceId: claudeId, model: "claude-haiku" };
const resumeFallback = { instanceId: claudeWorkId, model: "claude-haiku" };
const handoffFallback = { instanceId: codexId, model: "gpt" };

function provider(
  instanceId: ProviderInstanceId,
  driver: "claudeAgent" | "codex",
  model: string,
  groupKey: string,
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make(driver),
    enabled: true,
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

function panel() {
  return (
    <ModelFallbackSettings environmentId={environmentId} providers={providers} readOnly={false} />
  );
}

function setup(chains: UnifiedSettings["modelFallbackChains"] = {}) {
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, modelFallbackChains: chains };
  state.update.mockReset();
}

it("writes an added fallback under the primary selection key", async () => {
  setup({ [primaryKey]: [] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /Add a fallback for/ }));

  expect(state.update).toHaveBeenCalledWith({
    modelFallbackChains: { [primaryKey]: [handoffFallback] },
  });
});

it("writes reordered fallbacks in their new order", async () => {
  setup({ [primaryKey]: [claudeFallback, handoffFallback] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /Move Fallback 2 for.*up$/ }));

  expect(state.update).toHaveBeenCalledWith({
    modelFallbackChains: { [primaryKey]: [handoffFallback, claudeFallback] },
  });
});

it("removes the chain when its last fallback is removed", async () => {
  setup({ [primaryKey]: [claudeFallback] });
  await using _screen = await render(panel());

  await userEvent.click(page.getByRole("button", { name: /Remove Fallback 1 for/ }));

  expect(state.update).toHaveBeenCalledWith({ modelFallbackChains: {} });
});

it("labels in-session switches, account resumes, and provider handoffs", async () => {
  setup({ [primaryKey]: [claudeFallback, resumeFallback, handoffFallback] });
  await using _screen = await render(panel());

  await expect
    .element(page.getByText("Switches model in this conversation", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Resumes on another account", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Moves the thread to another provider", { exact: true }))
    .toBeVisible();
});
