# Fallback matrix: turn-level model fallback on orchestration-v2

Status: implemented and accepted against this spec on 2026-12-04 (`bd/release-1-acceptance`, from `main`
at `51ff30a0dd`): the behaviour, decisions 2 to 10 and every named test pass. Not proven through
the failover harness: decision 1's `restart_and_resume` mode, which the harness cannot reach (its
adapters have per-instance continuation keys); `ProviderSwitchService` picks that mode in its own
tests and the failover adds no branch of its own for it. Source of the design: the owner's `MODEL_FALLBACK.md` in `t3upgrades`, implemented
on T3 Code v0.0.40 in `upstream/t3code-fallback` (five commits on `09e8de9c6`). That orchestrator no
longer exists here, so this spec carries the design onto BD Code's `orchestration-v2`. Where the two
differ, the difference is named and the owner's decision wins unless it cannot hold.

## Behaviour (first release, as the owner specified)

- Settings → Providers gets a **Fallback models** panel: for any available model, an ordered list of
  fallback models, each a full provider-instance and model selection on any provider. An entry on
  another provider is labelled "moves the thread".
- When a turn fails for a capacity reason and the agent produced no work in that turn, the server
  re-runs the same user message on the next entry of the chain, until one succeeds or the chain is
  exhausted. When it is exhausted, the thread shows the last error exactly as today.
- An entry on the **same provider account** is an in-session model switch: nothing is lost, the
  thread's saved selection is unchanged, and the next turn tries the primary again.
- An entry on **another provider** is a handoff: the thread moves to the fallback instance in the same
  workspace with a transcript summary, and the thread's saved selection becomes the fallback.
- The timeline records every attempt: "{provider} was overloaded. Retrying with {model} (1 of 2)."
  or "Moving this thread to {provider}/{model} (2 of 2)."
- Never fails over on: user Stop, context overflow, sign-in or auth errors, a failure after the agent
  produced output, tool activity or file changes, or a fallback whose provider is unavailable.
- Editing chains is web and desktop only. Every client shows the attempts and can move the thread.

## Decisions

