# Inherited test failures

Tests that fail on BD Code's untouched base, M3 Code `b04a1049af`, before any BD Code change.
Each entry says what was done and why. A failure is only listed here after it has been run on the
untouched base in `/home/ben/.t3/projects/bdcode-worktrees/base` and reproduced there.

An inherited failure is never rewritten to pass. It is either fixed with its cause named, or
skipped with a reason that points here, so the next person can tell a known problem from a new one.

Failures that BD Code's own changes caused are listed apart, under "Caused by this fork".

## Caused by this fork

- `apps/server/src/storageCleanup.test.ts`, "on a git worktree's dev home, a custom worktrees folder
  ends kept". It passed on the untouched base and failed on `main`. The rename had turned the shared
  resolver's dev-home folder into BD Code's own (`packages/shared/src/devHome.ts`), correctly, while
  the test still modelled that home with the base's folder name. The product was right; the test was
  stale, and the rebrand check had no anchor for that literal, so it could not see it. Fixed by an
  anchored rule in `bd/rebrand/rebrand.ts`, applied with the tool: the test now names BD Code's
  folder, and the check will fail loudly if upstream moves the line. The owner then decided the
  related question: a legacy home handed down through `T3CODE_HOME` keeps the same conservative
  rule. `isWorktreeDevHome` in `packages/shared/src/devHome.ts` recognises both folder names, the
  cleanup uses it, and the table has a third row for the legacy home.
- `packages/shared/src/devHome.test.ts`, "answers with .bdcode before the dev runner creates it". The
  same kind of stale literal: the rebrand had renamed the resolver's answer, and the resolver's own
  test still expected the base fork's folder, so it failed on `main` unannounced. Two anchored
  rules in the rebrand tool now carry its title and its assertion. It was the only failure in the
  shared package's 1,932 tests.
- The CI workflow's "Upload thread transfer result" step failed a job whose 46 tests had passed with
  "Artifact storage quota has been hit". The repository holds no artifacts: the quota is the
  account's, filled by other repositories. The step now has `continue-on-error`, since the report is
  also written to the step summary.
- The "Build desktop pipeline" job: the third-party license generator rejected `@bdcode/kit` for
  having no license file. The collector in `scripts/lib/third-party-licenses.ts` took
  "first-party" to mean the `@t3tools/` scope alone, so this fork's own package looked like a
  stranger's. The scope list now includes `@bdcode/`. Verified with a web build, which writes
  `third-party-licenses.json` again.
- The single executable was still built as `dist-exe/t3` and run under that name in CI, although
  the npm binary had been renamed. Anchored rules in the rebrand tool now carry the output path, the
  log line, the config comment and the workflow line.
- `evals/mcp-tool-use/run.test.ts`, "rebuilds the template from this checkout and sends a child
  T3's task prompt". It asserts the device prompt's heading, which the rename had changed; the
  evals folder was outside the tool's reach. An anchored rule carries the expectation.
- `apps/server/src/orchestration-v2/Adapters/AcpRegistryAdapterV2.test.ts`, "preserves and sanitizes
  structured ACP errors", and `Adapters/AcpAdapterV2.test.ts`, "projects Mistral retry notices and
  their failed outcome". Both expected Mistral Vibe's `-31001` with the text "Rate limit exceeded"
  to be `usage_limit` with `retryable: null`, the base's code-only mapping. The rate-limit backoff
  (`af05d8ce93`) made the ACP registry adapter classify by text first (bd/specs/rate-limit-backoff.md
  decision 10), so that error became `provider_error` with `retryable: true`, which the retry and the
  fallback matrix both treat as a capacity failure, as `usage_limit` was. The code follows the spec;
  the two expectations predated it. Updated to decision 10, and extended so Mistral's code still
  maps to `usage_limit` when its text does not say "rate limit", and a parsed reset time is kept.
  Found by the release-1 acceptance, which ran the adapter tests the feature commits never did.
- `apps/server/src/mcp/TaskCancelUsageLimit.integration.test.ts`, "a delegated child whose task is
  cancelled never resumes at the reset: true". It passed on the untouched base and failed on `main`
  since `af05d8ce93`: the rate-limit retry took every failure with a known reset inside its budget,
  and a known reset only ever comes on a `usage_limit`, so a thread whose auto-resume was on got a
  `retry` run that re-sent the task instead of the recovery sweep's "Continue where you left off."
  The product was wrong. `bd/specs/rate-limit-backoff.md` decision 4 now gives such a failure to
  recovery when the user's settings would arm it, and `isRecoveryOwnedUsageLimit` in
  `TurnRetryPolicy.ts` decides it. The test's assertion is unchanged; its harness gained the one
  setting it already gave the recovery worker, `autoResumeLimitedThreads`, because the orchestrator
  reads it too now and the test had modelled a server whose two halves disagreed.
