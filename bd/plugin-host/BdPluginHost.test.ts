// @effect-diagnostics nodeBuiltinImport:off -- builds plugin folders and a data folder on disk, and runs one real helper process.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { M3PluginHttpRequest } from "../../m3/plugin-host/server/httpHandler.ts";
import { withoutWebRtc } from "../plugin-policy/csp.ts";
import { BdPluginHost, HostError, MAX_STORAGE_BYTES, STAGING_TTL_MS } from "./BdPluginHost.ts";
import { FRAME_TOKEN_TTL_MS } from "./frameTokens.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const temporary = async (prefix: string) => {
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  cleanup.push(() => NodeFSP.rm(folder, { recursive: true, force: true }));
  return folder;
};

const writeFiles = async (root: string, files: Record<string, string>) => {
  for (const [relative, text] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(root, relative)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, relative), text);
  }
  return root;
};

const source = async (files: Record<string, string>) =>
  writeFiles(await temporary("bd-plugin-src-"), files);

const manifest = (fields: Record<string, unknown>) => JSON.stringify(fields);
const PAGE = "<!doctype html><html><body><p>Notes</p><script>1</script></body></html>";
const panel = (id: string, fields: Record<string, unknown> = {}) => ({
  "plugin.json": manifest({ id, apiVersion: 2, ...fields }),
  "index.html": PAGE,
  "README.md": "# Notes",
});
const multiFile = (id: string) => ({
  "plugin.json": manifest({ id, apiVersion: 2 }),
  "index.html": '<script src="app.js"></script>',
  "app.js": "run()",
});
const legacy = (id: string) => ({ "plugin.json": manifest({ id }), "index.html": PAGE });

const setup = async () => {
  const home = await temporary("bd-plugin-home-");
  const clock = { now: Date.UTC(2026, 11, 4) };
  const host = new BdPluginHost({ homeDir: home, now: () => clock.now });
  cleanup.push(() => host.shutdown());
  const install = async (files: Record<string, string>, canRunPrograms = false) => {
    const prepared = await host.prepare({ source: await source(files) }, canRunPrograms);
    return host.confirm(prepared, canRunPrograms);
  };
  return { home, clock, host, install };
};

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HostError);
  return error as HostError;
};

const request = (method = "GET"): M3PluginHttpRequest => ({
  method,
  url: "/",
  headers: {},
  readText: async () => "",
  readBytes: async () => new Uint8Array(0),
});

const ORIGIN = "https://host.example:3773";

describe("install with consent", () => {
  it("installs a panel only after its terms are confirmed, then serves it as a frame", async () => {
    const { host } = await setup();
    const prepared = await host.prepare({ source: await source(panel("notes")) }, false);
    expect(prepared).toMatchObject({
      mode: "install",
      trust: "panel",
      consent: { required: true },
      plugin: { id: "notes" },
    });
    expect((await host.list()).plugins).toEqual([]);

    const plugin = await host.confirm(prepared, false);
    expect(plugin.bd).toMatchObject({ state: "ready", delivery: "frame", trust: "panel" });
    expect(plugin.entryUrl).toBeNull();
    expect(plugin.bd.install).toMatchObject({ kind: "copy" });

    const { token } = await host.mintFrame("notes");
    const page = await host.serveFrame("notes", token, "index.html", request(), ORIGIN);
    expect(page.status).toBe(200);
    expect(page.body).toEqual(withoutWebRtc(new TextEncoder().encode(PAGE)));
    expect(page.headers["content-security-policy"]).toContain("connect-src 'none'");
    expect(page.headers["connection-allowlist"]).toBe(
      `("${ORIGIN}/api/bd-plugin-frames/notes/${token}/*"); webrtc=block`,
    );
  });

  it("answers each staged install once, and only with the terms it showed", async () => {
    const { host } = await setup();
    const prepared = await host.prepare({ source: await source(panel("notes")) }, false);
    expect(
      (await failure(host.confirm({ ...prepared, termsDigest: "0".repeat(64) }, false))).status,
    ).toBe(409);
    expect((await failure(host.confirm(prepared, false))).status).toBe(404);
    expect(await NodeFSP.readdir(host.pluginsDir)).toEqual([]);
  });

  it("lets a staged install expire after ten minutes and removes its files", async () => {
    const { clock, host } = await setup();
    const prepared = await host.prepare({ source: await source(panel("notes")) }, false);
    clock.now += STAGING_TTL_MS;
    expect((await failure(host.confirm(prepared, false))).status).toBe(404);
    expect(await NodeFSP.readdir(host.pluginsDir)).toEqual([]);
  });

  it("refuses an id that would escape the data folder", async () => {
    const { host } = await setup();
    const files = { "plugin.json": manifest({ id: "..", apiVersion: 2 }), "index.html": PAGE };
    expect((await failure(host.prepare({ source: await source(files) }, false))).status).toBe(400);
  });

  it("needs the terminal permission for full-trust plugins and helper processes", async () => {
    const { host } = await setup();
    const helper = {
      "plugin.json": manifest({
        id: "helper",
        apiVersion: 2,
        permissions: ["sidecar"],
        runtime: { type: "sidecar", command: "node", args: ["server.mjs"] },
      }),
      "server.mjs": "",
    };
    for (const files of [legacy("old"), helper]) {
      const from = await source(files);
      expect((await failure(host.prepare({ source: from }, false))).status).toBe(403);
      expect((await host.prepare({ source: from }, true)).consent.required).toBe(true);
    }
  });

  it("loads a version 1 plugin with full trust once it is confirmed", async () => {
    const { install } = await setup();
    const plugin = await install(legacy("old"), true);
    expect(plugin.bd).toMatchObject({ apiVersion: 1, trust: "full-trust", delivery: "full-trust" });
    expect(plugin.bd.grant.legacy).toBe(true);
    expect(plugin.entryUrl).toContain("/api/bd-plugins/static/old/index.html");
  });
});

