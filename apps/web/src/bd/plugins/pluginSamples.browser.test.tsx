// Integration (guide 5.9): the hand-written sample in bd/plugin-samples and a panel compiled from
// markdown load through the same host as any installed plugin, and clicks inside them reach BD Code
// as bridge commands. The operations are stubs here; what they do in the app is the running-app pass.
import { describe, expect, it } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import { mountPanels, startFixture } from "../../../test/bdPluginPanels";

/** A panel's own document, inside its jail. Clicks reach it; reads go through `shows`. */
const panelOf = (name: string) =>
  page.frameLocator(page.frameLocator(page.getByTitle(name)).getByTitle("panel"));

/** Settles once the panel shows `text`, read by the browser driver. */
const shows = (name: string, text: string) =>
  expect.poll(() => commands.bdPluginPanelText(name), { timeout: 10_000 }).toContain(text);

const SHOWN = {
  environmentId: "local",
  projectId: "project-1",
  threadId: "thread-1",
  projectName: "Billing",
  threadTitle: "Fix the login bug",
};

const SAMPLE = "bd/plugin-samples/thread-companion";
const NAME = "Thread companion";
const PROMPT = "Summarise what this thread has done so far.";

/** The sample installed and mounted with the operations the app would run; its panels are real. */
async function mountedSample() {
  await using stack = new AsyncDisposableStack();
  const fixture = await startFixture();
  stack.use(fixture);
  const id = await fixture.installFrom(SAMPLE);
  const panels = await mountPanels(fixture, [id], (api) => ({
    context: () => SHOWN,
    storageGet: (plugin, key) => api.storageGet(plugin.id, key),
    storageSet: (plugin, key, value) => api.storageSet(plugin.id, key, value),
  }));
  stack.use(panels);
  const owned = stack.move();
  return {
    id,
    caller: expect.objectContaining({ id, apiVersion: 2 }),
    panels,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

describe("sample plugins", () => {
  // Each test keeps its round trips to the browser driver few: a click inside the sandboxed,
  // cross-origin frame, then one read of the panel. One test with all of them took about a second
  // alone and passed the 15-second ceiling in a full browser run, where every worker competes
  // for the CPU (bd/specs/privacy-closeout.md, item 6).

  it("the hand-written sample connects with its permissions and inserts its prompt", async () => {
    await using sample = await mountedSample();
    const { panels } = sample;

    // plugin:ready, theme:get, context:get and storage:get run as the panel loads.
    await shows(NAME, "Fix the login bug in Billing");
    await shows(
      NAME,
      "Connected with: prompt:inject, threads:create, threads:send, files:open, events:thread, storage.",
    );
    expect(panels.operations.theme).toHaveBeenCalled();

    await panelOf(NAME).getByRole("button", { name: "Insert into message box" }).click();
    await shows(NAME, "Prompt is in the message box.");
    expect(panels.operations.injectPrompt).toHaveBeenCalledWith(sample.caller, PROMPT);
  });

  it("the sample starts a thread with its prompt, sends to it, and opens a file", async () => {
    await using sample = await mountedSample();
    const { caller, panels } = sample;
    await shows(NAME, "Connected with:");

    await panelOf(NAME).getByRole("button", { name: "Start a thread" }).click();
    await shows(NAME, "A new thread is open with the prompt.");
    expect(panels.operations.createThread).toHaveBeenCalledWith(caller, { text: PROMPT });

    await panelOf(NAME).getByRole("button", { name: "Send to this thread" }).click();
    await shows(NAME, "Sent.");
    expect(panels.operations.sendToThread).toHaveBeenCalledWith(caller, PROMPT);

    await panelOf(NAME).getByLabelText("File in the thread's folder").fill("src/main.ts");
    await panelOf(NAME).getByRole("button", { name: "Open file" }).click();
    await shows(NAME, "File opened.");
    expect(panels.operations.openFile).toHaveBeenCalledWith(caller, { path: "src/main.ts" });
  });

  it("the sample keeps a note in BD Code's storage and hears thread:selected", async () => {
    await using sample = await mountedSample();
    const { id, panels } = sample;
    await shows(NAME, "Connected with:");

    await panelOf(NAME)
      .getByLabelText("Note, kept by BD Code for this plugin")
      .fill("Check the cookies");
    await panelOf(NAME).getByRole("button", { name: "Save note" }).click();
    await shows(NAME, "Note saved.");
    expect(await panels.api.storageGet(id, "note")).toBe("Check the cookies");

    panels.bridge.emit("thread:selected", () => ({
      environmentId: "local",
      projectId: "project-1",
      threadId: "thread-2",
      title: "Add rate limits",
    }));
    await shows(NAME, "thread:selected: Add rate limits");
    expect(await commands.bdPluginPanelText(NAME)).not.toContain("Fix the login bug in Billing");
  });

  it("a panel compiled from markdown loads through the same host", async () => {
    await using fixture = await startFixture();
    const id = await fixture.installFrom("bd/plugin-compiler/fixtures/release-checklist/source.md");
    await using panels = await mountPanels(fixture, [id]);
    const { operations } = panels;
    const panel = panelOf("Release checklist");
    const caller = expect.objectContaining({ id, apiVersion: 2 });

    await panel.getByRole("button", { name: "Insert prompt" }).click();
    await expect
      .poll(() => operations.injectPrompt)
      .toHaveBeenCalledWith(
        caller,
        "Read the commits since the last tag and draft release notes\ngrouped by feature, fix and internal change.",
      );
    await panel.getByRole("button", { name: "Start thread" }).click();
    await expect
      .poll(() => operations.createThread)
      .toHaveBeenCalledWith(caller, {
        text: "Run the full check suite and summarise any failures.\nDo not fix anything yet.",
        mode: "plan",
      });
    await panel.getByRole("button", { name: "docs/RELEASING.md" }).click();
    await expect
      .poll(() => operations.openFile)
      .toHaveBeenCalledWith(caller, { path: "docs/RELEASING.md" });
  });
});