- `apps/server/src/mcp/OrchestratorMcpToolkit.integration.test.ts` (4 of 4), and the
  `codex_model_reroute` and `command_output_streaming` cases of
  `apps/server/src/orchestration-v2/testkit/CodexReplayFixtures.integration.test.ts`. Each passed on
  the untouched base and failed on `main` when run alone: three recorded Codex transcripts carry the
  `initialize` frame with T3 Code's `clientInfo`, and one the `[T3 Code: the agent in T3 thread …]`
  wrapper on a delegated message, while BD Code sends its own name. `vp run check:changed` never
  selected these files, so the failures were invisible there. Fixed by anchored rules in
  `bd/rebrand/rebrand.ts`, applied with the tool, so an upstream merge re-applies them and the check
  fails loudly if the lines move. Recorded provider content keeps upstream's name; the replay already
  ignores `clientInfo.version`.
- `apps/desktop/src/app/DesktopUserData.test.ts`, "preserves Windows credential keys from %s
  without copying browser databases" (2 cases). It passed on the untouched base, where
  `resolveUserDataPath` adopts the `T3 Code (Alpha)` profile into `t3code-v2` by copying `Local
  State`, so Windows' DPAPI-wrapped cookies survive, and never a locked database. The rebrand
  anchor sets `legacy` to BD Code's own directory ("BD Code has no earlier profile to adopt"),
  which is right: this fork must not read T3's or the base fork's profile. With source and
  destination the same path, that copy is unreachable here, and a literal rename of the test could
  not even pass, since its own `IndexedDB` fixture would land on the destination. The test now
  asserts what the code does: for each of `t3code`, `T3 Code (Alpha)`, `t3code-v2` and `m3code`,
  the resolved path is `bdcode`, nothing is written there, the other profile's `Local State` and
  `IndexedDB` are byte for byte as they were, and a `Local State` BD Code already has is kept.
  The upstream names stay in the test on purpose, as the case that must hold after a merge.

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
- `apps/server/src/provider/AntigravityInstallation.test.ts`, "restores displaced files on repair
  publish failure and rejects symlinked managed binaries". Two assertions expected a file written with
  `mode: 0o755` to have mode `755`, but the kernel masks a new file's mode by the umask, and the
  CI runner's entrypoint sets `umask 077` as hardening (this developer shell does too). Each now
  records the mode right after writing and asserts it is unchanged, which is what the test means:
  startup does not chmod its target. The file passes in full under `077` and `022`.
- `apps/desktop/src/snapShot/CaptureShortcutConfig.test.ts`, "reads without writing, then applies
  only the approved diff with a backup", and `HyprlandSnapShot.test.ts`, "installs offline at a
  stable executable path and probes only capabilities". The same umask `077` as the
  `AntigravityInstallation` entry above, on the untouched base too: the first asserted `0o640`
  after a `writeFile` that the umask had masked to `0o600`, the second `0o755` after a `writeFile`
  masked to `0o700`. They test different things, so they are fixed differently. The first means
  "`apply` keeps a config file's permissions", so its fixture is now `chmod`ed to `0o640` after it
  is written and the original assertion stands: with the code's own `chmod` removed, it fails under
  `077`, so it is not vacuous. The second means "the helper got the mode the code asked for", which
  Node masks by the caller's umask, so it now asserts `0o755 & ~process.umask()`: `0o755` under
  CI's umask, `0o700` under `077`, and a failure if the code ever asks for less. Forcing `0o755`
  with a `chmod` in the code would override the user's own umask for a per-user helper, so that was
  not done. Both files pass under `002`, `022` and `077`.
- The same build rejected `@img/sharp-libvips-linux-x64@1.3.4`, a prebuilt binary that sharp installs
  on Linux and that ships no license file; upstream's config has no override for it. The override
  points at `apps/web/licenses/LICENSE.sharp-libvips-linux-x64.md`, which reproduces the licensing
  table from the package's own README and names the license it declares, `LGPL-3.0-or-later`. The
  wording is the package's, not ours; the owner may want to read it once.
