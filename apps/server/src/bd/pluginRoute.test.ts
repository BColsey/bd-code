// @effect-diagnostics nodeBuiltinImport:off -- writes plugin source folders for the route to install.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthSessionId,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { FRAME_TOKEN_TTL_MS } from "../../../../bd/plugin-host/frameTokens.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as PluginRoute from "./pluginRoute.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const step of cleanup.splice(0).toReversed()) await step();
});

type Scopes = ReadonlyArray<AuthEnvironmentScope> | null;

const fixture = (initial: Scopes = [AuthEnvironmentMaintainScope]) => {
  const auth = { scopes: initial };
  const { handler, dispose } = HttpRouter.toWebHandler(
    PluginRoute.routeLayer.pipe(
      Layer.provideMerge(
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          authenticateWebSocketUpgrade: () =>
            auth.scopes === null
              ? Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError({}))
              : Effect.succeed({
                  sessionId: AuthSessionId.make("test"),
                  subject: "test",
                  method: "bearer-access-token",
                  scopes: auth.scopes,
                }),
        }),
      ),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "bd-plugin-route-" })),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  cleanup.push(dispose);
  const call = (path: string, body?: unknown) =>
    handler(
      new Request(`http://bd.test${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "text/plain", host: "bd.test" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  return { auth, call, handler };
};

const pluginSource = async (files: Record<string, string>) => {
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bd-plugin-route-src-"));
  cleanup.push(() => NodeFSP.rm(folder, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await NodeFSP.writeFile(NodePath.join(folder, name), text);
  }
  return folder;
};

const multiFilePanel = (id: string) =>
  pluginSource({
    "plugin.json": JSON.stringify({ id, apiVersion: 2 }),
    "index.html": '<script src="app.js"></script>',
    "app.js": "run()",
  });

interface Prepared {
  readonly ok: boolean;
  readonly stagingId: string;
  readonly termsDigest: string;
}

interface MintedFrame {
  readonly ok: boolean;
  readonly url: string;
  readonly token: string;
}

const installed = async (call: ReturnType<typeof fixture>["call"], source: string) => {
  const response = await call("/api/bd-plugins/install/prepare", { source });
  const prepared = (await response.json()) as Prepared;
  expect(prepared.ok).toBe(true);
  const confirmed = await call("/api/bd-plugins/install/confirm", {
    stagingId: prepared.stagingId,
    termsDigest: prepared.termsDigest,
  });
  expect(confirmed.status).toBe(200);
};

const mintFrame = async (call: ReturnType<typeof fixture>["call"], pluginId: string) => {
  const minted = (await (await call("/api/bd-plugins/frame", { pluginId })).json()) as MintedFrame;
  expect(minted.ok).toBe(true);
  return minted;
};

describe("plugin routes", () => {
  it.each([
    ["/api/m3-plugins", null, 401],
    ["/api/bd-plugins", null, 401],
    ["/api/m3-plugins", [AuthOrchestrationOperateScope], 403],
    ["/api/bd-plugins", [AuthOrchestrationOperateScope], 403],
    ["/api/m3-plugins", [AuthEnvironmentMaintainScope], 200],
    ["/api/bd-plugins", [AuthEnvironmentMaintainScope], 200],
  ] as const)("%s with scopes %j answers %i", async (path, scopes, status) => {
    const { call } = fixture(scopes);
    expect((await call(path)).status).toBe(status);
    expect((await call(`${path}/settings`)).status).toBe(status);
  });

  it.each(["/api/bd-plugins/sdk.js", "/api/m3-plugins/sdk.js"])(
    "serves the SDK at %s",
    async (path) => {
      const { call } = fixture();
      const response = await call(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("window.BDPlugin = {");
    },
  );

  it("refuses a media ticket even beside a session that may maintain the environment", async () => {
    const { call } = fixture();
    expect((await call("/api/bd-plugins?wsTicket=ticket")).status).toBe(400);
    expect((await call("/api/m3-plugins/reload?wsTicket=ticket", {})).status).toBe(400);
  });

  it.each(["/api/m3-plugins/install", "/api/bd-plugins/install"])(
    "refuses %s, which skips consent",
    async (path) => {
      const { call } = fixture();
      const source = await multiFilePanel("board");
      expect((await call(path, { source })).status).toBe(410);
      expect(await (await call("/api/bd-plugins")).json()).toMatchObject({ plugins: [] });
    },
  );

  it("needs the terminal permission to install a full-trust plugin", async () => {
    const { auth, call } = fixture();
    const source = await pluginSource({
      "plugin.json": JSON.stringify({ id: "old" }),
      "index.html": "<p>old</p>",
    });
    expect((await call("/api/bd-plugins/install/prepare", { source })).status).toBe(403);
    auth.scopes = [AuthEnvironmentMaintainScope, AuthTerminalOperateScope];
    const prepared = await (await call("/api/bd-plugins/install/prepare", { source })).json();
    expect(prepared).toMatchObject({ ok: true, trust: "full-trust", consent: { required: true } });
  });

  it("needs the terminal permission to turn helper processes on", async () => {
    const { auth, call } = fixture();
    expect((await call("/api/bd-plugins/settings", { helperProcesses: true })).status).toBe(403);
    auth.scopes = [AuthEnvironmentMaintainScope, AuthTerminalOperateScope];
    const settings = await call("/api/bd-plugins/settings", { helperProcesses: true });
    expect(await settings.json()).toEqual({ ok: true, helperProcesses: true });
  });
});

describe("frame route", () => {
  it("serves a panel's files without a session, sandboxed and without a referrer", async () => {
    const { auth, call } = fixture();
    await installed(call, await multiFilePanel("board"));
    const { url, token } = await mintFrame(call, "board");

    auth.scopes = null;
    const response = await call(url);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      '<script>delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection</script><script src="app.js"></script>',
    );
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const folder = `http://bd.test/api/bd-plugin-frames/board/${token}/`;
    const csp = response.headers.get("content-security-policy");
    expect(csp).toContain(`script-src 'unsafe-inline' ${folder};`);
    expect(csp).toContain("connect-src 'none';");
    expect(csp).toMatch(/; sandbox allow-scripts$/);
    expect(csp).not.toContain("'self'");
    expect(response.headers.get("connection-allowlist")).toBe(`("${folder}*"); webrtc=block`);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await (await call(`/api/bd-plugin-frames/board/${token}/app.js`)).text()).toBe("run()");
    expect((await call(`/api/bd-plugin-frames/board/${token}/plugin.json`)).status).toBe(200);
    expect(
      (await call(`/api/bd-plugin-frames/board/${token}/%2E%2E%2Fboard%2Fplugin.json`)).status,
    ).toBe(404);
  });

  it("refuses another plugin's token, a revoked token and an expired one", async () => {
    const epoch = Date.UTC(2026, 11, 4);
    vi.useFakeTimers({ toFake: ["Date"], now: epoch });
    const { call } = fixture();
    await installed(call, await multiFilePanel("board"));
    await installed(call, await multiFilePanel("other"));

    const first = await mintFrame(call, "board");
    expect((await call(first.url)).status).toBe(200);
    expect((await call(`/api/bd-plugin-frames/other/${first.token}/app.js`)).status).toBe(404);
    expect((await call("/api/bd-plugins/frame/revoke", { token: first.token })).status).toBe(200);
    expect((await call(first.url)).status).toBe(404);

    const second = await mintFrame(call, "board");
    vi.setSystemTime(epoch + FRAME_TOKEN_TTL_MS + 1);
    expect((await call(second.url)).status).toBe(404);
    expect((await call("/api/bd-plugins/frame/renew", { token: second.token })).status).toBe(404);
  });

  it("answers an unknown token without reading the request body", async () => {
    const { handler } = fixture();
    let pulled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => {
          pulled = true;
          controller.enqueue(new Uint8Array(16));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = await handler(
      new Request("http://bd.test/api/bd-plugin-frames/board/unknown/index.html", {
        method: "POST",
        headers: { host: "bd.test" },
        body,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(404);
    expect(pulled).toBe(false);
  });
});
