# Queue delegated tasks

Open **Settings → Providers → Delegation**, then turn on **Queue delegated tasks** for the environment. It starts off so upgrading does not change running workflows.

Each coordinator thread has separate concurrency limits and accepted-task budgets for assessments and implementations. A budget counts tasks over that coordinator's lifetime, including cancelled and failed tasks. It does not reset when a turn ends or the server restarts. Zero rejects new tasks of that kind. Changing one limit leaves the others alone. Lowering concurrency lets active tasks finish; it holds new starts.

The coordinator can choose the assessment category when it delegates:

```json
{
  "task": "Inspect the README and release blockers; do not edit files.",
  "delegationKind": "assessment",
  "mode": "async"
}
```

Omitting `delegationKind` means implementation. Categories are accounting labels, **not a read-only sandbox**. Choose appropriate permission modes and put the edit boundary in each brief. These budgets count tasks, not tokens, currency, or time.

Expand the subagent group in the coordinator's conversation to see queued tasks, the reason they are waiting, and the task/coordinator holding a checkout. Use the existing Stop action to cancel a task. MCP callers retain the returned task ID and use `task_status` or `task_cancel`; queued tasks report `status: "queued"`.

Implementation tasks sharing a checkout run one at a time, even across coordinators. Give writers separate worktrees for parallel execution. The coordinator itself must not edit a checkout while its worker owns it. Native tools and outside-agent top-level thread launches are not managed by this queue.

Queued tasks survive a restart. Admission reserves a slot before workspace setup or provider startup, and is reconciled from durable task/run records rather than a timer. A restart that interrupts an admitted task during its workspace setup cancels that task; it is not resumed, and its slot goes to the next queued task. Turning the queue off leaves already accepted queued tasks under their recorded admission rules; it only changes new delegations.

Managed child tasks are leaves. Ask their coordinator to submit additional work. After a managed child settles, submit a fresh `delegate_task` request instead of sending another turn into that child's thread. This rechecks budgets and checkout ownership. The initial version admits local tasks only; a coordinator using the queue must delegate remote work from the target environment.

See [Outside agents](./outside-agents.md) for connecting an assistant to BD Code.
