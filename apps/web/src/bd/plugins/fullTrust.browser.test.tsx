// Guide 5.10: a version 1 plugin from M3 Code still loads, behind the full-trust warning. The host
// side (full trust only after consent from a session that may run programs) is in
// bd/plugin-host/BdPluginHost.test.ts; this is what the client does with the host's answer.
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { stubOperations } from "../../../test/bdPluginPanels";
import { render } from "../../../test/render";
import { type BdPluginRecord, type PrepareResult, createPluginApi } from "./api";
import { createPluginBridge } from "./bridge";
import { PluginFrame } from "./PluginFrame";
import { ConsentDialog } from "./PluginSettings";

const OLD = { id: "old", name: "Old notes", version: "1.2.0" };

const prepared: PrepareResult = {
  stagingId: "staging-1",
  mode: "install",
  plugin: OLD,
  trust: "full-trust",
  terms: {
    pluginId: OLD.id,
    apiVersion: 1,
    trust: "full-trust",
    permissions: [],
    network: [],
    helper: null,
  },
  termsDigest: "digest",
  consent: { required: true, reasons: [] },
  install: { kind: "copy", source: "/home/someone/old-notes" },
  expiresAt: 1_800_000_000_000,
};

const installed: BdPluginRecord = {
  manifest: { ...OLD, slots: ["right-panel"], subscriptions: [] },
  enabled: true,
  entryUrl: "/api/m3-plugins/static/old/index.html",
  bd: {
    apiVersion: 1,
    trust: "full-trust",
    helperProcess: false,
    grant: { permissions: [], legacy: true },
    network: [],
    commands: [],
    state: "ready",
    delivery: "full-trust",
  },
};

describe("a version 1 plugin", () => {
  it("asks for consent with the full-trust warning", async () => {
    await using _screen = await render(<ConsentDialog prepared={prepared} onClose={() => {}} />);
    await expect
      .element(page.getByRole("heading", { name: /Install Old notes 1\.2\.0/ }))
      .toBeVisible();
    await expect.element(page.getByText("Full trust", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText(/An older plugin that runs inside BD Code itself/))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Install" })).toBeEnabled();
  });

  it("loads its page from the version 1 route, in the app's origin, once allowed", async () => {
    const api = createPluginApi(() => ({ httpBaseUrl: location.origin, bearerToken: null }));
    await using _screen = await render(
      <PluginFrame
        plugin={installed}
        api={api}
        bridge={createPluginBridge(stubOperations())}
        onNavigated={() => {}}
      />,
    );
    const frame = page.getByTitle("Old notes");
    await expect
      .element(frame)
      .toHaveAttribute("src", `${location.origin}/api/m3-plugins/static/old/index.html`);
    await expect
      .element(frame)
      .toHaveAttribute("sandbox", "allow-scripts allow-forms allow-same-origin");
    await expect.element(frame).not.toHaveAttribute("srcdoc");
  });
});
