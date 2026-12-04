import { describe, expect, it } from "@effect/vitest";
import {
  BOARD_WS_METHODS,
  type BoardFeedEvent,
  type BoardFeedInput,
  type BoardMessage,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  type PreparedConnection,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as RpcSession from "../rpc/session.ts";
import {
  appendBoardHistory,
  applyBoardFeedEvent,
  type BoardFeedView,
  type BoardLiveFeed,
  BOARD_HISTORY_MAX,
  BOARD_LIVE_FEED_MAX,
  composeBoardFeed,
  createBoardEnvironmentAtoms,
} from "./board.ts";

function message(sequence: number): BoardMessage {
  return {
    sequence,
    channel: "general",
    text: `m${sequence}`,
    postedAt: "2026-12-05T10:00:00.000Z",
    worker: { id: 1, kind: "thread", name: "Worker", threadId: ThreadId.make("thread-1") },
  };
}

const snapshot = (sequences: ReadonlyArray<number>, hasMore: boolean): BoardFeedEvent => ({
  type: "snapshot",
  messages: sequences.map(message),
  hasMore,
});
const posted = (sequence: number): BoardFeedEvent => ({
  type: "posted",
  message: message(sequence),
});
const sequences = (messages: ReadonlyArray<BoardMessage>) => messages.map((m) => m.sequence);
const same = (left: ReadonlyArray<number>, right: ReadonlyArray<number>) =>
  JSON.stringify(left) === JSON.stringify(right);

describe("board feed folding", () => {
  it("keeps the snapshot and the posts after it newest first, each once", () => {
    let state = applyBoardFeedEvent({ messages: [], hasMore: false }, snapshot([3, 2, 1], true));
    state = applyBoardFeedEvent(state, posted(4));
    state = applyBoardFeedEvent(state, posted(4));
    expect(sequences(state.messages)).toEqual([4, 3, 2, 1]);
    expect(state.hasMore).toBe(true);
  });

  it("places a post that arrives out of order by its sequence", () => {
    let state = applyBoardFeedEvent({ messages: [], hasMore: false }, snapshot([3], false));
    state = applyBoardFeedEvent(state, posted(5));
    state = applyBoardFeedEvent(state, posted(4));
    expect(sequences(state.messages)).toEqual([5, 4, 3]);
  });

  it("drops the oldest posts past the cap and says more exist", () => {
    const all = Array.from(
      { length: BOARD_LIVE_FEED_MAX + 2 },
      (_, index) => BOARD_LIVE_FEED_MAX + 2 - index,
    );
    const state = applyBoardFeedEvent({ messages: [], hasMore: false }, snapshot(all, false));
    expect(state.messages.length).toBe(BOARD_LIVE_FEED_MAX);
    expect(sequences(state.messages).at(-1)).toBe(3);
    expect(state.hasMore).toBe(true);
  });
});

describe("board feed history", () => {
  it("shows pages only while they stay contiguous with the live list", () => {
    const live = applyBoardFeedEvent({ messages: [], hasMore: false }, snapshot([4, 3, 2], true));
    const history = appendBoardHistory(null, 2, { messages: [message(1)], hasMore: false });
    expect(sequences(composeBoardFeed(live, history).messages)).toEqual([4, 3, 2, 1]);
    expect(composeBoardFeed(live, history).hasMore).toBe(false);
    // Once live posts have pushed the anchor message out, the pages are not shown, and
    // never with a gap.
    const moved = { ...history, anchor: 99 };
    expect(sequences(composeBoardFeed(live, moved).messages)).toEqual([4, 3, 2]);
    expect(composeBoardFeed(live, moved).hasMore).toBe(true);
    expect(composeBoardFeed(null, history)).toEqual({ messages: [], hasMore: false });
  });

  it("starts again when the anchor changes and is bounded", () => {
    const many = Array.from({ length: BOARD_HISTORY_MAX }, (_, index) =>
      message(BOARD_HISTORY_MAX - index),
    );
    const history = appendBoardHistory({ anchor: 5, messages: [message(9)], hasMore: true }, 5, {
      messages: many,
      hasMore: false,
    });
    expect(history.messages.length).toBe(BOARD_HISTORY_MAX);
    expect(history.hasMore).toBe(true);
    const restarted = appendBoardHistory(history, 6, { messages: [message(1)], hasMore: false });
    expect(sequences(restarted.messages)).toEqual([1]);
  });
});

const BOARD_ENVIRONMENT = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("board-environment"),
  label: "Board environment",
  httpBaseUrl: "https://board.example.test",
  wsBaseUrl: "wss://board.example.test",
});

