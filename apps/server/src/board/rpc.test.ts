import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  BOARD_WS_METHODS,
  ProviderInstanceId,
  ThreadId,
  WsRpcGroup,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Board from "./Board.ts";

// The dev seed is registered beside these handlers, only on a server run from source.
type BoardTag = Exclude<
  (typeof BOARD_WS_METHODS)[keyof typeof BOARD_WS_METHODS],
  typeof BOARD_WS_METHODS.devSeed
>;
const boardTags: ReadonlyArray<string> = Object.values(BOARD_WS_METHODS).filter(
  (tag) => tag !== BOARD_WS_METHODS.devSeed,
);
const group = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, BoardTag> =>
      !boardTags.includes(tag),
  ),
);
const layerBoard = Board.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
const layerHandlers = group.toLayer(Board.rpcHandlers);

const author = {
  kind: "thread",
  threadId: ThreadId.make("thread:rpc"),
  providerInstanceId: ProviderInstanceId.make("claude"),
  name: "Writer",
} as const;

it.effect("serves the summary, feed pages and live feed to a client that may read threads", () =>
  Effect.gen(function* () {
    const board = yield* Board.Board;
    const posted = yield* board.post({ author, channel: "ops", text: "ready" });
    const reader = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(layerHandlers, RpcAuthorization.layer([AuthOrchestrationReadScope])),
      ),
    );

    const summary = yield* reader[BOARD_WS_METHODS.getSummary]({ timeZone: "UTC" });
    expect(summary.totals).toEqual({ messages: 1, channels: 1, workers: 1 });
    expect(summary.days).toHaveLength(14);
    expect(summary.workers.map((row) => row.worker)).toEqual([posted.worker]);
    expect(yield* reader[BOARD_WS_METHODS.getFeed]({ channel: "ops", limit: 10 })).toEqual({
      messages: [posted],
      hasMore: false,
    });
    expect(
      Array.from(
        yield* reader[BOARD_WS_METHODS.subscribeFeed]({}).pipe(Stream.take(1), Stream.runCollect),
      ),
    ).toEqual([{ type: "snapshot", messages: [posted], hasMore: false }]);
    expect(
      yield* reader[BOARD_WS_METHODS.getSummary]({ timeZone: "Nowhere/Here" }).pipe(Effect.flip),
    ).toMatchObject({ _tag: "BoardInvalidInputError", field: "timeZone" });
  }).pipe(Effect.scoped, Effect.provide(layerBoard)),
);

it.effect("refuses every board read to a client that may not read threads", () =>
  Effect.gen(function* () {
    const outsider = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(layerHandlers, RpcAuthorization.layer([AuthSettingsWriteScope]))),
    );
    const refused = {
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthOrchestrationReadScope,
    };
    expect(
      yield* outsider[BOARD_WS_METHODS.getSummary]({ timeZone: "UTC" }).pipe(Effect.flip),
    ).toMatchObject(refused);
    expect(yield* outsider[BOARD_WS_METHODS.getFeed]({}).pipe(Effect.flip)).toMatchObject(refused);
    expect(
      yield* outsider[BOARD_WS_METHODS.subscribeFeed]({}).pipe(Stream.runCollect, Effect.flip),
    ).toMatchObject(refused);
  }).pipe(Effect.scoped, Effect.provide(layerBoard)),
);
