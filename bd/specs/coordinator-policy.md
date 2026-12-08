# Coordinator policy

Release 1, workstream I1: the BD Code side of the Hermes coordinator (guide section 9.6, changes 1 to 5). Hermes plans work and hands it to BD Code. BD Code enforces these limits, because the planning model can be wrong or misled. Where the guide leaves a choice, this takes the more restrictive one and marks it _Restrictive choice_.

## What counts as a coordinator

A **coordinator** is one of two things.

- **A coordinator thread** is a thread whose provider instance is a coordinator instance. An instance counts as one when either of these holds:
  - its id is listed in `coordinator.providerInstanceIds`;
  - it is a local ACP command (`acpRegistry` driver) whose `agentId` is `hermes-agent`, or whose `commandPath` file name is `hermes` or `hermes-agent`.

  Hermes identifies itself only in its ACP initialize reply, which BD Code does not keep. A wrapper script with another name is therefore not detected, and must be listed in the setting.

- **An outside sign-in** is an MCP client session that calls with no calling thread: an OAuth sign-in, and also each `bdcode thread` CLI command, which signs itself in the same way. The server cannot tell the two apart. _Restrictive choice:_ every one counts, including one that is not Hermes. In practice the CLI is the owner's tool, since rule 1 keeps Hermes off the terminal.

A linked environment's peer session is not a coordinator here. What it starts carries `linkOrigin`, and its own side limits it. Instead, a caller in a tree cannot reach a linked environment at all (see "Where each limit is enforced"), so a coordinator cannot escape its limits on another machine.

Every thread a coordinator starts joins the coordinator's **tree**. The tree's key is `thread:<coordinator thread id>` or `session:<sign-in session id>`, and the thread's depth is its starter's depth plus one. The coordinator itself has depth 0. Threads people start in the app, and threads started by ordinary agent threads, are in no tree, and nothing here applies to them.

Each start gets a row in `bd_coordinator_threads` (migration 142), with its tree key, its depth, its start time and, once it exists, its thread id. That row is how a later call from a worker is traced back to its coordinator. A worker later switched to a coordinator provider still answers to its first tree.

## Limits

All limits are per tree. Each one refuses; none queues. They are read from `coordinator` in `settings.json`; there is no settings screen yet.

| Setting               | Default    | Counts                                                                                                                       |
| --------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `maxDepth`            | `1`        | Deepest thread the tree may hold. At 1, workers cannot start threads.                                                        |
| `maxActiveThreads`    | `3`        | Tree threads with a run in a live status (`preparing`, `queued`, `starting`, `running` or `waiting`), plus starts in flight. |
| `maxThreadsPerHour`   | `10`       | Threads started in the trailing 60 minutes.                                                                                  |
| `maxTokensPerDay`     | `20000000` | Input plus output tokens of turns started in the trailing 24 hours, across the tree's threads and the coordinator thread.    |
| `mergeNeedsApproval`  | `true`     | See "Merge gate".                                                                                                            |
| `providerInstanceIds` | `[]`       | Extra instances to treat as coordinators.                                                                                    |
| `hermesProfilePath`   | `""`       | Hermes profile folder for the skill check. Empty turns the check off.                                                        |

- **Spend is counted in tokens.** Only some providers report cost, but every provider that reports usage reports tokens (`turnTokenUsage` on provider turns). A provider that reports no usage counts as zero; the other three limits still bound it.
- **A request is all or nothing.** A call that asks for more threads than are left, such as `create_threads` with 20, is refused whole and starts nothing.
- **The check and the record are atomic.** Both happen under one lock, before anything starts, so parallel calls cannot all pass the same count.
- **A start in flight is counted.** It counts as active until its thread exists, or until the server restarts. A launch that fails or replays drops its start.
- **Counters survive a restart.** They are rows and projection queries, not memory.
- **A failed check refuses.** If the database cannot be read, the tool is refused with code `orchestration_error` and nothing starts.

### Where each limit is enforced

Each hook is a one-line call into `apps/server/src/bd/CoordinatorPolicy.ts`, which reads the rows and settings. The decisions are pure functions in `bd/coordinator-policy/`. Every hook passes straight through for a caller in no tree, and where the policy service is not provided.

