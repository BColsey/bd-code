import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  type ModelSelection,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type ServerProvider,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { createModelSelection, modelFallbackChainKey } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const PRIMARY = ProviderInstanceId.make("fallback-primary");
const SECONDARY = ProviderInstanceId.make("fallback-secondary");
const TERTIARY = ProviderInstanceId.make("fallback-tertiary");
const REPLAY_DRIVER = ProviderDriverKind.make("fallback-replay");
const OTHER_DRIVER = ProviderDriverKind.make("fallback-other");
const PRIMARY_MODEL = createModelSelection(PRIMARY, "primary-model");
const FALLBACK_MODEL = createModelSelection(PRIMARY, "fallback-model");
const SECONDARY_MODEL = createModelSelection(SECONDARY, "secondary-model");
const TERTIARY_MODEL = createModelSelection(TERTIARY, "tertiary-model");

interface CapturedTurn {
  readonly modelSelection: ModelSelection;
  readonly text: string;
}

interface TestAdapterInput {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly response?: string;
  readonly failure?: OrchestrationV2ProviderFailure;
  readonly failedRunOrdinals?: ReadonlySet<number>;
  readonly interruptedRunOrdinals?: ReadonlySet<number>;
  readonly workOnFailureRunOrdinals?: ReadonlySet<number>;
}

const unsupported = (driver: ProviderDriverKind, detail: string) =>
  Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));

