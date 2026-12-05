import { type BoardChannel, EnvironmentId } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { SidebarInset } from "~/components/ui/sidebar";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { type BoardChannelFilter, useBoardAccess, useBoardSummary } from "~/state/board";
import { BOARD_TIME_ZONE } from "./board.logic";
import { BoardFeedSection } from "./BoardFeedSection";
import { BoardSummarySection } from "./BoardSummarySection";
import { BoardEmpty, BoardNoAccess } from "./BoardState";

const NO_CHANNELS: ReadonlyArray<BoardChannel> = [];

export interface BoardSearch {
  readonly channel?: string;
  /** The environment whose board is shown; the primary one when absent. */
  readonly env?: string;
}

/** The board of one environment: its statistics, channels and workers, and the live feed. */
export function BoardPage() {
  const search = useSearch({ from: "/_chat/board" });
  const navigate = useNavigate();
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  // An environment the address names is kept while it is away: its channel means nothing on another server.
  const asked = search.env === undefined ? null : EnvironmentId.make(search.env);
  const environmentId =
    asked !== null
      ? (connected.find((environment) => environment.environmentId === asked)?.environmentId ??
        null)
      : (connected.find((environment) => environment.environmentId === primaryEnvironmentId)
          ?.environmentId ??
        connected[0]?.environmentId ??
        null);
  const channel: BoardChannelFilter = search.channel ?? null;
  const access = useBoardAccess(environmentId);
  const summary = useBoardSummary(environmentId, BOARD_TIME_ZONE);
  const select = (next: BoardSearch) =>
    void navigate({ to: "/board", search: next, replace: true });
  const pickChannel = (next: BoardChannelFilter) =>
    select({
      ...(search.env === undefined ? {} : { env: search.env }),
      ...(next === null ? {} : { channel: next }),
    });

  let content: ReactNode;
  if (environmentId === null) {
    content = (
      <BoardEmpty
        title={gt("No environment connected")}
        description={gt("Connect an environment to see its board.")}
      />
    );
  } else if (access.denied) {
    content = <BoardNoAccess scope="orchestration:read" />;
  } else {
    content = (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-rows-1 lg:overflow-hidden">
        {/* Below lg the page is one column the reader scrolls; a table must not hide in a box of its own. */}
        <div className="shrink-0 p-4 lg:min-h-0 lg:overflow-y-auto lg:border-r">
          <BoardSummarySection
            summary={summary}
            environmentId={environmentId}
            channel={channel}
            onPickChannel={pickChannel}
          />
        </div>
        <div className="flex h-[60dvh] shrink-0 flex-col p-4 lg:h-auto lg:min-h-0">
          <BoardFeedSection
            environmentId={environmentId}
            channel={channel}
            channels={summary.data?.channels.map((row) => row.channel) ?? NO_CHANNELS}
            onPickChannel={pickChannel}
          />
        </div>
      </div>
    );
  }

  return (
    <SidebarInset
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      {...workspaceAreaProps("board", 1, gt("Board"))}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt("Board breadcrumb")} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Board</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {connected.length > 1 ? (
            <Select
              value={environmentId ?? asked}
              onValueChange={(value) => {
                if (value !== null) select({ env: value });
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={gt("Environment", { $context: "a BD Code server to pick" })}
              >
                <SelectValue>
                  {connected.find((environment) => environment.environmentId === environmentId)
                    ?.label ??
                    environments.find((environment) => environment.environmentId === asked)
                      ?.label ??
                    environmentId}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connected.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </WorkspacePageHeader>
        {content}
      </div>
    </SidebarInset>
  );
}
