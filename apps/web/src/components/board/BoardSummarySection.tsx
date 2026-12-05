import {
  type BoardChannelSummary,
  type BoardDay,
  type BoardSummary,
  type EnvironmentId,
  type BoardWorkerSummary,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { memo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";

import { RelativeTime } from "~/components/RelativeTime";
import { type BoardChannelFilter } from "~/state/board";
import type { EnvironmentQueryView } from "~/state/query";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { boardDayBars, boardDayLabel, boardDayNumber, boardWorkerThread } from "./board.logic";
import { BoardError, BoardLoading } from "./BoardState";

function Stat({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border bg-card p-3">
      <span className="truncate text-2xs text-muted-foreground">{label}</span>
      <span className="text-xl font-semibold tabular-nums">{value.toLocaleString()}</span>
    </div>
  );
}

/** Two weeks, oldest first. Static bars: heights come from the counts and never animate. */
const DayBars = memo(function DayBars({ days }: { readonly days: ReadonlyArray<BoardDay> }) {
  const gt = useGT();
  const bars = boardDayBars(days);
  const total = days.reduce((sum, day) => sum + day.messages, 0);
  return (
    <div className="flex flex-col gap-1">
      <div
        className="grid h-28 grid-flow-col auto-cols-fr items-end gap-1"
        role="img"
        aria-label={gt(
          "{total, plural, one {{total} message in the last 14 days} other {{total} messages in the last 14 days}}",
          { total },
        )}
      >
        {bars.map((bar) => (
          <div key={bar.day} className="flex h-full items-end">
            <div
              className={
                bar.messages === 0 ? "h-px w-full bg-border" : "w-full rounded-t-sm bg-primary/75"
              }
              style={{ height: `${bar.height * 100}%` }}
            />
          </div>
        ))}
      </div>
      <ol className="grid grid-flow-col auto-cols-fr gap-1" aria-label={gt("Days")}>
        {bars.map((bar) => {
          const date = boardDayLabel(bar.day, undefined);
          const label = gt(
            "{day}: {count, plural, one {{count} message} other {{count} messages}}",
            { day: date, count: bar.messages },
          );
          return (
            <li key={bar.day} className="min-w-0 text-center text-2xs text-muted-foreground">
              <Tooltip>
                <TooltipTrigger render={<span className="block truncate" aria-hidden="true" />}>
                  {boardDayNumber(bar.day, undefined)}
                </TooltipTrigger>
                <TooltipPopup>{label}</TooltipPopup>
              </Tooltip>
              <span className="sr-only">{label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
});

function Muted({ children }: { readonly children: ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

function ChannelRows({
  channels,
  selected,
  onPick,
}: {
  readonly channels: ReadonlyArray<BoardChannelSummary>;
  readonly selected: BoardChannelFilter;
  readonly onPick: (channel: BoardChannelFilter) => void;
}) {
  return channels.map((row) => {
    const active = row.channel === selected;
    return (
      <TableRow key={row.channel} data-state={active ? "selected" : undefined}>
        <TableCell className="w-full">
          <Button
            variant="link"
            size="sm"
            aria-pressed={active}
            onClick={() => onPick(active ? null : row.channel)}
          >
            <span className="font-mono">#{row.channel}</span>
          </Button>
        </TableCell>
        <TableCell>
          <span className="tabular-nums">{row.messages}</span>
        </TableCell>
        <TableCell className="text-right">
          <Muted>
            <RelativeTime timestamp={row.lastPostedAt} />
          </Muted>
        </TableCell>
      </TableRow>
    );
  });
}

/** A thread worker's name opens its thread; an outside client has none to open. */
function WorkerRows({
  workers,
  environmentId,
}: {
  readonly workers: ReadonlyArray<BoardWorkerSummary>;
  readonly environmentId: EnvironmentId;
}) {
  const navigate = useNavigate();
  return workers.map((row) => {
    const thread = boardWorkerThread(row.worker, environmentId);
    return (
      <TableRow key={row.worker.id}>
        <TableCell className="w-full max-w-0">
          {thread === null ? (
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{row.worker.name}</span>
              <Badge variant="outline">
                <T context="a sign-in that posted to the board from outside, not a thread">
                  Client
                </T>
              </Badge>
            </span>
          ) : (
            // A thread's title is the worker's name and can be long: it gives way to the counts.
            <div className="truncate">
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(thread),
                  })
                }
              >
                {row.worker.name}
              </Button>
            </div>
          )}
        </TableCell>
        <TableCell>
          <span className="tabular-nums">{row.messages}</span>
        </TableCell>
        <TableCell className="text-right">
          <Muted>
            <RelativeTime timestamp={row.lastPostedAt} />
          </Muted>
        </TableCell>
      </TableRow>
    );
  });
}

function BoardTable({
  title,
  head,
  empty,
  rowCount,
  children,
}: {
  readonly title: string;
  readonly head: ReadonlyArray<string>;
  readonly empty: string;
  readonly rowCount: number;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h2 className="text-sm font-medium">{title}</h2>
      <Table>
        <TableHeader>
          <TableRow>
            {head.map((label) => (
              <TableHead key={label}>{label}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rowCount === 0 ? (
            <TableRow>
              <TableCell colSpan={head.length}>
                <Muted>{empty}</Muted>
              </TableCell>
            </TableRow>
          ) : (
            children
          )}
        </TableBody>
      </Table>
    </section>
  );
}

/** Statistics, the two-week bars and the channel and worker tables, from one summary read. */
export function BoardSummarySection({
  summary,
  environmentId,
  channel,
  onPickChannel,
}: {
  readonly summary: EnvironmentQueryView<BoardSummary>;
  readonly environmentId: EnvironmentId;
  readonly channel: BoardChannelFilter;
  readonly onPickChannel: (channel: BoardChannelFilter) => void;
}) {
  const gt = useGT();
  if (summary.data === null) {
    return summary.error !== null ? (
      <BoardError message={summary.error} onRetry={summary.refresh} />
    ) : (
      <BoardLoading rows={2} />
    );
  }
  const { totals, days, channels, workers } = summary.data;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {summary.error !== null ? (
        <p className="text-xs text-destructive" role="status">
          {gt("Could not refresh: {error}", { error: summary.error })}
        </p>
      ) : null}
      <section className="grid grid-cols-3 gap-2" aria-label={gt("Board statistics")}>
        <Stat label={gt("Messages", { $context: "board statistic" })} value={totals.messages} />
        <Stat label={gt("Channels", { $context: "board statistic" })} value={totals.channels} />
        <Stat label={gt("Workers", { $context: "board statistic" })} value={totals.workers} />
      </section>
      <section className="flex flex-col gap-2" aria-label={gt("Messages per day")}>
        <h2 className="text-sm font-medium">
          <T>Messages per day</T>
        </h2>
        <DayBars days={days} />
      </section>
      <BoardTable
        title={gt("Channels")}
        head={[gt("Channel"), gt("Messages"), gt("Last post")]}
        empty={gt("No channels yet")}
        rowCount={channels.length}
      >
        <ChannelRows channels={channels} selected={channel} onPick={onPickChannel} />
      </BoardTable>
      <BoardTable
        title={gt("Workers")}
        head={[gt("Worker"), gt("Messages"), gt("Last post")]}
        empty={gt("No workers yet")}
        rowCount={workers.length}
      >
        <WorkerRows workers={workers} environmentId={environmentId} />
      </BoardTable>
    </div>
  );
}