- `packages/provider-pi/src/server/mcpExtensionSource.test.ts`, "T3's full extension registers the
  gateway with the token read from the environment". The extension source registers a service-tier
  command through `pi.registerCommand`; this test's stand-in `pi` object never gained that method,
  although the other test kit has it. The stand-in now does. The test fails on the untouched base.
- `apps/server/src/secrets/SecretRequests.test.ts`, "traces and counts a saved answer without ever
  recording the value". It counted `t3_secret_refs_consumed_total`, another counter the base fork's
  telemetry removal deleted. The assertion is gone; the span assertions beside it are kept.
- `apps/desktop/scripts/verify-preload-bundle.mjs`, run by CI's "Verify preload bundle output"
  step. It required the preload to expose a Clerk passkeys global that no source in the base or here
  sets any more; the base's verifier and its test carry the same stale requirement. The requirement
  and the test's two references to it are removed.
- The Codex cases in `ThreadFork.integration.test.ts` and `ThreadMergeBack.integration.test.ts`
  stopped at `await_thread_idle` with the first run still `starting`. The merge-back case also
  failed on the untouched base. On BD Code the replay driver rejected `initialize` at cursor 0:
  both recordings expected T3 Code's client name and title. The rebrand tool now applies its
  existing `clientInfo` anchor to both fixtures. The replay checks are unchanged.

## Skipped, cause not yet found

- `apps/server/src/orchestration-v2/testkit/KiroReplayFixtures.integration.test.ts`, the
  `kiro_model_switch` fixture. It hangs until the 120 s test and hook timeouts, locally and on the
  self-hosted runners, on the untouched base as well. The other fifteen Kiro fixtures pass. It is
  skipped through `itRunsReplayFixtures`'s `skip` option, which leaves it visible in the output.
  Next action: find which step the replay waits on. Start from `OrchestratorReplayRecovery.integration.test.ts`,
  which fails the untouched base with `OrchestratorV2ScenarioStepError: Invalid orchestrator
  scenario step await_thread_idle`, and may share the cause.
