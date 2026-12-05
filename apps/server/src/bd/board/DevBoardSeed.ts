// A dev server's way to put posts on the board without a model: real threads, created as the web
// client creates them, posting through the real Board service as their own agent would. Only a
// server run from source seeds (`ServerConfig.devUrl`, the Replay (dev) provider's gate); a packaged
// server only refuses, and the web client never calls it there.
import {
  type BoardDevSeedInput,
  type BoardDevSeedResult,
  type BoardError,
  BoardDevSeedError,
  BOARD_DEFAULT_CHANNEL,
  BOARD_WS_METHODS,
  CommandId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";

import * as Board from "../../board/Board.ts";
import { threadAuthor } from "../../mcp/toolkits/board/handlers.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { DEV_REPLAY_INSTANCE_ID } from "../../provider/ProviderInstanceRegistryHydration.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as ServerConfig from "../../config.ts";

/** The channels the posts go to; the second keeps the feed's filter meaningful. */
const DEV_BOARD_CHANNELS = [BOARD_DEFAULT_CHANNEL, "release-1"] as const;

const WORKERS = ["Api worker", "Checkout worker", "Hermes"] as const;

/** What each worker says, in order; the first line is also its thread's title. */
const SCRIPT: ReadonlyArray<ReadonlyArray<string>> = [
  [
    "Checkout migrated, you can start on the UI",
    "Cold cart cache fails the checkout test",
    "Session cookie now rotates on sign-in",
    "Checkout migrated, you can start on the UI",
  ],
  [
    "Rate limiter holds under 400 rps",
    "Migrations applied on the staging box",
    "Found a race in the coupon path, fixing it",
  ],
  [
    "Status report: two reviews waiting, one blocked on design",
    "Coordinated: the checkout worker takes the cart fix",
    "Notes are up to date for the hand-over",
  ],
];

const DEFAULT_WORKERS = 3;

/** The RPC reports every failure as its own, with what went wrong. */
const failure =
  (what: string) =>
  (error: { readonly message: string }): BoardDevSeedError =>
    new BoardDevSeedError({ reason: `${what}: ${error.message}` });

/**
 * Outside a server run from source, which is what a packaged build is, the RPC only refuses, as
 * `connect` does without its configuration: the web client never calls it there, and nothing seeds.
 */
export const devBoardSeedHandlers = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const seed =
    config.devUrl === undefined
      ? (_input: BoardDevSeedInput) =>
          Effect.fail(
            new BoardDevSeedError({
              reason:
                "Only a server run from source can seed the board. Start it with `vp run dev`.",
            }),
          )
      : makeSeedBoard({
          board: yield* Board.Board,
          projects: yield* ProjectService,
          threads: yield* ThreadManagementService,
        });
  return { [BOARD_WS_METHODS.devSeed]: (input: BoardDevSeedInput) => seed(input) };
});

type SeedServices = {
  readonly board: typeof Board.Board.Service;
  readonly projects: typeof ProjectService.Service;
  readonly threads: typeof ThreadManagementService.Service;
};

/** Creates `workers` threads as the web client does and posts each script through the board. */
export const makeSeedBoard =
  ({ board, projects, threads }: SeedServices) =>
  (input: BoardDevSeedInput): Effect.Effect<BoardDevSeedResult, BoardDevSeedError | BoardError> =>
    Effect.gen(function* () {
      const page = yield* projects
        .listPage({ cursor: 0, limit: 1 })
        .pipe(Effect.mapError(failure("The projects could not be read")));
      const found = page.projects[0];
      if (found === undefined)
        return yield* new BoardDevSeedError({ reason: "Open a project on this server first." });
      const created: Array<{ readonly threadId: ThreadId; readonly title: string }> = [];
      let messages = 0;
      for (let index = 0; index < (input.workers ?? DEFAULT_WORKERS); index += 1) {
        const lines = SCRIPT[index % SCRIPT.length]!;
        const name = WORKERS[index % WORKERS.length]!;
        const threadId = ThreadId.make(yield* randomUuidV4);
        yield* threads
          .dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(yield* randomUuidV4),
            threadId,
            projectId: found.id,
            title: `${name}: ${lines[0]}`,
            modelSelection: { instanceId: DEV_REPLAY_INSTANCE_ID, model: "showcase" },
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          })
          .pipe(Effect.mapError(failure("The thread could not be created")));
        // The author is who the thread's own agent would be: its id and provider, as the MCP caller.
        const author = yield* threadAuthor(threads, {
          threadId,
          providerInstanceId: DEV_REPLAY_INSTANCE_ID,
        }).pipe(Effect.mapError(failure("The thread could not be titled")));
        for (const [line, text] of lines.entries()) {
          yield* board.post({
            author,
            channel: DEV_BOARD_CHANNELS[line % DEV_BOARD_CHANNELS.length]!,
            text: `${name}: ${text}`,
          });
          messages += 1;
        }
        created.push({ threadId, title: `${name}: ${lines[0]}` });
      }
      return { threads: created, messages };
    });
