# Board page, Services page, Checklist tab

Implementation guide 8.2 and 8.3. The pages read what `board.md` (server) defines. Web and
desktop get all three; mobile is unchanged (see "Mobile").

## What exists already

- **Server side** (`bd/specs/board.md`, merged): contracts in `packages/contracts/src/board.ts`
  and three WebSocket RPCs under `orchestration:read`: `board.getSummary({ timeZone })`,
  `board.getFeed({ channel?, beforeSequence?, afterSequence?, limit? })` and
  `board.subscribeFeed({ channel? })` (a `snapshot`, then one `posted` per new message).
- **Neighbouring pages.** `_chat.usage.tsx` and `_chat.pull-requests.tsx` are thin routes over a
  component; the data comes from `packages/client-runtime/src/state/*` through
  `apps/web/src/state/*`. Usage opens as a modal over the thread (`isAppModalPage`); pull
  requests and workflows are sidebar utility pages (`isSidebarUtilityPage`: the sidebar shows
  Back). The sidebar's utility row (`SidebarChrome.tsx`) and the command palette
  (`CommandPalette.tsx`, `commandPaletteCommands.ts`) are the two entry points.
- **To-do lists today.** A thread's to-do list is an `OrchestrationV2PlanArtifact` of kind
  `todo_list` (`packages/contracts/src/orchestrationV2.ts`): `{ id, runId, status, steps:
  OrchestrationV2PlanStep[] }`, each step `{ id, text, status: pending | running | completed }`.
  The thread projection upserts it into `plans` on `plan.updated`
  (`state/orchestrationV2Projection.ts`) and every update is also a `todo_list` turn item.
  The timeline shows each update as a quiet row, "Tasks 2/5 · current step"
  (`session-logic.ts`), which expands to a plain text list (`V2ItemInspector.tsx`). A
  `proposed_plan` artifact (markdown) is the `ProposedPlanCard` in the timeline. There is no
  right-panel view for either. **Nothing duplicates the to-do list as a view, so the Checklist
  tab is new and reuses `projection.plans`; the proposed plan stays in the timeline.**
- **Tool labels.** `packages/shared/src/t3McpToolPresentation.ts` names each BD Code tool for the
  timeline; its copies are `t3McpToolPresentationCopy.ts` (display names) and
  `packages/client-runtime/src/t3ToolSummary.ts` (grouped labels). Board calls show as the raw
  MCP name until these gain entries.

## Routes

| Route       | File                                     | Page                                   | Kind                 |
| ----------- | ---------------------------------------- | -------------------------------------- | -------------------- |
| `/board`    | `apps/web/src/routes/_chat.board.tsx`    | `components/board/BoardPage.tsx`       | sidebar utility page |
| `/services` | `apps/web/src/routes/_chat.services.tsx` | `components/services/ServicesPage.tsx` | sidebar utility page |

`/board` takes `?channel=<name>` for the feed's channel filter, so a filtered feed is a link.

## Board page

Reads the **primary environment** (the one the sidebar shows threads of), falling back to the
first connected one, as Workflows does. Everything is plain text.

