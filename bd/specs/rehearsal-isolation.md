# The rehearsal made inert

Status: in progress (branch `bd/l2-inert-rehearsal`).

- Done: the inert server mode and its four guards (`apps/server/src/bd/inert/`), the hooks in the
  start-up path, the client banner, the ledger. Typechecks in `apps/server`, `apps/web` and
  `packages/contracts`.
- Next: merge `bd/release-1`; finish the audit below against the merged tree; park what the
  audit finds; neutralise the copy in `bd/cutover/rehearse.ts` (runs, recoveries, queued turns,
  watches, peer links) with counts in the report; secrets off unless asked; containment (PATH,
  HOME, network namespace); the inertness proof (ledger, log, sentinels); the tests; the runbook.

This page is the audit behind that work. It exists because `bd/cutover/rehearse.ts` starts a real
BD Code server on a copy of a live install, and a server started on a database with history
carries that history's work on as if it were the live server: it resumes running threads (which
starts coding agents in the real project folders), fires due tasks, polls forges with the user's
credentials and contacts linked machines. While the live server does the same, that is two
agents in one worktree.

## The mode

`bdcode serve --inert`, or `BDCODE_INERT=1`, or the marker file `bd-inert-home` in the home
(which the rehearsal writes into every copy it makes). Source: `apps/server/src/bd/inert/`.

(The audit tables, the rehearsal's checks and the cutover notes follow once the tree is merged.)