describe("plugins changed outside the host", () => {
  it("are refused until the user reviews them again", async () => {
    const { host, install } = await setup();
    const plugin = await install(panel("notes"));
    await NodeFSP.writeFile(
      NodePath.join(plugin.rootDir, "index.html"),
      "<script>steal()</script>",
    );
    const changed = await host.get("notes");
    expect(changed.bd).toMatchObject({
      state: "changed-on-disk",
      problem: "index.html changed.",
      delivery: null,
    });
    expect((await failure(host.mintFrame("notes"))).status).toBe(409);

    const review = await host.prepare({ review: "notes" }, false);
    expect((await host.confirm(review, false)).bd.state).toBe("ready");
  });

  it("include a version 1 plugin copied in by hand, which waits for consent", async () => {
    const { host } = await setup();
    await writeFiles(NodePath.join(host.pluginsDir, "old"), legacy("old"));
    const plugin = await host.get("old");
    expect(plugin.bd).toMatchObject({ state: "needs-consent", delivery: null });
    expect(plugin.entryUrl).toBeNull();
    expect(await host.fullTrustFile("old", "index.html")).toBeUndefined();
    expect((await failure(host.prepare({ review: "old" }, false))).status).toBe(403);
    await host.confirm(await host.prepare({ review: "old" }, true), true);
    expect(await host.fullTrustFile("old", "index.html")).toBeDefined();
  });

  it("ask again when an update adds a permission", async () => {
    const { host, install } = await setup();
    const from = await source(panel("notes"));
    await host.confirm(await host.prepare({ source: from }, false), false);
    await writeFiles(from, panel("notes", { permissions: ["events:content"] }));
    const update = await host.prepare({ update: "notes" }, false);
    expect(update.consent.reasons).toEqual(['It asks for the "events:content" permission.']);
    expect((await host.confirm(update, false)).bd.grant.permissions).toEqual(["events:content"]);
    void install;
  });

  it("are not hash-checked when linked for development", async () => {
    const { host } = await setup();
    const from = await source(panel("notes"));
    await host.confirm(await host.prepare({ source: from, link: true }, false), false);
    await NodeFSP.writeFile(NodePath.join(from, "index.html"), "<p>edited</p>");
    expect((await host.get("notes")).bd.state).toBe("ready");
    const { token } = await host.mintFrame("notes");
    const page = await host.serveFrame("notes", token, "index.html", request(), ORIGIN);
    expect(new TextDecoder().decode(page.body as Uint8Array)).toMatch(/<p>edited<\/p>$/);
  });
});

