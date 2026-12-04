import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { BoardChannel, type BoardSummary, type EnvironmentId } from "@t3tools/contracts";
import {
  type BoardFeedTarget,
  type BoardFeedView,
  createBoardEnvironmentAtoms,
} from "@t3tools/client-runtime/state/board";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { useContext } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery, type EnvironmentQueryView } from "./query";

const boardEnvironment = createBoardEnvironmentAtoms(connectionAtomRuntime);

/** The feed's channel filter; null is the whole board. */
export type BoardChannelFilter = BoardChannel | null;

const isBoardChannel = Schema.is(BoardChannel);
const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("web-board:false"));

/** A channel from the address, or null for the whole board. Anything but a valid name reads as all. */
export function readBoardChannelFilter(raw: unknown): BoardChannelFilter {
  return isBoardChannel(raw) ? raw : null;
}

export function boardFeedTarget(
  environmentId: EnvironmentId,
  channel: BoardChannelFilter,
): BoardFeedTarget {
  return { environmentId, input: channel === null ? {} : { channel } };
}

export function useBoardSummary(
  environmentId: EnvironmentId | null,
  timeZone: string,
): EnvironmentQueryView<BoardSummary> {
  return useEnvironmentQuery(
    environmentId === null
      ? null
      : boardEnvironment.summary({ environmentId, input: { timeZone } }),
  );
}

export interface BoardFeedQuery extends EnvironmentQueryView<BoardFeedView> {
  readonly loadingOlder: boolean;
  readonly loadOlder: (() => Promise<"Success" | "Failure" | undefined>) | null;
}

export function useBoardFeed(target: BoardFeedTarget | null): BoardFeedQuery {
  const query = useEnvironmentQuery(target === null ? null : boardEnvironment.feed(target));
  const loadingOlder = useAtomValue(
    target === null ? FALSE_ATOM : boardEnvironment.loadingOlder(target),
  );
  const registry = useContext(RegistryContext);
  const loadOlder =
    target === null
      ? null
      : async () => {
          const result = await boardEnvironment.loadOlder(registry, target);
          return result?._tag;
        };
  return { ...query, loadingOlder, loadOlder };
}

export interface BoardAccess {
  readonly granted: boolean;
  /** True only once the host said the session may not read the board. */
  readonly denied: boolean;
}

export function useBoardAccess(environmentId: EnvironmentId | null): BoardAccess {
  const granted = useAtomValue(
    environmentId === null ? FALSE_ATOM : boardEnvironment.permissionAtom(environmentId),
  );
  const denied = useAtomValue(
    environmentId === null ? FALSE_ATOM : boardEnvironment.deniedAtom(environmentId),
  );
  return { granted, denied };
}
