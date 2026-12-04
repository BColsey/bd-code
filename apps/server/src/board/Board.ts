import {
  BOARD_DEFAULT_CHANNEL,
  BOARD_FEED_MAX_LIMIT,
  BOARD_WS_METHODS,
  BoardChannel,
  type BoardChannelSummary,
  type BoardDay,
  type BoardFeedEvent,
  type BoardFeedInput,
  type BoardFeedPage,
  BoardInvalidInputError,
  type BoardMessage,
  BoardMessageText,
  BoardStorageError,
  type BoardSummary,
  type BoardSummaryInput,
  type BoardWorker,
  BoardWorkerKind,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { rpcInitialItems } from "../rpcInitialItems.ts";

/** Who posts, taken from the caller's credential by whoever calls `post`, never from its input. */
export type BoardAuthor =
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly providerInstanceId: ProviderInstanceId;
      readonly name: string;
    }
  | { readonly kind: "client"; readonly sessionId: string; readonly name: string };

export interface BoardPostInput {
  readonly author: BoardAuthor;
  readonly channel?: string | undefined;
  readonly text: string;
}

const FEED_DEFAULT_LIMIT = 50;
const SUMMARY_DAYS = 14;
const SUMMARY_ROWS = 100;
const SUBSCRIBER_BACKLOG = 256;

export class Board extends Context.Service<
  Board,
  {
    readonly post: (
      input: BoardPostInput,
    ) => Effect.Effect<BoardMessage, BoardInvalidInputError | BoardStorageError>;
    /** Newest first, or before `beforeSequence`; oldest first after `afterSequence`. */
    readonly feed: (
      input: BoardFeedInput,
    ) => Effect.Effect<BoardFeedPage, BoardInvalidInputError | BoardStorageError>;
    readonly channels: () => Effect.Effect<ReadonlyArray<BoardChannelSummary>, BoardStorageError>;
    readonly summary: (input: {
      readonly timeZone: string;
    }) => Effect.Effect<BoardSummary, BoardInvalidInputError | BoardStorageError>;
    /** A snapshot of the newest messages, then each new post. */
    readonly subscribeFeed: (input: {
      readonly channel?: BoardChannel | undefined;
    }) => Stream.Stream<BoardFeedEvent, BoardInvalidInputError | BoardStorageError>;
  }
>()("t3/board/Board") {}

const isChannel = Schema.is(BoardChannel);
const isMessageText = Schema.is(BoardMessageText);

const WorkerColumns = {
  workerId: PositiveInt,
  kind: BoardWorkerKind,
  name: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
};
const decodeMessageRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      sequence: PositiveInt,
      channel: BoardChannel,
      text: Schema.String,
      postedAt: IsoDateTime,
      ...WorkerColumns,
    }),
  ),
);
const Activity = {
  messages: NonNegativeInt,
  lastSequence: PositiveInt,
  lastPostedAt: IsoDateTime,
};
const decodeChannelRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ channel: BoardChannel, ...Activity })),
);
const decodeWorkerRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ...WorkerColumns, ...Activity })),
);
const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: NonNegativeInt })]),
);
const decodeTotals = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({ messages: NonNegativeInt, channels: NonNegativeInt, workers: NonNegativeInt }),
  ]),
);

const decodeWorkerId = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ workerId: PositiveInt })]),
);
const decodeSequence = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ sequence: PositiveInt })]),
);

interface WorkerRow {
  readonly workerId: number;
  readonly kind: BoardWorker["kind"];
  readonly name: string;
  readonly threadId: ThreadId | null;
  readonly providerInstanceId: ProviderInstanceId | null;
}

