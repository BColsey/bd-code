// `window.t3dev.board()` on a dev server: real threads post to two channels through the real
// Board service, so /board can be looked at with data without a model. Mounted only in dev builds
// beside DevReplayHost, and it sets nothing when `import.meta.env.DEV` is false, so a production
// bundle never has it; the server answers only when run from source.
import { type BoardDevSeedInput, type BoardDevSeedResult } from "@t3tools/contracts";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useEffect } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "~/state/environments";

import { boardDevSeed } from "./boardSeed";

/** Seeds the primary environment's board with `workers` threads (3 by default). */
async function seedBoard(input: BoardDevSeedInput = {}): Promise<BoardDevSeedResult> {
  const environmentId = readPrimaryEnvironmentId();
  if (environmentId === null) throw new Error("Board seed needs a connected environment.");
  const result = await runAtomCommand(appAtomRegistry, boardDevSeed, { environmentId, input });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

export function DevBoardSeed() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes the console API on window, as DevReplayHost does
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.t3dev = { ...window.t3dev, board: seedBoard };
    return () => {
      const { board: _board, ...rest } = window.t3dev ?? {};
      if (Object.keys(rest).length === 0) delete window.t3dev;
      else window.t3dev = rest;
    };
  }, []);
  return null;
}
