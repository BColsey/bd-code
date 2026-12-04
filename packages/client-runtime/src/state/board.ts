import {
  type BoardFeedEvent,
  type BoardFeedInput,
  type BoardFeedPage,
  type BoardMessage,
  type EnvironmentId,
  AuthOrchestrationReadScope,
  BOARD_WS_METHODS,
  sessionGrantsScope,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { createEnvironmentSessionAtoms, sessionDeniesScope } from "./session.ts";
import {
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  executeAtomQuery,
  type AtomCommandResult,
} from "./runtime.ts";

/** Messages the live feed keeps from its stream; older ones come back through a page read. */
export const BOARD_LIVE_FEED_MAX = 200;
/** Older messages held behind the live list after "Older". */
export const BOARD_HISTORY_MAX = 300;
const BOARD_FEED_PAGE_SIZE = 50;

/** The stream's snapshot and every post since, newest first. */
export interface BoardLiveFeed {
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly hasMore: boolean;
}

/**
 * Pages loaded behind the live list. They are shown only while `anchor` is still the live
 * list's oldest sequence, so the feed never shows a gap where live posts pushed it out.
 */
export interface BoardFeedHistory {
  readonly anchor: number;
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly hasMore: boolean;
}

export interface BoardFeedView {
  readonly messages: ReadonlyArray<BoardMessage>;
  readonly hasMore: boolean;
}

export interface BoardFeedTarget {
  readonly environmentId: EnvironmentId;
  readonly input: Pick<BoardFeedInput, "channel">;
}

const EMPTY_LIVE: BoardLiveFeed = { messages: [], hasMore: false };

const feedKey = (target: BoardFeedTarget) => JSON.stringify([target.environmentId, target.input]);
const parseFeedKey = (key: string): BoardFeedTarget => {
  const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BoardFeedTarget["input"]];
  return { environmentId, input };
};

function capLive(next: BoardLiveFeed): BoardLiveFeed {
  if (next.messages.length <= BOARD_LIVE_FEED_MAX) return next;
  return { messages: next.messages.slice(0, BOARD_LIVE_FEED_MAX), hasMore: true };
}

/** Keeps the list strictly descending by sequence; a post already held is not repeated. */
function insertBySequence(
  messages: ReadonlyArray<BoardMessage>,
  message: BoardMessage,
): ReadonlyArray<BoardMessage> {
  let index = 0;
  while (index < messages.length && (messages[index]?.sequence ?? 0) > message.sequence) index++;
  if (messages[index]?.sequence === message.sequence) return messages;
  return [...messages.slice(0, index), message, ...messages.slice(index)];
}

export function applyBoardFeedEvent(state: BoardLiveFeed, event: BoardFeedEvent): BoardLiveFeed {
  switch (event.type) {
    case "snapshot":
      return capLive({ messages: event.messages, hasMore: event.hasMore });
    case "posted":
      return capLive({
        messages: insertBySequence(state.messages, event.message),
        hasMore: state.hasMore,
      });
  }
}

export function appendBoardHistory(
  history: BoardFeedHistory | null,
  anchor: number,
  page: BoardFeedPage,
): BoardFeedHistory {
  const messages = [...(history?.anchor === anchor ? history.messages : []), ...page.messages];
  return messages.length <= BOARD_HISTORY_MAX
    ? { anchor, messages, hasMore: page.hasMore }
    : { anchor, messages: messages.slice(0, BOARD_HISTORY_MAX), hasMore: true };
}

export function composeBoardFeed(
  live: BoardLiveFeed | null,
  history: BoardFeedHistory | null,
): BoardFeedView {
  if (live === null) return EMPTY_LIVE;
  const oldest = live.messages.at(-1)?.sequence;
  const kept = history !== null && oldest === history.anchor ? history : null;
  return kept === null
    ? live
    : { messages: [...live.messages, ...kept.messages], hasMore: kept.hasMore };
}

interface FeedPagerState {
  readonly history: BoardFeedHistory | null;
  readonly loadingOlder: boolean;
}

const IDLE_PAGER: FeedPagerState = { history: null, loadingOlder: false };

