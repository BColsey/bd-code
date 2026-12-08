import * as NodeVM from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import { M3_PLUGIN_SDK_SOURCE } from "../../m3/plugin-host/sdk/m3-plugin-sdk.ts";
import { BD_PLUGIN_SDK_SOURCE } from "./sdk.ts";

const load = (search: string) => {
  const posted: unknown[] = [];
  let receive: (event: { data: unknown }) => void = () => {};
  const window: Record<string, unknown> = {
    location: { search },
    addEventListener: (_type: string, listener: typeof receive) => {
      receive = listener;
    },
    parent: { postMessage: (data: unknown) => posted.push(data) },
  };
  NodeVM.runInNewContext(BD_PLUGIN_SDK_SOURCE, {
    window,
    URLSearchParams,
    console,
    setTimeout: () => 0,
  });
  return { window, posted, receive: (data: unknown) => receive({ data }) };
};

type Sdk = {
  readonly pluginId: string;
  readonly injectPrompt: (text: string) => Promise<unknown>;
  readonly on: (event: string, handler: (payload: unknown) => void) => () => void;
};

describe("the plugin SDK", () => {
  it("is the SDK the upstream host serves", () => {
    expect(M3_PLUGIN_SDK_SOURCE).toBe(BD_PLUGIN_SDK_SOURCE);
  });

  it("is window.BDPlugin, and window.M3Plugin for version 1 pages, on the bd: wire", async () => {
    const { window, posted, receive } = load("?bd_plugin_id=sample");
    expect(window.M3Plugin).toBe(window.BDPlugin);
    const sdk = window.BDPlugin as Sdk;
    expect(sdk.pluginId).toBe("sample");

    const answer = sdk.injectPrompt("hello");
    expect(posted).toEqual([
      expect.objectContaining({ version: 1, type: "bd:command", command: "plugin:ready" }),
      expect.objectContaining({
        version: 1,
        type: "bd:command",
        command: "prompt:inject",
        payload: { text: "hello" },
      }),
    ]);
    const id = (posted[1] as { id: string }).id;
    receive({ version: 1, type: "bd:response", id, ok: true, result: "sent" });
    await expect(answer).resolves.toBe("sent");
  });

  it("hears bd: events, and reads a version 1 page's plugin id", () => {
    const { window, receive } = load("?m3_plugin_id=old");
    const sdk = window.BDPlugin as Sdk;
    expect(sdk.pluginId).toBe("old");
    const heard: unknown[] = [];
    sdk.on("thread", (payload) => heard.push(payload));
    receive({ version: 1, type: "bd:event", event: "thread", payload: { n: 1 } });
    receive({ version: 1, type: "m3:event", event: "thread", payload: { n: 2 } });
    expect(heard).toEqual([{ n: 1 }]);
  });
});
