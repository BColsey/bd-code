import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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
  Link: ({ children, to }: { children: ReactNode; to: string }) => (
    <a href={to} onClick={(event) => event.preventDefault()}>
      {children}
    </a>
  ),
}));
vi.mock("./settingsSearch", () => ({
  useSearchableSetting: () => (id: string) => ({ id, title: id }),
}));
vi.mock("./settingsLayout", () => ({
  SettingsSection: ({ children, title }: { children: ReactNode; title?: ReactNode }) => (
    <section>
      <h2>{title}</h2>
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
      <h3>{title}</h3>
      {description}
      {control}
      {children}
    </div>
  ),
}));

import { RateLimitSettings } from "./RateLimitSettings";

function setup(retries = 5, maxWaitSeconds = 120) {
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    rateLimitRetries: retries,
    rateLimitMaxWaitSeconds: maxWaitSeconds,
  };
  state.update.mockReset();
}

function panel(readOnly = false) {
  return <RateLimitSettings readOnly={readOnly} />;
}

it("shows the current retry settings", async () => {
  setup(3, 45);
  await using screen = await render(panel());

  await expect.element(screen.getByRole("textbox", { name: "Retries per turn" })).toHaveValue("3");
  await expect
    .element(screen.getByRole("textbox", { name: "Wait at most in seconds" }))
    .toHaveValue("45");
});

it("writes only the changed retry setting", async () => {
  setup(2, 45);
  await using screen = await render(panel());
  const input = screen.getByRole("textbox", { name: "Retries per turn" });

  await userEvent.clear(input);
  await userEvent.type(input, "3");
  await screen.getByRole("link", { name: "Settings → Threads" }).click();

  expect(state.update).toHaveBeenCalledTimes(1);
  expect(state.update).toHaveBeenCalledWith({ rateLimitRetries: 3 });
});

it("accepts zero retries", async () => {
  setup(2, 45);
  await using screen = await render(panel());
  const input = screen.getByRole("textbox", { name: "Retries per turn" });

  await userEvent.clear(input);
  await userEvent.type(input, "0");
  await screen.getByRole("link", { name: "Settings → Threads" }).click();

  expect(state.update).toHaveBeenCalledWith({ rateLimitRetries: 0 });
});

it("clamps the maximum wait to at least one second", async () => {
  setup(2, 45);
  await using screen = await render(panel());
  const input = screen.getByRole("textbox", { name: "Wait at most in seconds" });

  await userEvent.clear(input);
  await userEvent.type(input, "0");
  await screen.getByRole("link", { name: "Settings → Threads" }).click();

  expect(state.update).toHaveBeenCalledWith({ rateLimitMaxWaitSeconds: 1 });
});

it("disables both controls when read-only", async () => {
  setup();
  await using screen = await render(panel(true));

  await expect.element(screen.getByRole("textbox", { name: "Retries per turn" })).toBeDisabled();
  await expect
    .element(screen.getByRole("textbox", { name: "Wait at most in seconds" }))
    .toBeDisabled();
});