/** Older pages behind a live feed, one page per call, bounded and contiguous with the live list. */
function createBoardFeedPager<E>(
  live: (target: BoardFeedTarget) => Atom.Atom<AsyncResult.AsyncResult<BoardLiveFeed, E>>,
) {
  const state = Atom.family((key: string) =>
    Atom.make<FeedPagerState>(IDLE_PAGER).pipe(
      Atom.setIdleTTL(5 * 60_000),
      Atom.withLabel(`environment-data:board:history:${key}`),
    ),
  );
  const feed = Atom.family((key: string) => {
    const target = parseFeedKey(key);
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BoardFeedView, E> =>
        AsyncResult.map(get(live(target)), (held) =>
          composeBoardFeed(held, get(state(key)).history),
        ),
      (refresh) => refresh(live(target)),
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-data:board:feed:${key}`));
  });
  const loadingOlder = Atom.family((key: string) =>
    Atom.make((get) => get(state(key)).loadingOlder).pipe(
      Atom.withLabel(`environment-data:board:loading-older:${key}`),
    ),
  );
  return {
    feed: (target: BoardFeedTarget) => feed(feedKey(target)),
    loadingOlder: (target: BoardFeedTarget) => loadingOlder(feedKey(target)),
    /** Resolves to the page read's result, or nothing when there was nothing to ask for. */
    loadOlder: async (
      registry: AtomRegistry.AtomRegistry,
      target: BoardFeedTarget,
      read: (beforeSequence: number) => Promise<AtomCommandResult<BoardFeedPage, unknown>>,
    ): Promise<AtomCommandResult<BoardFeedPage, unknown> | undefined> => {
      const key = feedKey(target);
      const held = registry.get(state(key));
      if (held.loadingOlder) return undefined;
      const current = composeBoardFeed(
        AsyncResult.getOrElse(registry.get(live(target)), () => null),
        held.history,
      );
      const oldest = current.messages.at(-1)?.sequence;
      if (!current.hasMore || oldest === undefined) return undefined;
      registry.set(state(key), { ...held, loadingOlder: true });
      let result: AtomCommandResult<BoardFeedPage, unknown>;
      try {
        result = await read(oldest);
      } catch (error) {
        registry.set(state(key), { ...registry.get(state(key)), loadingOlder: false });
        throw error;
      }
      registry.set(state(key), {
        history:
          result._tag === "Success"
            ? appendBoardHistory(held.history, oldest, result.value)
            : registry.get(state(key)).history,
        loadingOlder: false,
      });
      return result;
    },
  };
}

export function createBoardEnvironmentAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  const summary = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:board:summary",
    tag: BOARD_WS_METHODS.getSummary,
    staleTimeMs: 30_000,
  });
  const page = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:board:page",
    tag: BOARD_WS_METHODS.getFeed,
    idleTtlMs: 60_000,
  });
  const liveFeed = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:board:live-feed",
    tag: BOARD_WS_METHODS.subscribeFeed,
    idleTtlMs: 60_000,
    transform: (stream) =>
      stream.pipe(
        Stream.scan(() => EMPTY_LIVE, applyBoardFeedEvent),
        // `scan` emits its seed first; skipping it keeps the feed loading until the snapshot.
        Stream.filter((state) => state !== EMPTY_LIVE),
      ),
  });
  const pager = createBoardFeedPager(liveFeed);
  const sessions = createEnvironmentSessionAtoms(runtime);
  const access = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const result = get(sessions.sessionStateAtom(environmentId));
      const session = AsyncResult.getOrElse(result, () => null);
      return {
        granted:
          result._tag !== "Failure" &&
          session !== null &&
          sessionGrantsScope(session, AuthOrchestrationReadScope),
        denied: sessionDeniesScope(result, AuthOrchestrationReadScope),
      };
    }).pipe(Atom.withLabel(`environment-data:board:access:${environmentId}`)),
  );
  return {
    summary,
    page,
    liveFeed: (target: BoardFeedTarget) => liveFeed(target),
    feed: pager.feed,
    loadingOlder: pager.loadingOlder,
    loadOlder: (registry: AtomRegistry.AtomRegistry, target: BoardFeedTarget) =>
      pager.loadOlder(registry, target, (beforeSequence) =>
        executeAtomQuery(
          registry,
          page({
            environmentId: target.environmentId,
            input: {
              ...(target.input.channel === undefined ? {} : { channel: target.input.channel }),
              beforeSequence,
              limit: BOARD_FEED_PAGE_SIZE,
            },
          }),
        ),
      ),
    /** Whether the session on `environmentId` may read the board; the server still decides. */
    permissionAtom: (environmentId: EnvironmentId) =>
      Atom.make((get) => get(access(environmentId)).granted).pipe(
        Atom.withLabel(`environment-data:board:permission:${environmentId}`),
      ),
    /** True only once the host said no, not while the session is still unknown. */
    deniedAtom: (environmentId: EnvironmentId) =>
      Atom.make((get) => get(access(environmentId)).denied).pipe(
        Atom.withLabel(`environment-data:board:denied:${environmentId}`),
      ),
  };
}
