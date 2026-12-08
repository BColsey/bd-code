import { describe, expect, it, vi } from "vite-plus/test";

import { type BridgeOperations, type BridgePlugin, createPluginBridge } from "./bridge";
import { JAIL_MARK, jailDocument, panelFrameSource } from "./jail";
import { workspaceRelativePath } from "./paths";
import { parseBridgeCommand } from "./protocol";

const plugin = (overrides: Partial<BridgePlugin> & { permissions?: string[] } = {}) => {
  const { permissions = [], ...rest } = overrides;
  return {
    id: "notes",
    name: "Notes",
    apiVersion: 2,
    grant: { legacy: false, permissions, subscriptions: [] },
    network: [],
    ...rest,
  } as BridgePlugin;
};

function operations(): BridgeOperations & { readonly calls: Array<[string, unknown[]]> } {
  const calls: Array<[string, unknown[]]> = [];
  const record =
    (name: string, result: unknown = { done: true }) =>
    async (...args: unknown[]) => {
      calls.push([name, args]);
      return result;
    };
  return {
    calls,
    context: () => ({ projectId: "p", threadId: "t" }),
    theme: () => ({ mode: "dark" }),
    injectPrompt: record("injectPrompt"),
    createThread: record("createThread"),
    sendToThread: record("sendToThread"),
    openFile: record("openFile"),
    storageGet: record("storageGet", "stored"),
    storageSet: record("storageSet"),
    toast: (...args) => {
      calls.push(["toast", args]);
    },
    listPlugins: () => [],
  };
}

// A window as the bridge sees it: something to post to, compared by identity.
function fakeWindow() {
  const posted: unknown[] = [];
  const window = { postMessage: (message: unknown) => posted.push(message) } as unknown as Window;
  const next = () => posted.shift() as Record<string, unknown>;
  return { window, posted, next };
}

const command = (command: string, payload?: Record<string, unknown>, extra = {}) => ({
  version: 1,
  type: "bd:command",
  id: `id-${command}`,
  command,
  ...(payload === undefined ? {} : { payload }),
  ...extra,
});

const jailed = (data: unknown) => ({ [JAIL_MARK]: "message", data });
const message = (source: Window | null, data: unknown) => ({ source, data }) as MessageEvent;