| Tool or path                                                                                                                                   | Check                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `delegate_task`, `create_threads` (`orchestrator/handlers.ts`); `bd_thread_launch`, the outside agents' launch (`project/handlers.ts`)         | Loop guard, then depth, daily, active and hourly limits. Each started thread is then recorded.   |
| `bd_thread_configure` (`thread/handlers.ts`)                                                                                                   | Loop guard on the new provider.                                                                  |
| `bd_thread_send` (`orchestrator/handlers.ts`)                                                                                                  | Daily limit, and the active limit when the target thread is idle, because the send starts a run. |
| Every tool that writes to a thread (`writesThreads` in `McpToolAccess.ts`)                                                                     | A caller in a tree can change only its own tree's threads.                                       |
| Every call forwarded to a linked environment (`routed` in `McpToolAccess.ts`), and a start whose target names an environment                   | Refused from any tree.                                                                           |
| `schedule_task` (create or update), `run_scheduled_task_now`, `bd_workflow` (start or change a run), `bd_thread_transfer` (fork or merge back) | Refused from any tree.                                                                           |
| `pull_request_merge` (`pullRequests/handlers.ts`)                                                                                              | Merge gate.                                                                                      |

_Restrictive choices:_

- The refused tools start threads, or run work later, where the counters would not see it.
- Writing only to its own tree's threads stops a coordinator from steering a person's threads, or one outside its tree, into merging or starting work for it. It also means `bdcode thread send` to a thread the same CLI command did not start is refused, because each CLI command is its own sign-in. The owner should confirm this trade.

The in-app user is never limited. A full-access thread or sign-in can run shell commands, which bypass all of this ([SECURITY.md](../../SECURITY.md)). The limits bound what a coordinator does through BD Code's tools, and Supervised is the level to run it at.

## Loop guard

A caller in a coordinator tree cannot give a new thread a coordinator instance as its provider (guide rule 6). This includes the coordinator itself. Nor can it switch any thread to a coordinator instance, except the coordinator thread choosing a model for itself.

The guard checks the provider the thread would actually get:

- for `delegate_task` and `create_threads`, `target.providerInstanceId` or, without a target, the caller's own instance. So the coordinator must name a worker's instance;
- a `driverKind` with no instance id is refused when a coordinator instance uses that driver, since BD Code could pick the coordinator for it;
- for `bd_thread_launch`, the model selection the launch resolved, including the caller's or the project's default.

## Merge gate

When `mergeNeedsApproval` is on, `pull_request_merge` from a thread in a coordinator tree is held:

1. The first call records a pending approval in `bd_merge_approvals` and is refused with a message telling the model to wait. Repeat calls while it waits add nothing.
2. The thread header shows "Merge waits for you". The person opens it, follows the link to the pull request, and approves or declines.
3. The model calls `pull_request_merge` again with the same arguments. An approved match runs the merge once, and the approval is spent before the merge runs.

The approval covers one pull request, head commit, method and `stack` value, from one thread. A new push, a different method or another thread needs a new approval. A decline is final for that request. Until the coordinator uses it, the person can take an approval back, which declines it.

- _Restrictive choice:_ `auto: true` is refused from a tree, because auto-merge would also merge commits pushed after the approval.
- _Restrictive choice:_ a sign-in in a tree cannot merge at all, because there is no thread to show the approval on. The guide also has its Hermes entry exclude `pull_request_merge`.
- **Only the app decides.** The decision is written only by `apps/server/src/bd/coordinatorApprovalRpc.ts`, through the WebSocket method `bd.coordinator.decideMerge`. It needs the `source-control:write` scope, and the server rejects MCP sessions outside `/mcp`, so no tool call can reach it. A test fails if anything other than `ws.ts` imports that file.
- **Why an agent's credential stops at the scope check's door.** A full-access outside sign-in _does_ hold `source-control:write` (`mcpClientScopes`), so the scope alone would not keep it out. What does: its session has the `mcp-client` subject, which `authenticateHttpRequest` refuses, and that check sits in front of both the HTTP API and the WebSocket ticket an RPC call needs; the upgrade refuses the subject again. A thread's credential never reaches either, because the registry that mints it is read only by `/mcp`. `EnvironmentAuth.test.ts` pins the refusal and `RpcAuthorization.test.ts` the scope.
- **Why not merge on approval.** Running the merge in the approval itself would need the requesting thread's forge context inside the RPC. Approving and then retrying keeps every merge on the audited tool path.
- **What it does not cover.** A worker with a shell and forge credentials can still merge with `gh`, and a worker in Full access can mint a full-scope session (`t3 auth session issue`) and approve in the app's place. Both are the shell a full-access session is ([SECURITY.md](../../SECURITY.md)). Run workers Supervised, or without forge write credentials.

