import { CommandId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { listAdmissionCandidates } from "./delegationAdmission.ts";
import { delegationBlocker } from "./delegationPolicy.ts";
import { forkParked } from "../serverActivation.ts";
import * as InertMode from "./inert/InertMode.ts";

export class DelegationQueue extends Context.Service<
  DelegationQueue,
  {
    readonly pump: () => Effect.Effect<void>;
    readonly pause: () => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/bd/DelegationQueue") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const launch = yield* ThreadLaunchService.ThreadLaunchService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  // The only admitter: one pump at a time, so each admission commits before the next one reads.
  const permits = yield* Semaphore.make(1);
  let paused = false;
  // With the queue off, only already queued or admitted records need a read; installs that never
  // turned it on skip the read on every lifecycle event.
  let tracking = true;
  const pump = Effect.fn("DelegationQueue.pump")(
    function* () {
      if (paused) return;
      const policy = (yield* settings.getSettings).delegation;
      if (!tracking && !policy.enabled) return;
      let tasks = yield* listAdmissionCandidates(projections, fileSystem);
      tracking = tasks.some((task) => task.delegation !== undefined);
      for (const candidate of tasks) {
        if (paused) break;
        if (candidate.delegation === undefined || candidate.childThreadId === null) continue;
        yield* Effect.gen(function* () {
          let task = tasks.find((task) => task.id === candidate.id);
          if (task?.delegation === undefined || task.childThreadId === null) return;
          if (task.delegation.state === "queued") {
            const blocker = delegationBlocker(task, tasks, policy);
            if (blocker !== undefined && blocker === task.progress) return;
            const receipt = yield* engine.dispatch({
              type: "delegated_task.admit",
              commandId: CommandId.make(`bd:admit:${yield* randomUuidV4}`),
              parentThreadId: task.threadId,
              taskId: task.id,
            });
            tasks = yield* listAdmissionCandidates(projections, fileSystem);
            const updated = receipt.storedEvents.find(
              (event) => event.event.type === "subagent.updated",
            );
            if (
              updated?.event.type !== "subagent.updated" ||
              updated.event.payload.delegation?.state !== "admitted"
            )
              return;
            task = updated.event.payload;
          }
          if (task.childThreadId === null) return;
          const child = yield* projections.getThreadRecords(task.childThreadId, ["runs"]);
          if (child.thread.archivedAt !== null || child.thread.deletedAt !== null) return;
          const run = child.runs.find((run) => run.status === "preparing");
          if (run !== undefined)
            yield* launch.prepareRun({
              commandId: CommandId.make(`bd:delegation:prepare:${task.id}`),
              threadId: task.childThreadId,
              runId: run.id,
            });
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "Delegation task could not advance; other tasks remain eligible",
                  {
                    taskId: candidate.id,
                    cause,
                  },
                ),
          ),
        );
      }
    },
    permits.withPermits(1),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "Delegation queue could not advance; retained tasks will be reconciled on the next event or restart",
            { cause },
          ),
    ),
  );
  const pause = Effect.fn("DelegationQueue.pause")(function* () {
    paused = true;
    yield* permits.withPermits(1)(Effect.void);
  });
  const start = Effect.fn("DelegationQueue.start")(function* () {
    // The inert server mode admits nothing (bd/inert/InertMode.ts).
    if ((yield* InertMode.InertMode).enabled) return;
    yield* forkParked(
      Effect.gen(function* () {
        yield* engine.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "subagent.updated" ||
              event.type === "run.updated" ||
              event.type === "run.created",
          ),
          Stream.runForEach((event) => {
            if (event.type === "subagent.updated" && event.payload.delegation !== undefined)
              tracking = true;
            return pump();
          }),
          Effect.forkScoped,
        );
        const changes = yield* settings.subscribeChanges;
        yield* changes.pipe(
          Stream.runForEach(() => pump()),
          Effect.forkScoped,
        );
        yield* pump();
      }),
    );
  });
  return { pump, pause, start } satisfies DelegationQueue["Service"];
});
export const layer = Layer.effect(DelegationQueue, make);
export const worker = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* DelegationQueue).start();
  }),
).pipe(Layer.provideMerge(layer));
