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

describe("sample plugins", () => {
  it("the hand-written sample runs every version 2 command and hears thread:selected", async () => {
    await using fixture = await startFixture();
    const id = await fixture.installFrom("bd/plugin-samples/thread-companion");
    await using panels = await mountPanels(fixture, [id], (api) => ({
      context: () => SHOWN,
      storageGet: (plugin, key) => api.storageGet(plugin.id, key),
      storageSet: (plugin, key, value) => api.storageSet(plugin.id, key, value),
    }));
    const { operations } = panels;
    const name = "Thread companion";
    const panel = panelOf(name);

    // plugin:ready, theme:get, context:get and storage:get run as the panel loads.
    await shows(name, "Fix the login bug in Billing");
    await shows(
      name,
      "Connected with: prompt:inject, threads:create, threads:send, files:open, events:thread, storage.",
    );
    expect(operations.theme).toHaveBeenCalled();

    const prompt = "Summarise what this thread has done so far.";
    const caller = expect.objectContaining({ id, apiVersion: 2 });
    await panel.getByRole("button", { name: "Insert into message box" }).click();
    await shows(name, "Prompt is in the message box.");
    expect(operations.injectPrompt).toHaveBeenCalledWith(caller, prompt);

    await panel.getByRole("button", { name: "Start a thread" }).click();
    await shows(name, "A new thread is open with the prompt.");
    expect(operations.createThread).toHaveBeenCalledWith(caller, { text: prompt });

    await panel.getByRole("button", { name: "Send to this thread" }).click();
    await shows(name, "Sent.");
    expect(operations.sendToThread).toHaveBeenCalledWith(caller, prompt);

    await panel.getByLabelText("File in the thread's folder").fill("src/main.ts");
    await panel.getByRole("button", { name: "Open file" }).click();
    await shows(name, "File opened.");
    expect(operations.openFile).toHaveBeenCalledWith(caller, { path: "src/main.ts" });

    await panel.getByLabelText("Note, kept by BD Code for this plugin").fill("Check the cookies");
    await panel.getByRole("button", { name: "Save note" }).click();
    await shows(name, "Note saved.");
    expect(await panels.api.storageGet(id, "note")).toBe("Check the cookies");

    panels.bridge.emit("thread:selected", () => ({
      environmentId: "local",
      projectId: "project-1",
      threadId: "thread-2",
      title: "Add rate limits",
    }));
    await shows(name, "thread:selected: Add rate limits");
    expect(await commands.bdPluginPanelText(name)).not.toContain("Fix the login bug in Billing");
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