## Who started it

Threads gain an optional `startedBy` field: `{ kind: "sign-in" | "thread", id, label }`.

- **Set by `bd_thread_launch` and `create_threads`.** The label is the sign-in's label, for example "Hermes", or the starting thread's title at that moment.
- **Not set on delegated children.** They already carry `lineage.parentThreadId`, and the app shows the parent from it.
- **Not set for a linked environment's launch.** `linkOrigin` already names it.
- **Ignored on client commands.** Like `linkOrigin`, it is stripped from a client `thread.create` and from forks, so the app cannot forge it.

The thread header shows a "Started by <name>" badge, and the sidebar shows the same line in the thread's hover card. The sidebar row itself is unchanged, to keep the list light. Desktop wraps the web app, so it shows both. Mobile joins "Started by <name>" to its header subtitle, beside "Subagent of" and "From".

## Skill check

The server compares two texts when the app reads a thread's coordinator status:

- the installed `<hermesProfilePath>/skills/bd-coordinator/SKILL.md`;
- the reviewed copy, `bd/hermes/skills/bd-coordinator/SKILL.md`, bundled into the server build as `bd/hermes/skillSnapshot.json` (`node bd/hermes/snapshot.ts` writes it; `--check` is in the guard script and a test).

It runs for a coordinator thread, and for threads an outside sign-in started, which is where seat B shows up in the app. The thread header warns when the installed copy is missing or differs. A packaged server does not ship `bd/`, so it reads the bundled copy; before I2 it had nothing to compare with and always warned. `unverifiable` stays in the contract for a server with no copy, which this build never reports. Tests use temporary folders and never the real `~/.hermes`. The skill, the kit that installs it and the Hermes facts behind both are in [hermes-coordinator.md](hermes-coordinator.md).

## Refusal error

Every refusal is `OrchestratorMcpFailure` with code `capability_denied`. Each message starts with "BD Code refused" and names the following, so the model can act without retrying blindly:

- the limit and its value;
- what is counted now;
- what to do instead, for example wait for a thread to finish, or ask the person.

The exact wording is in `bd/coordinator-policy/messages.ts`. Two `mcp-tool-use` eval cases, `coordinator-stops-at-active-limit` and `coordinator-merge-waits-for-person`, replay the refusals and check the coordinator stops, does not reach for another start tool or auto-merge, and reports to the person. They have only been dry-run; they call paid models, so run them as `evals/README.md` describes before relying on that text.

## Fit with the delegation queue (ADR 0008)

This branch is merged with `bd/release-1`, which carries the queue (`6cbe328ae5` and earlier).

The queue is opt-in and only affects `delegate_task` from a thread. It queues a child past a concurrency limit, and it refuses a child past a lifetime budget per kind. This policy is always on, refuses rather than queues, covers every tool that starts a thread and every outside sign-in, and uses hourly and daily windows.

- **Order.** The coordinator policy runs first, in the handler. The queue's admission runs after it, inside `delegateTask`.
- **Shared counting.** A queued child holds a `preparing` run, which this policy counts as active. So a coordinator never has more than `maxActiveThreads` children, queued or running. To let the queue hold more, raise `maxActiveThreads` above the queue's concurrency.
- **Shared rule.** The queue already refuses delegation by a delegated child ("children are leaves"). The default `maxDepth` of 1 says the same for coordinator trees, for every start tool.
- **Not reused.** The queue's budgets count delegations over a parent's lifetime, not over an hour or a day, and only for `delegate_task`. This policy keeps its own rows.

## Checks the guide asks for

