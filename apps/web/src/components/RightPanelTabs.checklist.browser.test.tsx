import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { RightPanelTabs } from "./RightPanelTabs";

const noop = () => {};

function panel(checklistAvailable: boolean, onAddChecklist: () => void) {
  return (
    <RightPanelTabs
      mode="embedded"
      keybindings={[]}
      getShortcutContext={() => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
      })}
      surfaces={[]}
      environmentId={null}
      activeSurfaceId={null}
      pendingSurfaceIds={new Set()}
      previewSessions={{}}
      desktopByTabId={{}}
      terminalLabelsById={new Map()}
      onActivate={noop}
      onCloseSurface={noop}
      onCloseOtherSurfaces={noop}
      onCloseSurfacesToRight={noop}
      onCloseAllSurfaces={noop}
      onCopyFilePath={noop}
      onAddBrowser={noop}
      onAddBrowserInProfile={noop}
      onAddTerminal={noop}
      onAddDiff={noop}
      onAddFiles={noop}
      onAddPullRequest={noop}
      onAddPullRequests={noop}
      onAddChecklist={onAddChecklist}
      onAddDevice={noop}
      browserAvailable={false}
      terminalAvailable={false}
      diffAvailable={false}
      filesAvailable={false}
      pullRequestAvailable={false}
      pullRequestsAvailable={false}
      checklistAvailable={checklistAvailable}
      deviceAvailable={false}
    >
      {null}
    </RightPanelTabs>
  );
}

describe("RightPanelTabs checklist", () => {
  it("offers the Checklist tab in an empty panel of a server thread, and opens it from the keyboard", async () => {
    const onAddChecklist = vi.fn();
    await using screen = await render(panel(true, onAddChecklist));
    const checklist = screen.getByRole("button", { name: /Checklist/ });
    await expect.element(checklist).toBeVisible();
    checklist.element().focus();
    await userEvent.keyboard("{Enter}");
    expect(onAddChecklist).toHaveBeenCalledTimes(1);
  });

  it("offers no Checklist tab where the thread has nothing to read it from", async () => {
    await using screen = await render(panel(false, noop));
    await expect.element(screen.getByText("Open a surface")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Checklist/ })).not.toBeInTheDocument();
  });
});
