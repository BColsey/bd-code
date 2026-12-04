import { it, assert } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type DelegationKind,
  type DelegationSettings,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderRuntimeRecovery from "../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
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

const queuePolicy = (overrides: Partial<DelegationSettings>): DelegationSettings => ({
  ...DEFAULT_SERVER_SETTINGS.delegation,
  enabled: true,
  ...overrides,
});

const harness = Effect.fn("DelegationQueueTest.harness")(function* (
  name: string,
  policy: DelegationSettings,
) {
  const cwd = yield* checkpointWorkspace(name);
  const faults = {
    brokenChild: undefined as ThreadId | undefined,
    failPreparation: false,
    queueReads: 0,
  };
  let wrapped: ProjectionStore.ProjectionStoreV2Shape | undefined;
  const context = yield* Layer.build(
    ProviderReplayHarness.layerWithRegistry({ name, runtimePolicyOverride: { cwd } }, registry, {
      runEffectWorker: false,
      serverSettings: { delegation: policy },
      wrapProjectionStore: (store) => {
        wrapped = {
          ...store,
          getThreadRecords: (threadId, fields, filter) =>
            threadId === faults.brokenChild
              ? Effect.fail(new ProjectionStore.ProjectionStoreReadError({ threadId }))
              : store.getThreadRecords(threadId, fields, filter),
          listDelegationQueue: () => {
            faults.queueReads += 1;
            return store.listDelegationQueue().pipe(
              Effect.map((tasks) =>
                tasks.map((task) =>
                  task.childThreadId === faults.brokenChild && task.delegation !== undefined
                    ? {
                        ...task,
                        delegation: {
                          ...task.delegation,
                          workspaceKey: "/missing-workspace-fixture",
                        },
                      }
                    : task,
                ),
              ),
            );
          },
        };
        return wrapped;
      },
    }),
  );
  const engine = Context.get(context, Orchestrator.OrchestratorV2);
  const store = wrapped!;
  const prepared: Array<ThreadId> = [];
  const createParent = (id: ThreadId) =>
    Effect.gen(function* () {
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create:${id}`),
        threadId: id,
        projectId: ProjectId.make("project:queue"),
        title: id,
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
        commandId: CommandId.make(`start:${id}`),
        threadId: id,
        messageId: MessageId.make(`message:${id}`),
        text: "Coordinate",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
    });
  const submit = (
    id: string,
    kind: DelegationKind,
    owner: ThreadId,
    workspaceStrategy?: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ) =>
    Effect.gen(function* () {
      const run = (yield* engine.getThreadProjection(owner)).runs[0]!;
      return yield* engine.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make(id),
        parentThreadId: owner,
        parentRunId: run.id,
        parentNodeId: run.rootNodeId!,
        delegationKind: kind,
        ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
        task: id,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
    });
  // Each call is a separate queue instance, as after a restart.
  const makeQueue = (queueSettings: DelegationSettings = policy) =>
    DelegationQueue.DelegationQueue.pipe(
      Effect.provide(
        DelegationQueue.layer.pipe(
          Layer.provide(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              prepareRun: (input) =>
                faults.failPreparation
                  ? Effect.die("preparation interrupted")
                  : Effect.sync(() => {
                      prepared.push(input.threadId);
                    }),
            }),
          ),
          Layer.provide(Layer.succeed(ProjectionStore.ProjectionStoreV2, store)),
          Layer.provide(ServerSettings.layerTest({ delegation: queueSettings })),
          Layer.provide(NodeServices.layer),
        ),
      ),
      Effect.provide(context),
    );
  const makeRecovery = ProviderRuntimeRecovery.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(ProjectionStore.ProjectionStoreV2, store),
        ServerSettings.layerTest({ delegation: policy }),
        IdAllocator.layer,
      ),
    ),
    Effect.provide(context),
  );
  const tasksNamed = (prompt: string) =>
    store
      .listDelegationQueue()
      .pipe(Effect.map((tasks) => tasks.find((task) => task.prompt === prompt)!));
  const admitted = (kind: DelegationKind) =>
    store
      .listDelegationQueue()
      .pipe(
        Effect.map((tasks) =>
          tasks.filter(
            (task) => task.delegation?.kind === kind && task.delegation.state === "admitted",
          ),
        ),
      );
  // What the coordinator's conversation shows for a task: its node and turn item.
  const taskItem = (taskId: NodeId) =>
    engine
      .getThreadRecords(owner, ["nodes", "turnItems"], {
        nodeIds: [taskId],
        turnItemNodeIds: [taskId],
        turnItemTypes: ["subagent"],
      })
      .pipe(
        Effect.map((parent) => ({
          node: parent.nodes[0]!.status,
          item: parent.turnItems[0]!.status,
        })),
      );
  return {
    cwd,
    engine,
    store,
    faults,
    prepared,
    createParent,
    submit,
    makeQueue,
    makeRecovery,
    tasksNamed,
    taskItem,
    admitted,
  };
});

const owner = ThreadId.make("owner");
const otherOwner = ThreadId.make("other-owner");

it.effect("admits within each coordinator's limits and prepares only admitted tasks", () =>
  Effect.gen(function* () {
    const h = yield* harness(
      "bd-delegation-limits",
      queuePolicy({ assessmentConcurrency: 1, assessmentTaskBudget: 2 }),
    );
    yield* h.createParent(owner);
    yield* h.submit("assessment-one", "assessment", owner);
    yield* h.submit("assessment-two", "assessment", owner);
    yield* h.submit("assessment-one", "assessment", owner);
    const budget = yield* h.submit("assessment-over-budget", "assessment", owner).pipe(Effect.flip);
    assert.include(String(budget.cause), "budget exhausted");

    const queued = yield* h.store.listDelegationQueue();
    assert.equal(queued.length, 2);
    assert.isTrue(queued.every((task) => task.delegation?.state === "queued"));
    assert.isTrue(queued.every((task) => task.status === "pending"));
    // The coordinator's own task card reads queued, not running, until admission.
    assert.deepEqual(yield* h.taskItem(queued[0]!.id), { node: "pending", item: "pending" });
    const first = queued[0]!;
    const firstChild = yield* h.engine.getThreadProjection(first.childThreadId!);
    assert.equal(firstChild.runs[0]?.status, "preparing");
    const release = yield* h.engine
      .dispatch({
        type: "prepared-run.release",
        commandId: CommandId.make("bypass-queue"),
        threadId: first.childThreadId!,
        runId: firstChild.runs[0]!.id,
      })
      .pipe(Effect.flip);
    assert.include(String(release.cause), "queued");

    const queue = yield* h.makeQueue();
    yield* Effect.all([queue.pump(), queue.pump()], { concurrency: "unbounded" });
    yield* (yield* h.makeQueue()).pump();
    const admitted = yield* h.admitted("assessment");
    assert.equal(admitted.length, 1);
    assert.equal(admitted[0]!.status, "running");
    assert.deepEqual(yield* h.taskItem(admitted[0]!.id), { node: "running", item: "running" });
    const waiting = (yield* h.store.listDelegationQueue()).find(
      (task) => task.delegation?.state === "queued",
    )!;
    assert.include(waiting.progress!, "1/1");
    assert.deepEqual(yield* h.taskItem(waiting.id), { node: "pending", item: "pending" });
    assert.deepEqual([...new Set(h.prepared)], [admitted[0]!.childThreadId]);
    const waitingChild = yield* h.engine.getThreadProjection(waiting.childThreadId!);
    assert.equal(waitingChild.runs[0]?.status, "preparing");

    yield* h.createParent(otherOwner);
    yield* h.submit("other-assessment", "assessment", otherOwner);
    yield* queue.pump();
    assert.deepEqual(
      (yield* h.admitted("assessment")).map((task) => task.threadId).toSorted(),
      [otherOwner, owner].toSorted(),
    );
  }).pipe(Effect.scoped),
);

it.effect("admits one implementation task per checkout across coordinators", () =>
  Effect.gen(function* () {
    const h = yield* harness("bd-delegation-writers", queuePolicy({}));
    yield* h.createParent(owner);
    yield* h.createParent(otherOwner);
    yield* h.submit("assessment", "assessment", owner);
    const queue = yield* h.makeQueue();
    yield* queue.pump();
    // An admitted task whose records cannot be read must not stall the others.
    h.faults.brokenChild = (yield* h.tasksNamed("assessment")).childThreadId!;

    yield* h.submit("writer-one", "implementation", owner);
    yield* h.submit("writer-two", "implementation", otherOwner);
    yield* Effect.all([queue.pump(), queue.pump()], { concurrency: "unbounded" });
    h.faults.brokenChild = undefined;
    assert.equal((yield* h.admitted("implementation")).length, 1);
    const blocked = (yield* h.store.listDelegationQueue()).find(
      (task) => task.delegation?.state === "queued",
    )!;
    assert.include(blocked.progress!, "workspace is owned");

    yield* h.submit("writer-worktree-alias", "implementation", otherOwner, {
      type: "worktree",
      baseRef: "HEAD",
    });
    const alias = yield* h.tasksNamed("writer-worktree-alias");
    assert.equal(alias.delegation?.workspaceKey, `worktree:${alias.childThreadId}`);
    yield* h.engine.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("record-alias-worktree"),
      threadId: alias.childThreadId!,
      worktreePath: h.cwd,
    });
    yield* queue.pump();
    const aliasState = yield* h.tasksNamed("writer-worktree-alias");
    assert.equal(aliasState.delegation?.state, "queued");
    assert.include(aliasState.progress!, "workspace is owned");
    assert.equal((yield* h.admitted("implementation")).length, 1);
  }).pipe(Effect.scoped),
);

it.effect("frees a cancelled task's slot and keeps queued tasks across a restart", () =>
  Effect.gen(function* () {
    const h = yield* harness("bd-delegation-restart", queuePolicy({ assessmentConcurrency: 1 }));
    yield* h.createParent(owner);
    yield* h.submit("assessment-one", "assessment", owner);
    yield* h.submit("assessment-two", "assessment", owner);
    yield* h.submit("assessment-three", "assessment", owner);
    const queue = yield* h.makeQueue();
    yield* queue.pump();
    const first = yield* h.tasksNamed("assessment-one");
    assert.equal(first.delegation?.state, "admitted");
    const firstChild = yield* h.engine.getThreadProjection(first.childThreadId!);
    yield* h.engine.dispatch({
      type: "run.interrupt",
      commandId: CommandId.make("cancel-first-assessment"),
      threadId: first.childThreadId!,
      runId: firstChild.runs[0]!.id,
    });
    yield* h.engine.recoverDelegatedTasks;
    yield* queue.pump();
    assert.isUndefined(yield* h.tasksNamed("assessment-one"));
    const [interrupted] = yield* h.admitted("assessment");
    assert.isDefined(interrupted);
    const followup = yield* h.engine
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("reuse-settled-child"),
        threadId: first.childThreadId!,
        messageId: MessageId.make("message:reuse"),
        text: "Bypass admission",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.flip);
    assert.include(String(followup.cause), "Submit a new delegate_task");

    const retained = (yield* h.store.listDelegationQueue()).find(
      (task) => task.delegation?.state === "queued",
    )!;
    const recovery = yield* h.makeRecovery;
    yield* queue.pause();
    yield* recovery.reconcile("shutdown");
    yield* queue.pump();
    assert.equal((yield* h.tasksNamed(retained.prompt)).delegation?.state, "queued");

    yield* recovery.reconcile("startup");
    const retainedChild = yield* h.engine.getThreadProjection(retained.childThreadId!);
    assert.equal(retainedChild.runs[0]?.status, "preparing");
    assert.isTrue(
      retainedChild.turnItems.some(
        (item) => item.type === "command_execution" && item.status === "running",
      ),
    );
    // Preparation interrupted by the restart is cancelled as for any delegated task.
    const interruptedChild = yield* h.engine.getThreadProjection(interrupted!.childThreadId!);
    assert.notEqual(interruptedChild.runs[0]?.status, "preparing");
    yield* h.engine.recoverDelegatedTasks;
    h.prepared.length = 0;
    yield* (yield* h.makeQueue()).pump();
    assert.equal((yield* h.tasksNamed(retained.prompt)).delegation?.state, "admitted");
    assert.deepEqual(h.prepared, [retained.childThreadId]);
    assert.equal((yield* h.admitted("assessment")).length, 1);
  }).pipe(Effect.scoped),
);

it.effect("retries an admitted task's preparation on the next pump", () =>
  Effect.gen(function* () {
    const h = yield* harness("bd-delegation-prepare-retry", queuePolicy({}));
    yield* h.createParent(owner);
    yield* h.submit("assessment", "assessment", owner);
    const queue = yield* h.makeQueue();
    h.faults.failPreparation = true;
    yield* queue.pump();
    const task = yield* h.tasksNamed("assessment");
    assert.equal(task.delegation?.state, "admitted");
    assert.deepEqual(h.prepared, []);
    h.faults.failPreparation = false;
    yield* queue.pump();
    assert.deepEqual(h.prepared, [task.childThreadId]);
  }).pipe(Effect.scoped),
);

it.effect("with the queue off, starts delegated tasks as before and stops reading the queue", () =>
  Effect.gen(function* () {
    const off = { ...DEFAULT_SERVER_SETTINGS.delegation, implementationTaskBudget: 0 };
    const h = yield* harness("bd-delegation-off", off);
    yield* h.createParent(owner);
    yield* h.submit("writer-one", "implementation", owner);
    yield* h.submit("writer-two", "implementation", owner);
    const tasks = yield* h.store.listDelegationQueue();
    assert.equal(tasks.length, 2);
    assert.isTrue(
      tasks.every((task) => task.delegation === undefined && task.status === "running"),
    );
    for (const task of tasks) {
      const child = yield* h.engine.getThreadProjection(task.childThreadId!);
      assert.notEqual(child.runs[0]?.status, "preparing");
    }

    const queue = yield* h.makeQueue();
    h.faults.queueReads = 0;
    yield* queue.pump();
    yield* queue.pump();
    assert.equal(h.faults.queueReads, 1);
    assert.deepEqual(h.prepared, []);
  }).pipe(Effect.scoped),
);

it.effect(
  "keeps admitting already queued tasks within their limits after the queue is turned off",
  () =>
    Effect.gen(function* () {
      const policy = queuePolicy({ assessmentConcurrency: 1 });
      const h = yield* harness("bd-delegation-turned-off", policy);
      yield* h.createParent(owner);
      yield* h.submit("assessment-one", "assessment", owner);
      yield* h.submit("assessment-two", "assessment", owner);
      const queue = yield* h.makeQueue({ ...policy, enabled: false });
      yield* queue.pump();
      yield* queue.pump();
      assert.equal((yield* h.admitted("assessment")).length, 1);
      assert.include((yield* h.tasksNamed("assessment-two")).progress!, "1/1");
    }).pipe(Effect.scoped),
);

it.effect("a restart cancels an admitted task whose workspace was still being prepared", () =>
  Effect.gen(function* () {
    const h = yield* harness(
      "bd-delegation-restart-preparing",
      queuePolicy({ assessmentConcurrency: 1 }),
    );
    yield* h.createParent(owner);
    yield* h.submit("assessment-one", "assessment", owner);
    yield* h.submit("assessment-two", "assessment", owner);
    const queue = yield* h.makeQueue();
    yield* queue.pump();
    const preparing = yield* h.tasksNamed("assessment-one");
    assert.equal(preparing.delegation?.state, "admitted");
    assert.deepEqual(h.prepared, [preparing.childThreadId]);

    // The restart lands after admission and before the child's run leaves preparation.
    const recovery = yield* h.makeRecovery;
    yield* queue.pause();
    yield* recovery.reconcile("shutdown");
    yield* recovery.reconcile("startup");
    const child = yield* h.engine.getThreadProjection(preparing.childThreadId!);
    assert.deepEqual(
      child.runs.map((run) => run.status),
      ["cancelled"],
    );
    yield* h.engine.recoverDelegatedTasks;
    const ended = (yield* h.engine.getThreadProjection(owner)).subagents.find(
      (task) => task.id === preparing.id,
    )!;
    assert.equal(ended.status, "cancelled");
    assert.isFalse((yield* h.store.listDelegationQueue()).some((task) => task.id === preparing.id));

    // Its slot goes to the next queued task; the cancelled one is not resumed.
    h.prepared.length = 0;
    yield* (yield* h.makeQueue()).pump();
    assert.equal((yield* h.tasksNamed("assessment-two")).delegation?.state, "admitted");
    const two = yield* h.tasksNamed("assessment-two");
    assert.deepEqual(h.prepared, [two.childThreadId]);
  }).pipe(Effect.scoped),
);
