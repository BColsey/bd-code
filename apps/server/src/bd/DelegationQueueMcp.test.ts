import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, assert } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  isOrchestrationV2WorkActive,
  type DelegationKind,
  type DelegationSettings,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Subagent,
  type ServerProvider,
  type ServerSettings as ServerSettingsSnapshot,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as DelegationQueue from "./DelegationQueue.ts";

const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "fixture" };
const adapter = Layer.mock(ProviderAdapter.ProviderAdapterV2)({
  instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
});
const registry = ProviderAdapterRegistry.layerFromAdaptersEffect(
  Effect.gen(function* () {
    return [yield* ProviderAdapter.ProviderAdapterV2];
  }),
).pipe(Layer.provide(adapter));

const providerSnapshot = (model: string): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-13T00:00:00.000Z",
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

const queuePolicy = (overrides: Partial<DelegationSettings>): DelegationSettings => ({
  ...DEFAULT_SERVER_SETTINGS.delegation,
  enabled: true,
  ...overrides,
});

const owner = ThreadId.make("owner");

const scope = (environmentId = "environment:bd-queue"): McpInvocationScope => ({
  environmentId: EnvironmentId.make(environmentId),
  requestNamespace: "provider-session:bd-queue",
  thread: {
    threadId: owner,
    providerSessionId: "provider-session:bd-queue",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

type OrchestratorError = Orchestrator.OrchestratorV2Error;

interface Harness {
  readonly engine: typeof Orchestrator.OrchestratorV2.Service;
  readonly threads: typeof ThreadManagementService.ThreadManagementService.Service;
  /** Resolves once an event matching `predicate` lands; fork it before the dispatch that causes it. */
  readonly watch: (
    predicate: (event: OrchestrationV2DomainEvent) => boolean,
  ) => Effect.Effect<Fiber.Fiber<void, OrchestratorError>, never, Scope.Scope>;
  readonly service: typeof OrchestratorMcpService.OrchestratorMcpService.Service;
  readonly queue: typeof DelegationQueue.DelegationQueue.Service;
  readonly prepared: Array<ThreadId>;
  readonly remote: { readonly delegateCalls: number };
  readonly tasks: () => Effect.Effect<
    ReadonlyArray<OrchestrationV2Subagent>,
    ProjectionStore.ProjectionStoreV2Error
  >;
  readonly taskNamed: (prompt: string) => Effect.Effect<OrchestrationV2Subagent, OrchestratorError>;
  readonly taskById: (
    taskId: OrchestrationV2Subagent["id"],
  ) => Effect.Effect<OrchestrationV2Subagent, OrchestratorError>;
}

// The MCP tools over the real orchestrator and thread service, with the queue's preparation
// the only stand-in: an admitted task is recorded, not started. The body runs with the
// runtime's services, as a server handler does, so the reactions a dispatch forks find them.
const withHarness = Effect.fn("DelegationQueueMcpTest.harness")(function* <A, E, R>(
  name: string,
  policy: DelegationSettings,
  body: (harness: Harness) => Effect.Effect<A, E, R>,
) {
  const cwd = yield* checkpointWorkspace(name);
  const settings: Partial<ServerSettingsSnapshot> = {
    providerInstances: {
      [instanceId]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
    },
    delegation: policy,
  };
  const remote = { delegateCalls: 0 };
  const prepared: Array<ThreadId> = [];
  let wrapped: ProjectionStore.ProjectionStoreV2Shape | undefined;
  const layerSettings = ServerSettings.layerTest(settings);
  const layerReceipts = CommandReceiptStore.layer.pipe(
    Layer.provide(SqlitePersistence.layerMemory),
  );
  // `Layer.mergeAll` builds its members side by side, so each names what it needs.
  const layerThreads = ThreadManagementService.layer.pipe(
    Layer.provide(layerSettings),
    Layer.provide(layerReceipts),
  );
  const layerServices = Layer.mergeAll(
    layerSettings,
    layerThreads,
    OrchestratorMcpService.layer.pipe(
      Layer.provide(layerSettings),
      Layer.provide(layerThreads),
      Layer.provide(
        Layer.mergeAll(
          NodeCrypto.layer,
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(GitVcsDriver.GitVcsDriver)({}),
          registry,
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([providerSnapshot(modelSelection.model)]),
            refreshInstance: () => Effect.succeed([providerSnapshot(modelSelection.model)]),
          }),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({
            // Stands in for the linked environment: a call that reaches it is the proof.
            delegate: () => {
              remote.delegateCalls += 1;
              return Effect.fail(
                new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: "remote delegation reached",
                }),
              );
            },
          }),
        ),
      ),
    ),
    DelegationQueue.layer.pipe(
      Layer.provide(layerSettings),
      Layer.provide(
        Layer.unwrap(Effect.sync(() => Layer.succeed(ProjectionStore.ProjectionStoreV2, wrapped!))),
      ),
      Layer.provide(
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          prepareRun: (input) =>
            Effect.sync(() => {
              prepared.push(input.threadId);
            }),
        }),
      ),
      Layer.provide(NodeServices.layer),
    ),
  );
  const runtime = yield* Layer.build(
    ProviderReplayHarness.layerWithRegistry({ name, runtimePolicyOverride: { cwd } }, registry, {
      runEffectWorker: false,
      serverSettings: settings,
      wrapProjectionStore: (store) => {
        wrapped = store;
        return store;
      },
    }),
  );
  const context = Context.merge(
    runtime,
    yield* Layer.build(layerServices).pipe(Effect.provide(runtime)),
  );
  const engine = Context.get(context, Orchestrator.OrchestratorV2);
  const threads = Context.get(context, ThreadManagementService.ThreadManagementService);
  const service = Context.get(context, OrchestratorMcpService.OrchestratorMcpService);
  const queue = Context.get(context, DelegationQueue.DelegationQueue);
  const store = wrapped!;
  // The queue lists only tasks still waiting or running; the coordinator's records hold every one.
  const tasks = () => store.listDelegationQueue();
  const coordinatorTask = (predicate: (task: OrchestrationV2Subagent) => boolean) =>
    engine
      .getThreadProjection(owner)
      .pipe(Effect.map((parent) => parent.subagents.find(predicate)!));
  return yield* Effect.gen(function* () {
    yield* engine.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${owner}`),
      threadId: owner,
      projectId: ProjectId.make("project:bd-queue-mcp"),
      title: "Coordinator",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    yield* engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`start:${owner}`),
      threadId: owner,
      messageId: MessageId.make(`message:${owner}`),
      text: "Coordinate",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
      engine.streamDomainEvents.pipe(
        Stream.filter(predicate),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
    return yield* body({
      engine,
      threads,
      watch,
      service,
      queue,
      prepared,
      remote,
      tasks,
      taskNamed: (prompt) => coordinatorTask((task) => task.prompt === prompt),
      taskById: (taskId) => coordinatorTask((task) => task.id === taskId),
    });
  }).pipe(Effect.provide(context));
});

const delegate = (
  service: typeof OrchestratorMcpService.OrchestratorMcpService.Service,
  prompt: string,
  extra: { delegationKind?: DelegationKind; environmentId?: string } = {},
) =>
  service.delegateTask(scope(), {
    task: prompt,
    mode: "async",
    // Fixes the task's id, so the queue's order does not follow a random key.
    clientRequestId: prompt,
    ...(extra.delegationKind === undefined ? {} : { delegationKind: extra.delegationKind }),
    ...(extra.environmentId === undefined
      ? {}
      : { target: { environmentId: EnvironmentId.make(extra.environmentId) } }),
  });

const admissionOf = (task: { readonly delegation?: OrchestrationV2Subagent["delegation"] }) => ({
  kind: task.delegation?.kind,
  state: task.delegation?.state,
});

it.effect("task_status reports a queued task as queued until the queue admits it", () =>
  withHarness("bd-delegation-mcp-status", queuePolicy({ assessmentConcurrency: 1 }), (h) =>
    Effect.gen(function* () {
      const first = yield* delegate(h.service, "assessment-a", { delegationKind: "assessment" });
      assert.equal(first.status, "queued");
      assert.deepEqual(admissionOf(first), { kind: "assessment", state: "queued" });
      const second = yield* delegate(h.service, "assessment-b", { delegationKind: "assessment" });
      assert.equal(second.status, "queued");

      assert.equal((yield* h.service.taskStatus(scope(), first.taskId)).status, "queued");
      yield* h.queue.pump();
      const running = yield* h.service.taskStatus(scope(), first.taskId);
      assert.equal(running.status, "running");
      assert.deepEqual(admissionOf(running), { kind: "assessment", state: "admitted" });
      assert.equal((yield* h.taskNamed("assessment-a")).status, "running");
      assert.deepEqual(h.prepared, [running.childThreadId]);
      const waiting = yield* h.service.taskStatus(scope(), second.taskId);
      assert.equal(waiting.status, "queued");
      assert.deepEqual(admissionOf(waiting), { kind: "assessment", state: "queued" });
    }),
  ),
);

it.effect("task_cancel ends a queued task before it starts and frees its place", () =>
  withHarness("bd-delegation-mcp-cancel", queuePolicy({ assessmentConcurrency: 1 }), (h) =>
    Effect.gen(function* () {
      const admittedTask = yield* delegate(h.service, "assessment-a", {
        delegationKind: "assessment",
      });
      const queued = yield* delegate(h.service, "assessment-b", { delegationKind: "assessment" });
      const last = yield* delegate(h.service, "assessment-c", { delegationKind: "assessment" });
      yield* h.queue.pump();
      assert.equal((yield* h.tasks()).length, 3);

      const cancelled = yield* h.service.cancelTask(scope(), { taskId: queued.taskId });
      assert.equal(cancelled.status, "cancel_requested");
      // Stopped before its provider started, the task ends interrupted with its cancel recorded.
      const ended = yield* h.taskNamed("assessment-b");
      assert.isDefined(ended.cancelledRunId);
      assert.equal(ended.status, "interrupted");
      assert.equal((yield* h.service.taskStatus(scope(), queued.taskId)).status, "interrupted");
      const child = yield* h.engine.getThreadProjection(ended.childThreadId!);
      assert.deepEqual(
        child.runs.map((run) => run.status),
        ["interrupted"],
      );
      assert.deepEqual(h.prepared, [admittedTask.childThreadId]);
      assert.deepEqual((yield* h.tasks()).map((task) => task.prompt).toSorted(), [
        "assessment-a",
        "assessment-c",
      ]);

      // The cancelled task's slot goes to the next queued task, never to the cancelled one.
      const running = yield* h.engine.getThreadProjection(admittedTask.childThreadId!);
      yield* h.engine.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stop-admitted"),
        threadId: admittedTask.childThreadId!,
        runId: running.runs[0]!.id,
      });
      yield* h.engine.recoverDelegatedTasks;
      yield* h.queue.pump();
      assert.equal((yield* h.taskNamed("assessment-c")).status, "running");
      assert.deepEqual(h.prepared, [admittedTask.childThreadId, last.childThreadId]);
      assert.isFalse((yield* h.tasks()).some((task) => task.id === queued.taskId));
    }),
  ),
);

it.effect("delegate_task refuses a linked-environment target while the queue is on", () =>
  withHarness("bd-delegation-mcp-remote", queuePolicy({}), (h) =>
    Effect.gen(function* () {
      const refused = yield* delegate(h.service, "Inspect the README", {
        environmentId: "environment:other-machine",
      }).pipe(Effect.flip);
      assert.equal(refused.code, "invalid_request");
      assert.include(refused.message, "local tasks only");
      assert.include(refused.message, "coordinator on the target environment");
      assert.equal(h.remote.delegateCalls, 0);
      assert.deepEqual(yield* h.tasks(), []);
      assert.equal(
        (yield* h.engine.getThreadProjection(owner)).subagents.length,
        0,
        "a refused remote task creates nothing",
      );
    }),
  ),
);

it.effect("delegate_task still reaches a linked environment with the queue off", () =>
  withHarness(
    "bd-delegation-mcp-remote-off",
    { ...DEFAULT_SERVER_SETTINGS.delegation, enabled: false },
    (h) =>
      Effect.gen(function* () {
        const reached = yield* delegate(h.service, "Inspect the README", {
          environmentId: "environment:other-machine",
        }).pipe(Effect.flip);
        assert.equal(reached.message, "remote delegation reached");
        assert.equal(h.remote.delegateCalls, 1);
      }),
  ),
);

const taskEnded = (taskId: OrchestrationV2Subagent["id"]) => (event: OrchestrationV2DomainEvent) =>
  event.type === "subagent.updated" &&
  event.payload.id === taskId &&
  !isOrchestrationV2WorkActive(event.payload.status);

it.effect("Stop ends a queued task before it starts and frees its place", () =>
  withHarness("bd-delegation-mcp-stop", queuePolicy({ assessmentConcurrency: 1 }), (h) =>
    Effect.gen(function* () {
      const admittedTask = yield* delegate(h.service, "assessment-a", {
        delegationKind: "assessment",
      });
      const stoppedByButton = yield* delegate(h.service, "assessment-b", {
        delegationKind: "assessment",
      });
      const next = yield* delegate(h.service, "assessment-c", { delegationKind: "assessment" });
      const stoppedWithCoordinator = yield* delegate(h.service, "assessment-d", {
        delegationKind: "assessment",
      });
      yield* h.queue.pump();
      const prompts = Effect.map(h.tasks(), (tasks) => tasks.map((task) => task.prompt));

      // The task's own Stop action: the coordinator records nothing for a bound child, and the
      // child's Stop interrupts the run that waits for admission.
      const buttonEnded = yield* h.watch(taskEnded(stoppedByButton.taskId));
      yield* h.engine.dispatch({
        type: "subagent.stop",
        commandId: CommandId.make("stop-task-on-parent"),
        threadId: owner,
        runId: (yield* h.taskById(stoppedByButton.taskId)).runId!,
        subagentId: stoppedByButton.taskId,
      });
      yield* h.engine.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-task-child"),
        threadId: stoppedByButton.childThreadId!,
      });
      yield* Fiber.join(buttonEnded);
      assert.deepEqual(yield* prompts, ["assessment-a", "assessment-c", "assessment-d"]);
      assert.deepEqual(h.prepared, [admittedTask.childThreadId]);

      // The stopped task's slot goes to the next queued task, never to the stopped one.
      const running = yield* h.engine.getThreadProjection(admittedTask.childThreadId!);
      yield* h.engine.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stop-admitted"),
        threadId: admittedTask.childThreadId!,
        runId: running.runs[0]!.id,
      });
      yield* h.engine.recoverDelegatedTasks;
      yield* h.queue.pump();
      assert.deepEqual(yield* prompts, ["assessment-c", "assessment-d"]);
      assert.deepEqual(h.prepared, [admittedTask.childThreadId, next.childThreadId]);

      // The coordinator's Stop button: its thread stop queues the effect that stops every task
      // it delegated, which the worker runs as `stopDelegatedTasks`.
      const coordinatorEnded = yield* h.watch(taskEnded(stoppedWithCoordinator.taskId));
      yield* h.engine.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-coordinator"),
        threadId: owner,
        stopDelegatedTasks: true,
      });
      yield* h.threads.stopDelegatedTasks({
        threadId: owner,
        commandId: CommandId.make("stop-coordinator"),
      });
      yield* Fiber.join(coordinatorEnded);
      assert.deepEqual(yield* prompts, []);

      for (const stopped of [stoppedByButton, stoppedWithCoordinator]) {
        const ended = yield* h.taskById(stopped.taskId);
        assert.isFalse(isOrchestrationV2WorkActive(ended.status));
        assert.isNotNull(ended.result);
        assert.equal((yield* h.service.taskStatus(scope(), stopped.taskId)).status, "interrupted");
        const child = yield* h.engine.getThreadProjection(stopped.childThreadId!);
        assert.deepEqual(
          child.runs.map((run) => run.status),
          ["interrupted"],
        );
        assert.isFalse(
          h.prepared.includes(stopped.childThreadId!),
          "a stopped task never prepares",
        );
      }
      yield* h.queue.pump();
      assert.deepEqual(yield* prompts, []);
    }),
  ),
);
