import {
  CommandId,
  type ModelSelection,
  type OrchestrationV2Failover,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";

import { makeProviderRetryTurnItem } from "@t3tools/provider-core/server/failure";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isNativeMaintenanceCommand } from "./CommandPolicy.ts";
import * as EventSink from "./EventSink.ts";
import * as ProviderSwitchService from "./ProviderSwitchService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderCooldown from "./ProviderCooldown.ts";
import {
  isCapacityFailure,
  isFallbackTargetUsable,
  nextAttempt,
  resolveChain,
} from "./TurnFailoverPolicy.ts";
import {
  isRecoveryOwnedUsageLimit,
  retryDelayMs,
  retryFirstFailureAt,
  retryPlan,
} from "./TurnRetryPolicy.ts";
import { TurnFailoverService, type TurnFailoverRootRunInput } from "./TurnFailoverService.ts";

const describeSelection = (selection: ModelSelection): string =>
  `${selection.instanceId}/${selection.model}`;

/**
 * Provides the failover the run service calls after a root run fails for a capacity reason before
 * producing work: the next usable entry of the root selection's chain re-runs the message, as the
 * user picking that model would. A refused switch leaves the thread as it is, error and all.
 */
export const layer = Layer.effect(
  TurnFailoverService,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const switches = yield* ProviderSwitchService.ProviderSwitchServiceV2;
    const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const eventSink = yield* EventSink.EventSinkV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const cooldown = yield* ProviderCooldown.ProviderCooldown;

    // Per-notice helper already covered by the enclosing operation's span.
    const writeNotice = Effect.fnUntraced(function* (input: {
      readonly run: OrchestrationV2Run;
      readonly title: string;
      readonly message: string;
    }) {
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId: input.run.threadId }),
            type: "turn-item.updated",
            threadId: input.run.threadId,
            runId: input.run.id,
            ...(input.run.rootNodeId === null ? {} : { nodeId: input.run.rootNodeId }),
            providerInstanceId: input.run.providerInstanceId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId: input.run.id, signal: "turn-failover" }),
              threadId: input.run.threadId,
              runId: input.run.id,
              nodeId: input.run.rootNodeId,
              providerThreadId: input.run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position, after the run's existing items.
              ordinal: 0,
              status: "completed",
              title: input.title,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "info",
              message: input.message,
            },
          },
        ],
      });
    });

    const afterRootRun = Effect.fn("TurnFailover.afterRootRun")(
      function* (input: TurnFailoverRootRunInput) {
        if (input.run.retry !== undefined && input.terminal.status !== "failed") {
          yield* writeNotice({
            run: input.run,
            title:
              input.terminal.status === "completed"
                ? "Provider recovered"
                : "Provider retry stopped",
            message:
              input.terminal.status === "completed"
                ? `${input.run.providerInstanceId} accepted the retried request.`
                : "The scheduled provider retry was stopped.",
          });
        }
        if (input.producedWork || input.terminal.status !== "failed") return;
        if (!isCapacityFailure(input.terminal)) {
          if (input.run.retry !== undefined)
            yield* writeNotice({
              run: input.run,
              title: "Provider retry failed",
              message: "The retried request failed; no further rate-limit retries will run.",
            });
          return;
        }
        const enabled = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
        if (enabled === null) return;
        const projection = yield* threads.getThreadRecords(
          input.threadId,
          ["runs", "messages", "providerSessions", "providerThreads"],
          { messageIds: [input.run.userMessageId] },
        );
        // A Stop that landed first leaves the row interrupted; a later run means the thread moved
        // on. The stored row decides, not the event.
        const run = projection.runs.find((candidate) => candidate.id === input.run.id);
        if (run === undefined || run.status !== "failed") return;
        if (latestExecutedRun(projection.runs)?.id !== run.id) return;
        const sourceMessage = projection.messages.find(
          (message) => message.id === run.userMessageId,
        );
        if (sourceMessage === undefined || isNativeMaintenanceCommand(sourceMessage)) return;
        const now = yield* DateTime.now;
        const random = yield* Random.next;
        const firstFailureAt = retryFirstFailureAt(run, projection.runs);
        // Decision 4: a usage limit that recovery will resume at its reset is recovery's alone, as
        // on the base fork; neither a retry nor a failover supersedes it.
        if (
          isRecoveryOwnedUsageLimit({
            terminal: input.terminal,
            settings: enabled,
            firstFailureAt,
            now,
            rateLimitMaxWaitSeconds: enabled.rateLimitMaxWaitSeconds,
          })
        ) {
          if (run.retry !== undefined)
            yield* writeNotice({
              run,
              title: "Provider retry failed",
              message:
                "The retried request hit the provider's usage limit; no further rate-limit retries will run.",
            });
          return;
        }
        const retry = retryPlan({
          terminal: input.terminal,
          retry: run.retry,
          rateLimitRetries: enabled.rateLimitRetries,
          rateLimitMaxWaitSeconds: enabled.rateLimitMaxWaitSeconds,
          firstFailureAt,
          now,
          random: () => random,
        });
        if (
          retry !== undefined &&
          run.providerThreadId !== null &&
          input.terminal.failure !== null
        ) {
          const retryMarker = {
            attempt: retry.attempt,
            maxAttempts: retry.maxAttempts,
            notBefore: retry.notBefore,
            ofRunId: run.id,
          } as const;
          yield* Effect.logInfo("Provider rate-limit retry scheduled", {
            providerInstanceId: run.providerInstanceId,
            runId: run.id,
            attempt: retry.attempt,
            notBefore: DateTime.formatIso(retry.notBefore),
          });
          const retryDelayMsValue = retry.type === "schedule" ? retry.delayMs : null;
          const retryItem = makeProviderRetryTurnItem({
            driver: input.terminal.driver,
            threadId: run.threadId,
            runId: run.id,
            nodeId: run.rootNodeId,
            providerThreadId: run.providerThreadId,
            providerTurnId: input.terminal.providerTurnId,
            itemOrdinal: input.terminal.failureItemOrdinal,
            failure: input.terminal.failure,
            retry: {
              attempt: retry.attempt,
              maxAttempts: retry.maxAttempts,
              retryDelayMs: retryDelayMsValue,
            },
            status: "completed",
            startedAt: now,
            updatedAt: now,
          });
          yield* eventSink.write({
            events: [
              {
                id: yield* ids.allocate.event({ threadId: run.threadId }),
                type: "turn-item.updated",
                threadId: run.threadId,
                runId: run.id,
                ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: { ...retryItem, title: "Provider retry scheduled" },
              },
            ],
          });
          const retryMessage =
            retry.type === "schedule"
              ? `${run.providerInstanceId} rate-limited the request. Retrying in ${Math.ceil(retry.delayMs / 1_000)} s (${retry.attempt} of ${retry.maxAttempts}).`
              : `${run.providerInstanceId} rate-limited the request. Retrying at ${DateTime.formatIso(retry.notBefore).slice(11, 19)} when its limit resets.`;
          yield* writeNotice({
            run,
            title: "Retrying rate-limited request",
            message: retryMessage,
          });
          yield* cooldown.cool({
            providerInstanceId: run.providerInstanceId,
            notBefore: retry.notBefore,
          });
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`command:turn-retry:${run.id}:${retry.attempt}`),
            threadId: input.threadId,
            messageId: run.userMessageId,
            text: sourceMessage.text,
            ...(sourceMessage.context === undefined ? {} : { context: sourceMessage.context }),
            attachments: sourceMessage.attachments,
            modelSelection: run.modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
            retry: retryMarker,
            ...(run.failover === undefined ? {} : { failover: run.failover }),
          });
          return;
        }
        if (enabled.rateLimitRetries > 0) {
          yield* cooldown.cool({
            providerInstanceId: run.providerInstanceId,
            notBefore: DateTime.add(now, {
              milliseconds: retryDelayMs(1, () => random),
            }),
          });
        }
        const rootSelection = run.failover?.rootSelection ?? run.modelSelection;
        const chain = resolveChain(enabled, rootSelection);
        const firstTarget = nextAttempt(run, enabled);
        if (firstTarget === undefined) {
          if (run.retry !== undefined)
            yield* writeNotice({
              run,
              title: "Provider retry failed",
              message:
                "The rate-limit retry budget is exhausted and no fallback model is available.",
            });
          return;
        }
        const firstAttempt = run.failover?.attempt ?? 0;
        const reason =
          input.terminal.failure.class === "usage_limit" ? "hit its usage limit" : "was overloaded";
        for (let attempt = firstAttempt; attempt < chain.length; attempt++) {
          const target = attempt === firstAttempt ? firstTarget : chain.at(attempt);
          // The selection that just failed is no fallback; neither is one the thread already uses.
          if (target === undefined || modelSelectionsEqual(target, run.modelSelection)) continue;
          const instance = yield* instances.getInstance(target.instanceId);
          if (
            !isFallbackTargetUsable(
              instance === undefined ? undefined : yield* instance.snapshot.getSnapshot,
            )
          )
            continue;
          const plan = yield* switches
            .plan({ projection, targetModelSelection: target })
            .pipe(Effect.option);
          if (Option.isNone(plan)) {
            yield* Effect.logInfo("orchestration-v2.turn-failover.switch-refused", {
              threadId: input.threadId,
              runId: run.id,
              targetProviderInstanceId: target.instanceId,
            });
            return;
          }
          const { transition } = plan.value;
          if (transition.type === "reuse" || transition.type === "reject") continue;
          const marker: OrchestrationV2Failover = {
            attempt,
            maxAttempts: chain.length,
            rootSelection,
            fromModelSelection: run.modelSelection,
            mode: transition.type,
            reason,
            ofRunId: run.id,
          };
          const progress = `(${attempt + 1} of ${chain.length})`;
          yield* writeNotice({
            run,
            title:
              transition.type === "create_with_handoff"
                ? "Moving to a fallback model"
                : "Retrying with a fallback model",
            message:
              transition.type === "create_with_handoff"
                ? `Moving this thread to ${describeSelection(target)} ${progress}.`
                : `${run.providerInstanceId} ${reason}. Retrying with ${target.model} ${progress}.`,
          });
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`command:turn-failover:${run.id}`),
            threadId: input.threadId,
            messageId: run.userMessageId,
            text: sourceMessage.text,
            ...(sourceMessage.context === undefined ? {} : { context: sourceMessage.context }),
            attachments: sourceMessage.attachments,
            modelSelection: target,
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
            failover: marker,
          });
          return;
        }
      },
      (effect, input) =>
        effect.pipe(
          // Server shutdown interrupts the run's ingestion with it; anything else is logged and
          // dropped, since the failed turn already shows its error.
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("orchestration-v2.turn-failover.failed", {
                  threadId: input.threadId,
                  runId: input.run.id,
                  cause,
                }),
          ),
        ),
    );

    return TurnFailoverService.of({ afterRootRun });
  }),
);
