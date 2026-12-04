import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { SERVICES, ServicesPage } from "./ServicesPage";

let pullRequestsSupported = true;

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePullRequestsSupported: () => pullRequestsSupported,
}));

describe("ServicesPage", () => {
  it("lists each service once, each row opening its page", async () => {
    pullRequestsSupported = true;
    expect(SERVICES.map((row) => row.id)).toEqual([
      "board",
      "usage",
      "pull-requests",
      "scheduled-tasks",
    ]);
    await using screen = await render(<ServicesPage />);
    await expect.element(screen.getByRole("heading", { level: 1, name: "Services" })).toBeVisible();
    for (const [name, to] of [
      ["Board", "/board"],
      ["Usage", "/usage"],
      ["Pull requests", "/pull-requests"],
      ["Scheduled tasks", "/settings/scheduled-tasks"],
    ] as const) {
      const link = screen.getByRole("link", { name: new RegExp(`^${name}`) });
      await expect.element(link).toHaveAttribute("href", to);
    }
    expect(screen.container.querySelectorAll("a[href]")).toHaveLength(4);
  });

  it("keeps the pull requests row, saying the environment does not offer them, without a link", async () => {
    pullRequestsSupported = false;
    await using screen = await render(<ServicesPage />);
    await expect
      .element(screen.getByText("This environment does not offer pull requests."))
      .toBeVisible();
    expect(screen.container.querySelectorAll("a[href]")).toHaveLength(3);
    await expect
      .element(screen.getByRole("link", { name: /^Board/ }))
      .toHaveAttribute("href", "/board");
  });
});
