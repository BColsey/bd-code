import { assert, it } from "@effect/vitest";
import {
  BOARD_WS_METHODS,
  type BoardWorker,
  BoardDevSeedError,
  type OrchestrationV2ServerCommand,
  type Project,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Board from "../../board/Board.ts";
import * as ServerConfig from "../../config.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { DEV_REPLAY_INSTANCE_ID } from "../../provider/ProviderInstanceRegistryHydration.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as DevBoardSeed from "./DevBoardSeed.ts";

const projectId = ProjectId.make("project:board-seed");
const project = {
  id: projectId,
  workspaceRoot: "/repo",
  title: "Render",
} as unknown as Project;

/** Module state the mocks read is reset here, at the top of each test. */
function setup() {
  dispatched.length = 0;
  projects.list = [project];
}

const dispatched: Array<OrchestrationV2ServerCommand> = [];
/** The title a thread.create gave `threadId`, as the real shell would carry it. */
const titleOf = (threadId: ThreadId): string => {
  for (const command of dispatched) {
    if (command.type === "thread.create" && command.threadId === threadId) return command.title;
  }
  return threadId;
};
const projects = { list: [project] as ReadonlyArray<Project> };

const layer = Layer.mergeAll(
  Board.layer.pipe(Layer.provideMerge(Sqlite.layerMemory)),
  Layer.mock(ProjectService)({
    listPage: () => Effect.succeed({ projects: projects.list, nextCursor: null }),
  }),
  Layer.mock(ThreadManagement.ThreadManagementService)({
    dispatch: (command: OrchestrationV2ServerCommand) =>
      Effect.sync(() => {
        dispatched.push(command);
        return {} as never;
      }),
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed({ ...liveThreadShell(threadId), title: titleOf(threadId) }),
  }),
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-dev-board-seed-" })),
  Layer.provideMerge(NodeServices.layer),
);

const withDevUrl = Effect.provideService(ServerConfig.ServerConfig, {
  devUrl: new URL("http://localhost:5733"),
} as unknown as typeof ServerConfig.ServerConfig.Service);

it.effect(
  "outside a server run from source the RPC only refuses, and nothing is created or posted",
  () =>
    Effect.gen(function* () {
      setup();
      // The test config is a packaged server's: no dev URL.
      const packaged = yield* DevBoardSeed.devBoardSeedHandlers;
      const refusal = yield* packaged[BOARD_WS_METHODS.devSeed]({}).pipe(Effect.flip);
      assert.instanceOf(refusal, BoardDevSeedError);
      assert.match(refusal.reason, /server run from source/);
      assert.deepStrictEqual(dispatched, []);
      const board = yield* Board.Board;
      assert.deepStrictEqual((yield* board.feed({})).messages, []);
      // A server run from source seeds.
      const dev = yield* DevBoardSeed.devBoardSeedHandlers.pipe(withDevUrl);
      const seeded = yield* dev[BOARD_WS_METHODS.devSeed]({ workers: 1 });
      assert.equal(seeded.threads.length, 1);
    }).pipe(Effect.provide(layer)),
);

it.effect("creates real threads and has them post through the Board service as their agent", () =>
  Effect.gen(function* () {
    setup();
    const services = {
      board: yield* Board.Board,
      projects: yield* ProjectService,
      threads: yield* ThreadManagement.ThreadManagementService,
    };
    const result = yield* DevBoardSeed.makeSeedBoard(services)({});
    assert.equal(result.threads.length, 3);
    assert.equal(result.messages, 10);
    assert.deepEqual(
      dispatched.map((command) => command.type),
      ["thread.create", "thread.create", "thread.create"],
    );
    for (const command of dispatched) {
      assert.equal(command.type, "thread.create");
      if (command.type !== "thread.create") continue;
      assert.equal(command.projectId, projectId);
      assert.equal(command.createdBy, "user");
      assert.equal(command.creationSource, "web");
      assert.deepEqual(command.modelSelection, {
        instanceId: DEV_REPLAY_INSTANCE_ID,
        model: "showcase",
      });
    }
    const board = yield* Board.Board;
    const page = yield* board.feed({});
    // Each post's worker is the thread that posted it, under the Replay provider: a real credential.
    const workers: ReadonlyArray<BoardWorker> = page.messages.map((message) => message.worker);
    assert.equal(workers.length, 10);
    for (const worker of workers) {
      assert.equal(worker.kind, "thread");
      assert.equal(worker.providerInstanceId, DEV_REPLAY_INSTANCE_ID);
      assert.isTrue(
        result.threads.some((thread) => thread.threadId === worker.threadId),
        `${worker.threadId} is one of the created threads`,
      );
      assert.equal(
        worker.name,
        result.threads.find((thread) => thread.threadId === worker.threadId)?.title,
      );
    }
    const channels = new Set(page.messages.map((message) => message.channel));
    assert.deepEqual([...channels].sort(), ["general", "release-1"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("says to open a project when the server has none", () =>
  Effect.gen(function* () {
    setup();
    projects.list = [];
    const services = {
      board: yield* Board.Board,
      projects: yield* ProjectService,
      threads: yield* ThreadManagement.ThreadManagementService,
    };
    const error = yield* DevBoardSeed.makeSeedBoard(services)({}).pipe(Effect.flip);
    assert.instanceOf(error, BoardDevSeedError);
    assert.match(error.reason, /Open a project/);
  }).pipe(Effect.provide(layer)),
);
