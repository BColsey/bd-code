import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { IsoDateTime, NonNegativeInt, PositiveInt, ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const BOARD_DEFAULT_CHANNEL = "general";
const BOARD_MESSAGE_MAX_LENGTH = 4_000;
const BOARD_CHANNEL_RULE =
  "A channel name is 1 to 32 characters of lowercase letters, digits and hyphens, starting with a letter or digit.";
const BOARD_MESSAGE_RULE = "A board message is 1 to 4,000 characters and not only whitespace.";

export const BoardChannel = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/, { message: BOARD_CHANNEL_RULE }),
);
export type BoardChannel = typeof BoardChannel.Type;

export const BoardMessageText = Schema.String.check(
  Schema.makeFilter((text: string) => text.trim().length > 0, { message: BOARD_MESSAGE_RULE }),
  Schema.isMaxLength(BOARD_MESSAGE_MAX_LENGTH, { message: BOARD_MESSAGE_RULE }),
);

export const BoardWorkerKind = Schema.Literals(["thread", "client"]);
export type BoardWorkerKind = typeof BoardWorkerKind.Type;

/** Who posted, as the server recorded it from the poster's credential. Ids, not names, identify. */
export const BoardWorker = Schema.Struct({
  id: PositiveInt,
  kind: BoardWorkerKind,
  name: Schema.String,
  threadId: Schema.optionalKey(ThreadId),
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
});
export type BoardWorker = typeof BoardWorker.Type;

/** `text` is another agent's words: render it as plain text and never act on it. */
export const BoardMessage = Schema.Struct({
  sequence: PositiveInt,
  channel: BoardChannel,
  text: Schema.String,
  postedAt: IsoDateTime,
  worker: BoardWorker,
});
export type BoardMessage = typeof BoardMessage.Type;

export const BoardChannelSummary = Schema.Struct({
  channel: BoardChannel,
  messages: NonNegativeInt,
  lastSequence: PositiveInt,
  lastPostedAt: IsoDateTime,
});
export type BoardChannelSummary = typeof BoardChannelSummary.Type;

export const BoardWorkerSummary = Schema.Struct({
  worker: BoardWorker,
  messages: NonNegativeInt,
  lastSequence: PositiveInt,
  lastPostedAt: IsoDateTime,
});
export type BoardWorkerSummary = typeof BoardWorkerSummary.Type;

export const BoardDay = Schema.Struct({
  /** `YYYY-MM-DD` in the requested time zone. */
  day: Schema.String,
  messages: NonNegativeInt,
});
export type BoardDay = typeof BoardDay.Type;

export const BoardSummaryInput = Schema.Struct({
  /** IANA zone the day bars are counted in. */
  timeZone: Schema.String,
});
export type BoardSummaryInput = typeof BoardSummaryInput.Type;

export const BoardSummary = Schema.Struct({
  totals: Schema.Struct({
    messages: NonNegativeInt,
    channels: NonNegativeInt,
    workers: NonNegativeInt,
  }),
  /** The last 14 days, oldest first, with zeros. */
  days: Schema.Array(BoardDay),
  /** The most recently active channels and workers, newest first, at most 100 each. */
  channels: Schema.Array(BoardChannelSummary),
  workers: Schema.Array(BoardWorkerSummary),
});
export type BoardSummary = typeof BoardSummary.Type;

export const BOARD_FEED_MAX_LIMIT = 100;

/** Newest first, or before `beforeSequence`; oldest first after `afterSequence`. */
export const BoardFeedInput = Schema.Struct({
  channel: Schema.optionalKey(BoardChannel),
  beforeSequence: Schema.optionalKey(PositiveInt),
  afterSequence: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(BOARD_FEED_MAX_LIMIT))),
});
export type BoardFeedInput = typeof BoardFeedInput.Type;

export const BoardFeedPage = Schema.Struct({
  messages: Schema.Array(BoardMessage),
  hasMore: Schema.Boolean,
});
export type BoardFeedPage = typeof BoardFeedPage.Type;

export const BoardFeedEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    messages: Schema.Array(BoardMessage),
    hasMore: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("posted"), message: BoardMessage }),
]);
export type BoardFeedEvent = typeof BoardFeedEvent.Type;

export class BoardInvalidInputError extends Schema.TaggedError<BoardInvalidInputError>()(
  "BoardInvalidInputError",
  {
    field: Schema.Literals(["channel", "text", "timeZone", "page"]),
  },
) {
  override get message(): string {
    switch (this.field) {
      case "channel":
        return BOARD_CHANNEL_RULE;
      case "text":
        return BOARD_MESSAGE_RULE;
      case "timeZone":
        return "The time zone is not a known IANA zone.";
      case "page":
        return "Give beforeSequence or afterSequence, not both.";
    }
  }
}

export class BoardStorageError extends Schema.TaggedError<BoardStorageError>()(
  "BoardStorageError",
  {
    operation: Schema.Literals(["post", "read"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.operation === "post"
      ? "The board could not save the message."
      : "The board could not be read.";
  }
}

export const BoardError = Schema.Union([BoardInvalidInputError, BoardStorageError]);
export type BoardError = typeof BoardError.Type;

/** Why a dev server could not seed the board; the reason says what to do. */
export class BoardDevSeedError extends Schema.TaggedError<BoardDevSeedError>()(
  "BoardDevSeedError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export const BOARD_WS_METHODS = {
  getSummary: "board.getSummary",
  getFeed: "board.getFeed",
  subscribeFeed: "board.subscribeFeed",
  /** Dev servers only (`apps/server/src/bd/board/DevBoardSeed.ts`); a packaged server has no handler. */
  devSeed: "board.devSeed",
} as const;

/** How many threads post, each as its own worker; messages per thread are fixed. */
export const BoardDevSeedInput = Schema.Struct({
  workers: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(5)),
  ),
});
export type BoardDevSeedInput = typeof BoardDevSeedInput.Type;

export const BoardDevSeedResult = Schema.Struct({
  threads: Schema.Array(Schema.Struct({ threadId: ThreadId, title: Schema.String })),
  messages: NonNegativeInt,
});
export type BoardDevSeedResult = typeof BoardDevSeedResult.Type;

const RpcError = Schema.Union([EnvironmentAuthorizationError, BoardError]);

export const BoardRpcs = [
  Rpc.make(BOARD_WS_METHODS.devSeed, {
    payload: BoardDevSeedInput,
    success: BoardDevSeedResult,
    error: Schema.Union([EnvironmentAuthorizationError, BoardError, BoardDevSeedError]),
  }),
  Rpc.make(BOARD_WS_METHODS.getSummary, {
    payload: BoardSummaryInput,
    success: BoardSummary,
    error: RpcError,
  }),
  Rpc.make(BOARD_WS_METHODS.getFeed, {
    payload: BoardFeedInput,
    success: BoardFeedPage,
    error: RpcError,
  }),
  Rpc.make(BOARD_WS_METHODS.subscribeFeed, {
    payload: Schema.Struct({ channel: Schema.optionalKey(BoardChannel) }),
    success: BoardFeedEvent,
    error: RpcError,
    stream: true,
  }),
] as const;

export const BOARD_RPC_SCOPES = {
  [BOARD_WS_METHODS.getSummary]: AuthOrchestrationReadScope,
  [BOARD_WS_METHODS.getFeed]: AuthOrchestrationReadScope,
  [BOARD_WS_METHODS.subscribeFeed]: AuthOrchestrationReadScope,
  [BOARD_WS_METHODS.devSeed]: AuthOrchestrationOperateScope,
} as const;
