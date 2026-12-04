import type { ServerSettings } from "@t3tools/contracts";
import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ settings: null as ServerSettings | null }));
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => state.settings,
}));
vi.mock("../../state/server", async (original) => ({
  ...(await original<typeof import("../../state/server")>()),
  primaryServerSettingsAtom: {},
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  // A ref-forwarding anchor, as the router's Link is, so a tooltip trigger can attach to it.
  Link: forwardRef<
    HTMLAnchorElement,
    ComponentPropsWithoutRef<"a"> & { to: string; hash?: string }
  >(function Link({ to, hash, ...props }, ref) {
    return <a ref={ref} href={`${to}${hash === undefined ? "" : `#${hash}`}`} {...props} />;
  }),
}));

import { SidebarTraceExportBadge } from "./SidebarTraceExportBadge";

const setup = (traceExportReceiver: string) => {
  state.settings = { traceExportReceiver } as ServerSettings;
};

it("shows nothing while no receiver is set", async () => {
  setup("");
  await using screen = await render(<SidebarTraceExportBadge />);
  expect(screen.container.textContent).toBe("");
});

it("names the export and its host while a receiver is set, and links to the setting", async () => {
  setup("https://otel.example:4318");
  await using screen = await render(<SidebarTraceExportBadge />);

  await expect.element(screen.getByText("Trace export on")).toBeVisible();
  const link = screen.getByRole("link", { name: "Trace export on" });
  await expect.element(link).toHaveAttribute("href", "/settings/diagnostics#trace-export");
  await userEvent.hover(screen.getByText("Trace export on"));
  await vi.waitFor(
    () =>
      expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
        "otel.example:4318",
      ),
    { timeout: 5_000 },
  );
});