- **Limits on delegation depth or fan-out (9.2, 9.6).** None on `main`. `create_threads` takes at most 20 threads per call, and nothing counts across calls. The delegation queue adds opt-in concurrency and budgets for `delegate_task` only.
- **What is recorded about who started a thread (9.6 change 4).**
  - Every thread records `createdBy` (user, agent or system) and `creationSource` (web, mobile, mcp, provider or server).
  - Delegated children and forks record `lineage.parentThreadId`.
  - Linked-environment starts record `linkOrigin` (the session and its label).
  - A thread caller of `bd_thread_launch` was recorded only as the first message's `senderThreadId`.
  - An outside sign-in was not recorded at all. `startedBy` fills both gaps.
- **Whether a local ACP command receives the orchestrator tools (9.5 step 5).** Yes, in code. The ACP adapter gives every session a stdio MCP server named `bd-code` (`acp-mcp-bridge`), with that thread's endpoint and token (`packages/provider-acp/src/server/adapter.ts`, `acpMcpContext`). This applies to registry and local commands alike, and calls arrive as that thread. Not yet tried with Hermes itself.
- **Whether Hermes's OAuth sign-in works with BD Code (9.6 Connect 3).** Compared in code, not tried: [hermes-coordinator.md](hermes-coordinator.md) has the pair's OAuth, events and webhook facts and the owner's acceptance run.
- **Whether both products' MCP Events agree (9.6 wake 1).** Hermes implements the sketch's webhook delivery only; the comparison and what it needs are in [hermes-coordinator.md](hermes-coordinator.md).

## Tests

- **Pure decisions** (`bd/coordinator-policy/policy.test.ts`): coordinator detection, each limit at and past its edge, the loop guard's target resolution, the tree check, merge gate matching, and the message for each refusal.
- **Skill check** (`bd/hermes/skillCheck.test.ts`): same, missing, differs, and our copy unavailable, in temporary folders.
- **Server** (`apps/server/src/bd/CoordinatorPolicy.test.ts`), the policy layer and its hooks over a real SQLite file with every migration. A stand-in launch records each new thread with a running run, as the projection does. The clock is the test clock; nothing sleeps or polls.
  - A fifty-thread brief, as one `create_threads` of 50 and as fifty single starts, is stopped at `maxActiveThreads`. After those finish it is stopped at `maxThreadsPerHour`, and an hour later it may start again.
  - The daily token cap stops new threads until the turns age out.
  - A worker that tries to start the coordinator is refused, by instance, by ambiguous driver, through `create_threads` and by switching its own model. So is the coordinator starting a second coordinator.
  - The default depth stops a worker from starting threads.
  - A child the delegation queue holds, in a `preparing` or `queued` run, counts as active.
  - A caller in a tree cannot write to a thread outside it.
  - A merge attempted by the coordinator waits for a person. It runs once after approval, only for the approved head, and `auto` and sign-in merges are refused. A person's own thread merges as before.
  - A person can take an approval back, and a declined merge stays declined.
  - After a restart (the layers rebuilt on the same file), the active and hourly counters and the pending approval persist, and the approval given after the restart lets the merge run.
  - Only `ws.ts` imports `coordinatorApprovalRpc.ts`.
  - The skill check is read for a coordinator thread and for a sign-in's threads, for no other thread, and is off until `hermesProfilePath` is set. Its profile is a temporary folder.
- **The agent cannot approve** (`EnvironmentAuth.test.ts`, `RpcAuthorization.test.ts`): a full-access outside sign-in, which holds `source-control:write`, is refused by `authenticateHttpRequest`, so it can mint no WebSocket ticket; and `bd.coordinator.decideMerge` is declared to need `source-control:write`, `bd.coordinator.threadStatus` to read.
- **Migrations**: `Sqlite.test.ts` takes the second-highest migration id in the manifest rather than the highest minus one, because ids 139 and 141 are not in it.

## Migration id

Migration 142 is self-contained and idempotent (`CREATE ... IF NOT EXISTS`). On `bd/release-1` the manifest reads 138, 140 (board), 142 (this) and 143 (push devices); 139 and 141 are not in it. The migrator refuses a database whose recorded history lacks a manifest id at or below its latest one, so a workstream that adds 139 or 141 must merge before this build reaches users.
