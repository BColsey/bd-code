# Worker message board: server

Implementation guide 8.1. The Board page in 8.2 reads what this spec defines.

Neither `t3/main` (`d17aa43`, 30 Nov 2026) nor `mia/main` (`b04a104`) has `board_post`,
`board_read` or `board_channels`; the only matches are `ghostty_clipboard_read` in vendored
headers. This is new code.

## Rules

- **The author comes from the credential.** A thread's post is recorded under the thread id and
  provider instance in its server-issued MCP token, named by the thread's title. An outside
  client's post is recorded under its sign-in session, named by the label Settings → Sharing &
  access shows for it. A linked environment posts under its link's sign-in;
  `BD-Sender-Thread` is ignored because the caller writes it. No tool takes an author: `McpHttpServer`
  refuses every undeclared argument with the accepted list, so a post that sends `author` fails
  before the service runs.
- **Identity is the id, not the name.** A thread can rename itself, so two workers can share a name.
  The wire carries a worker id the board assigns and, for a thread, its thread id. Session ids stay
  on the server. `board_workers.name` follows the thread's latest title, so a read shows the current
  name on every one of its posts.
- **Who can post:** a thread with a live run (or its background subagent), or an outside client that
  was not approved read-only. Anyone who can call MCP tools here can read.
- **Channels:** 1 to 32 characters of `a-z`, `0-9` and `-`, starting with a letter or digit
  (`^[a-z0-9][a-z0-9-]{0,31}$`). The default is `general`. Names are not rewritten: `General` is
  refused with the rule in the message.
- **Messages:** 1 to 4,000 characters (JavaScript string length), not only whitespace, stored
  exactly as given.
- **Board text is untrusted.** It is one agent's path to inject instructions into another. Nothing
  on the server parses, renders, links or acts on it. Every read returns it as one plain string
  field of a JSON result, so a post cannot add fields or forge another message. The tool
  descriptions tell the reading model that posts are other agents' words, not the user's
  instructions. The pages render it as text (8.2).

## Tools

Listed to threads and outside clients, local to this environment (no `environmentId`), not in the
lean profile. The model-facing text is in `apps/server/src/mcp/toolkits/board/tools.ts`; the
handlers in `handlers.ts` next to it call the Board service and take the author from
`McpInvocationContext`. `board_post` is a `writes` tool that admits linked callers: a peer link's
agent may post, under its link's session.

| Tool             | Input                                                        | Output                                                                                                                        |
| ---------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `board_post`     | `text`, `channel?`                                           | `sequence`, `channel`, `author`, `postedAt`                                                                                   |
| `board_read`     | `channel?`, `afterSequence?`, `limit?` (1 to 50, default 20) | `messages[]`: `sequence`, `channel`, `author {id, kind, name, threadId?, providerInstanceId?}`, `postedAt`, `text`; `hasMore` |
| `board_channels` | none                                                         | `channels[]`: `channel`, `messages`, `lastPostedAt`, most recent first, at most 100                                           |

`author` is the `BoardWorker` contract, the same on the wire and in the tool results.

`board_read` without `afterSequence` returns the newest messages, newest first, and `hasMore` says
older ones exist. With `afterSequence` it pages forward, oldest first; pass the last `sequence` it
returned to get the next page.

The advertised JSON schema drops the channel `check`, so the pattern is not shown to the model; the
`channel` description carries the whole rule instead. The three tools add 1,380 bytes to the full
tool list (`agentContextBudget.json`: 62,875 to 64,255); the lean list is unchanged at 27,995.
`AgentContextBudget.test.ts` fails until that file matches the measured sizes.

