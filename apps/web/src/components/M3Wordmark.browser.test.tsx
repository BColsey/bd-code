import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { M3Wordmark } from "./M3Wordmark";

// The six paths of wordmark/wordmark-dark.svg in the brand kit, which must be used as it is.
const KIT_PATHS = [
  "M0 4v16M0 15a5 5 0 1 0 10 0a5 5 0 1 0 -10 0",
  "M24 4v16M24 15a5 5 0 1 0 -10 0a5 5 0 1 0 10 0",
  "M44.2 11.2A5 5 0 1 0 44.2 18.8",
  "M50 15a5 5 0 1 0 10 0a5 5 0 1 0 -10 0",
  "M74 4v16M74 15a5 5 0 1 0 -10 0a5 5 0 1 0 10 0",
  "M78 15h10a5 5 0 1 0 -1.17 3.21",
];

it("draws the kit's six paths in the kit's box, 4.6 times as wide as tall", async () => {
  await using screen = await render(<M3Wordmark className="h-3 w-auto" />, {
    router: false, // a bare svg; nothing here routes
  });
  const svg = screen.container.querySelector("svg")!;
  expect(svg.getAttribute("viewBox")).toBe("-2 2 92 20");
  expect([...svg.querySelectorAll("path")].map((path) => path.getAttribute("d"))).toEqual(
    KIT_PATHS,
  );
  const box = svg.getBoundingClientRect();
  expect(box.height).toBeGreaterThan(0);
  expect(box.width / box.height).toBeCloseTo(4.6, 1);
});
