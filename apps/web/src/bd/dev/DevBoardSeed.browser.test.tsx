// The console helper exists only in dev builds: with `import.meta.env.DEV` false nothing is set on
// window, so a production bundle never has it; in dev it calls the server's board.devSeed RPC.
import { EnvironmentId } from "@t3tools/contracts";
import { Effect } from "effect";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { DevBoardSeed } from "./DevBoardSeed";

/** `import.meta.env.DEV` as a build sets it; restored when the test ends. */
function stubDev(dev: boolean): Disposable {
  vi.stubEnv("DEV", dev);
  return { [Symbol.dispose]: () => vi.unstubAllEnvs() };
}

const run = vi.fn((_registry: unknown, _input: unknown) =>
  Effect.succeed({ threads: [{ threadId: "t", title: "Api worker" }], messages: 4 }),
);

vi.mock("./boardSeed", () => ({
  boardDevSeed: {
    label: "environment-data:board:dev-seed",
    run: (registry: unknown, input: unknown) => run(registry, input),
  },
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => EnvironmentId.make("env-board"),
}));

it("sets nothing on window when the build is not dev, so a production bundle has no helper", async () => {
  using _env = stubDev(false);
  expect(Boolean(import.meta.env.DEV)).toBe(false);
  await using _screen = await render(<DevBoardSeed />);
  expect(window.t3dev?.board).toBeUndefined();
});

it("exposes window.t3dev.board in dev, which seeds the primary environment's board", async () => {
  using _env = stubDev(true);
  await using _screen = await render(<DevBoardSeed />);
  const board = window.t3dev?.board;
  expect(board).toBeTypeOf("function");
  expect(await board?.({ workers: 2 })).toEqual({
    threads: [{ threadId: "t", title: "Api worker" }],
    messages: 4,
  });
  expect(run).toHaveBeenCalledWith(expect.anything(), {
    environmentId: EnvironmentId.make("env-board"),
    input: { workers: 2 },
  });
});