function makeTestAdapter(input: TestAdapterInput): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(input.capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: input.driver,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
          model: null,
          capabilities: input.capabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };
        const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
          instanceId: input.instanceId,
          driver: input.driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          events: Stream.fromPubSub(events),
          injectHistory: () => Effect.succeed(true),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              const createdAt = yield* DateTime.now;
              const nativeId = `${input.driver}:${threadInput.threadId}`;
              return {
                id: ProviderThreadId.make(`provider-thread:${nativeId}`),
                driver: input.driver,
                providerInstanceId: input.instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: { driver: input.driver, nativeId, strength: "strong" },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                contextUsage: null,
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          compactThread: (turnInput) => runtime.startTurn(turnInput),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              yield* Effect.yieldNow;
              yield* Ref.update(input.capturedTurns, (turns) => [
                ...turns,
                { modelSelection: turnInput.modelSelection, text: turnInput.message.text },
              ]);
              const now = yield* DateTime.now;
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.instanceId}:${turnInput.runOrdinal}`,
              );
              const interrupted = input.interruptedRunOrdinals?.has(turnInput.runOrdinal) === true;
              const failed = input.failedRunOrdinals?.has(turnInput.runOrdinal) === true;
              const status = interrupted ? "interrupted" : failed ? "failed" : "completed";
              yield* PubSub.publish(events, {
                type: "provider_turn.updated",
                driver: input.driver,
                providerTurn: {
                  id: providerTurnId,
                  providerThreadId: turnInput.providerThread.id,
                  nodeId: turnInput.rootNodeId,
                  runAttemptId: turnInput.attemptId,
                  nativeTurnRef: {
                    driver: input.driver,
                    nativeId: `native-turn:${input.instanceId}:${turnInput.runOrdinal}`,
                    strength: "strong",
                  },
                  ordinal: turnInput.runOrdinal,
                  status,
                  startedAt: now,
                  completedAt: now,
                },
              });
              if (failed && input.workOnFailureRunOrdinals?.has(turnInput.runOrdinal)) {
                yield* PubSub.publish(events, {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(`work:${input.instanceId}:${turnInput.runOrdinal}`),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: "failed",
                    title: null,
                    startedAt: now,
                    completedAt: now,
                    updatedAt: now,
                    type: "assistant_message",
                    messageId: MessageId.make(
                      `work-message:${input.instanceId}:${turnInput.runOrdinal}`,
                    ),
                    text: "Partial work",
                    streaming: false,
                  },
                });
              } else if (!failed && !interrupted) {
                yield* PubSub.publish(events, {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(`assistant:${input.instanceId}:${turnInput.runOrdinal}`),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: "completed",
                    title: null,
                    startedAt: now,
                    completedAt: now,
                    updatedAt: now,
                    type: "assistant_message",
                    messageId: MessageId.make(
                      `assistant-message:${input.instanceId}:${turnInput.runOrdinal}`,
                    ),
                    text: input.response ?? "response",
                    streaming: false,
                  },
                });
              }
              const terminal: ProviderAdapter.ProviderAdapterV2Event = failed
                ? {
                    type: "turn.terminal",
                    driver: input.driver,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    runOrdinal: turnInput.runOrdinal,
                    status: "failed",
                    failure:
                      input.failure ??
                      makeProviderFailure({
                        class: "provider_error",
                        message: "Simulated capacity failure.",
                        retryable: true,
                      }),
                    failureItemOrdinal: turnInput.runOrdinal * 100 + 2,
                    threadDisposition: "reusable",
                  }
                : {
                    type: "turn.terminal",
                    driver: input.driver,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    runOrdinal: turnInput.runOrdinal,
                    status: interrupted ? "interrupted" : "completed",
                    failure: null,
                    threadDisposition: "reusable",
                  };
              yield* PubSub.publish(events, terminal);
            }),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => unsupported(input.driver, "unused in failover test"),
          rollbackThread: () => unsupported(input.driver, "unused in failover test"),
          forkThread: () => unsupported(input.driver, "unused in failover test"),
        };
        return runtime;
      }),
  };
}

const providerSnapshot = (
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
): ServerProvider =>
  ({
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  }) satisfies ServerProvider;

const makeProviderInstances = (available: ReadonlySet<ProviderInstanceId>) => ({
  getInstance: (instanceId: ProviderInstanceId) =>
    Effect.succeed(
      available.has(instanceId)
        ? ({
            snapshot: {
              getSnapshot: Effect.succeed(
                providerSnapshot(
                  instanceId,
                  instanceId === SECONDARY ? OTHER_DRIVER : REPLAY_DRIVER,
                ),
              ),
            },
          } as never)
        : undefined,
    ),
});

interface ScenarioInput {
  readonly name: string;
  readonly chain: ReadonlyArray<ModelSelection>;
  readonly adapters: ReadonlyArray<TestAdapterInput>;
  readonly automaticRuns: number;
  readonly available?: ReadonlySet<ProviderInstanceId>;
  readonly plainFollowup?: boolean;
}

const runScenario = (input: ScenarioInput) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace(`turn-failover-${input.name}`);
    const threadId = ThreadId.make(`thread:turn-failover:${input.name}`);
    const projectId = ProjectId.make(`project:turn-failover:${input.name}`);
    const registry = ProviderAdapterRegistry.layerFromAdapters(
      input.adapters.map((adapter) => makeTestAdapter(adapter)),
    );
    const layer = ProviderReplayHarness.layerWithRegistry(
      {
        name: `turn-failover-${input.name}`,
        runtimePolicyOverride: {
          cwd,
          approvalPolicy: "never",
          sandboxPolicy: { type: "readOnly" },
        },
      },
      registry,
      {
        serverSettings: {
          modelFallbackChains: { [modelFallbackChainKey(PRIMARY_MODEL)]: input.chain },
          rateLimitRetries: 0,
          rateLimitMaxWaitSeconds: 1,
        },
        providerInstances: makeProviderInstances(
          input.available ?? new Set(input.adapters.map((adapter) => adapter.instanceId)),
        ),
      },
    );
    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create:${input.name}`),
        threadId,
        projectId,
        createdBy: "user",
        creationSource: "web",
        title: "Fallback test",
        modelSelection: PRIMARY_MODEL,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const waitForRun = (ordinal: number) =>
        orchestrator.streamStoredEvents.pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              event.payload.ordinal === ordinal &&
              ["completed", "failed", "interrupted", "cancelled"].includes(event.payload.status),
          ),
          Stream.runHead,
          Effect.andThen(worker.drain()),
        );
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`message:${input.name}`),
        threadId,
        messageId: MessageId.make(`message:${input.name}`),
        text: "Do the work.",
        attachments: [],
        modelSelection: PRIMARY_MODEL,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      for (let ordinal = 1; ordinal <= input.automaticRuns; ordinal++) {
        yield* waitForRun(ordinal);
      }
      if (input.plainFollowup === true) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`followup:${input.name}`),
          threadId,
          messageId: MessageId.make(`followup:${input.name}`),
          text: "Follow up.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* waitForRun(input.automaticRuns + 1);
      }
      return yield* orchestrator.getThreadProjection(threadId);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped);