describe("createPluginBridge", () => {
  it("drops messages from any window the host did not register", () => {
    const ops = operations();
    const onIgnored = vi.fn();
    const bridge = createPluginBridge(ops, { onIgnored });
    const stranger = fakeWindow();
    bridge.handleMessage(message(stranger.window, jailed(command("prompt:inject", { text: "x" }))));
    bridge.handleMessage(message(null, command("prompt:inject", { text: "x" })));
    expect(onIgnored).toHaveBeenNthCalledWith(1, "unknown-source");
    expect(onIgnored).toHaveBeenNthCalledWith(2, "unknown-source");
    expect(ops.calls).toEqual([]);
    expect(stranger.posted).toEqual([]);
  });

  it("acts for the frame that sent the message, whatever plugin id the message names", async () => {
    const ops = operations();
    const bridge = createPluginBridge(ops);
    const storing = fakeWindow();
    const other = fakeWindow();
    bridge.register(storing.window, {
      plugin: plugin({ id: "storing", permissions: ["storage"] }),
      jailed: true,
      onNavigated: () => {},
    });
    bridge.register(other.window, {
      plugin: plugin({ id: "other" }),
      jailed: true,
      onNavigated: () => {},
    });

    await bridge.handleMessage(
      message(other.window, jailed(command("storage:get", { key: "k" }, { pluginId: "storing" }))),
    );
    expect(other.next()).toMatchObject({
      type: "bd:response",
      ok: false,
      error: 'This plugin does not have the "storage" permission.',
    });

    await bridge.handleMessage(
      message(storing.window, jailed(command("storage:get", { key: "k" }, { pluginId: "other" }))),
    );
    expect(storing.next()).toMatchObject({ ok: true, result: "stored" });
    expect(ops.calls).toEqual([["storageGet", [expect.objectContaining({ id: "storing" }), "k"]]]);
  });

  it("answers the handshake with the plugin's own permissions, theme and context", async () => {
    const bridge = createPluginBridge(operations());
    const frame = fakeWindow();
    bridge.register(frame.window, {
      plugin: plugin({ permissions: ["prompt:inject"] }),
      jailed: true,
      onNavigated: () => {},
    });
    await bridge.handleMessage(message(frame.window, jailed(command("plugin:ready"))));
    expect(frame.next()).toEqual({
      version: 1,
      type: "bd:response",
      id: "id-plugin:ready",
      ok: true,
      result: {
        apiVersion: 2,
        permissions: ["prompt:inject"],
        theme: { mode: "dark" },
        context: { projectId: "p", threadId: "t" },
      },
    });
  });

  it("runs each command only with its permission, and refuses version 1 commands to version 2", async () => {
    const ops = operations();
    const bridge = createPluginBridge(ops);
    const frame = fakeWindow();
    bridge.register(frame.window, {
      plugin: plugin({ permissions: ["threads:create", "files:open"] }),
      jailed: true,
      onNavigated: () => {},
    });
    const send = async (name: string, payload?: Record<string, unknown>) => {
      await bridge.handleMessage(message(frame.window, jailed(command(name, payload))));
      return frame.next();
    };

    expect(await send("prompt:inject", { text: "hi" })).toMatchObject({ ok: false });
    expect(await send("threads:send", { text: "hi" })).toMatchObject({ ok: false });
    expect(await send("toast:show", { title: "hi" })).toMatchObject({
      ok: false,
      error: '"toast:show" is not available to version 2 plugins.',
    });
    expect(await send("plugins:list")).toMatchObject({ ok: false });
    expect(await send("shell:run")).toMatchObject({
      ok: false,
      error: 'Unknown command "shell:run".',
    });
    expect(
      await send("thread:create", { text: "plan", provider: "codex", mode: "plan" }),
    ).toMatchObject({ ok: true });
    expect(await send("file:open", { path: "src/a.ts", line: 3 })).toMatchObject({ ok: true });
    expect(ops.calls).toEqual([
      ["createThread", [expect.anything(), { text: "plan", provider: "codex", mode: "plan" }]],
      ["openFile", [expect.anything(), { path: "src/a.ts", line: 3 }]],
    ]);
  });

  it("refuses payloads of the wrong shape before any operation runs", async () => {
    const ops = operations();
    const bridge = createPluginBridge(ops);
    const frame = fakeWindow();
    bridge.register(frame.window, {
      plugin: plugin({ permissions: ["prompt:inject", "files:open", "storage"] }),
      jailed: true,
      onNavigated: () => {},
    });
    const send = async (name: string, payload?: Record<string, unknown>) => {
      await bridge.handleMessage(message(frame.window, jailed(command(name, payload))));
      return frame.next();
    };
    expect(await send("prompt:inject", { text: 42 })).toMatchObject({ ok: false });
    expect(await send("prompt:inject", { text: "   " })).toMatchObject({ ok: false });
    expect(await send("prompt:inject", { text: "x".repeat(70_000) })).toMatchObject({ ok: false });
    expect(await send("file:open", { path: "a.ts", line: 0 })).toMatchObject({ ok: false });
    expect(await send("storage:get", { key: "" })).toMatchObject({ ok: false });
    expect(ops.calls).toEqual([]);
  });

  it("lets a version 1 plugin use the version 1 commands only", async () => {
    const ops = operations();
    const bridge = createPluginBridge(ops);
    const frame = fakeWindow();
    bridge.register(frame.window, {
      plugin: plugin({
        apiVersion: 1,
        grant: { legacy: true, permissions: [], subscriptions: [] },
      }),
      jailed: false,
      onNavigated: () => {},
    });
    await bridge.handleMessage(message(frame.window, command("toast:show", { title: "Hi" })));
    expect(frame.next()).toMatchObject({ ok: true });
    await bridge.handleMessage(message(frame.window, command("storage:get", { key: "k" })));
    expect(frame.next()).toMatchObject({ ok: false });
    expect(ops.calls).toEqual([["toast", [expect.anything(), "Hi", undefined]]]);
  });

  it("drops a jailed frame that navigated, and answers nothing after", async () => {
    const ops = operations();
    const onIgnored = vi.fn();
    const bridge = createPluginBridge(ops, { onIgnored });
    const frame = fakeWindow();
    const onNavigated = vi.fn();
    bridge.register(frame.window, {
      plugin: plugin({ permissions: ["prompt:inject"] }),
      jailed: true,
      onNavigated,
    });
    // An unwrapped message cannot come from the panel: the jail wraps everything it relays.
    bridge.handleMessage(message(frame.window, command("prompt:inject", { text: "x" })));
    expect(onIgnored).toHaveBeenLastCalledWith("not-a-command");

    bridge.handleMessage(message(frame.window, { [JAIL_MARK]: "navigated" }));
    expect(onNavigated).toHaveBeenCalledOnce();
    expect(bridge.hasFrames()).toBe(false);
    bridge.handleMessage(message(frame.window, jailed(command("prompt:inject", { text: "x" }))));
    expect(onIgnored).toHaveBeenLastCalledWith("unknown-source");
    expect(ops.calls).toEqual([]);
  });

  it("sends each event only where decideEvent allows, with text only to plugins that may get it", () => {
    const bridge = createPluginBridge(operations());
    const none = fakeWindow();
    const thread = fakeWindow();
    const contentOffline = fakeWindow();
    const contentConnected = fakeWindow();
    const narrowed = fakeWindow();
    const add = (window: Window, overrides: Parameters<typeof plugin>[0]) =>
      bridge.register(window, { plugin: plugin(overrides), jailed: true, onNavigated: () => {} });
    add(none.window, {});
    add(thread.window, { permissions: ["events:thread"] });
    add(contentOffline.window, { permissions: ["events:thread", "events:content"] });
    add(contentConnected.window, {
      permissions: ["events:thread", "events:content"],
      network: ["https://api.example.com"],
    });
    add(narrowed.window, {
      grant: { legacy: false, permissions: ["events:thread"], subscriptions: ["thread:selected"] },
    });

    bridge.emit("message:sent", (content) => ({
      messageId: "m",
      ...(content ? { text: "hi" } : {}),
    }));
    bridge.emit("thread:selected", () => ({ threadId: "t" }));

    expect(none.posted).toEqual([]);
    // No frame here has spoken, so each also hears the event under version 1's name.
    const events = (posted: unknown[]) =>
      posted.flatMap((entry) => {
        if ((entry as { type: string }).type !== "bd:event") return [];
        const { event, payload } = entry as { event: string; payload: unknown };
        return [[event, payload]];
      });
    expect(events(thread.posted)).toEqual([
      ["message:sent", { messageId: "m" }],
      ["thread:selected", { threadId: "t" }],
    ]);
    expect(events(contentOffline.posted)).toEqual([
      ["message:sent", { messageId: "m" }],
      ["thread:selected", { threadId: "t" }],
    ]);
    expect(events(contentConnected.posted)).toEqual([
      ["message:sent", { messageId: "m", text: "hi" }],
      ["thread:selected", { threadId: "t" }],
    ]);
    expect(events(narrowed.posted)).toEqual([["thread:selected", { threadId: "t" }]]);
  });

  it("answers each frame in the names it used, and sends it events in them once it has spoken", async () => {
    const bridge = createPluginBridge(operations());
    const frame = fakeWindow();
    bridge.register(frame.window, {
      plugin: plugin({ permissions: ["events:thread"] }),
      jailed: true,
      onNavigated: () => {},
    });
    const types = () => frame.posted.splice(0).map((entry) => (entry as { type: string }).type);

    bridge.emit("thread:selected", () => ({ threadId: "t" }));
    expect(types()).toEqual(["bd:event", "m3:event"]);

    await bridge.handleMessage(
      message(frame.window, jailed({ ...command("plugin:ready"), type: "m3:command" })),
    );
    bridge.emit("thread:selected", () => ({ threadId: "t" }));
    expect(types()).toEqual(["m3:response", "m3:event"]);

    await bridge.handleMessage(message(frame.window, jailed(command("plugin:ready"))));
    bridge.emit("thread:selected", () => ({ threadId: "t" }));
    expect(types()).toEqual(["bd:response", "bd:event"]);
  });

  it("does not answer a frame removed while its command ran", async () => {
    let finish = (_value: unknown) => {};
    const ops = {
      ...operations(),
      injectPrompt: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    };
    const bridge = createPluginBridge(ops);
    const frame = fakeWindow();
    const unregister = bridge.register(frame.window, {
      plugin: plugin({ permissions: ["prompt:inject"] }),
      jailed: true,
      onNavigated: () => {},
    });
    const handled = bridge.handleMessage(
      message(frame.window, jailed(command("prompt:inject", { text: "x" }))),
    );
    unregister();
    finish(true);
    await handled;
    expect(frame.posted).toEqual([]);
  });
});