1. **Two execution paths, chosen per chain entry** (owner #1). v2 names them
   `switch_model_in_session` and `create_with_handoff`, and has a third, `restart_and_resume`: the
   target is another instance with the same driver and continuation key, so the native thread resumes
   without a summary. `ProviderSwitchService.plan` already picks the mode; the failover uses its
   answer and does not re-derive it.
2. **Handoff = the existing v2 handoff** (owner #2). `ContextHandoffService.prepareProviderHandoff`
   builds the summary within `DEFAULT_HANDOFF_TOKEN_CAP`, the `handoff` turn item records the move,
   and `docs/user/portable-handoffs.md` already explains it. The owner's `buildHandoffPrompt` is not
   ported.
3. **A handoff is sticky, an in-session switch is not** (owner #3). In v2, `dispatchMessage` in
   `Orchestrator.ts` rewrites the thread's saved selection whenever a dispatch's effective selection
   differs, so both paths would be sticky. Rule: a dispatch marked with `failover.mode ===
   "switch_model_in_session"` does not emit `thread.model-selection-updated`; the run row still
   records the fallback selection for that turn. The other two modes keep today's behaviour.
4. **Explicit moves are v2's existing move** (owner #4). `thread.model-selection.set` on a started
   thread already performs the handoff. The confirmation in each client's picker is a follow-up, not
   part of this port.
5. **Re-run, don't resume** (owner #5). A failover is a `message.dispatch` for the existing message,
   sent by the server (`createdBy: "agent"`, `creationSource: "server"`), as
   `RestartContinuation.continueRestartedRun` does. The `user_message` turn item id is derived from
   the message id and upserted, so no second user row appears.
6. **Only when nothing has happened yet** (owner #6). The stream consumer in `RunExecutionService`
   already routes every `turn_item.updated` of the root turn; it records whether any item of a work
   type was accepted. Work types: `assistant_message`, `reasoning`, `command_execution`,
   `file_change`, `dynamic_tool`, `user_input_request`, `todo_list`, `proposed_plan`, `subagent`,
   `checkpoint`.
7. **Classify conservatively** (owner #7). v2 ships typed failures, so the regex classifier is not
   ported. A failure is capacity when the terminal has `status: "failed"` and either
   `failure.class === "usage_limit"`, or `failure.retryable === true` with class `provider_error` or
   `transport_error`. `permission_error` (auth), `validation_error`, `unknown`, and an interrupted or
   cancelled terminal never trigger. The adapters retry capacity errors inside a turn before they
   fail it, so a failover fires only after the adapter gave up.
8. **Make the event log self-describing** (owner #8). v2 has no `thread.turn-start-requested`; the
   record is the run row and the dispatch command. Both carry an optional
   `failover: { attempt, maxAttempts, rootSelection, fromModelSelection, mode, reason, ofRunId }`.
   Attempts always index the root selection's chain, so a fallback that itself fails continues the
   original chain. The server honours the marker only when `creationSource === "server"` and strips
   it otherwise. The attempt notice is a `system_notice` turn item, which every client already
   renders; server text stays English, as the other notices do.
9. **No cooldown** (owner #9). Each turn tries the primary first.
10. **A failover releases usage-limit recovery.** v2 arms `limitRecovery` on a thread whose last run
    failed with `usage_limit` and later re-dispatches "Continue where you left off." at `resetAt`. A
    failover run supersedes that run: the arming is released when the failover dispatch is sent, and
    recovery applies only to the thread's latest executed run. A usage limit whose reset is within
    the retry budget is recovery's alone when the user's recovery settings would arm it, and no
    failover is sent for it (rate-limit backoff, decision 4).

## Where it plugs in

- **Contracts.** `packages/contracts/src/settings.ts`: `modelFallbackChains: Record<string,
  Array<ModelSelection>>` with decoding default `{}`, after `sourceControlWriterModelSelection`,
  its `optionalKey` in `ServerSettingsPatch`; it is server-wide and must not join
  `PROJECT_SCOPED_SERVER_SETTING_KEYS`. `packages/shared/src/serverSettings.ts`: the patch spread.
  `apps/server/src/serverSettings.ts`: `ATOMIC_SETTINGS_KEYS`. `packages/shared/src/model.ts`:
  `modelFallbackChainKey(selection)` beside `createModelSelection`. `OrchestrationV2Run` and the
  `message.dispatch` command in `packages/contracts/src/orchestrationV2.ts`: the optional `failover`
  key, optional so retained events stay decodable.
- **Pure policy.** A new `apps/server/src/orchestration-v2/TurnFailoverPolicy.ts`: `isCapacityFailure`
  (decision 7), `resolveChain(settings, rootSelection)` returning the chain stored for the root
  selection, `nextAttempt(run, settings)` returning the entry a marked run's next attempt uses (index
  `attempt` of the root's chain), or nothing when exhausted, and `isFallbackTargetUsable(snapshot)`. No
  Effect, no I/O; tests for each rule including the root-chain indexing.
- **Trigger.** One hook in `RunExecutionService.ts` where the root terminal is finalised (the
  `finalizeRootRun` call in the stream consumer), after the run's final events are written. It hands
  the run, the terminal, the work flag and the thread id to a new Effect service
  `TurnFailoverService` (`Effect.fn("TurnFailover.afterRootRun")`). The service decides with the
  policy, asks `ProviderSwitchService.plan` for the mode, releases `limitRecovery` (decision 10),
  writes the notice, and sends the dispatch through `ThreadManagementService.dispatch`. A target
  whose instance is disabled, not installed, signed out or unavailable is skipped, as the user
  picking it would be.
- **Dispatch.** `dispatchMessage` reads the marker for decision 3 and creates the run with the
  marker. Nothing else in the command changes.
- **Managed providers.** `apps/server/src/policy/managedProviders.ts` narrows the writer and
  review-guide selections to the providers a managed policy allows. It narrows chain entries the
  same way, dropping any whose instance is not allowed.
- **Web.** `apps/web/src/modelFallbackChains.ts` ports as it is. `ModelFallbackSettings.tsx` is
  mounted in `ProviderSettingsPanel.tsx` after `UsageProviderSettings` and before Advanced, takes
  the required `environmentId`, uses `providerInstanceEntriesFor` from
  `apps/web/src/providerInstances.ts`, no `useMemo` or `useCallback` (`t3code/no-manual-memo`),
  every string through `<T>`, `gt()` or `msg()`, then `vp run i18n:generate`. A `msg()`-wrapped
  entry in `settingsSearch.ts`.
- **The matrix.** The panel is the owner's table: one row per primary model, one column per
  fallback rank, and a delete column. The number of rank columns is the longest chain plus one empty
  column, capped at `MAX_FALLBACKS_PER_CHAIN`; a cell past the end of a chain is an append position.
  A position is its column, so there are no move buttons. Rows whose primary's provider instance is
  disabled are hidden and their data kept. The label under an entry on another account with the
  same driver and continuation key is "resumes on another account", since v2 resumes it without a
  summary; "moves the thread" is for the other providers.

## Tests

- `TurnFailoverPolicy.test.ts`: each classification rule, chain resolution, root-chain indexing.
- `TurnFailover.integration.test.ts`, modelled on `testkit/ProviderSwitch.integration.test.ts`
  (`makeTestAdapter` with a scripted `failure` for the first run ordinal, then a response; real
  `Orchestrator`, `EffectWorker`, `EventSink`, `ProjectionReplay`), waiting by draining the worker
  or awaiting a persisted event, never by sleeping:
  1. capacity failure, no work: the same message id is re-dispatched on entry 1, one `user_message`
     row, a notice with "(1 of N)";
  2. same instance: the run's selection is the fallback and the thread's saved selection is the
     primary; the next plain turn uses the primary;
  3. another provider: the saved selection is the fallback, a `handoff` row and a notice;
  4. a fallback that fails for capacity continues the root chain at entry 2;
  5. work produced before the failure: no second run;
  6. user Stop, an auth failure, a context overflow: no second run;
  7. chain exhausted: the last error row is the fallback's, as today;
  8. a `usage_limit` failure that fails over leaves no `limitRecovery` on the thread;
  9. an unavailable target is skipped for the next entry.
- Settings: the contracts and shared tests the owner wrote, adapted to today's files.
- Web: `modelFallbackChains.test.ts` as ported; a render test for the panel's add, reorder and
  remove.

## Documentation

`docs/user/fallback-models.md`: what it does, how to set a chain, what is never failed over, how to
move back, a link to `docs/user/portable-handoffs.md`, and one sentence telling it apart from the
project-default "fallback model" under Source control, which only applies to new threads.

## Out of scope here

The confirmation dialog for an explicit move in each client's picker (owner #4 and step 9), mobile
chain editing (owner #11), and a structured `failover` payload on the notice for translated copy.

## Stages

1. Contracts, settings and the pure policy, with their tests.
2. The trigger, the service, the dispatch marker and the integration tests. Depends on 1.
3. The web panel. Depends on 1 only.
4. The user doc, once 2 and 3 behave as specified.