describe("orchestration v2 turn failover", () => {
  it.effect("re-dispatches the same message with one user row and a notice", () =>
    Effect.gen(function* () {
      const projection = yield* runScenario({
        name: "same-message",
        chain: [FALLBACK_MODEL, SECONDARY_MODEL],
        automaticRuns: 2,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1]),
          },
        ],
      });
      assert.lengthOf(projection.runs, 2);
      assert.lengthOf(
        projection.turnItems.filter(
          (item) =>
            item.type === "user_message" &&
            item.messageId === MessageId.make("message:same-message"),
        ),
        1,
      );
      assert.isTrue(
        projection.turnItems.some(
          (item) => item.type === "system_notice" && item.message.includes("(1 of 2)"),
        ),
      );
    }),
  );

  it.effect("keeps the saved selection for a same-instance switch", () =>
    Effect.gen(function* () {
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "same-instance",
        chain: [FALLBACK_MODEL],
        automaticRuns: 2,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns,
            failedRunOrdinals: new Set([1]),
          },
        ],
        plainFollowup: true,
      });
      assert.deepEqual(projection.runs[1]?.modelSelection, FALLBACK_MODEL);
      assert.deepEqual(projection.thread.modelSelection, PRIMARY_MODEL);
      assert.deepEqual((yield* Ref.get(capturedTurns)).at(-1)?.modelSelection, PRIMARY_MODEL);
    }),
  );

  it.effect("makes another provider the saved selection and records a handoff", () =>
    Effect.gen(function* () {
      const projection = yield* runScenario({
        name: "handoff",
        chain: [SECONDARY_MODEL],
        automaticRuns: 2,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1]),
          },
          {
            instanceId: SECONDARY,
            driver: OTHER_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
          },
        ],
      });
      assert.deepEqual(projection.thread.modelSelection, SECONDARY_MODEL);
      assert.isAbove(projection.contextHandoffs.length, 0);
      assert.isTrue(
        projection.turnItems.some(
          (item) =>
            item.type === "system_notice" && item.message.includes("secondary/secondary-model"),
        ),
      );
    }),
  );

  it.effect("continues the root chain when a fallback also has a capacity failure", () =>
    Effect.gen(function* () {
      const projection = yield* runScenario({
        name: "chain-continuation",
        chain: [FALLBACK_MODEL, TERTIARY_MODEL],
        automaticRuns: 3,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1, 2]),
          },
          {
            instanceId: TERTIARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
          },
        ],
      });
      assert.lengthOf(projection.runs, 3);
      assert.equal(projection.runs[1]?.failover?.attempt, 0);
      assert.equal(projection.runs[2]?.failover?.attempt, 1);
      assert.deepEqual(projection.runs[2]?.modelSelection, TERTIARY_MODEL);
    }),
  );

  it.effect("does not fail over after work was produced", () =>
    Effect.gen(function* () {
      const projection = yield* runScenario({
        name: "produced-work",
        chain: [FALLBACK_MODEL],
        automaticRuns: 1,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1]),
            workOnFailureRunOrdinals: new Set([1]),
          },
        ],
      });
      assert.lengthOf(projection.runs, 1);
    }),
  );

  it.effect("does not fail over Stop, auth, or context-overflow failures", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<readonly [string, TestAdapterInput]> = [
        [
          "stop",
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            interruptedRunOrdinals: new Set([1]),
          },
        ],
        [
          "auth",
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1]),
            failure: makeProviderFailure({
              class: "permission_error",
              message: "Sign in required.",
            }),
          },
        ],
        [
          "context",
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1]),
            failure: makeProviderFailure({
              class: "provider_error",
              message: "Context overflow.",
              retryable: false,
            }),
          },
        ],
      ];
      for (const [name, adapter] of cases) {
        const projection = yield* runScenario({
          name: `no-failover-${name}`,
          chain: [FALLBACK_MODEL],
          automaticRuns: 1,
          adapters: [adapter],
        });
        assert.lengthOf(projection.runs, 1);
      }
    }),
  );

  it.effect("leaves the fallback error last when the chain is exhausted", () =>
    Effect.gen(function* () {
      const projection = yield* runScenario({
        name: "exhausted",
        chain: [SECONDARY_MODEL],
        automaticRuns: 2,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1]),
            failure: makeProviderFailure({
              class: "provider_error",
              message: "Primary overloaded.",
              retryable: true,
            }),
          },
          {
            instanceId: SECONDARY,
            driver: OTHER_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([2]),
            failure: makeProviderFailure({
              class: "provider_error",
              message: "Fallback overloaded.",
              retryable: true,
            }),
          },
        ],
      });
      assert.equal(projection.runs.at(-1)?.status, "failed");
      const error = projection.turnItems.findLast((item) => item.type === "error");
      assert.equal(error?.type === "error" ? error.failure.message : null, "Fallback overloaded.");
    }),
  );

  it.effect("clears usage-limit recovery on a failover dispatch", () =>
    Effect.gen(function* () {
      const resetAt = "2099-01-01T00:00:00.000Z";
      const projection = yield* runScenario({
        name: "usage-limit",
        chain: [FALLBACK_MODEL],
        automaticRuns: 2,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1]),
            failure: makeProviderFailure({ class: "usage_limit", message: "Plan limit.", resetAt }),
          },
        ],
      });
      assert.isNull(projection.thread.limitRecovery ?? null);
    }),
  );

  it.effect("skips an unavailable target and uses the next chain entry", () =>
    Effect.gen(function* () {
      const projection = yield* runScenario({
        name: "unavailable-target",
        chain: [SECONDARY_MODEL, TERTIARY_MODEL],
        automaticRuns: 2,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            failedRunOrdinals: new Set([1]),
          },
          {
            instanceId: SECONDARY,
            driver: OTHER_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
          },
          {
            instanceId: TERTIARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
          },
        ],
        available: new Set([PRIMARY, TERTIARY]),
      });
      assert.deepEqual(projection.runs[1]?.modelSelection, TERTIARY_MODEL);
      assert.equal(projection.runs[1]?.failover?.attempt, 1);
    }),
  );
});
