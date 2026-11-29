import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { AppMarkIcon } from "./AppMarkIcon";

it("shows the public app icon without an accessible name", async () => {
  await using screen = await render(<AppMarkIcon className="size-4" />, {
    router: false, // a bare image; nothing here routes
  });
  const image = screen.container.querySelector("img")!;
  expect(image.getAttribute("src")).toBe("/apple-touch-icon.png");
  await expect.element(screen.getByRole("img")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(image.naturalWidth).toBeGreaterThan(0));
});