- The `await_thread_idle` family: `apps/server/src/orchestration-v2/testkit/MuseReplayFixtures.integration.test.ts`
  (all eight fixtures) and `OrchestratorReplayRecovery.integration.test.ts` ("resumes a
  provider-native Codex thread after recreating the orchestrator runtime"). The scenario runner's
  `await_thread_idle` step in `OrchestratorScenario.ts` reports a run still in status `starting` with
  no pending requests. `MuseReplayFixtures` "simple/muse" fails the same way on the untouched
  base, locally and outside CI; the recovery test was already known there. The same
  step error failed 23 of the 26 cases in `CodexReplayFixtures.integration.test.ts` on `main`, and
  24 of the 26 in the full suite on `bd/p2-reliable-gate` (that file alone takes 24 minutes there,
  most of it waiting on the step). Not skipped: these tests should not
  disappear before the cause is known, because a turn that never leaves `starting` would be serious
  in the app. Next action: check each remaining replay driver's first mismatched frame, starting
  with `initialize.clientInfo`, before investigating the idle wait.
- The six web browser test files that import `apps/web/test/fakeEnvironment.ts` (`ChatView.browser.test.tsx`,
  `ChatView.handoffCompaction`, `ChatView.modelPick`, `Sidebar.drag`, `Sidebar.shortcuts`,
  `chat/DraftHeroHeadline`) die with an unhandled rejection inside vitest's browser mocker ("There was
  an error when mocking a module") and print no summary. In CI that was `Test Web 1` and `Test Web 2`
  of run 46266603936; locally it is every run (0 of 5 for `ChatView` and for `Sidebar.shortcuts`, load
  13 to 31), on `bd/release-1`, on `main` (0 of 5 each, load 16 to 28) and on the untouched base
  `b04a1049af`
  (checked out detached in a scratch worktree, not in the shared `base` one). So it is inherited and
  deterministic, not a race and not a merged branch's doing. The generic message hides the cause: the
  `driver.ts` mock factory imports `fakeEnvironment.ts`, whose top-level `makeServerConfig` decodes
  `ServerConfig` and throws `SchemaError: Missing key at ["observability"]` (the same error comes
  from importing the fixture in a plain unit test). M3 Code's `b669527fef` removed that key from
  the fixture with the telemetry, and the same day `ed52fd5aa2` made it required again in
  `packages/contracts/src/server.ts` for the official mobile app's contracts, without the fixture.
  The rejection surfaces in vitest's main process, whose `Logger.registerUnhandledRejection` prints
  it and calls `process.exit()` before any file reports, so one such file aborts the whole
  `check:changed` test step; no fork-owned setting softens that without hiding real failures. To
  see an inner error again, patch `createHelpfulError` in `@vitest/browser/dist/client/__vitest_browser__/tester-*.js`
  (copy the file first: it is hard-linked into the pnpm store) to append `cause.message` to the
  message; the mocker's debug logging does not print it. Fixed on `bd/release-1`: `makeServerConfig`
  now supplies `observability` with every signal off, and all six files pass (27 tests).
- The late-mounted-component race the earlier update described is real, and it is vitest's. A file
  that ends while a manual `vi.mock` factory is still resolving for a late import (a component
  mounting in the last moment of a test) leaves the playwright provider's route handler awaiting
  `resolveManualMock`, an RPC into the tester iframe. The next file in that worker removes the
  iframe, the RPC rejects with `BrowserConnectionError` ("[birpc] rpc is closed, cannot call
  \"resolveManualMock\""), the mocker wraps it as "There was an error when mocking a module", and
  Playwright runs route handlers from an event listener, so nothing catches it:
  `Logger.registerUnhandledRejection` prints the generic message twice (error and cause) and exits
  before any file reports. Reproduced with a scratch file whose factory resolves 600 ms after its
  test ends, run next to a slow file with `--no-file-parallelism`: 3 of 3 runs aborted with that
  inner error, read through the patched client described above. Three full browser-project runs
  under load (load average 41 to 45, 24 added processes) did not hit it, so no file of the suite was
  caught in the act. It is vitest-dev/vitest#11467, open: #11468 was closed unmerged, and a
  November comment reproduces it on 5.1.x without any cancellation. It cannot be avoided from the
  tests, since any module requested lazily near a file's end with an async factory is exposed, and
  under load the window is wide. Fixed by `patches/@vitest__browser-playwright@5.0.5.patch`: a
  session's routes are dropped with `unrouteAll({ behavior: "ignoreErrors" })`, so a handler
  removed at clear time no longer rejects; the scratch file passes 3 of 3, and a factory that throws
  while its file still runs still aborts the run (checked), so no real failure is swallowed. Drop the
  patch when vitest ships a fix.

## Seen on `bd/p2-reliable-gate`, unchanged from `main`, not fixed

The full suites were run once on that branch (see the local-gate report for the timings). These
failures are in files byte-identical to `main`'s and fail alone on this machine; they were not run
on the untouched base, so they are recorded here as inherited or environment-dependent by what they
depend on, not by a base run. None was caused by the fork's work since `main`.

- Environment-dependent, installed tools and launch: `apps/server/src/environment/ServerEnvironment.test.ts`,
  "advertises desktop app updates only when the desktop can install them" (both cases) and
  "publishes proven install ownership only for manually updated servers". The first two expect a
  `serverSelfUpdate` the server does not advertise when run through Vite+'s bundled Node, and the
  third expects install ownership `{ kind: 'npm-global', prefix }` where this launch reports none.
  `apps/web/src/components/settings/localModelSetup.logic.test.ts`, "prefers an unchecked Pi over
  an installed Codex" and "recommends an installed Pi or OpenCode": the choices read the agents on
  this machine's PATH (pi, opencode and codex are installed here, and the expected order assumes
  another set). `apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.test.tsx` dies
  at import with `ReferenceError: __DEV__ is not defined` from `expo-modules-core` in the `react`
  project, by load order. `apps/desktop`: the suite needs the built
  `src/backend/backend/DesktopBackendRecoveryWorker.cjs`, which CI's job builds first.
- Inherited, unchanged from `main`: `apps/web/src/cloud/publicConfig.test.ts` (4 cases under
  "browser origins"), `apps/web/src/state/npmRelease.test.ts` (3 cases, `SchemaError: Missing
  key`), `packages/client-runtime/src/authorization/layer.test.ts` ("reuses a same-account persisted
  environment token without contacting the relay") and `packages/client-runtime/src/connection/diagnosis.test.ts`
  ("blames this device, not the host, while its own M3 Connect sign-in loads": the help link lost
  its `sign-in-account-or-link-problems` anchor when the rebrand rewrote it). Each needs its own
  read-only scout; none is a load timeout.
