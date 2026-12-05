# Release 1: finish in-flight work, then cut over from T3 Code

Status: in progress, started 2026-12-04.

Release 1 is the first BD Code build that replaces the T3 Code service on dev-r720
(`t3code.service`, `10.0.0.218:3773`). It is done when that service is gone and every thread,
scheduled task and dependent script works against BD Code.

## Scope

Decided by the owner on 2026-12-04: release 1 carries every milestone below, and the cutover
waits for all of them.

- Everything already on `main` (identity, egress test, plugin compiler, fallback matrix,
  rate-limit backoff).
- The work in flight on 2026-12-04, finished and tested (workstreams A to D).
- Diagnostics: local trace log, `bdcode trace`, optional OpenTelemetry export (guide 4.4).
- Plugin host v2 (guide section 5).
- Worker message board, Board and Services pages, Checklist tab (guide section 8).
- Hermes as the coordinator, stages A and B (guide section 9).
- Our own relay, push sender and mobile apps (guide section 10, milestone 7).
- A release build, an installed service, and the cutover.

Not in release 1: agent-built plugins and the T3 export spike (milestone 4), multi-thread view
and goal loop (milestone 8).

## What the survey found (2026-12-04)

- The live service runs the `t3code-pi-preview` build, v0.0.46-preview, against `~/.t3/userdata`.
  `statev2.sqlite` is 25 GB; the disk has 83 GB free.
- BD Code has never run as an install: no `~/.bdcode`, no built `bdcode`, no service.
- 29 scheduled tasks, 12 enabled. They live in the database and come across with it.
- **Blocker.** The live database records migration 61 as `PeerLinks`. BD Code has 61 as
  `PullRequestReviewGuides` and `PeerLinks` at 70, so `assertV2MigrationsCanRun` refuses to start.
  Ids 1 to 60 match.
- Dependents on the old service: `hermes-t3-notify` and `hermes-t3-briefing` timers
  (`t3_bridge.py`, `send_t3_project_digest.sh`), `gpu-t3-tunnel.service`, the
  `t3_boot_guard.py` drop-in, `~/.local/bin/t3` and `t3-pair`, the peer link to
  `ben-X570-AORUS-ULTRA`, 58 auth sessions.
- `~/.t3/projects` and `~/.t3/worktrees` are referenced by absolute path from threads and
  projects. They stay where they are.

## Phase 1: finish and test (parallel workers, one worktree each)

Wave 1, started 2026-12-04:

| Id  | Work                                                                                           | Branch                       | Worker      |
| --- | ---------------------------------------------------------------------------------------------- | ---------------------------- | ----------- |
| A   | Upgrade path for the preview migration history (`61:PeerLinks`), with a test from that history | `bd/preview-history-upgrade` | Opus xhigh  |
| B   | Delegation queue (ADR-0008): finish, test, commit the uncommitted work                         | `feat/delegation-queues`     | Opus xhigh  |
| C   | Acceptance of rate-limit backoff (issue #1) and the fallback matrix against their specs        | `bd/release-1-acceptance`    | GLM-5.4 max |
| D   | Checkpoint protection for imported databases, and the import command's tests                   | `bd/checkpoint-protection`   | GLM-5.4 max |
| E   | Trace log, `bdcode trace`, `packages/bd-otel`, guard rule, egress test (guide 4.4)             | `bd/trace`                   | GLM-5.4 max |
| F   | Board storage, projection and MCP toolkit (guide 8.1)                                          | `bd/board-server`            | Opus xhigh  |
| H1  | Plugin host v2, server side: manifest v2, permissions, isolation, install lock (guide 5.4-5.6) | `bd/plugin-host-v2`          | Opus xhigh  |
| J0  | Spec and task breakdown for relay, push and mobile; list of what only the owner can supply     | `bd/relay-mobile-spec`       | Opus xhigh  |

Wave 2, started as wave 1 workers finish (at most eight workers at once on this machine):

| Id  | Work                                                                                       | Depends on | Worker      |
| --- | ------------------------------------------------------------------------------------------ | ---------- | ----------- |
| G   | Board page, Services page, Checklist tab, palette actions (guide 8.2, 8.3)                 | F          | GLM-5.4 max |
| H2  | Plugin bridge v2 commands and events, Settings page, sample plugin, attack tests, user doc | H1         | Opus xhigh  |
| I1  | Coordinator policy: limits, loop guard, merge gate, "started by", skill check (guide 9.6)  | none       | Opus xhigh  |
| I2  | Coordinator skill, Hermes profile set-up, user doc, stage A and B acceptance runs          | I1, F      | GLM-5.4 max |
| J1+ | Relay, push sender, mobile builds, outside-agent sign-in: tasks as J0 defines them         | J0         | both        |

### Integration and progress

Finished branches are merged into `bd/release-1` (worktree `bdcode-worktrees/release-1`), where
they are checked together. `main` does not move until the owner has reviewed the branches that
need it; `bd/release-1` then merges into `main` in one step.

Opus workers are limited to one at a time: five at once, and then two at once, exhausted the
Claude rate limit on 2026-12-04, cut tasks off mid-work and stalled the coordinating thread for
hours. GLM workers take the rest.

| Id      | State on 2026-12-04, 17:00                                                           |
| ------- | ------------------------------------------------------------------------------------ |
| A       | Done, merged. Owner review pending.                                                  |
| B       | Done in two rounds, merged. App pass and paid evals pending.                         |
| C       | Done, merged, with C2: a usage limit with a reset belongs to recovery when it is on. |
| D       | Done, merged. Owner review pending.                                                  |
| E       | Done, merged. Owner review pending. No mobile surface for the setting.               |
| F       | Done, merged. Paid evals pending.                                                    |
| G       | Done, merged. App pass pending.                                                      |
| H1      | Done on `bd/plugin-host-v2`. Owner review pending.                                   |
| H2      | Done on `bd/plugin-host-v2`. Ten of eleven attack classes blocked in Chromium.       |
| H3      | Running (Opus): WebRTC, merge of `bd/release-1`, translations.                       |
| I1      | Round 3 running (GLM): verify and finish.                                            |
| I2      | Not started: waits for I1.                                                           |
| J0      | Done: `bd/specs/relay-and-mobile.md`. Decisions D1 to D5 open.                       |
| J1      | Done, merged. Owner review pending.                                                  |
| J2      | Done, merged. Copy prompt link still removed. Native composer change unbuilt.        |
| J3      | Done, merged. No device build run.                                                   |
| J4, J12 | Running (GLM), one branch.                                                           |
| J5      | Done, merged. Delivery to a real device untested.                                    |
| J6      | Done, merged. Owner review pending.                                                  |
| J7      | Done, merged. Whole-app egress session passes in three states.                       |
| J8      | Done, merged. Off by default. Owner review pending.                                  |
| J9      | Running (GLM).                                                                       |
| J10     | Done, merged. Live Activities not started; Android alert channel unset.              |
| J11     | Running (GLM), on decision D1 as recommended, not yet confirmed.                     |
| J13     | Not started: needs the owner's Apple team, a Mac and devices.                        |
| J14     | Not started: on-device acceptance, needs everything above and the owner.             |
| K1      | Done, merged: desktop single-instance lock and link intake. No packaged build run.   |
| L1      | Running (GLM): rehearsal, cutover and rollback scripts.                              |
| T1      | Done, merged: six browser test files were dead on the base; fixture fixed.           |

On `bd/release-1` at `8e26c71df5`'s parent, `vp run check:changed main --timeout 3600` passed:
144 test files, 3,005 tests.

Rules for every worker: one writer per worktree; `vp test run <files>`, `vp run typecheck` and
`scripts/check-fork-invariants.sh` before reporting; local commits only, no push and no pull
request; no dev servers; nothing started against, written to or deleted from `~/.t3`, `~/.m3` or
`~/.bdcode`. The coordinating thread reviews each branch and merges it into `main` locally, and
gives each feature one pass in the running app. Anything touching sign-in, isolation, egress,
update code or deletion of user files waits for the owner's review (implementation guide 11.1):
that is A, D, E, H1, H2, I1 and all of J.

New database migrations take the next free id at merge time; the integrator renumbers.

Phase 1 is done when every workstream is merged, each milestone's "Done when" list in the
implementation guide is ticked with evidence, `vp run check:changed` passes on `main`, and CI is
green on the pushed commit.

### Decisions taken to unblock the work (guide section 13)

These follow the guide's recommendations. The owner can overturn any of them.

- 6, provider update checks: keep M3 Code's quieter behaviour.
- 8 and 15, remote and phone access: our own relay and push, not Hermes's chat gateway.
- 9, mobile: in release 1, as builds under our own identifiers on our own devices. A public store
  listing is not a gate; store review is outside our control.
- 10, helper-process plugins: allowed behind a setting that is off by default.
- 13 and 14, the brain: the Hermes already installed on dev-r720, one shared profile, on the
  model it is configured for today.
- 16, merges: the coordinator never merges without a person.
- 17, schedules: BD Code's scheduled tasks keep their fixed prompts; Hermes owns none of the 29.

### What only the owner can supply

J0 will complete this list. Known now: where the relay is hosted and its account, Apple
Developer and Google Play accounts, push credentials (APNs key, FCM project), and the domain
name the relay and hosted app answer on.

## Phase 2: build and rehearse

1. Build and install from the release commit into `~/.local/share/bdcode`. No service yet.
2. `bdcode import --from ~/.t3 --with-secrets` into a scratch `BDCODE_HOME`.
3. `node bd/cutover/rehearse.ts` does this whole step: the copy is neutralised (every cron
   disabled, recoveries disarmed, watches and peer links removed), started only in the inert
   mode, under a minimal environment, and the report proves nothing left the copy
   (bd/specs/rehearsal-isolation.md). By hand instead: set `enabled = 0` on every scheduled task
   in the copy before starting it, or the rehearsal fires all 12 crons beside the live ones.
4. Start it on a spare port. Check: thread and project counts against the source, three long
   transcripts, attachments, settings and provider instances, 29 tasks present, the time the 57
   pending migrations take, whether the copied sessions still sign in, and the unit name
   `bdcode service install` writes.
5. Delete the scratch home.

### Rehearsal result, 2026-12-05

Run from `bd/release-1` at `8f0f6a7ce1` against the live install, without secrets, in the inert
mode (`node bd/cutover/rehearse.ts`). The live service kept running.

- Copy: 26.6 GB in 5 min 58 s. The live `-wal` stayed at 32 MB.
- Start to ready, migrations included: 4 min 57 s. `61_PeerLinks` to `143_PushDevices`.
- Counts, source to copy: projects 114 to 114, threads 1,898 to 1,898, scheduled tasks 30 to 30,
  sessions 58 to 58, attachment files 104 to 104. Messages 48,228 to 48,229 and thread items
  389,106 to 389,108: that rehearsal counted the live source before the copy, so a row the server
  wrote in between read as a difference. The import now counts inside the snapshot it copies and
  leaves the record beside the copy (rehearsal-isolation.md, section 6); the comparison is exact
  and a difference fails.
- Nothing outside the scratch home changed (938 sentinel entries), no connection left loopback,
  no client request was made.
- The server tried to run `ssh -G` for each saved SSH device host; the process guard refused it.
  The device hosts reconcile is parked in the mode now, and the real-server test's fixture carries
  such a host.
- The copy held 3 runs in flight, 369 queued turns and 123 armed usage-limit recoveries. Phase 3
  deals with them before the first live start: the import step prints them, and the release step
  applies the owner's choice per category, nothing released by default.

## Phase 3: cut over

Run from the owner's own SSH shell as a script (`docs/operations/04_cutover-from-t3-code.md`,
section 3). Agent threads run inside the service being stopped and cannot drive it. Three steps of
`bd/cutover/cutover.ts`, each a dry run until `--execute`:

