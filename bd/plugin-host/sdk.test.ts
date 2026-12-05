import * as NodeVM from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import { M3_PLUGIN_SDK_SOURCE } from "../../m3/plugin-host/sdk/m3-plugin-sdk.ts";

describe("the version 1 SDK", () => {
  it("is window.BDPlugin as well as window.M3Plugin, on the same m3: wire", async () => {
    const posted: unknown[] = [];
    const window: Record<string, unknown> = {
      location: { search: "?m3_plugin_id=sample" },
      addEventListener: () => {},
      parent: { postMessage: (data: unknown) => posted.push(data) },
    };
    NodeVM.runInNewContext(M3_PLUGIN_SDK_SOURCE, {
      window,
      URLSearchParams,
      console,
      setTimeout: () => 0,
    });

    expect(window.BDPlugin).toBe(window.M3Plugin);
    const sdk = window.BDPlugin as { injectPrompt: (text: string) => Promise<unknown> };
    void sdk.injectPrompt("hello");
    expect(posted).toEqual([
      expect.objectContaining({ version: 1, type: "m3:command", command: "plugin:ready" }),
      expect.objectContaining({
        version: 1,
        type: "m3:command",
        command: "prompt:inject",
        payload: { text: "hello" },
      }),
    ]);
  });
});
