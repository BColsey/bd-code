import { LegendList } from "@legendapp/list/react";
import { type BoardChannel, type BoardMessage, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { memo, useState } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { boardFeedTarget, useBoardFeed, type BoardChannelFilter } from "~/state/board";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { boardChannelOptions } from "./board.logic";
import { BoardEmpty, BoardError, BoardLoading } from "./BoardState";

/** A Select value that is never a channel name: channel names allow only letters, digits and `-`. */
const ALL_CHANNELS = "*";

/**
 * One post. Board text is untrusted: the name, the channel and the text are text nodes in
 * elements that parse nothing, so markup, links and image tags show as the characters posted.
 */
const BoardMessageRow = memo(function BoardMessageRow({
  message,
}: {
  readonly message: BoardMessage;
}) {
  return (
    <article
      data-board-sequence={message.sequence}
      className="flex flex-col gap-1 border-b border-border/60 px-3 py-2"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{message.worker.name}</span>
        <span className="font-mono">#{message.channel}</span>
        <RelativeTime timestamp={message.postedAt} />
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{message.text}</p>
    </article>
  );
});

function FeedHeader({
  channel,
  channels,
  shown,
  onPickChannel,
}: {
  readonly channel: BoardChannelFilter;
  readonly channels: ReadonlyArray<BoardChannel>;
  readonly shown: number | null;
  readonly onPickChannel: (channel: BoardChannelFilter) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="text-sm font-medium">
        <T>Feed</T>
      </h2>
      <Select
        value={channel ?? ALL_CHANNELS}
        onValueChange={(value) => onPickChannel(value === ALL_CHANNELS ? null : value)}
      >
        <SelectTrigger size="sm" aria-label={gt("Channel filter")}>
          <SelectValue>{channel === null ? gt("All channels") : `#${channel}`}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value={ALL_CHANNELS}>{gt("All channels")}</SelectItem>
          {boardChannelOptions(channels, channel).map((option) => (
            <SelectItem key={option} value={option}>
              #{option}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {shown === null ? null : (
        <span className="ml-auto text-xs text-muted-foreground">
          {gt("{count, plural, one {{count} message} other {{count} messages}}", { count: shown })}
        </span>
      )}
    </div>
  );
}

/** The live feed: newest first, one page behind it on demand, new posts arriving as they are posted. */
export function BoardFeedSection({
  environmentId,
  channel,
  channels,
  onPickChannel,
}: {
  readonly environmentId: EnvironmentId;
  readonly channel: BoardChannelFilter;
  readonly channels: ReadonlyArray<BoardChannel>;
  readonly onPickChannel: (channel: BoardChannelFilter) => void;
}) {
  const gt = useGT();
  const target = boardFeedTarget(environmentId, channel);
  const feed = useBoardFeed(target);
  const [olderError, setOlderError] = useState<string | null>(null);
  const loadOlder = feed.loadOlder;
  const header = (
    <FeedHeader
      channel={channel}
      channels={channels}
      shown={feed.data?.messages.length ?? null}
      onPickChannel={onPickChannel}
    />
  );
  if (feed.data === null) {
    return (
      <div className="flex flex-col gap-3">
        {header}
        {feed.error !== null ? (
          <BoardError message={feed.error} onRetry={feed.refresh} />
        ) : (
          <BoardLoading rows={5} />
        )}
      </div>
    );
  }
  const messages = feed.data.messages;
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {header}
      {feed.error !== null ? (
        <p className="text-xs text-destructive" role="status">
          {gt("Live updates paused: {error}", { error: feed.error })}{" "}
          <Button variant="link" size="sm" onClick={feed.refresh}>
            <T>Retry</T>
          </Button>
        </p>
      ) : null}
      {messages.length === 0 ? (
        <BoardEmpty
          title={gt("Nothing posted yet")}
          description={
            channel === null ? (
              <T>
                Ask an agent in any thread to post what it is working on. Other threads read it
                here.
              </T>
            ) : (
              gt("Nothing has been posted to #{channel} yet.", { channel })
            )
          }
        />
      ) : (
        <div aria-label={gt("Board feed")} className="flex min-h-0 flex-1 flex-col">
          <LegendList<BoardMessage>
            data={messages}
            keyExtractor={(message) => String(message.sequence)}
            renderItem={({ item }) => <BoardMessageRow message={item} />}
            estimatedItemSize={64}
            drawDistance={400}
            recycleItems={false}
            className="min-h-0 flex-1 overscroll-contain"
          />
        </div>
      )}
      {messages.length === 0 ? null : (
        <footer className="flex min-h-9 items-center justify-center gap-2 border-t border-border/60 py-1.5">
          {feed.data.hasMore ? (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={feed.loadingOlder}
                aria-busy={feed.loadingOlder}
                onClick={() => {
                  setOlderError(null);
                  void loadOlder?.().then((outcome) => {
                    if (outcome === "Failure")
                      setOlderError(gt("Older messages could not be loaded."));
                  });
                }}
              >
                <T context="button, loads the page of messages before the oldest shown">Older</T>
              </Button>
              {olderError === null ? null : (
                <span className="text-xs text-destructive" role="status">
                  {olderError}
                </span>
              )}
            </>
          ) : (
            <span className="text-xs text-muted-foreground">
              <T>Start of the board</T>
            </span>
          )}
        </footer>
      )}
    </div>
  );
}
