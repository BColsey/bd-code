import { createFileRoute } from "@tanstack/react-router";

import { BoardPage } from "../components/board/BoardPage";
import { readBoardChannelFilter } from "../state/board";

export const Route = createFileRoute("/_chat/board")({
  validateSearch: (raw: Record<string, unknown>) => {
    const channel = readBoardChannelFilter(raw.channel);
    return {
      ...(channel === null ? {} : { channel }),
      ...(typeof raw.env === "string" && raw.env ? { env: raw.env.slice(0, 200) } : {}),
    };
  },
  component: BoardPage,
});
