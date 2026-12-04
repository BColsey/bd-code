// Browser side of the plugin host fixture (bdPluginTestCommands.ts): a real BdPluginHost, and panels
// loaded the way BdPluginSlotHost loads them, through PluginFrame, the bridge and a window listener.
import { expect, vi } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import { type PluginApi, createPluginApi } from "../src/bd/plugins/api";
import { type BridgeOperations, createPluginBridge } from "../src/bd/plugins/bridge";
import { readJailNotice } from "../src/bd/plugins/jail";
import { PluginFrame } from "../src/bd/plugins/PluginFrame";
import type {
  EgressEvent,
  FixtureInfo,
  FixtureOptions,
  FixturePlugins,
} from "./bdPluginTestCommands";
import { render } from "./render";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    /** Defined in test/bdPluginTestCommands.ts. */
    bdPluginFixtureStart: (options: FixtureOptions) => Promise<FixtureInfo>;
    bdPluginFixtureInstall: (fixtureId: string, plugins: FixturePlugins) => Promise<void>;
    bdPluginFixtureInstallFrom: (fixtureId: string, repoPath: string) => Promise<string>;
    bdPluginFixtureTake: (fixtureId: string) => Promise<EgressEvent[]>;
    bdPluginFixtureAwait: (fixtureId: string, server: EgressEvent["server"]) => Promise<void>;
    bdPluginFixtureStatus: (fixtureId: string, path: string) => Promise<number>;
    bdPluginFixtureAdvance: (fixtureId: string, ms: number) => Promise<void>;
    bdPluginFixtureStop: (fixtureId: string) => Promise<void>;
    bdPluginPageCount: () => Promise<number>;
    bdPluginPanelText: (title: string) => Promise<string>;
  }
}

export async function startFixture(routedOrigins: ReadonlyArray<string> = []) {
  const info = await commands.bdPluginFixtureStart({ pageOrigin: location.origin, routedOrigins });
  return {
    ...info,
    install: (plugins: FixturePlugins) => commands.bdPluginFixtureInstall(info.fixtureId, plugins),
    /** Installs a folder under `bd/`, compiling it first when it is a markdown file. */
    installFrom: (repoPath: string) =>
      commands.bdPluginFixtureInstallFrom(info.fixtureId, repoPath),
    take: () => commands.bdPluginFixtureTake(info.fixtureId),
    advance: (ms: number) => commands.bdPluginFixtureAdvance(info.fixtureId, ms),
    heard: (server: EgressEvent["server"]) => commands.bdPluginFixtureAwait(info.fixtureId, server),
    status: (path: string) => commands.bdPluginFixtureStatus(info.fixtureId, path),
    [Symbol.asyncDispose]: () => commands.bdPluginFixtureStop(info.fixtureId),
  };
}

export type Fixture = Awaited<ReturnType<typeof startFixture>>;

export const stubOperations = (): BridgeOperations => ({
  context: vi.fn(() => ({ projectId: null, threadId: null })),
  theme: vi.fn(() => ({ mode: "light", variables: {} })),
  injectPrompt: vi.fn(async () => ({ placed: true })),
  createThread: vi.fn(async () => ({ opened: true })),
  sendToThread: vi.fn(async () => ({ sent: true })),
  openFile: vi.fn(async () => ({ opened: true })),
  storageGet: vi.fn(async () => null),
  storageSet: vi.fn(async () => ({})),
  toast: vi.fn(),
  listPlugins: vi.fn(() => []),
});

interface Handled {
  readonly source: MessageEventSource | null;
  readonly done: Promise<void>;
}

/**
 * Loads installed panels as BdPluginSlotHost does. Operations are stubs unless `operationsFor`
 * replaces them; the fixture's API is real, so storage and frame tokens go through the host.
 */
export async function mountPanels(
  fixture: Fixture,
  ids: ReadonlyArray<string>,
  operationsFor: (api: PluginApi) => Partial<BridgeOperations> = () => ({}),
) {
  await using stack = new AsyncDisposableStack();
  const api = createPluginApi(() => ({
    httpBaseUrl: fixture.appOrigin,
    bearerToken: fixture.bearerToken,
  }));
  const { plugins } = await api.list();
  const records = ids.map((id) => {
    const record = plugins.find((plugin) => plugin.manifest.id === id);
    expect(record?.bd.state, id).toBe("ready");
    return record!;
  });
  const operations = { ...stubOperations(), ...operationsFor(api) };
  const bridge = createPluginBridge(operations);
  const navigated: string[] = [];
  const handled: Handled[] = [];
  const relayed = new Map<string, unknown[]>(ids.map((id) => [id, []]));
  const jailOf = (id: string) =>
    document.querySelector<HTMLIFrameElement>(`iframe[data-bd-plugin-frame="${id}"]`)
      ?.contentWindow ?? null;
  const listener = (event: MessageEvent) => {
    handled.push({ source: event.source, done: bridge.handleMessage(event) });
    for (const id of ids) {
      if (event.source === null || event.source !== jailOf(id)) continue;
      const notice = readJailNotice(event.data);
      if (notice?.kind === "message") relayed.get(id)?.push(notice.data);
    }
  };
  window.addEventListener("message", listener);
  stack.defer(() => window.removeEventListener("message", listener));
  stack.use(
    await render(
      <>
        {records.map((record) => (
          <PluginFrame
            key={record.manifest.id}
            plugin={record}
            api={api}
            bridge={bridge}
            onNavigated={(id) => navigated.push(id)}
            className="h-96 w-96"
          />
        ))}
      </>,
    ),
  );

  const owned = stack.move();
  return {
    api,
    bridge,
    operations,
    navigated,
    handled,
    jailOf,
    /** What the panel posted, unwrapped from its jail's notice. */
    relayed: (id: string) => relayed.get(id) ?? [],
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

export type Panels = Awaited<ReturnType<typeof mountPanels>>;