1. `import`: stop `t3code.service`, `hermes-t3-notify.timer` and `hermes-t3-briefing.timer`; run
   the real import into `~/.bdcode`; write the `bd-inert-home` marker; start the home once in the
   inert mode on a loopback port and stop it; print what it holds (runs in flight, queued turns,
   armed usage-limit recoveries, enabled and overdue scheduled tasks, pull request watches, peer
   links, pending effects), with the whole inventory in `~/.bdcode/cutover/inventory.json`.
2. `release`: one choice per category, each defaulting to the safe option (recoveries `disarm`,
   queued turns `hold`, runs in flight `interrupt` by the server's own shutdown reconciliation with
   no continuation, tasks `skip-overdue` by the product's schedule calculation, peer links
   `remove`), every change recorded in `~/.bdcode/cutover/release.json`. Nothing fires on the first
   live start with the defaults; what is left for the owner by hand is listed in the runbook.
3. `go-live`: refused until the two steps ran and `--remove-inert-marker` is passed; then the
   marker goes, `bdcode service install` starts the service on `10.0.0.218:3773`, and the unit,
   the port and the scheduled tasks are verified.

Then, by hand: check the scheduled tasks' next-run times, open three threads, send one message;
repoint `t3_bridge.py`, the digest script and the boot guard at `~/.bdcode` and `bdcode`; re-pair
browsers, mobile and the X570 peer link (the import does not carry `environment-id`, so BD Code is
a new environment); start the hermes timers again.

Rollback, until phase 4, from any of the three steps: `bd/cutover/rollback.ts` stops the BD Code
service if it is up, starts `t3code.service`. The import copies and never changes the source. Work
done in BD Code after the cutover does not go back.

Tag the commit `v1.0.0-release-1` once step 7 passes.

## Phase 4: remove the old service (after a one-week soak)

1. Disable and delete `t3code.service` and its drop-ins.
2. Remove `~/.local/share/t3code*`, `~/.local/bin/t3` and `~/.local/bin/t3-pair`.
3. Archive `~/.t3/userdata` off this disk. Deleting it needs the owner's explicit go-ahead at
   that time.
4. Keep `~/.t3/projects` and `~/.t3/worktrees`.
5. Delete `~/.bdcode/userdata/bd-preserve-imported`. The import writes it, and while it exists
   BD Code's storage cleanup removes no worktree and no checkpoint ref, for new threads as well as
   imported ones. The disk is at 90%, so watch free space during the soak.

## Owner decisions

- Re-pair as a new environment (planned), or carry `environment-id` across by hand (untested,
  against the import's design).
- Bring the 17 disabled scheduled tasks across as they are (planned), or prune them first.
