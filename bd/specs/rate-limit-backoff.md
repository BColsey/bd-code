# Rate-limit backoff: retry a rate-limited turn before giving up on it

Status: implemented and accepted against this spec on 2026-12-04 (`bd/release-1-acceptance`, from `main`
at `51ff30a0dd`): every decision and every test this spec names passes; decision 12's per-instance
count is logged since that acceptance, and the gaps it found are closed in the test files, not here.
Open follow-up (CI) stays in [issue #1](https://github.com/BColsey/bd-code/issues/1).
The owner asked for it on 2026-11-29, after two delegated runs died the same morning on
`429 {"code":"1302","message":"Rate limit reached for requests"}` from a Pi provider. Neither run
retried, although a request-rate limit of this kind usually clears within seconds.

## What exists today

- Some adapters retry inside the turn. Codex retries an overloaded response five times, waiting
  2, 4, 8, 16 and 30 seconds, within a ten-minute budget shared by all provider retries
  (`PROVIDER_RETRY_BUDGET_MS` in `packages/provider-core/src/server/failure.ts`); each wait shows as
  a "Provider retry" row. The Claude CLI retries on its own, and the Claude adapter reports a 429 as
  a `usage_limit` failure with the reset time parsed from the message. Adapters for ACP agents, Pi
  among them, do neither: an agent's error text becomes a failure as it is.
- A thread whose last run failed with `usage_limit` can resume itself at the reset time with
  "Continue where you left off." (`autoResumeLimitedThreads`), and can be snoozed until then
  (`snoozeLimitedThreads`). Both are off by default.
- The fallback matrix (`bd/specs/fallback-matrix.md`) moves a capacity failure to the next model
  when the turn produced no work. It never waits, and it needs a chain.

## The gaps

1. A 429 with no reset time, on an adapter without its own retry, ends the turn at once.
2. Every thread backs off alone, so several threads on one account fail together and retry together.
3. BD Code's own writing (titles, commit messages, review guides) fails quietly on a 429.
4. An ACP agent's rate-limit text is not classified as a capacity failure, so the fallback matrix
   does not fire for it either.

## Decisions

1. **One policy, in the orchestrator.** A rate-limited turn is retried on the same model before the
   fallback matrix is consulted. The order for any failed turn is: the adapter's own retry, then
   this retry, then the fallback matrix, then the failure stands. An adapter's retry is not
   duplicated: the retry starts only from a failure the adapter has already given up on.
2. **Trigger.** The terminal is a capacity failure (`isCapacityFailure` in
   `TurnFailoverPolicy.ts`) and the turn produced no work (the fallback matrix's decision 6). A
   rate limit after the agent has written or run something is not retried: re-running would
   duplicate the work, so that turn fails with its message and the thread's own retry affordance.
3. **Schedule.** Exponential with jitter: 2 s, then doubling, capped at 30 s, five attempts, which
   is about a minute of waiting in all. These are the numbers the Codex adapter already uses, so a
   user waits about the same for any provider. Two settings hold them: `rateLimitRetries` (default
   5; 0 turns the retry off) and `rateLimitMaxWaitSeconds` (default 120), whichever comes first.
4. **A known reset time changes the plan.** When the failure carries `resetAt` and the reset is
   within the budget, one retry is scheduled for the reset instead of a backoff loop. A known reset
   comes only on a `usage_limit` (`makeProviderFailure` attaches `resetAt` to no other class), so
   this rule and usage-limit recovery claim the same failure. Within the budget recovery owns it
   when the user's settings would arm it (`autoResumeLimitedThreads`, or `snoozeLimitedThreads`
   with the reset still ahead): the thread is armed as on the base fork, "Continue where you left
   off." goes at the reset, and neither a retry nor a failover is sent, whatever the chain. Only with
   recovery off is such a failure retried. Beyond the budget nothing waits: the thread fails over,
   or fails, and recovery is armed as today, since resuming at the reset is the user's setting to
   make; a failover releases that arming (fallback matrix, decision 10). The budget draws this line,
   not the `rateLimitRetries` switch: with the retry off, recovery still acts within it and a
   failover beyond it.
5. **Re-run, don't resume.** A retry is a `message.dispatch` for the same message with a `retry`
   marker, a sibling of the failover marker, in-session on the same selection. The user row is
   reused. The timeline gets one notice per attempt: "{provider} rate-limited the request. Retrying
   in 8 s (3 of 5)." and, at the end, one that says whether the turn ran, moved to a fallback, or
   failed.
6. **A shared cooldown per provider instance.** When a thread learns that an instance is
   rate-limited, the instance is cooling until a time T: the reset time when there is one, otherwise
   now plus the next backoff delay. A new turn on a cooling instance is held until T within the
   budget, and the thread says so: "Waiting for {provider}: rate-limited, retrying at 14:03:20."
   Beyond the budget the turn starts all the same and the provider's answer decides: a refusal is
   a capacity failure, which the retry and the fallback matrix then handle after that one request.
   The table is in memory only: a restart forgets it, which costs one failed request.
7. **One loop per thread.** A retried run that fails for another reason (auth, validation, Stop)
   ends the loop. A retried run that is rate-limited again continues the schedule. A retried run that
   meets a usage limit recovery owns (decision 4) ends the schedule with a closing notice, and
   recovery resumes the thread at the reset. The fallback matrix is the exit from the schedule,
   never a second loop over the same failure.
8. **Stop cancels.** A pending retry is a scheduled dispatch. Stop on the thread cancels it: the
   dispatch checks, as the failover does, that its source run is still the thread's latest and was
   not interrupted.
9. **BD Code's own writing.** The same schedule with a smaller budget: two attempts, 1 s and 2 s,
   then give up quietly and log. It never holds up what the user is doing.
10. **Classify ACP agents' rate limits.** An agent error whose text carries HTTP 429 or the words
    "rate limit" maps to `usage_limit` when a reset can be parsed from it and otherwise to
    `provider_error` with `retryable: true`, so decisions 1 to 8 and the fallback matrix both see
    it.
11. **No cooldown between successes.** Every turn still tries its own model first. Only an actual
    rate limit starts a cooldown (the fallback matrix's decision 9).
12. **Visibility without telemetry.** The timeline lists every attempt as a provider retry row, the
    same row an adapter's own retry writes (`makeProviderRetryTurnItem` in provider-core), so every
    client already shows it; the local diagnostics log counts rate limits per instance. Nothing
    leaves the machine.

## Settings

Under Settings → Providers, after Fallback models: `rateLimitRetries` and `rateLimitMaxWaitSeconds`.
The two existing usage-limit settings stay under Settings → Threads, where they are today; the new
section says so in one sentence, so a reader can find both halves of the story.

## Where it plugs in

- **Contracts.** The optional `retry: { attempt, maxAttempts, notBefore, ofRunId }` marker on
  `OrchestrationV2Run` and on `message.dispatch`, like the failover marker; the two settings in
  `ServerSettings` and its patch.
- **Pure policy.** A new `apps/server/src/orchestration-v2/TurnRetryPolicy.ts`: `retryDelay(attempt)`
  with jitter, `retryPlan(failure, settings, now)` returning the schedule, one scheduled retry at a
  reset, or nothing, `isRateLimitFailure(terminal)` for ACP text, and `isRecoveryOwnedUsageLimit`
  deciding decision 4's ownership. No Effect, no I/O.
- **The service.** The hook the fallback matrix already has, `TurnFailoverService.afterRootRun`,
  stands down for a failure recovery owns (decision 4), then tries a retry and the fallback matrix
  second. A small in-memory `ProviderCooldown` reference holds the cooling times per instance.
  Dispatch delays the durable outbox start until T,
  never the thread's command lock: Stop must remain responsive. The provider-start worker rechecks
  the cooldown so extensions and queued starts respect it too, within the original wait budget.
- **Adapters.** The ACP registry adapter's error mapping gains decision 10. The Codex adapter's
  own retry stays as it is.
- **Text generation.** `TextGeneration.ts` wraps its provider calls in decision 9.

## Tests

- `TurnRetryPolicy.test.ts` under TestClock: the schedule and its cap, the budget, jitter staying
  inside its bounds, a reset within and beyond the budget, the ACP classification, "not a capacity
  failure", and which usage limits recovery owns (decision 4).
- In the fallback matrix's integration harness, one case each: 429 then success gives one user row
  and N notices; a reset within the budget gives one retry at the reset with recovery off, and with
  recovery on the sweep alone acts, for a reset within the budget and one beyond it, with no retry
  and no failover; a retried run that meets a usage limit recovery owns ends the schedule; the
  budget exceeded fails over; with no chain the failure stands with the last error; work produced
  means no retry; Stop during the wait means no retry; a second thread on the same instance is
  held, then runs once; a retried run that fails for another reason ends the loop;
  `rateLimitRetries: 0` retries nothing.
- Text generation: two attempts, then a logged failure, with no retry on a non-rate-limit error.

## Stages

1. Contracts, settings, the pure policy and the ACP classification, with tests.
2. The service, the cooldown, the dispatch marker and the integration cases. Depends on 1.
3. Text generation. Depends on 1.
4. The settings panel entries and `docs/user/rate-limits.md`, which explains retries, the fallback
   matrix and usage-limit recovery as one story: what BD Code does when a provider says "not now".

## Out of scope

Learning limits from history, showing an account's remaining quota, persisting cooldowns across
restarts, and retrying a turn after partial work.
