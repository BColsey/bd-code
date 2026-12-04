# Coordinator policy

Release 1, workstream I1: the BD Code side of the Hermes coordinator (guide section 9.6, changes 1 to 5). Hermes plans work and hands it to BD Code. BD Code enforces these limits, because the planning model can be wrong or misled. Where the guide leaves a choice, this takes the more restrictive one and says so.

## What counts as a coordinator

A **coordinator** is one of two things.

- **A coordinator thread** is a thread whose provider instance is a coordinator instance. An instance counts as one when either of these holds:
  - its id is listed in `coordinator.providerInstanceIds`;
  - it is a local ACP command (`acpRegistry` driver) whose `agentId` is `hermes-agent`, or whose `commandPath` file name is `hermes` or `hermes-agent`.

  Hermes identifies itself only in its ACP initialize reply, which BD Code does not keep. A wrapper script with another name is therefore not detected, and must be listed in the setting.

- **An outside sign-in** is any MCP client session (`scope.client` with no calling thread). That includes a linked environment's peer session. _Restrictive choice:_ a linked session is limited like any other sign-in. Otherwise a coordinator could forward thread launches to a linked machine and escape its limits there.

Every thread a coordinator starts joins the coordinator's **tree**. The tree's key is `thread:<coordinator thread id>` or `session:<sign-in session id>`, and the thread's depth is its starter's depth plus one. The coordinator itself has depth 0. Threads people start in the app, and threads started by ordinary agent threads, are not in any tree, and nothing here applies to them.

Each started thread gets a row in `bd_coordinator_threads` (migration 142), with its key, its depth and its start time. That row is how a later call from a worker is traced back to its coordinator.

## Limits

All limits are per tree. Each one refuses; none queues. All are read from `coordinator` in `settings.json`.

| Setting               | Default    | Counts                                                                                                                       |
| --------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `maxDepth`            | `1`        | Deepest thread the tree may hold. At 1, workers cannot start threads.                                                        |
| `maxActiveThreads`    | `3`        | Tree threads with a run in a live status (`preparing`, `queued`, `starting`, `running` or `waiting`), plus starts in flight. |
| `maxThreadsPerHour`   | `10`       | Threads started in the trailing 60 minutes.                                                                                  |
| `maxTokensPerDay`     | `20000000` | Input plus output tokens of turns in the trailing 24 hours, across the tree's threads and the coordinator thread itself.     |
| `mergeNeedsApproval`  | `true`     | See "Merge gate".                                                                                                            |
| `providerInstanceIds` | `[]`       | Extra instances to treat as coordinators.                                                                                    |
| `hermesProfilePath`   | `""`       | Profile folder for the skill check. Empty turns the check off.                                                               |

- **Spend is counted in tokens.** Only some providers report cost, but every provider that reports usage reports tokens (`turnTokenUsage` on provider turns). A provider that reports no usage counts as zero; the other three limits still bound it.
- **A request is all or nothing.** A call that asks for more threads than are left, such as `create_threads` with 20, is refused whole. No partial starts.
- **The check and the reservation are atomic.** Both happen under one lock, before anything starts. Fifty parallel calls cannot all pass the check.
- **A start in flight is counted.** It counts as active until its thread exists, or until the server restarts.
- **Counters survive a restart.** They are rows and projection queries, not memory.

### Where each limit is enforced

The limits are checked in the MCP tool handlers, each through a one-line call into `apps/server/src/bd/CoordinatorPolicy.ts`. The decisions themselves are pure functions in `bd/coordinator-policy/`.

| Tool                                                                                                                                                                         | Check                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `delegate_task`, `create_threads`, `t3_thread_launch`                                                                                                                        | Loop guard, then depth, active, hourly and daily limits. The started threads are then recorded. |
| `t3_thread_configure`                                                                                                                                                        | Loop guard on the new provider.                                                                 |
| `t3_thread_send`                                                                                                                                                             | Daily spend. A send restarts work, so it spends tokens, but it is not a new thread.             |
| `schedule_task` (create or update), `run_scheduled_task_now`, `t3_workflow` (starting or changing a run), `t3_thread_transfer` fork, `delegate_task` to a linked environment | Refused from any tree.                                                                          |

_Restrictive choice_ for the last row: each of these starts threads that the counters would not see, so callers in a tree cannot use them.

The in-app user is never limited. A full-access thread or sign-in can run shell commands, which bypass all of this ([SECURITY.md](../../SECURITY.md)). The limits bound what a coordinator does through BD Code's tools, and Supervised is the level to run it at.

## Loop guard

A caller in a coordinator tree cannot give a new thread a coordinator instance as its provider (guide rule 6). This includes the coordinator itself. Nor can it switch any thread to a coordinator instance, except the coordinator thread choosing a model for itself.

The guard checks the provider the thread would actually get. For `delegate_task` that is `target.providerInstanceId` or, failing that, the caller's own instance. A `driverKind` without an instance id is refused when a coordinator instance uses that driver: BD Code could pick the coordinator for it. For `t3_thread_launch` it is the model selection the launch resolved, including the caller's or the project's default.

## Merge gate

When `mergeNeedsApproval` is on, `pull_request_merge` from a thread in a coordinator tree records a pending approval in `bd_merge_approvals` and is refused. This covers both `merge` and `auto`. The approval records the pull request, the head commit, the method, `auto` and `stack`.

