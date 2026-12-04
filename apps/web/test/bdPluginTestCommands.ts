// Node side of the plugin attack tests (src/bd/plugins/pluginAttacks.browser.test.tsx). Each fixture
// runs a real BdPluginHost in a temporary folder behind an "app" server, with an "outside" server and
// a STUN socket, and logs whatever reaches any of them. A test then reads real egress instead of
// trusting the page's own report of an error.
// @effect-diagnostics nodeBuiltinImport:off -- Vitest browser commands run in Node and serve real sockets.
import * as NodeCrypto from "node:crypto";
import * as NodeDgram from "node:dgram";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { compile } from "@bdcode/kit/plugin-compiler";
import { BdPluginHost } from "@bdcode/kit/plugin-host/BdPluginHost";
import {
  handleBdPluginFrameRequest,
  handleBdPluginHttpRequest,
} from "@bdcode/kit/plugin-host/httpHandler";
import type { BrowserCommandContext } from "vite-plus/test/node";

export interface EgressEvent {
  readonly server: "app" | "outside" | "routed" | "stun";
  readonly kind: "connection" | "request" | "upgrade" | "datagram";
  readonly method?: string;
  /** A path on the app and outside servers, the whole URL for a routed origin. */
  readonly url?: string;
  readonly origin?: string | null;
}

/** Plugin folders by name, each file's text by relative path. */
export type FixturePlugins = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface FixtureOptions {
  /** The test page's origin, the only one the plugin routes answer across origins. */
  readonly pageOrigin: string;
  /** `https` origins that do not exist; the browser's requests to them are answered and logged. */
  readonly routedOrigins?: ReadonlyArray<string>;
}

export interface FixtureInfo {
  readonly fixtureId: string;
  readonly appOrigin: string;
  readonly outsideOrigin: string;
  readonly stunPort: number;
  /** Stands in for the session the real server checks before its plugin routes. */
  readonly bearerToken: string;
}

type Log = (event: EgressEvent) => void;

interface Fixture {
  readonly home: string;
  readonly clock: { now: number };
  readonly host: BdPluginHost;
  readonly appOrigin: string;
  readonly servers: ReadonlyArray<NodeHttp.Server>;
  readonly udp: NodeDgram.Socket;
  readonly events: EgressEvent[];
  /** Resolved by the first event from their server, so a test can wait for traffic without polling. */
  readonly waiters: Set<{ readonly server: EgressEvent["server"]; readonly resolve: () => void }>;
  readonly unroute: () => Promise<void>;
}

const fixtures = new Map<string, Fixture>();

const header = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : (value?.[0] ?? null);

const listen = async (server: NodeHttp.Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
};

function logged(log: Log, name: "app" | "outside", handle: NodeHttp.RequestListener) {
  const server = NodeHttp.createServer((request, response) => {
    log({
      server: name,
      kind: "request",
      method: request.method ?? "",
      url: request.url ?? "",
      origin: header(request.headers.origin),
    });
    handle(request, response);
  });
  server.on("connection", () => log({ server: name, kind: "connection" }));
  // A WebSocket handshake reaches `upgrade`, not the request handler.
  server.on("upgrade", (request, socket) => {
    log({
      server: name,
      kind: "upgrade",
      url: request.url ?? "",
      origin: header(request.headers.origin),
    });
    socket.destroy();
  });
  return server;
}

const readBody = (request: NodeHttp.IncomingMessage) => {
  let read: Promise<Uint8Array<ArrayBuffer>> | undefined;
  return () =>
    (read ??= (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      return new Uint8Array(Buffer.concat(chunks));
    })());
};