it.effect("folds the subscription and pages behind it through the RPC machinery", () =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<BoardFeedEvent>();
    const reads: Array<number | undefined> = [];
    const client = {
      [BOARD_WS_METHODS.subscribeFeed]: () => Stream.fromQueue(events),
      [BOARD_WS_METHODS.getFeed]: (input: BoardFeedInput) =>
        Effect.sync(() => {
          reads.push(input.beforeSequence);
          return {
            messages: [message(input.beforeSequence! - 1)],
            hasMore: input.beforeSequence! > 2,
          };
        }),
    };
    const rpcSession = {
      client,
      initialConfig: Effect.never,
      subscribeServerConfig: () => Stream.never,
      ready: Effect.void,
      probe: Effect.void,
      closed: Effect.never,
    } as unknown as RpcSession.RpcSession;
    const connectionState: SupervisorConnectionState = {
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation: 1,
    };
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: BOARD_ENVIRONMENT,
      state: yield* SubscriptionRef.make(connectionState),
      session: yield* SubscriptionRef.make(Option.some(rpcSession)),
      prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
    const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
      _environmentId,
      effect,
    ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
    const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
      _environmentId,
      stream,
    ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
    const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
      run,
      followStream,
    } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    const runtime = Atom.runtime(
      // Atoms run their own fibers; share the test clock so their scheduled tasks run.
      Layer.mergeAll(
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
        Layer.succeed(Clock.Clock, yield* Clock.Clock),
      ),
    );
    const atoms = createBoardEnvironmentAtoms(runtime);
    const target = { environmentId: BOARD_ENVIRONMENT.environmentId, input: {} };
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

    // The latest settled live value, and a way to wait for one that holds given sequences.
    const held: { latest: BoardLiveFeed | null } = { latest: null };
    const waiters: Array<{
      readonly sequences: ReadonlyArray<number>;
      readonly deferred: Deferred.Deferred<void>;
    }> = [];
    const unsubscribe = registry.subscribe(
      atoms.liveFeed(target),
      (result) => {
        // An open stream keeps its result `waiting` after every value; the value is still settled.
        if (!AsyncResult.isSuccess(result)) return;
        held.latest = result.value;
        for (const waiter of waiters.splice(0)) {
          if (same(sequences(result.value.messages), waiter.sequences)) {
            Deferred.doneUnsafe(waiter.deferred, Exit.void);
          }
        }
      },
      { immediate: true },
    );
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    const holding = (expected: ReadonlyArray<number>) =>
      Effect.gen(function* () {
        if (held.latest !== null && same(sequences(held.latest.messages), expected)) return;
        const deferred = yield* Deferred.make<void>();
        waiters.push({ sequences: expected, deferred });
        yield* Deferred.await(deferred);
      });

    yield* Queue.offer(events, snapshot([3, 2], true));
    yield* holding([3, 2]);
    yield* Queue.offer(events, posted(4));
    yield* holding([4, 3, 2]);
    expect(held.latest?.hasMore).toBe(true);

    const feed = atoms.feed(target);
    const unmountFeed = registry.mount(feed);
    yield* Effect.addFinalizer(() => Effect.sync(unmountFeed));
    const view = (): BoardFeedView | null => AsyncResult.getOrElse(registry.get(feed), () => null);
    yield* Effect.yieldNow;
    expect(sequences(view()!.messages)).toEqual([4, 3, 2]);
    expect(view()!.hasMore).toBe(true);

    const page = yield* Effect.promise(() => atoms.loadOlder(registry, target));
    expect(page?._tag).toBe("Success");
    expect(reads).toEqual([2]);
    yield* Effect.yieldNow;
    expect(sequences(view()!.messages)).toEqual([4, 3, 2, 1]);
    expect(view()!.hasMore).toBe(false);
    // Nothing older to ask for.
    expect(yield* Effect.promise(() => atoms.loadOlder(registry, target))).toBeUndefined();
    expect(reads).toEqual([2]);
  }),
);