- The person sees the request on the requesting thread's header and approves or declines it there.
- The model calls `pull_request_merge` again. With an approved, unused match on the same pull request and head commit, the merge runs once, and the approval is marked used.
- A changed head needs a new approval.
- A decline is final for that request.

Outside sign-ins cannot reach `pull_request_merge` today, because it needs a calling thread.

- **Only the app approves.** Approvals are written only by `apps/server/src/bd/MergeApprovalWrites.ts`, and only `ws.ts` imports it: the client RPC behind a person's session. A test fails if anything else imports it.
- **Why not merge on approval.** Making approval itself run the merge would need the forge context of the requesting thread inside the RPC. Approving and then retrying keeps every merge on the audited tool path.

## Who started it

Threads gain an optional `startedBy` field: `{ kind: "sign-in" | "thread", id, label }`.

- **Set by `t3_thread_launch` and `create_threads`.** The label is the sign-in's label, for example "Hermes", or the starting thread's title at that moment.
- **Not set on delegated children.** They already carry `lineage.parentThreadId`, and the app shows the parent from it.
- **Ignored on client commands.** Like `linkOrigin`, it is stripped from a client `thread.create`, so the app cannot forge it.

The sidebar row and the thread header show "Started by <name>".

## Skill check

When the app opens a coordinator thread, the server compares two files:

- the installed `<hermesProfilePath>/skills/bd-coordinator/SKILL.md`;
- our copy, `bd/hermes/skills/bd-coordinator/SKILL.md`.

The thread header warns when the installed copy is missing, differs, or cannot be compared.

A packaged server does not ship `bd/`. It cannot find our copy, so it warns that it cannot compare. Comparing there needs the skill bundled into the server build, which is not done yet. The skill file belongs to workstream I2. Tests use temporary folders and never the real `~/.hermes`.

## Refusal error

Every refusal is `OrchestratorMcpFailure` with code `capability_denied`. Each message names the following, so the model can act without retrying blindly:

- the limit and its value;
- what is counted now;
- what to do instead, for example wait for a thread to finish, or ask the person.

The exact wording is in `bd/coordinator-policy/messages.ts`.

## Fit with the delegation queue (ADR 0008, branch `feat/delegation-queues`)

The queue is opt-in and only affects `delegate_task` from a thread. It queues a child past a concurrency limit, and it refuses a child past a lifetime budget per kind. This policy is different: it is always on, it refuses, it covers every tool that starts a thread and every outside sign-in, and it uses hourly and daily windows.

- **Order.** The coordinator policy runs first, in the handler. The queue's admission runs after it, inside `delegateTask`.
- **Shared counting.** A queued child holds a `preparing` run, which this policy counts as active. A coordinator therefore never has more than `maxActiveThreads` children, queued or running.
- **Shared rule.** The queue already refuses delegation by a delegated child ("children are leaves"). The default `maxDepth` of 1 says the same thing for coordinator trees, for every start tool.
- **Merging the branches.** This work does not need to sit on that branch. Both add a field to `ServerSettings`, the queue at the top and this one at the end. Both also add exports to the contracts index, which needs a mechanical merge.

## Checks the guide asks for

- **Limits on delegation depth or fan-out (9.2, 9.6).** None on `main`. `create_threads` takes at most 20 threads per call, and nothing counts across calls. The delegation queue branch adds opt-in concurrency and budgets for `delegate_task` only.
- **What is recorded about who started a thread (9.6 #4).**
  - Every thread records `createdBy` (user, agent or system) and `creationSource` (web, mobile, mcp, provider or server).
  - Delegated children and forks record `lineage.parentThreadId`.
  - Linked-environment starts record `linkOrigin` (the session and its label).
  - A thread caller of `t3_thread_launch` is recorded only as the first message's `senderThreadId`.
  - An outside sign-in was not recorded at all. `startedBy` fills that gap.
- **Whether a local ACP command receives the orchestrator tools (9.5 step 5).** Yes, in code. The ACP adapter gives every session a stdio MCP server named `t3-code` (`acp-mcp-bridge`), with that thread's endpoint and token (`packages/provider-acp/src/server/adapter.ts`, `acpMcpContext`). This applies to registry and local commands alike, and calls arrive as that thread. Not yet tried with Hermes itself.

## Tests

- **Pure decisions** (`bd/coordinator-policy/*.test.ts`): coordinator detection, each limit at and past its edge, the loop guard's target resolution, merge gate matching, and the message for each refusal.
- **Skill check** (`bd/hermes/*.test.ts`): same, missing, differs, and our copy unavailable, in temporary folders.
- **Server** (`apps/server/src/bd/CoordinatorPolicy.test.ts`), against a real SQLite and layers:
  - a brief for fifty threads, as fifty parallel launches and as `create_threads`, starts exactly `maxActiveThreads`, and the rest are refused;
  - a worker that tries to start the coordinator is refused;
  - a merge from the coordinator records a pending approval, refuses, then runs once after a person's approval;
  - after the layers are rebuilt on the same database file, the counters and the pending approval are still there;
  - only `ws.ts` imports `MergeApprovalWrites`.
