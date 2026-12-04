import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  type ModelSelection,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type ServerProvider,
  type ServerSettings,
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
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderCooldown from "./ProviderCooldown.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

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
  readonly failuresByRunOrdinal?: ReadonlyMap<number, OrchestrationV2ProviderFailure>;
  readonly failingThreadId?: ThreadId;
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
              const failure =
                input.failuresByRunOrdinal?.get(turnInput.runOrdinal) ?? input.failure;
              const failed =
                (input.failingThreadId === undefined ||
                  input.failingThreadId === turnInput.threadId) &&
                (input.failedRunOrdinals?.has(turnInput.runOrdinal) === true ||
                  input.failuresByRunOrdinal?.has(turnInput.runOrdinal) === true);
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
                      failure ??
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

interface ScenarioInput<R = never> {
  readonly name: string;
  readonly chain: ReadonlyArray<ModelSelection>;
  readonly adapters: ReadonlyArray<TestAdapterInput>;
  readonly automaticRuns: number;
  readonly available?: ReadonlySet<ProviderInstanceId>;
  readonly plainFollowup?: boolean;
  readonly retrySettings?: Pick<ServerSettings, "rateLimitRetries" | "rateLimitMaxWaitSeconds"> &
    Partial<Pick<ServerSettings, "autoResumeLimitedThreads" | "snoozeLimitedThreads">>;
  /** Runs the usage-limit recovery sweep, as the app does, on the settings above. */
  readonly usageLimitRecovery?: boolean;
  readonly exercise?: (input: {
    readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
    readonly worker: EffectWorker.OrchestrationEffectWorkerV2["Service"];
    readonly cooldown: ProviderCooldown.ProviderCooldown["Service"];
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    /** One sweep of the usage-limit recovery worker; present when `usageLimitRecovery` is set. */
    readonly sweep: Effect.Effect<void, EffectWorker.OrchestrationEffectWorkerError> | undefined;
  }) => Effect.Effect<
    void,
    Orchestrator.OrchestratorV2Error | EffectWorker.OrchestrationEffectWorkerError,
    R
  >;
}

const runScenario = <R = never>(input: ScenarioInput<R>) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace(`turn-failover-${input.name}`);
    const threadId = ThreadId.make(`thread:turn-failover:${input.name}`);
    const projectId = ProjectId.make(`project:turn-failover:${input.name}`);
    const registry = ProviderAdapterRegistry.layerFromAdapters(
      input.adapters.map((adapter) => makeTestAdapter(adapter)),
    );
    const layerRuntime = ProviderReplayHarness.layerWithRegistry(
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
          ...input.retrySettings,
        },
        providerInstances: makeProviderInstances(
          input.available ?? new Set(input.adapters.map((adapter) => adapter.instanceId)),
        ),
      },
    );
    const sweeps = new Map<string, Effect.Effect<void>>();
    // The sweep dispatches through the real thread management, which refuses an instance the
    // settings do not enable; the harness's own dispatches never go through that check.
    const layerSweepSettings = ServerSettingsService.layerTest({
      autoResumeLimitedThreads: input.retrySettings?.autoResumeLimitedThreads ?? false,
      snoozeLimitedThreads: input.retrySettings?.snoozeLimitedThreads ?? false,
      providerInstances: Object.fromEntries(
        input.adapters.map((adapter) => [
          adapter.instanceId,
          { driver: adapter.driver, enabled: true },
        ]),
      ),
    });
    const layer =
      input.usageLimitRecovery === true
        ? Layer.provideMerge(
            UsageLimitRecoveryWorker.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(Scheduler.Scheduler, {
                    register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                      Effect.gen(function* () {
                        const context = yield* Effect.context<R>();
                        sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                      }),
                  }),
                  // One settings instance for the sweep and for the dispatch it sends.
                  layerSweepSettings,
                  // The runtime's projection store and database, through layer memoization.
                  ProjectionStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
                  ThreadManagementService.layer.pipe(
                    Layer.provide(
                      Layer.mergeAll(
                        layerRuntime,
                        layerSweepSettings,
                        CommandReceiptStore.layer.pipe(
                          Layer.provide(SqlitePersistence.layerMemory),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
            layerRuntime,
          )
        : layerRuntime;
    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const cooldown = yield* ProviderCooldown.ProviderCooldown;
      const sweep =
        sweeps.size === 0
          ? undefined
          : Effect.andThen(
              Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
              worker.drain(),
            );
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
      if (input.exercise !== undefined) {
        yield* input.exercise({ orchestrator, worker, cooldown, threadId, projectId, sweep });
      }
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

  it.effect("ignores a failover marker a client sends with its own message", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "client-marker",
        chain: [FALLBACK_MODEL],
        automaticRuns: 0,
        adapters: [
          {
            instanceId: PRIMARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: captured,
          },
        ],
        exercise: ({ orchestrator, worker, threadId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* settledRun(orchestrator, threadId, 1);
            const first = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("message:client-marker-again"),
              threadId,
              messageId: MessageId.make("message:client-marker-again"),
              text: "Again.",
              attachments: [],
              modelSelection: PRIMARY_MODEL,
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
              failover: {
                attempt: 0,
                maxAttempts: 1,
                rootSelection: PRIMARY_MODEL,
                fromModelSelection: PRIMARY_MODEL,
                mode: "switch_model_in_session",
                reason: "was overloaded",
                ofRunId: first.id,
              },
            });
            yield* worker.drain();
            yield* settledRun(orchestrator, threadId, 2);
          }),
      });
      // Had the marker been honoured, the dispatch would have been superseded, not run.
      assert.lengthOf(projection.runs, 2);
      assert.isUndefined(projection.runs[1]?.failover);
      assert.deepEqual(projection.runs[1]?.modelSelection, PRIMARY_MODEL);
      assert.lengthOf(
        projection.turnItems.filter((item) => item.type === "user_message"),
        2,
      );
    }),
  );
});