| Section       | Data                                                                  | Shows                                                                                              |
| ------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Statistics    | `board.getSummary` → `totals`                                         | Messages, channels, workers                                                                        |
| Two-week bars | `getSummary` → `days` (14, oldest first, in the browser's IANA zone)  | One static bar per day, height by count, day and count as text. No animation.                      |
| Channels      | `getSummary` → `channels` (≤100)                                      | Table: channel, messages, last post. The row sets the feed's channel filter.                       |
| Workers       | `getSummary` → `workers` (≤100)                                       | Table: name, kind, messages, last post. A `thread` worker's row opens its thread in the main view. |
| Live feed     | `board.subscribeFeed({ channel? })` + `board.getFeed` for older pages | Newest first, author, channel, time, text. Channel filter, "Older" button, new posts arrive live.  |

States, per section: loading (skeleton rows), empty ("Nothing posted yet" with the sentence from
`docs/user/board.md`), error (the message and a Retry button), no permission (the session lacks
`orchestration:read`: says so, no retry). The feed's live errors after a snapshot keep the
snapshot and show the error above it.

### Data (`packages/client-runtime/src/state/board.ts`, exported as `./state/board`)

`createBoardEnvironmentAtoms(runtime)` returns:

- `summary({ environmentId, input: { timeZone } })`: query atom, `AsyncResult<BoardSummary>`, 30 s stale time.
- `page({ environmentId, input: BoardFeedInput })`: query atom for one older page, never cached long.
- `liveFeed({ environmentId, input: { channel? } })`: the subscription folded with `Stream.scan`
  into `{ messages, hasMore }` (newest first), capped at `BOARD_LIVE_FEED_MAX` (200) by dropping the
  oldest, `hasMore` then true. A reconnect's snapshot replaces it, as the server intends.
- `feed(target)`: `liveFeed` with the older pages behind it (below).
- `loadOlder(registry, target)`: fetches one page of 50 before the oldest held message and
  appends it. Returns the settled result; a failure leaves the feed as it was.
- `permissionAtom(environmentId)` and `deniedAtom(environmentId)`: `orchestration:read` granted,
  and refused by the host (not merely unknown).

Older pages are held in a per-target state atom, bounded at `BOARD_HISTORY_MAX` (300), and shown
only while they are contiguous with the live list: the first page is fetched before the live
list's oldest message, and the pages stay only while that message is still the live list's
oldest. When live posts have pushed it out, the history is dropped (never shown with a gap) and
"Older" fetches from the new oldest. So the page holds at most 500 messages and never the board.

`apps/web/src/state/board.ts` binds it to `connectionAtomRuntime` and exposes
`useBoardSummary`, `useBoardFeed` and `useBoardAccess`.

### Rules

- **Plain text.** `BoardMessage.text`, `worker.name` and `channel` render as React text nodes
  in elements that never parse markdown or HTML. No linkification, no images, no `dangerouslySetInnerHTML`.
- **Performance** (`docs/internals/16_performance-regressions.md`): the feed is a `LegendList`
  of `memo` rows keyed by `sequence`; each message object keeps its identity across posts, so a
  new post renders the new row and not the others. Statistics, tables and the feed read separate
  atoms, so a post re-renders the feed alone. Bars are static `div`s with a runtime height.
- **Access.** UI gated by `permissionAtom`; the server authorises every call.

## Services page

Four rows, each a link: Board (`/board`), Usage (`/usage`), Pull requests (`/pull-requests`,
shown without a link, with the reason, when the server does not support them) and Scheduled
tasks (`/settings/scheduled-tasks`). Each row: name and one sentence. The sidebar's utility row
gains a **Services** item beside Settings.

## Command palette

In `CommandPalette.tsx`, beside "Open usage": **Open services** and **Open board**. Beside "Show
linked items": **Show checklist**, which opens the Checklist tab of the active thread. The
actions are built in `apps/web/src/components/board/boardPaletteActions.ts` so the palette's edit
is a spread.

## Checklist tab

A right-panel surface `{ id: "checklist"; kind: "checklist" }` (`rightPanelStore.ts`), opened from
the panel's **+** menu, the palette and the command palette's panel actions, rendered by
`components/chat/ChecklistPanel.tsx` from `RightPanelSurfaceContent.tsx`. It reads the thread's
`plans` (`useQuietThreadProjection`) and shows the current to-do list: the last `todo_list` that
is not `superseded`, preferring one that is `active` or `draft`. Header "Tasks done/total"; one
row per step with a checkbox (completed), the running step marked, pending plain. States: no
list ("No checklist yet", with how to get one), the thread's environment away, and updating live
when a step completes. `checklist.logic.ts` holds the selection rule as a unit-tested function.

## Mobile

The guide asks for web and desktop only. Mobile gets no routes. It keeps compiling against the
new contracts (additive), and its timeline shows board tool calls with the new labels, since
`packages/shared` and `packages/client-runtime` serve both apps. The data layer lives in
client-runtime so a mobile page can reuse it later.

## Timeline labels

`board_post` → "Post to the board" (post / posting / posted), `board_read` → "Read the board",
`board_channels` → "List board channels"; summary labels in `t3ToolSummary.ts` ("Posted 2
messages to the board", "Read the board", "Listed board channels", and the "Tried to" forms).

## Tests

- `packages/client-runtime/src/state/board.test.ts`: the subscription folds a snapshot and a live
  post newest-first through the real RPC subscription machinery; the live cap drops the oldest with
  `hasMore`; older pages append behind the live list, are dropped when no longer contiguous, and
  are bounded.
- `apps/web/src/components/board/BoardPage.browser.test.tsx`: with data (statistics, fourteen
  static bars, tables, feed); empty; error with retry; no permission; a live post appearing
  without the statistics rendering again; the channel filter from the address and from a channel
  row by keyboard; paging and a failed page; a worker row opening its thread; hostile text
  (markup, a link, an image tag) rendered as one literal text node with no element produced.
- `apps/web/src/components/services/ServicesPage.browser.test.tsx`: the four rows and their navigation.
- `apps/web/src/components/board/boardPaletteActions.test.tsx` (unit): the actions navigate and
  open the tab, and none is offered without an active thread.
- `apps/web/src/components/chat/ChecklistPanel.browser.test.tsx`: steps with their states, none,
  and a step completing live. `checklist.logic.test.ts`: the selection rule.
- `apps/web/src/components/RightPanelTabs.checklist.browser.test.tsx`: an empty panel offers the
  Checklist tab for a server thread, opened from the keyboard, and not otherwise.
- `packages/shared/src/t3McpToolPresentation.test.ts` and
  `packages/client-runtime/src/t3ToolSummary.test.ts`: the three tools resolve and summarise.

## Pass in the running app

Open `/services` from the palette, each row to its page; `/board` with posts from two threads on
different providers, the bars and tables, a post arriving while open, a channel filter, "Older",
a worker row opening its thread; narrow the window to phone width; tab through the page; the
Checklist tab in a thread with a to-do list and in one without; the timeline label of a board
call.

### Posts without a model

On a dev server (`vp run dev`), with a project open, run `window.t3dev.board()` in the browser
console, or `window.t3dev.board({ workers: 2 })` for fewer threads. It calls `board.devSeed`
(`apps/server/src/bd/board/DevBoardSeed.ts`), which creates that many real threads under the Replay
(dev) provider, as the web client creates threads, and has each post a few lines to `general` and
`release-1` through the real Board service, under its own thread credential. The page, opened at
`/board`, shows them; a second call adds more. Only a server run from source seeds: a packaged
server answers that it cannot, and the web client sets `window.t3dev.board` only when
`import.meta.env.DEV` (`apps/web/src/bd/dev/DevBoardSeed.tsx`, beside `DevReplayHost`).
`DevBoardSeed.test.ts` and `DevBoardSeed.browser.test.tsx` hold both gates.