describe("parseBridgeCommand", () => {
  it("accepts bd: commands, version 1's m3: commands, and nothing else", () => {
    expect(parseBridgeCommand(command("plugin:ready"))).toEqual({
      prefix: "bd",
      id: "id-plugin:ready",
      command: "plugin:ready",
      payload: {},
    });
    expect(parseBridgeCommand({ ...command("plugin:ready"), type: "m3:command" })).toMatchObject({
      prefix: "m3",
      command: "plugin:ready",
    });
    expect(parseBridgeCommand({ ...command("plugin:ready"), version: 2 })).toBeNull();
    expect(parseBridgeCommand({ ...command("plugin:ready"), type: "bd:response" })).toBeNull();
    expect(parseBridgeCommand({ ...command("plugin:ready"), id: "x".repeat(129) })).toBeNull();
    expect(parseBridgeCommand({ ...command("plugin:ready"), payload: [1] })).toBeNull();
    expect(parseBridgeCommand("bd:command")).toBeNull();
  });
});

describe("jail", () => {
  it("lets the jail load only the panel's own document", () => {
    expect(
      panelFrameSource(
        "http://127.0.0.1:3773/api/bd-plugin-frames/notes/AbC-_9/index.html?bd_plugin_id=notes",
      ),
    ).toBe("http://127.0.0.1:3773/api/bd-plugin-frames/notes/AbC-_9/index.html");
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,x",
      "http://[::1]:3773/a/index.html",
      "http://host/a;script-src *",
      "http://host/a,b",
      "http://host/a'b",
      "not a url",
    ]) {
      expect(panelFrameSource(url), url).toBeNull();
      expect(jailDocument(url), url).toBeNull();
    }
  });

  it("keeps the panel's URL inside the jail's script", () => {
    const url =
      'http://127.0.0.1:3773/api/bd-plugin-frames/notes/t/index.html?x=</script><script>parent.postMessage("escaped","*")</script><!--';
    const document = jailDocument(url) ?? "";
    expect(document).toContain(
      `content="frame-src http://127.0.0.1:3773/api/bd-plugin-frames/notes/t/index.html"`,
    );
    expect(document).not.toContain("</script><script>parent");
    expect(document.match(/<\/script>/g)).toHaveLength(1);
  });
});

describe("workspaceRelativePath", () => {
  it("keeps file:open inside the thread's folder", () => {
    expect(workspaceRelativePath("src/./main.ts")).toBe("src/main.ts");
    expect(workspaceRelativePath(".")).toBe(".");
    for (const path of [
      "../secret",
      "src/../../etc/passwd",
      "/etc/passwd",
      "~/.ssh/id_ed25519",
      "C:/Windows",
      "src\\..\\..\\x",
      "a\u0000b",
      "",
    ]) {
      expect(workspaceRelativePath(path), path).toBeNull();
    }
  });
});