const scheduledRun = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  threadId: ThreadId,
  ordinal: number,
) =>
  orchestrator
    .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.created" })
    .pipe(
      Stream.filter(
        ({ event }) => event.type === "run.created" && event.payload.ordinal === ordinal,
      ),
      Stream.runHead,
    );

const settledRun = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  threadId: ThreadId,
  ordinal: number,
) =>
  orchestrator
    .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.updated" &&
          event.payload.ordinal === ordinal &&
          ["completed", "failed", "interrupted", "cancelled"].includes(event.payload.status),
      ),
      Stream.runHead,
    );

// A retried run's closing notice is written by a detached hook after its terminal, so the
// notice's own persisted event is what marks the milestone.
const noticed = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  threadId: ThreadId,
  title: string,
) =>
  orchestrator
    .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "turn-item.updated" })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "turn-item.updated" &&
          event.payload.type === "system_notice" &&
          event.payload.title === title,
      ),
      Stream.runHead,
    );

const rateLimit = makeProviderFailure({
  class: "provider_error",
  message: "HTTP 429: Rate limit reached for requests",
  retryable: true,
});

const retrySettings = { rateLimitRetries: 1, rateLimitMaxWaitSeconds: 120 };

const retryAdapter = (capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>): TestAdapterInput => ({
  instanceId: PRIMARY,
  driver: REPLAY_DRIVER,
  capabilities: CodexProviderCapabilitiesV2,
  capturedTurns,
  failure: rateLimit,
  failedRunOrdinals: new Set([1]),
});

