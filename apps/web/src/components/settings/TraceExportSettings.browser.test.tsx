import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  settings: null as ServerSettings | null,
  mixed: false,
  update: vi.fn(),
}));

vi.mock("./useScopedSettings", async (original) => ({
  ...(await original<typeof import("./useScopedSettings")>()),
  useScopedSettings: (selector?: (settings: ServerSettings) => unknown) =>
    selector ? selector(state.settings ?? DEFAULT_SERVER_SETTINGS) : state.settings,
  useScopedSettingsMixed: () => state.mixed,
  useUpdateScopedSettings: () => state.update,
}));
vi.mock("../ui/badge", () => ({
  Badge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
// The row's own write gating needs a connected environment; this is about the field's logic.
vi.mock("./settingsLayout", () => ({
  SettingsSection: ({
    children,
    id,
    title,
  }: {
    children: ReactNode;
    id?: string;
    title: ReactNode;
  }) => (
    <section id={id}>
      <h2>{title}</h2>
      {children}
    </section>
  ),
  SettingsRow: ({
    children,
    control,
    status,
    title,
  }: {
    children?: ReactNode;
    control?: ReactNode;
    status?: ReactNode;
    title: ReactNode;
  }) => (
    <div>
      <h3>{title}</h3>
      {status}
      {control}
      {children}
    </div>
  ),
}));

import { describeReceiver, TraceExportSettings } from "./TraceExportSettings";

function setup(receiver: string) {
  state.settings = { ...DEFAULT_SERVER_SETTINGS, traceExportReceiver: receiver };
  state.update.mockReset();
}

it("reads the address as the server does", () => {
  expect(describeReceiver("")).toEqual({ kind: "off" });
  expect(describeReceiver(undefined)).toEqual({ kind: "off" });
  expect(describeReceiver(" https://otel.example:4318/ ")).toEqual({
    kind: "on",
    host: "otel.example:4318",
  });
  expect(describeReceiver("collector.example:4318")).toEqual({ kind: "invalid" });
  expect(describeReceiver("grpc://otel.example")).toEqual({ kind: "invalid" });
  expect(describeReceiver("https://user:pass@otel.example")).toEqual({ kind: "invalid" });
});

it("shows the saved receiver and where the records go", async () => {
  setup("https://otel.example:4318");
  await using screen = await render(<TraceExportSettings />);

  await expect
    .element(screen.getByRole("textbox", { name: "Receiver address" }))
    .toHaveValue("https://otel.example:4318");
  await expect.element(screen.getByText("Exporting to otel.example:4318")).toBeVisible();
  await expect.element(screen.getByText("Always on")).toBeVisible();
});

it("says nothing is exported while the address is empty", async () => {
  setup("");
  await using screen = await render(<TraceExportSettings />);

  await expect.element(screen.getByRole("textbox", { name: "Receiver address" })).toHaveValue("");
  await expect.element(screen.getByText("Exporting to otel.example:4318")).not.toBeInTheDocument();
});

it("refuses an address that is not http or https and saves nothing", async () => {
  setup("");
  await using screen = await render(<TraceExportSettings />);
  const input = screen.getByRole("textbox", { name: "Receiver address" });

  await userEvent.type(input, "collector.example:4318");
  await userEvent.click(screen.getByRole("heading", { name: "Local trace log" }));

  await expect.element(screen.getByText(/Enter an http or https address/)).toBeVisible();
  expect(state.update).not.toHaveBeenCalled();
});

it("saves a valid address on Enter", async () => {
  setup("");
  await using screen = await render(<TraceExportSettings />);
  const input = screen.getByRole("textbox", { name: "Receiver address" });

  await userEvent.type(input, "http://127.0.0.1:4318/");
  await userEvent.keyboard("{Enter}");

  expect(state.update).toHaveBeenCalledTimes(1);
  expect(state.update).toHaveBeenCalledWith({ traceExportReceiver: "http://127.0.0.1:4318/" });
  // The status follows the saved setting, which the server confirms.
  await expect.element(screen.getByText("Exporting to 127.0.0.1:4318")).not.toBeInTheDocument();
});

it("saves an unchanged address untouched, and the empty address to stop", async () => {
  setup("https://otel.example:4318");
  await using screen = await render(<TraceExportSettings />);
  const input = screen.getByRole("textbox", { name: "Receiver address" });

  await userEvent.click(input);
  await userEvent.keyboard("{Enter}");
  expect(state.update).not.toHaveBeenCalled();

  await userEvent.clear(input);
  await userEvent.keyboard("{Enter}");
  expect(state.update).toHaveBeenCalledTimes(1);
  expect(state.update).toHaveBeenCalledWith({ traceExportReceiver: "" });
});
