import {
  type BoardInvalidInputError,
  type BoardMessage,
  type BoardStorageError,
  OrchestratorMcpFailure,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as Board from "../../../board/Board.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { BoardToolkit } from "./tools.ts";

const READ_DEFAULT_LIMIT = 20;

/** A thread's agent as the board names it: its id and provider instance, titled by its shell. */
export const threadAuthor = Effect.fn("board.threadAuthor")(function* (
  threads: typeof ThreadManagement.ThreadManagementService.Service,
  caller: { readonly threadId: ThreadId; readonly providerInstanceId: ProviderInstanceId },
) {
  const shell = yield* threads.getThreadShell(caller.threadId).pipe(Effect.mapError(unavailable));
  return {
    kind: "thread",
    threadId: caller.threadId,
    providerInstanceId: caller.providerInstanceId,
    name: shell?.title || caller.threadId,
  } satisfies Board.BoardAuthor;
});

// The token or sign-in decides who posts; a linked environment's BD-Sender-Thread is its own claim.
const author = Effect.fn("board.author")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread !== undefined) {
    return yield* threadAuthor(yield* ThreadManagement.ThreadManagementService, {
      threadId: scope.thread.threadId,
      providerInstanceId: scope.thread.providerInstanceId,
    });
  }
  if (scope.client !== undefined) {
    return {
      kind: "client",
      sessionId: scope.client.sessionId,
      name: scope.client.label,
    } satisfies Board.BoardAuthor;
  }
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Only a thread or a signed-in client can post to the board.",
  });
});

const toolFailure = (error: BoardInvalidInputError | BoardStorageError) =>
  error._tag === "BoardInvalidInputError"
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
    : unavailable();

const toToolMessage = ({ worker, ...message }: BoardMessage) => ({ ...message, author: worker });

export const layer = McpToolAccess.toLayer(BoardToolkit, {
  board_post: McpToolAccess.writes(
    ({ text, channel }) =>
      Effect.gen(function* () {
        const board = yield* Board.Board;
        const posted = yield* board
          .post({ author: yield* author(), channel, text })
          .pipe(Effect.mapError(toolFailure));
        return {
          sequence: posted.sequence,
          channel: posted.channel,
          author: posted.worker,
          postedAt: posted.postedAt,
        };
      }),
    { linkedCallers: "allowed" },
  ),
  board_read: McpToolAccess.reads(({ channel, afterSequence, limit }) =>
    Effect.gen(function* () {
      const board = yield* Board.Board;
      const page = yield* board
        .feed({
          ...(channel === undefined ? {} : { channel }),
          ...(afterSequence === undefined ? {} : { afterSequence }),
          limit: limit ?? READ_DEFAULT_LIMIT,
        })
        .pipe(Effect.mapError(toolFailure));
      return { messages: page.messages.map(toToolMessage), hasMore: page.hasMore };
    }),
  ),
  board_channels: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const board = yield* Board.Board;
      const channels = yield* board.channels().pipe(Effect.mapError(toolFailure));
      return {
        channels: channels.map(({ channel, messages, lastPostedAt }) => ({
          channel,
          messages,
          lastPostedAt,
        })),
      };
    }),
  ),
});
