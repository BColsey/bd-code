// A plugin's side panel is a tab of the thread's right panel (bd/specs/plugin-host-v2.md, "The client"),
// so at desktop width it never covers the composer, and at phone width it opens as the panel's sheet,
// closes, and leaves the composer usable. The sample loads through the real host fixture; the
// environment is the fake one the ChatView tests use.
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { startMainAppLocationTracking } from "~/components/sidebar/mainAppLocation";
import { getRouter } from "~/router";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { startFixture } from "../../../test/bdPluginPanels";
import { act, render } from "../../../test/render";
import { createPluginApi, type BdPluginRecord, type PluginApi } from "./api";
import { openPluginPanel } from "./openPluginPanel";
import { usePluginStore } from "./store";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

// The plugin routes go to the fixture's host, whatever environment the app is connected to.
const routes = vi.hoisted(() => ({
  current: null as { readonly httpBaseUrl: string; readonly bearerToken: string | null } | null,
}));
vi.mock("./store", async (importOriginal) => {
  const [actual, { createPluginApi: createApi }] = await Promise.all([
    importOriginal<typeof import("./store")>(),
    import("./api"),
  ]);
  return { ...actual, pluginApi: createApi(() => routes.current) };
});

const NAME = "Thread companion";

/** Settles once the panel shows `text`, read by the browser driver from inside its jail. */
const shows = (text: string) =>
  expect.poll(() => commands.bdPluginPanelText(NAME), { timeout: 10_000 }).toContain(text);

/** The composer's primary button: "Submit message" on desktop, "Send message" in the collapsed phone composer. */
const sendButton = () => page.getByRole("button", { name: /^(Submit message|Send message)$/ });

/** The element at the centre of `element`: what a person's click would hit. */
function hitAtCentre(element: Element): Element | null {
  const rect = element.getBoundingClientRect();
  return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
}

async function typeIntoComposer(text: string) {
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard(text);
}

/** Settles once the environment received the message the composer sent. */
const dispatchedMessage = () =>
  vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );

/** The app on a server thread with the sample installed, and the plugin list loaded. */
async function mountThreadWithSample(threadId: string) {
  await using stack = new AsyncDisposableStack();
  const fixture = await startFixture();
  stack.use(fixture);
  const id = await fixture.installFrom("bd/plugin-samples/thread-companion");
  routes.current = { httpBaseUrl: fixture.appOrigin, bearerToken: fixture.bearerToken };
  stack.defer(() => {
    routes.current = null;
  });
  const api: PluginApi = createPluginApi(() => routes.current);
  const { plugins } = await api.list();
  const record = plugins.find((plugin) => plugin.manifest.id === id) as BdPluginRecord;
  expect(record.bd.state).toBe("ready");

  const thread = threadWithHistory(threadId, 1);
  stack.use(installFakeEnvironment([thread], { acceptCommands: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  stack.defer(() => style.remove());
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  // The app's start-up records where Settings opened from; AppRoot leaves that to main.tsx.
  stack.defer(startMainAppLocationTracking(router));
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await usePluginStore.getState().refresh(api);
  const owned = stack.move();
  return {
    record,
    router,
    threadRef,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

it("an open plugin panel leaves the composer's submit button uncovered at 1280 px", async () => {
  await page.viewport(1280, 800);
  await using app = await mountThreadWithSample("plugin-panel-desktop");
  openPluginPanel(app.record, app.threadRef);
  // The panel is a tab of the right panel, loaded through the jail like any panel.
  await expect.element(page.getByRole("button", { name: NAME, exact: true })).toBeVisible();
  await shows("Connected with:");
  // The plugin store holds no dialog: the panel is in the right panel, not over the chat.
  expect(usePluginStore.getState().openPanelId).toBeNull();
  await typeIntoComposer("Composer still works");
  const send = sendButton();
  await expect.element(send).toBeVisible();
  expect(send.element().contains(hitAtCentre(send.element()))).toBe(true);
  await send.click();
  await dispatchedMessage();
});

it("at phone width the panel opens as a sheet, closes, and the composer is usable after", async () => {
  await page.viewport(390, 844);
  await using app = await mountThreadWithSample("plugin-panel-phone");
  openPluginPanel(app.record, app.threadRef);
  await shows("Connected with:");
  // The sheet covers the chat while open; Escape closes it, as the right panel's sheet always does.
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  // The phone composer collapsed when the sheet took focus, as it does when the user looks away; a tap expands it.
  await userEvent.click(page.getByRole("button", { name: "Expand composer" }));
  await userEvent.keyboard("Phone composer works");
  const send = sendButton();
  await expect.element(send).toBeVisible();
  expect(send.element().contains(hitAtCentre(send.element()))).toBe(true);
  await send.click();
  await dispatchedMessage();
});

it("Settings → Plugins → Open closes Settings and shows the panel on the thread underneath", async () => {
  await page.viewport(1280, 800);
  await using app = await mountThreadWithSample("plugin-panel-settings");
  await act(() => app.router.navigate({ to: "/settings/plugins" }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings).toBeVisible();
  // Only one plugin is installed, so one Open button.
  await settings.getByRole("button", { name: "Open", exact: true }).click();
  await expect.element(settings).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: NAME, exact: true })).toBeVisible();
  await shows("Connected with:");
  expect(usePluginStore.getState().openPanelId).toBeNull();
});