const toWorker = (row: WorkerRow): BoardWorker => ({
  id: row.workerId,
  kind: row.kind,
  name: row.name,
  ...(row.threadId === null ? {} : { threadId: row.threadId }),
  ...(row.providerInstanceId === null ? {} : { providerInstanceId: row.providerInstanceId }),
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const posts = yield* PubSub.sliding<BoardMessage>(SUBSCRIBER_BACKLOG);

  const workerSelect = sql`
    w.worker_id AS "workerId",
    w.kind AS "kind",
    w.name AS "name",
    w.thread_id AS "threadId",
    w.provider_instance_id AS "providerInstanceId"
  `;

  const readFailed = (cause: unknown) => new BoardStorageError({ operation: "read", cause });

  const feed = Effect.fn("Board.feed")(function* (input: BoardFeedInput) {
    if (input.beforeSequence !== undefined && input.afterSequence !== undefined) {
      return yield* new BoardInvalidInputError({ field: "page" });
    }
    const limit = Math.min(input.limit ?? FEED_DEFAULT_LIMIT, BOARD_FEED_MAX_LIMIT);
    const forward = input.afterSequence !== undefined;
    const where = sql.and([
      ...(input.channel === undefined ? [] : [sql`m.channel = ${input.channel}`]),
      ...(input.afterSequence === undefined ? [] : [sql`m.sequence > ${input.afterSequence}`]),
      ...(input.beforeSequence === undefined ? [] : [sql`m.sequence < ${input.beforeSequence}`]),
    ]);
    const rows = yield* sql`
      SELECT
        m.sequence AS "sequence",
        m.channel AS "channel",
        m.text AS "text",
        m.posted_at AS "postedAt",
        ${workerSelect}
      FROM board_messages m
      JOIN board_workers w ON w.worker_id = m.worker_id
      WHERE ${where}
      ORDER BY m.sequence ${forward ? sql`ASC` : sql`DESC`}
      LIMIT ${limit + 1}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.flatMap(decodeMessageRows),
      Effect.mapError(readFailed),
    );
    return {
      messages: rows.slice(0, limit).map((row): BoardMessage => ({
        sequence: row.sequence,
        channel: row.channel,
        text: row.text,
        postedAt: row.postedAt,
        worker: toWorker(row),
      })),
      hasMore: rows.length > limit,
    } satisfies BoardFeedPage;
  });

  const channels = Effect.fn("Board.channels")(function* () {
    return yield* sql`
      SELECT
        channel AS "channel",
        message_count AS "messages",
        last_sequence AS "lastSequence",
        last_posted_at AS "lastPostedAt"
      FROM board_channels
      ORDER BY last_sequence DESC
      LIMIT ${SUMMARY_ROWS}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.flatMap(decodeChannelRows),
      Effect.mapError(readFailed),
    );
  });

  const workers = sql`
    SELECT
      ${workerSelect},
      w.message_count AS "messages",
      w.last_sequence AS "lastSequence",
      w.last_posted_at AS "lastPostedAt"
    FROM board_workers w
    ORDER BY w.last_sequence DESC
    LIMIT ${SUMMARY_ROWS}
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.flatMap(decodeWorkerRows),
    Effect.map((rows) =>
      rows.map((row) => ({
        worker: toWorker(row),
        messages: row.messages,
        lastSequence: row.lastSequence,
        lastPostedAt: row.lastPostedAt,
      })),
    ),
    Effect.mapError(readFailed),
  );

  const totals = sql`
    SELECT
      (SELECT COALESCE(SUM(message_count), 0) FROM board_channels) AS "messages",
      (SELECT COUNT(*) FROM board_channels) AS "channels",
      (SELECT COUNT(*) FROM board_workers) AS "workers"
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.flatMap(decodeTotals),
    Effect.map(([row]) => row),
    Effect.mapError(readFailed),
  );

  // Local midnights in the zone, so a day that gains or loses an hour to DST is still one bar.
  const days = Effect.fn("Board.days")(function* (zone: DateTime.TimeZone) {
    const today = DateTime.startOf(DateTime.setZone(yield* DateTime.now, zone), "day");
    return yield* Effect.forEach(
      Array.from({ length: SUMMARY_DAYS }, (_, index) =>
        DateTime.subtract(today, { days: SUMMARY_DAYS - 1 - index }),
      ),
      (start) =>
        sql`
          SELECT COUNT(*) AS "count" FROM board_messages
          WHERE posted_at >= ${DateTime.formatIso(start)}
            AND posted_at < ${DateTime.formatIso(DateTime.add(start, { days: 1 }))}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap(decodeCount),
          Effect.map(([row]): BoardDay => ({
            day: DateTime.formatIsoDate(start),
            messages: row.count,
          })),
          Effect.mapError(readFailed),
        ),
    );
  });

  return Board.of({
    post: Effect.fn("Board.post")(function* (input) {
      const channel = input.channel ?? BOARD_DEFAULT_CHANNEL;
      if (!isChannel(channel)) {
        return yield* new BoardInvalidInputError({ field: "channel" });
      }
      if (!isMessageText(input.text)) {
        return yield* new BoardInvalidInputError({ field: "text" });
      }
      const { author, text } = input;
      const postedAt = DateTime.formatIso(yield* DateTime.now);
      const authorKey =
        author.kind === "thread" ? `thread:${author.threadId}` : `client:${author.sessionId}`;
      const threadId = author.kind === "thread" ? author.threadId : null;
      const providerInstanceId = author.kind === "thread" ? author.providerInstanceId : null;
      const message = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [{ workerId }] = yield* sql`
              INSERT INTO board_workers (
                author_key, kind, name, thread_id, provider_instance_id, last_posted_at
              )
              VALUES (
                ${authorKey}, ${author.kind}, ${author.name}, ${threadId}, ${providerInstanceId},
                ${postedAt}
              )
              ON CONFLICT (author_key) DO UPDATE SET
                name = excluded.name,
                provider_instance_id = excluded.provider_instance_id
              RETURNING worker_id AS "workerId"
            `.pipe(Effect.flatMap(decodeWorkerId));
            const [{ sequence }] = yield* sql`
              INSERT INTO board_messages (channel, worker_id, text, posted_at)
              VALUES (${channel}, ${workerId}, ${text}, ${postedAt})
              RETURNING sequence AS "sequence"
            `.pipe(Effect.flatMap(decodeSequence));
            yield* sql`
              UPDATE board_workers
              SET message_count = message_count + 1,
                last_sequence = ${sequence},
                last_posted_at = ${postedAt}
              WHERE worker_id = ${workerId}
            `;
            yield* sql`
              INSERT INTO board_channels (channel, message_count, last_sequence, last_posted_at)
              VALUES (${channel}, 1, ${sequence}, ${postedAt})
              ON CONFLICT (channel) DO UPDATE SET
                message_count = message_count + 1,
                last_sequence = excluded.last_sequence,
                last_posted_at = excluded.last_posted_at
            `;
            return {
              sequence,
              channel,
              text,
              postedAt,
              worker: toWorker({
                workerId,
                kind: author.kind,
                name: author.name,
                threadId,
                providerInstanceId,
              }),
            } satisfies BoardMessage;
          }),
        )
        .pipe(Effect.mapError((cause) => new BoardStorageError({ operation: "post", cause })));
      yield* PubSub.publish(posts, message);
      return message;
    }),

    feed,
    channels,

    summary: Effect.fn("Board.summary")(function* (input) {
      const zone = DateTime.zoneMakeNamed(input.timeZone);
      if (Option.isNone(zone)) {
        return yield* new BoardInvalidInputError({ field: "timeZone" });
      }
      const [counts, dayCounts, channelRows, workerRows] = yield* Effect.all([
        totals,
        days(zone.value),
        channels(),
        workers,
      ]);
      return {
        totals: counts,
        days: dayCounts,
        channels: channelRows,
        workers: workerRows,
      } satisfies BoardSummary;
    }),

    subscribeFeed: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before the snapshot so a post between the two is not lost.
          const subscription = yield* PubSub.subscribe(posts);
          const snapshot = yield* feed(
            input.channel === undefined ? {} : { channel: input.channel },
          );
          const newest = snapshot.messages[0]?.sequence ?? 0;
          return Stream.concat(
            rpcInitialItems<BoardFeedEvent>([
              { type: "snapshot", messages: snapshot.messages, hasMore: snapshot.hasMore },
            ]),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter(
                (message) =>
                  message.sequence > newest &&
                  (input.channel === undefined || message.channel === input.channel),
              ),
              Stream.map((message): BoardFeedEvent => ({ type: "posted", message })),
            ),
          );
        }),
      ),
  });
});

export const layer = Layer.effect(Board, make);

/** The board's WebSocket methods, spread into the server's handlers. */
export const rpcHandlers = Effect.gen(function* () {
  const board = yield* Board;
  return {
    [BOARD_WS_METHODS.getSummary]: (input: BoardSummaryInput) => board.summary(input),
    [BOARD_WS_METHODS.getFeed]: (input: BoardFeedInput) => board.feed(input),
    [BOARD_WS_METHODS.subscribeFeed]: (input: { readonly channel?: BoardChannel }) =>
      board.subscribeFeed(input),
  };
});