/** The plugin and frame routes, as `apps/server/src/bd/pluginRoute.ts` mounts them. */
function appHandler(host: BdPluginHost, options: FixtureOptions, bearerToken: string) {
  return (appOrigin: () => string): NodeHttp.RequestListener =>
    (request, response) => {
      const url = request.url ?? "/";
      const readBytes = readBody(request);
      const adapted = {
        method: request.method ?? "GET",
        url,
        headers: request.headers,
        readBytes,
        readText: async () => new TextDecoder().decode(await readBytes()),
      };
      const send = (answer: {
        status: number;
        headers: Readonly<Record<string, string>>;
        body: Uint8Array | string;
      }) => {
        response.writeHead(answer.status, answer.headers);
        response.end(answer.body);
      };
      if (url.startsWith("/api/bd-plugin-frames/")) {
        void handleBdPluginFrameRequest(host, adapted, appOrigin()).then(send);
        return;
      }
      const isPluginRoute = url.startsWith("/api/bd-plugins") || url.startsWith("/api/m3-plugins");
      const cors =
        header(request.headers.origin) === options.pageOrigin
          ? {
              "access-control-allow-origin": options.pageOrigin,
              "access-control-allow-headers": "authorization, content-type",
              "access-control-allow-methods": "GET, POST",
            }
          : {};
      if (isPluginRoute && request.method === "OPTIONS") {
        response.writeHead(204, cors);
        response.end();
        return;
      }
      if (!isPluginRoute || request.headers.authorization !== `Bearer ${bearerToken}`) {
        response.writeHead(isPluginRoute ? 401 : 404, cors);
        response.end();
        return;
      }
      void handleBdPluginHttpRequest(host, adapted, { canRunPrograms: false }).then((answer) =>
        send({ ...answer, headers: { ...answer.headers, ...cors } }),
      );
    };
}

async function start(
  { page }: BrowserCommandContext,
  options: FixtureOptions,
): Promise<FixtureInfo> {
  const fixtureId = NodeCrypto.randomUUID();
  const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bd-plugin-attack-"));
  const clock = { now: Date.UTC(2026, 11, 4) };
  const host = new BdPluginHost({ homeDir: NodePath.join(home, "home"), now: () => clock.now });
  const bearerToken = NodeCrypto.randomBytes(16).toString("hex");
  const events: EgressEvent[] = [];
  const waiters: Fixture["waiters"] = new Set();
  const log: Log = (event) => {
    events.push(event);
    for (const waiter of waiters) {
      if (waiter.server !== event.server) continue;
      waiters.delete(waiter);
      waiter.resolve();
    }
  };

  let appOrigin = "";
  const app = logged(
    log,
    "app",
    appHandler(host, options, bearerToken)(() => appOrigin),
  );
  const outside = logged(log, "outside", (request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" });
    response.end("outside");
  });
  const udp = NodeDgram.createSocket("udp4");
  udp.on("message", () => log({ server: "stun", kind: "datagram" }));
  appOrigin = await listen(app);
  const outsideOrigin = await listen(outside);
  await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", resolve));

  const routed = new Set(options.routedOrigins ?? []);
  const matcher = (url: URL) => routed.has(url.origin);
  const handler = (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
    const request = route.request();
    log({
      server: "routed",
      kind: "request",
      method: request.method(),
      url: request.url(),
      origin: request.headers().origin ?? null,
    });
    return route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*", "content-type": "text/plain" },
      body: "routed",
    });
  };
  if (routed.size > 0) await page.route(matcher, handler);

  fixtures.set(fixtureId, {
    home,
    clock,
    host,
    appOrigin,
    servers: [app, outside],
    udp,
    events,
    waiters,
    unroute: async () => {
      if (routed.size > 0) await page.unroute(matcher, handler);
    },
  });

  return {
    fixtureId,
    appOrigin,
    outsideOrigin,
    stunPort: udp.address().port,
    bearerToken,
  };
}

const fixture = (fixtureId: string) => {
  const found = fixtures.get(fixtureId);
  if (!found) throw new Error(`No plugin fixture ${fixtureId}.`);
  return found;
};

const writeFiles = async (root: string, files: Readonly<Record<string, string>>) => {
  for (const [relative, text] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(root, relative)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, relative), text);
  }
};

/** Installs a folder with consent, as a user would through the install dialog. Returns its id. */
async function consent(host: BdPluginHost, root: string) {
  const prepared = await host.prepare({ source: root }, false);
  await host.confirm(prepared, false);
  return prepared.plugin.id;
}