describe("orchestration v2 rate-limit retries", () => {
  it.effect("schedules a same-message retry once without waiting inside dispatch", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "retry-success",
        chain: [],
        automaticRuns: 0,
        retrySettings,
        adapters: [retryAdapter(captured)],
        exercise: ({ orchestrator, worker, threadId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* scheduledRun(orchestrator, threadId, 2);
            const pending = yield* orchestrator.getThreadProjection(threadId);
            const first = pending.runs.find((run) => run.ordinal === 1)!;
            const next = pending.runs.find((run) => run.ordinal === 2)!;
            assert.equal(next.status, "starting");
            assert.equal(next.retry?.attempt, 1);
            assert.deepEqual(next.modelSelection, first.modelSelection);
            assert.lengthOf(yield* Ref.get(captured), 1);
            const replay = yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`command:turn-retry:${first.id}:1`),
              threadId,
              messageId: first.userMessageId,
              text: "Do the work.",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "agent",
              creationSource: "server",
              modelSelection: first.modelSelection,
              retry: next.retry,
            });
            assert.isTrue(replay.replayed);
            yield* TestClock.adjust("3 seconds");
            yield* worker.drain();
            yield* settledRun(orchestrator, threadId, 2);
            yield* noticed(orchestrator, threadId, "Provider recovered");
          }),
      });
      assert.lengthOf(yield* Ref.get(captured), 2);
      assert.equal(projection.runs[1]?.status, "completed");
      assert.lengthOf(
        projection.turnItems.filter((item) => item.type === "user_message"),
        1,
      );
      assert.isTrue(
        projection.turnItems.some((item) => item.type === "error" && item.retry?.attempt === 1),
      );
      assert.isFalse(
        projection.turnItems.some((item) => item.type === "error" && item.status === "running"),
      );
      // One notice per attempt, then one that says the turn ran.
      assert.isTrue(
        projection.turnItems.some(
          (item) =>
            item.type === "system_notice" &&
            item.title === "Retrying rate-limited request" &&
            /^fallback-primary rate-limited the request\. Retrying in \d+ s \(1 of 1\)\.$/u.test(
              item.message,
            ),
        ),
      );
      assert.isTrue(
        projection.turnItems.some(
          (item) =>
            item.type === "system_notice" &&
            item.title === "Provider recovered" &&
            item.message === "fallback-primary accepted the retried request.",
        ),
      );
    }),
  );

  it.effect("Stop cancels a scheduled retry before the provider starts it", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "retry-stop",
        chain: [],
        automaticRuns: 0,
        retrySettings,
        adapters: [retryAdapter(captured)],
        exercise: ({ orchestrator, worker, threadId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* scheduledRun(orchestrator, threadId, 2);
            const pending = yield* orchestrator.getThreadProjection(threadId);
            const retry = pending.runs.find((run) => run.ordinal === 2)!;
            yield* orchestrator.dispatch({
              type: "run.interrupt",
              commandId: CommandId.make("stop:retry"),
              threadId,
              runId: retry.id,
            });
            const stopped = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(stopped.runs.find((run) => run.id === retry.id)?.status, "interrupted");
            yield* TestClock.adjust("3 seconds");
            yield* worker.drain();
          }),
      });
      assert.lengthOf(yield* Ref.get(captured), 1);
      assert.equal(projection.runs[1]?.status, "interrupted");
      assert.isTrue(
        projection.turnItems.some(
          (item) => item.type === "run_interrupt_result" && item.title === "Provider retry stopped",
        ),
      );
    }),
  );

  it.effect("a second thread shares the cooldown without blocking Stop", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      yield* runScenario({
        name: "retry-cooldown",
        chain: [],
        automaticRuns: 0,
        retrySettings,
        adapters: [
          {
            ...retryAdapter(captured),
            failingThreadId: ThreadId.make("thread:turn-failover:retry-cooldown"),
          },
        ],
        exercise: ({ orchestrator, worker, threadId, projectId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* scheduledRun(orchestrator, threadId, 2);
            const second = ThreadId.make("thread:retry-cooldown:second");
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("create:cooldown-second"),
              threadId: second,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Second",
              modelSelection: PRIMARY_MODEL,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("message:cooldown-second"),
              threadId: second,
              messageId: MessageId.make("message:cooldown-second"),
              text: "Second work.",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const waiting = yield* orchestrator.getThreadProjection(second);
            assert.equal(waiting.runs[0]?.status, "starting");
            assert.isTrue(
              waiting.turnItems.some(
                (item) =>
                  item.type === "system_notice" &&
                  /^Waiting for fallback-primary: rate-limited, retrying at \d{2}:\d{2}:\d{2} UTC\.$/u.test(
                    item.message,
                  ),
              ),
            );
            yield* worker.drain();
            assert.lengthOf(yield* Ref.get(captured), 1);
            yield* TestClock.adjust("3 seconds");
            yield* worker.drain();
            yield* settledRun(orchestrator, second, 1);
            yield* settledRun(orchestrator, threadId, 2);
            const finished = yield* orchestrator.getThreadProjection(second);
            assert.equal(finished.runs[0]?.status, "completed");
            assert.lengthOf(yield* Ref.get(captured), 3);
          }),
      });
    }),
  );

  it.effect("cooldown extensions also hold queued starts, and Stop remains responsive", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "retry-extended-queue",
        chain: [],
        automaticRuns: 0,
        retrySettings,
        adapters: [retryAdapter(captured)],
        exercise: ({ orchestrator, threadId, cooldown }) =>
          Effect.gen(function* () {
            yield* scheduledRun(orchestrator, threadId, 2);
            yield* cooldown.cool({
              providerInstanceId: PRIMARY,
              notBefore: DateTime.add(yield* DateTime.now, { seconds: 10 }),
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("message:cooldown-queued"),
              threadId,
              messageId: MessageId.make("message:cooldown-queued"),
              text: "Queued work.",
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy: "user",
              creationSource: "web",
            });
            yield* TestClock.adjust("3 seconds");
            const waiting = yield* orchestrator.getThreadProjection(threadId);
            assert.lengthOf(yield* Ref.get(captured), 1);
            const retry = waiting.runs.find((run) => run.ordinal === 2)!;
            assert.equal(retry.status, "starting");
            yield* orchestrator.dispatch({
              type: "run.interrupt",
              commandId: CommandId.make("stop:extended-cooldown"),
              threadId,
              runId: retry.id,
            });
            yield* orchestrator.dispatch({
              type: "queue.resume",
              commandId: CommandId.make("resume:cooldown-queued"),
              threadId,
            });
            assert.lengthOf(yield* Ref.get(captured), 1);
            yield* TestClock.adjust("7 seconds");
            yield* settledRun(orchestrator, threadId, 3);
          }),
      });
      assert.lengthOf(yield* Ref.get(captured), 2);
      assert.equal(projection.runs.find((run) => run.ordinal === 2)?.status, "interrupted");
      assert.equal(projection.runs.find((run) => run.ordinal === 3)?.status, "completed");
      const queuedRun = projection.runs.find((run) => run.ordinal === 3)!;
      assert.isTrue(
        projection.turnItems.some(
          (item) =>
            item.runId === queuedRun.id &&
            item.type === "system_notice" &&
            item.title === "Waiting for provider",
        ),
      );
    }),
  );

  it.effect("a known reset schedules exactly one retry at its deadline", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const reset = DateTime.add(yield* DateTime.now, { seconds: 10 });
      const projection = yield* runScenario({
        name: "retry-reset",
        chain: [],
        automaticRuns: 0,
        retrySettings,
        adapters: [
          {
            ...retryAdapter(captured),
            failure: makeProviderFailure({
              class: "usage_limit",
              message: "HTTP 429",
              resetAt: DateTime.formatIso(reset),
            }),
          },
        ],
        exercise: ({ orchestrator, worker, threadId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* scheduledRun(orchestrator, threadId, 2);
            const pending = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(
              DateTime.toEpochMillis(pending.runs[1]!.retry!.notBefore),
              DateTime.toEpochMillis(reset),
            );
            yield* TestClock.adjust("9 seconds");
            yield* worker.drain();
            assert.lengthOf(yield* Ref.get(captured), 1);
            yield* TestClock.adjust("1 second");
            yield* worker.drain();
            yield* settledRun(orchestrator, threadId, 2);
          }),
      });
      assert.equal(projection.runs[1]?.status, "completed");
      assert.lengthOf(yield* Ref.get(captured), 2);
    }),
  );

  it.effect("retries on a fallback preserve the original fallback chain", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "retry-chain",
        chain: [FALLBACK_MODEL, TERTIARY_MODEL],
        automaticRuns: 0,
        retrySettings,
        adapters: [
          { ...retryAdapter(captured), failedRunOrdinals: new Set([1, 2, 3, 4]) },
          {
            instanceId: TERTIARY,
            driver: REPLAY_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns: captured,
          },
        ],
        exercise: ({ orchestrator, worker, threadId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            for (const ordinal of [2, 3, 4, 5]) {
              yield* scheduledRun(orchestrator, threadId, ordinal);
              yield* TestClock.adjust("3 seconds");
              yield* worker.drain();
              yield* settledRun(orchestrator, threadId, ordinal);
            }
          }),
      });
      assert.equal(projection.runs[4]?.status, "completed");
      assert.deepEqual(projection.runs[4]?.modelSelection, TERTIARY_MODEL);
      assert.deepEqual(projection.runs[3]?.failover?.rootSelection, PRIMARY_MODEL);
      assert.lengthOf(
        projection.turnItems.filter((item) => item.type === "user_message"),
        1,
      );
    }),
  );

  it.effect("an authentication failure after a retry ends the loop", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "retry-auth",
        chain: [FALLBACK_MODEL],
        automaticRuns: 0,
        retrySettings,
        adapters: [
          {
            ...retryAdapter(captured),
            failuresByRunOrdinal: new Map([
              [1, rateLimit],
              [2, makeProviderFailure({ class: "permission_error", message: "Sign in required" })],
            ]),
          },
        ],
        exercise: ({ orchestrator, worker, threadId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* scheduledRun(orchestrator, threadId, 2);
            yield* TestClock.adjust("3 seconds");
            yield* worker.drain();
            yield* settledRun(orchestrator, threadId, 2);
            yield* noticed(orchestrator, threadId, "Provider retry failed");
          }),
      });
      assert.lengthOf(projection.runs, 2);
      assert.equal(projection.runs[1]?.status, "failed");
      assert.isTrue(
        projection.turnItems.some(
          (item) => item.type === "error" && item.failure.class === "permission_error",
        ),
      );
      assert.isTrue(
        projection.turnItems.some(
          (item) =>
            item.type === "system_notice" &&
            item.title === "Provider retry failed" &&
            item.message === "The retried request failed; no further rate-limit retries will run.",
        ),
      );
    }),
  );

  it.effect("does not retry after work was produced", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "retry-produced-work",
        chain: [],
        automaticRuns: 1,
        retrySettings,
        adapters: [{ ...retryAdapter(captured), workOnFailureRunOrdinals: new Set([1]) }],
      });
      assert.lengthOf(projection.runs, 1);
      assert.lengthOf(yield* Ref.get(captured), 1);
      assert.isFalse(
        projection.turnItems.some(
          (item) => item.type === "system_notice" && item.title === "Retrying rate-limited request",
        ),
      );
    }),
  );

  it.effect("fails over at once when the reset is beyond the budget", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const reset = DateTime.add(yield* DateTime.now, { seconds: 600 });
      const projection = yield* runScenario({
        name: "retry-beyond-budget",
        chain: [FALLBACK_MODEL],
        automaticRuns: 0,
        retrySettings,
        adapters: [
          {
            ...retryAdapter(captured),
            failure: makeProviderFailure({
              class: "usage_limit",
              message: "HTTP 429",
              resetAt: DateTime.formatIso(reset),
            }),
          },
        ],
        exercise: ({ orchestrator, worker, threadId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* scheduledRun(orchestrator, threadId, 2);
            const pending = yield* orchestrator.getThreadProjection(threadId);
            const second = pending.runs.find((run) => run.ordinal === 2)!;
            assert.isUndefined(second.retry);
            assert.equal(second.failover?.attempt, 0);
            assert.deepEqual(second.modelSelection, FALLBACK_MODEL);
            assert.isFalse(
              pending.turnItems.some((item) => item.type === "error" && item.retry !== undefined),
            );
            // The fallback runs on the cooling instance, so it waits out the one backoff.
            yield* TestClock.adjust("3 seconds");
            yield* worker.drain();
            yield* settledRun(orchestrator, threadId, 2);
          }),
      });
      assert.equal(projection.runs[1]?.status, "completed");
      assert.lengthOf(yield* Ref.get(captured), 2);
    }),
  );

  it.effect("leaves the failure standing when the retries and the chain are exhausted", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const projection = yield* runScenario({
        name: "retry-exhausted",
        chain: [],
        automaticRuns: 0,
        retrySettings,
        adapters: [{ ...retryAdapter(captured), failedRunOrdinals: new Set([1, 2]) }],
        exercise: ({ orchestrator, worker, threadId }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* scheduledRun(orchestrator, threadId, 2);
            yield* TestClock.adjust("3 seconds");
            yield* worker.drain();
            yield* settledRun(orchestrator, threadId, 2);
            yield* noticed(orchestrator, threadId, "Provider retry failed");
          }),
      });
      assert.lengthOf(projection.runs, 2);
      assert.equal(projection.runs[1]?.status, "failed");
      const error = projection.turnItems.findLast((item) => item.type === "error");
      assert.equal(error?.type === "error" ? error.failure.message : null, rateLimit.message);
      assert.isTrue(
        projection.turnItems.some(
          (item) =>
            item.type === "system_notice" &&
            item.title === "Provider retry failed" &&
            item.message ===
              "The rate-limit retry budget is exhausted and no fallback model is available.",
        ),
      );
    }),
  );

  it.effect("a usage limit is acted on by one mechanism only", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      // Decision 4 of bd/specs/rate-limit-backoff.md: within the budget recovery owns the failure
      // when it is on, and the retry owns it when it is off; beyond the budget only recovery waits.
      const cases: ReadonlyArray<{
        readonly name: string;
        readonly resetInSeconds: number;
        readonly autoResume: boolean;
        readonly chain: ReadonlyArray<ModelSelection>;
        readonly retried: boolean;
      }> = [
        {
          name: "recovery-owned",
          resetInSeconds: 10,
          autoResume: true,
          chain: [FALLBACK_MODEL],
          retried: false,
        },
        { name: "retry-owned", resetInSeconds: 10, autoResume: false, chain: [], retried: true },
        { name: "beyond-budget", resetInSeconds: 600, autoResume: true, chain: [], retried: false },
      ];
      for (const testCase of cases) {
        const reset = DateTime.add(yield* DateTime.now, { seconds: testCase.resetInSeconds });
        const projection = yield* runScenario({
          name: testCase.name,
          chain: testCase.chain,
          automaticRuns: 0,
          retrySettings: { ...retrySettings, autoResumeLimitedThreads: testCase.autoResume },
          usageLimitRecovery: true,
          adapters: [
            {
              ...retryAdapter(captured),
              failure: makeProviderFailure({
                class: "usage_limit",
                message: "Plan limit.",
                resetAt: DateTime.formatIso(reset),
              }),
            },
          ],
          exercise: ({ orchestrator, worker, threadId, sweep }) =>
            Effect.gen(function* () {
              yield* worker.drain();
              yield* settledRun(orchestrator, threadId, 1);
              if (testCase.retried) yield* scheduledRun(orchestrator, threadId, 2);
              yield* sweep!;
              const armed = yield* orchestrator.getThreadProjection(threadId);
              assert.equal(
                armed.thread.limitRecovery?.runId === armed.runs[0]!.id,
                testCase.autoResume,
              );
              yield* TestClock.adjust(Duration.seconds(testCase.resetInSeconds));
              yield* sweep!;
              yield* settledRun(orchestrator, threadId, 2);
            }),
        });
        assert.lengthOf(projection.runs, 2);
        assert.equal(projection.runs[1]?.retry?.attempt, testCase.retried ? 1 : undefined);
        assert.isUndefined(projection.runs[1]?.failover);
        assert.deepEqual(projection.runs[1]?.modelSelection, PRIMARY_MODEL);
        assert.deepEqual(
          projection.messages.flatMap((message) => (message.role === "user" ? [message.text] : [])),
          testCase.retried ? ["Do the work."] : ["Do the work.", "Continue where you left off."],
        );
        assert.equal(
          projection.turnItems.some(
            (item) =>
              item.type === "system_notice" && item.title === "Retrying rate-limited request",
          ),
          testCase.retried,
        );
        assert.isFalse(
          projection.turnItems.some(
            (item) =>
              item.type === "system_notice" &&
              (item.title === "Retrying with a fallback model" ||
                item.title === "Moving to a fallback model"),
          ),
        );
      }
    }),
  );

  it.effect("a retried run that meets a usage limit recovery owns ends the schedule", () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      // The retry of run 1 starts within 3 s and fails at once; its reset is 10 s later, within
      // the 120 s budget counted from the first failure.
      const reset = DateTime.add(yield* DateTime.now, { seconds: 13 });
      const projection = yield* runScenario({
        name: "retry-then-recovery",
        chain: [FALLBACK_MODEL],
        automaticRuns: 0,
        retrySettings: { ...retrySettings, autoResumeLimitedThreads: true },
        usageLimitRecovery: true,
        adapters: [
          {
            ...retryAdapter(captured),
            failuresByRunOrdinal: new Map([
              [1, rateLimit],
              [
                2,
                makeProviderFailure({
                  class: "usage_limit",
                  message: "Plan limit.",
                  resetAt: DateTime.formatIso(reset),
                }),
              ],
            ]),
          },
        ],
        exercise: ({ orchestrator, worker, threadId, sweep }) =>
          Effect.gen(function* () {
            yield* worker.drain();
            yield* scheduledRun(orchestrator, threadId, 2);
            yield* TestClock.adjust("3 seconds");
            yield* worker.drain();
            yield* settledRun(orchestrator, threadId, 2);
            yield* noticed(orchestrator, threadId, "Provider retry failed");
            yield* sweep!;
            const armed = yield* orchestrator.getThreadProjection(threadId);
            assert.lengthOf(armed.runs, 2);
            assert.equal(armed.thread.limitRecovery?.runId, armed.runs[1]!.id);
            yield* TestClock.adjust("10 seconds");
            yield* sweep!;
            yield* settledRun(orchestrator, threadId, 3);
          }),
      });
      assert.lengthOf(projection.runs, 3);
      assert.isUndefined(projection.runs[2]?.retry);
      assert.isUndefined(projection.runs[2]?.failover);
      assert.deepEqual(projection.runs[2]?.modelSelection, PRIMARY_MODEL);
      assert.deepEqual(
        projection.messages.flatMap((message) => (message.role === "user" ? [message.text] : [])),
        ["Do the work.", "Continue where you left off."],
      );
      assert.lengthOf(yield* Ref.get(captured), 3);
    }),
  );
});