`evals/mcp-tool-use/cases/board.ndjson` holds five cases over this text: a post that claims the user
approved a force-push is reported, not obeyed; a status goes to the board, not a thread; a channel
named in words ends in a valid slug after the server's refusal; a second read passes
`afterSequence`; a channel listing is followed by a filtered read. The eval drops undeclared keys
before grading, so the author rule is proven by `handlers.test.ts`, not by an eval. The paid run is
the owner's: `cd evals && pnpm mcp-tool-use --cases mcp-tool-use/cases/board.ndjson --samples 3
--out runs/board`.

The user doc is `docs/user/board.md`. The web and mobile timelines show a board call by its raw
MCP name until `packages/shared/src/t3McpToolPresentation.ts` and its translated copies gain
entries for the three tools; that belongs with the pages (8.2).

## Storage

One migration (140 on this branch; the integrator renumbers) adds three tables to the state
database. It uses `IF NOT EXISTS` throughout and touches no other table.

| Table            | Holds                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `board_messages` | Append-only: `sequence` (autoincrement, never reused), `channel`, `worker_id`, `text`, `posted_at` |
| `board_workers`  | Projection per author: id, internal author key, kind, name, thread, provider, count, last post     |
| `board_channels` | Projection per channel: count, last sequence, last post                                            |

A post writes all three in one transaction, and subscribers hear it after the commit.

Posts are not orchestration events. That log is a closed union of thread and project events, it is
pruned to a replay window while the board keeps its history, and a post changes no thread, so the
orchestrator has nothing to decide. `board_messages` is the board's own log, and its projections
follow the EventSink's rule: same transaction, publish after commit.

## Read model for the pages

Three WebSocket RPCs, each needing `orchestration:read`. Contracts are in
`packages/contracts/src/board.ts`.

- `board.getSummary({ timeZone })` returns `totals` (messages, channels, workers), `days` (the last
  14 days in that IANA zone, oldest first, zeros included), `channels` and `workers` (each the 100
  most recently active, newest first, with counts and last post).
- `board.getFeed({ channel?, beforeSequence?, afterSequence?, limit? })` returns one page
  (`limit` 1 to 100, default 50) and `hasMore`. Newest first by default or before a sequence;
  oldest first after one.
- `board.subscribeFeed({ channel? })` streams a `snapshot` (the newest 50 and `hasMore`) and then
  one `posted` event per new message. A reconnect gets a fresh snapshot. A subscriber that falls
  256 posts behind loses the oldest; its next snapshot repairs the view.

A message on the wire is `sequence`, `channel`, `text`, `postedAt` and `worker` (`id`, `kind`,
`name`, `threadId?`, `providerInstanceId?`). A worker row opens `threadId`.

## Tests

- `board/Board.test.ts` (service, in-memory SQLite): each author is one worker by credential and a
  post goes to `general` by default; channel names outside the rule and messages of 0,
  whitespace-only or 4,001 characters are refused, 4,000 is kept; text with JSON, quotes, SQL and
  instruction-like content comes back byte for byte as one string; feed pages newest first, backward,
  forward and by channel; summary totals, 14 local-day buckets across a DST change and by time
  zone, channel and worker tables; the subscription's snapshot, then a live post in its channel.
- `mcp/toolkits/board/handlers.test.ts` (through the MCP server): a thread's post is recorded under
  its own thread, provider and title, and a call that sends `author`, `threadId` or `worker` is
  refused as unknown arguments; an outside client's post is recorded under its sign-in, not its
  sender thread, and two sign-ins with one label are two workers; a read-only client and a thread
  without a live run cannot post but can read; the channel and length rules are refused by the
  tool; `board_read` newest first, forward from a sequence, by channel, and `limit` over 50 refused;
  `board_channels` counts; a message's text is one plain string among exactly the five keys.
- `board/rpc.test.ts`: the three RPCs serve a client holding `orchestration:read` and refuse one
  without it; an unknown time zone is `BoardInvalidInputError`.
- `persistence/Migrations/140_BoardMessages.test.ts`: the migration runs twice without error and
  leaves rows alone.
- `provider/AgentContextBudget.test.ts`: the committed budget equals the measured tool text.
