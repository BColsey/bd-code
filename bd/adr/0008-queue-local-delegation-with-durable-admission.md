# ADR-0008: Queue local delegation with durable admission

## Status

Accepted, 2026-12-03.

## Context

A machine-global Pi portfolio fence prevented unrelated project assessments. BD Code already owns task IDs, child threads, preparation, cancellation and recovery. Adding a separate broker or an in-memory pending-request list would split ownership and lose accepted work on restart.

## Decision

Scope the Pi fence to the retained drive's source/integration repositories, including Git worktrees and symlink aliases. It remains independent from BD Code's queue.

BD Code's opt-in local delegation queue stores admission on the existing task projection. The existing preparing run holds a task until admission; admission is serialized before workspace preparation and provider execution. An event-driven worker reconciles pending and admitted records at startup and on lifecycle/settings events. No new database, service process or timer is introduced.

Concurrency and lifetime accepted-task-count budgets belong to each coordinator thread, separated by assessment/implementation category. All implementation tasks compete for a canonical checkout identity across coordinators. A provisioned worktree's recorded path replaces its provisional identity before comparison. Legacy active tasks without an identity conservatively block new writers.

## Consequences

- Existing installations keep their behavior until the queue is enabled. Existing queued tasks continue under admission rules after it is disabled.
- Categories are accounting labels, not permission sandboxes or monetary caps.
- Managed children are leaves, settled child threads cannot be reused as unbudgeted follow-ups, and remote delegation requires a coordinator on that environment.
- Runtime services live in new `apps/server/src/bd/` files because they depend on app-owned Effect services. Shared contracts stay in new contract files; integration changes to upstream files are limited to the existing lifecycle boundaries.
- The queue and Pi fence do not protect a checkout from a human or a full-access coordinator editing it outside delegated execution.

See [the user guide](../../docs/user/delegation-queue.md).