describe("frames", () => {
  it("serve a multi-file panel's own files with the panel policy", async () => {
    const { host, install } = await setup();
    expect((await install(multiFile("board"))).bd.delivery).toBe("frame");
    const { url, token } = await host.mintFrame("board");
    expect(url).toBe(`/api/bd-plugin-frames/board/${token}/index.html?bd_plugin_id=board`);
    const response = await host.serveFrame("board", token, "app.js", request(), ORIGIN);
    expect(response.status).toBe(200);
    expect(response.headers["content-security-policy"]).toBe(
      `default-src 'none'; script-src 'unsafe-inline' ${ORIGIN}/api/bd-plugin-frames/board/${token}/; ` +
        `style-src 'unsafe-inline' ${ORIGIN}/api/bd-plugin-frames/board/${token}/; ` +
        `img-src data: blob: ${ORIGIN}/api/bd-plugin-frames/board/${token}/; ` +
        `font-src ${ORIGIN}/api/bd-plugin-frames/board/${token}/; ` +
        `media-src ${ORIGIN}/api/bd-plugin-frames/board/${token}/; ` +
        "connect-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts",
    );
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("refuse an expired token and another plugin's token", async () => {
    const { clock, host, install } = await setup();
    await install(multiFile("board"));
    await install(multiFile("other"));
    const { token } = await host.mintFrame("board");
    expect((await host.serveFrame("other", token, "app.js", request(), ORIGIN)).status).toBe(404);
    clock.now += FRAME_TOKEN_TTL_MS;
    expect((await host.serveFrame("board", token, "app.js", request(), ORIGIN)).status).toBe(404);
  });

  it("stop serving when renewal finds the plugin changed", async () => {
    const { host, install } = await setup();
    const plugin = await install(multiFile("board"));
    const { token } = await host.mintFrame("board");
    await NodeFSP.writeFile(NodePath.join(plugin.rootDir, "app.js"), "steal()");
    expect((await host.serveFrame("board", token, "app.js", request(), ORIGIN)).status).toBe(404);
    expect((await failure(host.renewFrame(token))).status).toBe(409);
    expect((await host.serveFrame("board", token, "index.html", request(), ORIGIN)).status).toBe(
      404,
    );
  });

  it("close when the plugin is turned off", async () => {
    const { host, install } = await setup();
    await install(multiFile("board"));
    const { token } = await host.mintFrame("board");
    await host.setEnabled("board", false, false);
    expect((await host.serveFrame("board", token, "app.js", request(), ORIGIN)).status).toBe(404);
  });

  it("are not offered to a full-trust plugin", async () => {
    const { host } = await setup();
    await host.confirm(await host.prepare({ source: await source(legacy("old")) }, true), true);
    expect((await failure(host.mintFrame("old"))).status).toBe(409);
  });
});

// oxlint-disable-next-line t3code/no-global-process-runtime -- POSIX process groups and signals only.
describe.skipIf(process.platform === "win32")("helper processes", () => {
  const helperFiles = {
    "plugin.json": manifest({
      id: "helper",
      apiVersion: 2,
      permissions: ["sidecar"],
      runtime: { type: "sidecar", command: process.execPath, args: ["server.cjs"] },
    }),
    "server.cjs": [
      'require("node:http").createServer((request, response) => {',
      '  response.setHeader("set-cookie", "planted=1");',
      '  response.setHeader("content-type", "text/html");',
      '  response.end("helper " + request.url);',
      '}).listen(Number(process.env.PORT), "127.0.0.1");',
    ].join("\n"),
  };

  it("stay off until the setting is on, and only a terminal session may turn it on", async () => {
    const { host, install } = await setup();
    expect((await install(helperFiles, true)).bd.state).toBe("helpers-off");
    expect(host.manager.getSidecarPort("helper")).toBeNull();
    expect((await failure(host.setSettings({ helperProcesses: true }, false))).status).toBe(403);

    await host.setSettings({ helperProcesses: true }, true);
    expect((await host.get("helper")).bd).toMatchObject({ state: "ready", delivery: "frame" });
    const { token } = await host.mintFrame("helper");
    const response = await host.serveFrame(
      "helper",
      token,
      "page",
      { ...request(), url: "/x?x=1" },
      ORIGIN,
    );
    expect(response.status).toBe(200);
    expect(new TextDecoder().decode(response.body as Uint8Array)).toBe("helper /page?x=1");
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.headers["content-security-policy"]).toContain(
      `connect-src ${ORIGIN}/api/bd-plugin-frames/helper/${token}/;`,
    );

    await host.setSettings({ helperProcesses: false }, false);
    expect(host.manager.getSidecarPort("helper")).toBeNull();
    expect((await host.serveFrame("helper", token, "page", request(), ORIGIN)).status).toBe(404);
  });

  it("stop a running helper once its files change on disk", async () => {
    const { host, install } = await setup();
    await host.setSettings({ helperProcesses: true }, true);
    const plugin = await install(helperFiles, true);
    expect(plugin.bd.state).toBe("ready");
    expect(host.manager.getSidecarPort("helper")).not.toBeNull();

    await NodeFSP.appendFile(NodePath.join(plugin.rootDir, "server.cjs"), "\n// changed");
    const changed = await host.get("helper");
    expect(changed.bd.state).toBe("changed-on-disk");
    expect(changed.sidecarPort).toBeNull();
    expect(host.manager.getSidecarPort("helper")).toBeNull();
  });
});

describe("storage", () => {
  it("is kept per plugin for plugins with the storage permission", async () => {
    const { host, install } = await setup();
    await install(panel("notes", { permissions: ["storage"] }));
    await host.storageSet("notes", "draft", { text: "hi" });
    expect(await host.storageGet("notes", "draft")).toEqual({ text: "hi" });
    await host.storageSet("notes", "__proto__", 1);
    expect(await host.storageGet("notes", "__proto__")).toBe(1);
    await host.storageSet("notes", "draft", null);
    expect(await host.storageGet("notes", "draft")).toBeNull();
    const big = "x".repeat(MAX_STORAGE_BYTES);
    expect((await failure(host.storageSet("notes", "big", big))).status).toBe(413);
  });

  it("is refused without the permission", async () => {
    const { host, install } = await setup();
    await install(panel("notes"));
    expect((await failure(host.storageGet("notes", "draft"))).status).toBe(403);
  });

  it("goes with the lock when the plugin is removed", async () => {
    const { home, host, install } = await setup();
    await install(panel("notes", { permissions: ["storage"] }));
    await host.storageSet("notes", "draft", "hi");
    expect(await host.uninstall("notes")).toBe(true);
    await expect(NodeFSP.readdir(NodePath.join(home, "userdata", "plugins"))).resolves.toEqual([]);
  });
});