async function install(fixtureId: string, plugins: FixturePlugins) {
  const { home, host } = fixture(fixtureId);
  for (const [folder, files] of Object.entries(plugins)) {
    const root = NodePath.join(home, "sources", folder);
    await writeFiles(root, files);
    await consent(host, root);
  }
}

/** A sample from the repository: a plugin folder, or a markdown file compiled first. */
async function installFrom(repoRoot: string, fixtureId: string, repoPath: string) {
  const { home, host } = fixture(fixtureId);
  const bd = NodePath.join(repoRoot, "bd");
  const source = NodePath.resolve(repoRoot, repoPath);
  if (!source.startsWith(`${bd}${NodePath.sep}`)) throw new Error(`${repoPath} is not under bd/.`);
  if (!source.endsWith(".md")) return consent(host, source);
  const compiled = compile(await NodeFSP.readFile(source, "utf8"));
  if (!compiled.ok) {
    throw new Error(`${repoPath}:${compiled.error.line}: ${compiled.error.message}`);
  }
  const root = NodePath.join(home, "compiled", compiled.plugin.id);
  await writeFiles(
    root,
    Object.fromEntries(compiled.plugin.files.map((file) => [file.path, file.content])),
  );
  return consent(host, root);
}

async function stop(fixtureId: string) {
  const found = fixtures.get(fixtureId);
  if (!found) return;
  fixtures.delete(fixtureId);
  await found.unroute();
  await found.host.shutdown();
  for (const server of found.servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await new Promise<void>((resolve) => found.udp.close(() => resolve()));
  await NodeFSP.rm(found.home, { recursive: true, force: true });
}

export const bdPluginTestCommands = {
  bdPluginFixtureStart: async (context: BrowserCommandContext, options: FixtureOptions) =>
    start(context, options),
  bdPluginFixtureInstall: async (
    _context: BrowserCommandContext,
    fixtureId: string,
    plugins: FixturePlugins,
  ) => install(fixtureId, plugins),
  bdPluginFixtureInstallFrom: async (
    { project }: BrowserCommandContext,
    fixtureId: string,
    repoPath: string,
  ) => installFrom(NodePath.resolve(project.config.root, "../.."), fixtureId, repoPath),
  /** Every event logged since the last call, in order. */
  bdPluginFixtureTake: async (_context: BrowserCommandContext, fixtureId: string) =>
    fixture(fixtureId).events.splice(0),
  /** Settles once `server` has logged anything, counting what is logged but not yet taken. */
  bdPluginFixtureAwait: async (
    _context: BrowserCommandContext,
    fixtureId: string,
    server: EgressEvent["server"],
  ) => {
    const found = fixture(fixtureId);
    if (found.events.some((event) => event.server === server)) return;
    await new Promise<void>((resolve) => found.waiters.add({ server, resolve }));
  },
  /** The app server's status for `path`, asked from outside the browser and with no session. */
  bdPluginFixtureStatus: async (
    _context: BrowserCommandContext,
    fixtureId: string,
    path: string,
  ) => {
    const response = await fetch(new URL(path, fixture(fixtureId).appOrigin));
    await response.arrayBuffer();
    return response.status;
  },
  /** Moves the host's clock, which is what frame tokens expire by. */
  bdPluginFixtureAdvance: async (
    _context: BrowserCommandContext,
    fixtureId: string,
    ms: number,
  ) => {
    fixture(fixtureId).clock.now += ms;
  },
  bdPluginFixtureStop: async (_context: BrowserCommandContext, fixtureId: string) =>
    stop(fixtureId),
  /**
   * What a user sees in the panel titled `title`. The panel's document is cross-origin to the test
   * page, so only the browser driver can read it.
   */
  bdPluginPanelText: async ({ iframe }: BrowserCommandContext, title: string) =>
    iframe
      .frameLocator(`iframe[title=${JSON.stringify(title)}]`)
      .frameLocator('iframe[title="panel"]')
      .locator("body")
      .innerText(),
  /** Windows open in the browser, to see whether a panel opened one. */
  bdPluginPageCount: async ({ context }: BrowserCommandContext) => context.pages().length,
};
