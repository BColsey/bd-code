// The dev server's board seed, as an environment command (apps/server/src/bd/board/DevBoardSeed.ts).
import { BOARD_WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "~/connection/runtime";

export const boardDevSeed = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:board:dev-seed",
  tag: BOARD_WS_METHODS.devSeed,
});
