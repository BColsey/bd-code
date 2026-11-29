# Inherited test failures

Tests that fail on BD Code's untouched base, M3 Code `b04a1049af`, before any BD Code change.
Each entry says what was done and why. A failure is only listed here after it has been run on the
untouched base in `/home/ben/.t3/projects/bdcode-worktrees/base` and reproduced there.

An inherited failure is never rewritten to pass. It is either fixed with its cause named, or
skipped with a reason that points here, so the next person can tell a known problem from a new one.

## Fixed

- `apps/server/src/mcp/OrchestratorMcpService.activity.test.ts`, "requestSecret saves a pasted
  value to a file without opening a card". The test counted the `t3_secret_requests_total` metric
  with `status="saved_pasted"`. M3 Code's `b669527fef` (remove all telemetry, analytics, and
  tracing) deleted that metric and left the assertion behind, so the count stayed at 0. The
  assertion and the `Metric` import were removed; the rest of the test, which checks that the value
  reaches the file and never the result, is unchanged and passes.
- `apps/server/src/persistence/Migrations/103_ProjectionMessageSearchText.test.ts`. Upstream
  renumbers migrations when it merges: this one moved from 81 to 103 and the test still said 81.
  The test now looks its number up in `migrationManifest`, so the next renumbering cannot break it.

## Skipped, cause not yet found

- `apps/server/src/orchestration-v2/testkit/KiroReplayFixtures.integration.test.ts`, the
  `kiro_model_switch` fixture. It hangs until the 120 s test and hook timeouts, locally and on the
  self-hosted runners, on the untouched base as well. The other fifteen Kiro fixtures pass. It is
  skipped through `itRunsReplayFixtures`'s `skip` option, which leaves it visible in the output.
  Next action: find which step the replay waits on. Start from `OrchestratorReplayRecovery.integration.test.ts`,
  which fails on the untouched base with `OrchestratorV2ScenarioStepError: Invalid orchestrator
  scenario step await_thread_idle`, and may share the cause.
