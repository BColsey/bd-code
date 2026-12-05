import {
  CoordinatorMergeApprovalError,
  type CoordinatorThreadStatus,
  type MergeApproval,
  OrchestratorMcpFailure,
  type ProviderInstanceId,
  type ServerSettings,
  type ThreadId,
  type ThreadStartedBy,
} from "@t3tools/contracts";
import {
  callerTree,
  decideSend,
  decideStart,
  delegateTarget,
  inTree,
  isCoordinatorInstance,
  mergeGate,
  type MergeRequest,
  type Refusal,
  type Tree,
} from "@bdcode/kit/coordinator-policy/policy";
import {
  mergeDeclinedMessage,
  mergeWaitMessage,
  refusalMessage,
} from "@bdcode/kit/coordinator-policy/messages";
import { checkSkill, ourSkillUrl } from "@bdcode/kit/hermes/skillCheck";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerSettingsService from "../serverSettings.ts";

type Scope = McpInvocationContext.McpInvocationScope;
type TargetInput =
  | {
      readonly providerInstanceId?: string | undefined;
      readonly driverKind?: string | undefined;
      readonly environmentId?: string | undefined;
    }
  | undefined;

export interface StartRequest {
  readonly count: number;
  /** Each new thread's target as the tool named it; undefined is the caller's own provider. */
  readonly targets: ReadonlyArray<TargetInput>;
}

/**
 * The coordinator policy (bd/specs/coordinator-policy.md): limits, loop guard and merge gate for
 * MCP callers in a coordinator's tree. The hooks below pass through where it is not provided.
 */
export class CoordinatorPolicy extends Context.Service<
  CoordinatorPolicy,
  {
    /** Refuses past a limit; otherwise records the starts, which `bind` ties to their threads. */
    readonly reserve: (
      scope: Scope,
      request: StartRequest,
    ) => Effect.Effect<ReadonlyArray<string>, OrchestratorMcpFailure>;
    readonly bind: (
      startIds: ReadonlyArray<string>,
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<void>;
    readonly refuseFromTree: (
      scope: Scope,
      refusal: Refusal,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly checkThreadWrite: (
      scope: Scope,
      threadId: ThreadId,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly checkSend: (
      scope: Scope,
      threadId: ThreadId,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly checkModelChange: (
      scope: Scope,
      threadId: ThreadId,
      instanceId: string,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly gateMerge: (
      scope: Scope,
      merge: MergeRequest & { readonly url: string; readonly auto: boolean },
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly threadStatus: (
      threadId: ThreadId,
    ) => Effect.Effect<CoordinatorThreadStatus, CoordinatorMergeApprovalError>;
  }
>()("t3/bd/CoordinatorPolicy") {}

const LIVE_RUN = "('preparing', 'queued', 'starting', 'running', 'waiting')";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export interface ApprovalRow {
  readonly approval_id: string;
  readonly thread_id: string;
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
  readonly head_sha: string;
  readonly method: string | null;
  readonly stack: number;
  readonly status: MergeApproval["status"];
  readonly requested_at: string;
  readonly decided_at: string | null;
}

export const approvalOf = (row: ApprovalRow): MergeApproval => ({
  id: row.approval_id,
  threadId: row.thread_id as ThreadId,
  host: row.host,
  repository: row.repository,
  number: row.number,
  url: row.url,
  headSha: row.head_sha,
  method: row.method,
  stack: row.stack === 1,
  status: row.status,
  requestedAt: row.requested_at,
  decidedAt: row.decided_at,
});

const refuse = (refusal: Refusal) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message: refusalMessage(refusal) });

const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "BD Code could not check the coordinator limits, so nothing was done. Try again.",
  });

const isFailure = Schema.is(OrchestratorMcpFailure);

// A refusal passes through; a failed read or write refuses too, so a broken check never admits.
const orUnavailable = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, (error) => (isFailure(error) ? error : unavailable()));

const coordinatorView = (settings: ServerSettings) => {
  const listed = settings.coordinator.providerInstanceIds;
  const isCoordinator = (instanceId: string) =>
    isCoordinatorInstance(
      instanceId,
      settings.providerInstances[instanceId as ProviderInstanceId],
      listed,
    );
  const drivers = new Set(
    Object.entries(settings.providerInstances)
      .filter(([instanceId]) => isCoordinator(instanceId))
      .map(([, instance]) => String(instance.driver)),
  );
  return { isCoordinator, drivers, limits: settings.coordinator };
};

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Starts in flight count as running only until the server that made them stops.
  const bootId = yield* randomUuidV4;
  // One check-and-record at a time, so parallel calls cannot all pass the same count.
  const lock = yield* Semaphore.make(1);
  const view = serverSettings.getSettings.pipe(Effect.map(coordinatorView));
  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);

  const recordedTree = Effect.fn("CoordinatorPolicy.recordedTree")(function* (threadId: string) {
    const rows = yield* sql<{ readonly tree_key: string; readonly depth: number }>`
      SELECT tree_key, depth FROM bd_coordinator_threads WHERE thread_id = ${threadId} LIMIT 1
    `;
    const row = rows[0];
    return row === undefined ? undefined : { key: row.tree_key, depth: row.depth };
  });

  const treeOf = Effect.fn("CoordinatorPolicy.treeOf")(function* (
    scope: Scope,
    isCoordinator: (instanceId: string) => boolean,
  ) {
    if (scope.thread !== undefined)
      return callerTree({
        kind: "thread",
        threadId: scope.thread.threadId,
        isCoordinator: isCoordinator(scope.thread.providerInstanceId),
        recorded: yield* recordedTree(scope.thread.threadId),
      });
    // A linked environment's work is limited by its own side and carries its link.
    if (scope.client !== undefined && scope.client.linked !== true)
      return callerTree({ kind: "sign-in", sessionId: scope.client.sessionId });
    return null;
  });

  const usageOf = Effect.fn("CoordinatorPolicy.usageOf")(function* (tree: Tree, now: number) {
    const rootThreadId = tree.key.startsWith("thread:") ? tree.key.slice("thread:".length) : null;
    const [active] = yield* sql<{ readonly n: number }>`
      SELECT COUNT(*) AS n FROM bd_coordinator_threads c
      WHERE c.tree_key = ${tree.key} AND (
        (c.thread_id IS NULL AND c.boot_id = ${bootId})
        OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs r
          WHERE r.thread_id = c.thread_id AND r.status IN ${sql.unsafe(LIVE_RUN)}
        )
      )
    `;
    const [started] = yield* sql<{ readonly n: number }>`
      SELECT COUNT(*) AS n FROM bd_coordinator_threads
      WHERE tree_key = ${tree.key} AND started_at >= ${iso(now - HOUR_MS)}
    `;
    const [tokens] = yield* sql<{ readonly n: number | null }>`
      SELECT SUM(
        COALESCE(json_extract(payload_json, '$.turnTokenUsage.inputTokens'), 0) +
        COALESCE(json_extract(payload_json, '$.turnTokenUsage.outputTokens'), 0)
      ) AS n
      FROM orchestration_v2_projection_provider_turns
      WHERE started_at >= ${iso(now - DAY_MS)} AND (
        thread_id = ${rootThreadId}
        OR thread_id IN (
          SELECT thread_id FROM bd_coordinator_threads
          WHERE tree_key = ${tree.key} AND thread_id IS NOT NULL
        )
      )
    `;
    return {
      active: active?.n ?? 0,
      startedLastHour: started?.n ?? 0,
      tokensLastDay: tokens?.n ?? 0,
    };
  });

  const record = Effect.fn("CoordinatorPolicy.record")(function* (
    tree: Tree,
    request: { readonly count: number; readonly targetsCoordinator: boolean },
    limits: ServerSettings["coordinator"],
  ) {
    const now = yield* nowMs;
    const refusal = decideStart(tree, request, yield* usageOf(tree, now), limits);
    if (refusal !== null) return yield* refuse(refusal);
    const startIds: Array<string> = [];
    for (let index = 0; index < request.count; index += 1) {
      const startId = yield* randomUuidV4;
      startIds.push(startId);
      yield* sql`
        INSERT INTO bd_coordinator_threads (start_id, tree_key, depth, started_at, boot_id, thread_id)
        VALUES (${startId}, ${tree.key}, ${tree.depth + 1}, ${iso(now)}, ${bootId}, NULL)
      `;
    }
    return startIds;
  });

  const reserve = Effect.fn("CoordinatorPolicy.reserve")(function* (
    scope: Scope,
    request: StartRequest,
  ) {
    const { isCoordinator, drivers, limits } = yield* view;
    const tree = yield* treeOf(scope, isCoordinator);
    if (tree === null || request.count === 0) return [];
    if (request.targets.some((target) => target?.environmentId !== undefined))
      return yield* refuse({ kind: "indirect", what: "start threads in a linked environment" });
    let targetsCoordinator = false;
    for (const target of request.targets) {
      const resolved = delegateTarget(target, scope.thread?.providerInstanceId ?? "", drivers);
      if (resolved.kind === "ambiguous")
        return yield* refuse({ kind: "ambiguous-target", driver: resolved.driver });
      if (resolved.kind === "instance" && isCoordinator(resolved.instanceId))
        targetsCoordinator = true;
    }
    return yield* lock.withPermits(1)(
      record(tree, { count: request.count, targetsCoordinator }, limits),
    );
  }, orUnavailable);

  const bind = Effect.fn("CoordinatorPolicy.bind")(
    function* (startIds: ReadonlyArray<string>, threadIds: ReadonlyArray<ThreadId>) {
      for (const [index, startId] of startIds.entries()) {
        const threadId = threadIds[index];
        if (threadId !== undefined)
          yield* sql`
            UPDATE bd_coordinator_threads SET thread_id = ${threadId}
            WHERE start_id = ${startId} AND NOT EXISTS (
              SELECT 1 FROM bd_coordinator_threads WHERE thread_id = ${threadId}
            )
          `;
      }
      // A replayed or failed launch leaves starts that made no new thread.
      if (startIds.length > 0)
        yield* sql`
          DELETE FROM bd_coordinator_threads
          WHERE thread_id IS NULL AND ${sql.in("start_id", startIds)}
        `;
    },
    Effect.ignore({ log: true }),
  );

  const refuseFromTree = Effect.fn("CoordinatorPolicy.refuseFromTree")(function* (
    scope: Scope,
    refusal: Refusal,
  ) {
    const { isCoordinator } = yield* view;
    if ((yield* treeOf(scope, isCoordinator)) !== null) return yield* refuse(refusal);
  }, orUnavailable);

  const checkThreadWrite = Effect.fn("CoordinatorPolicy.checkThreadWrite")(function* (
    scope: Scope,
    threadId: ThreadId,
  ) {
    const { isCoordinator } = yield* view;
    const tree = yield* treeOf(scope, isCoordinator);
    if (tree === null || inTree(tree, threadId, yield* recordedTree(threadId))) return;
    return yield* refuse({ kind: "outside-tree" });
  }, orUnavailable);

  const checkSend = Effect.fn("CoordinatorPolicy.checkSend")(function* (
    scope: Scope,
    threadId: ThreadId,
  ) {
    const { isCoordinator, limits } = yield* view;
    const tree = yield* treeOf(scope, isCoordinator);
    if (tree === null) return;
    const [live] = yield* sql<{ readonly n: number }>`
      SELECT COUNT(*) AS n FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND status IN ${sql.unsafe(LIVE_RUN)}
    `;
    const usage = yield* usageOf(tree, yield* nowMs);
    const refusal = decideSend(usage, limits, (live?.n ?? 0) > 0);
    if (refusal !== null) return yield* refuse(refusal);
  }, orUnavailable);

  const checkModelChange = Effect.fn("CoordinatorPolicy.checkModelChange")(function* (
    scope: Scope,
    threadId: ThreadId,
    instanceId: string,
  ) {
    const { isCoordinator } = yield* view;
    const tree = yield* treeOf(scope, isCoordinator);
    if (tree === null || !isCoordinator(instanceId)) return;
    // The coordinator thread may pick its own model; no thread in its tree may become one.
    if (tree.depth === 0 && tree.key === `thread:${threadId}`) return;
    return yield* refuse({ kind: "loop" });
  }, orUnavailable);

  const gateMerge = Effect.fn("CoordinatorPolicy.gateMerge")(function* (
    scope: Scope,
    merge: MergeRequest & { readonly url: string; readonly auto: boolean },
  ) {
    const { isCoordinator, limits } = yield* view;
    if (!limits.mergeNeedsApproval) return;
    if ((yield* treeOf(scope, isCoordinator)) === null) return;
    if (merge.auto) return yield* refuse({ kind: "auto-merge" });
    if (scope.thread === undefined)
      return yield* refuse({ kind: "indirect", what: "merge pull requests" });
    const threadId = scope.thread.threadId;
    const decide = Effect.fn("CoordinatorPolicy.decideMerge")(function* () {
      const rows = yield* sql<ApprovalRow>`
        SELECT * FROM bd_merge_approvals
        WHERE thread_id = ${threadId} AND host = ${merge.host}
          AND repository = ${merge.repository} AND number = ${merge.number}
        ORDER BY requested_at DESC
      `;
      const gate = mergeGate(merge, rows.map(approvalOf));
      if (gate.kind === "run") {
        // Spent before the merge runs, so one approval is one attempt.
        yield* sql`
          UPDATE bd_merge_approvals SET status = 'used'
          WHERE approval_id = ${gate.approvalId} AND status = 'approved'
        `;
        return;
      }
      if (gate.kind === "declined")
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: mergeDeclinedMessage(merge),
        });
      const approvalId = yield* randomUuidV4;
      if (gate.kind === "ask")
        yield* sql`
          INSERT INTO bd_merge_approvals (
            approval_id, thread_id, host, repository, number, url, head_sha, method, stack,
            status, requested_at, decided_at
          ) VALUES (
            ${approvalId}, ${threadId}, ${merge.host}, ${merge.repository},
            ${merge.number}, ${merge.url}, ${merge.headSha}, ${merge.method},
            ${merge.stack ? 1 : 0}, 'pending', ${iso(yield* nowMs)}, NULL
          )
        `;
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: mergeWaitMessage(merge),
      });
    });
    yield* lock.withPermits(1)(decide());
  }, orUnavailable);

  const threadStatus = Effect.fn("CoordinatorPolicy.threadStatus")(
    function* (threadId: ThreadId) {
      const rows = yield* sql<ApprovalRow>`
        SELECT * FROM bd_merge_approvals
        WHERE thread_id = ${threadId} AND status IN ('pending', 'approved')
        ORDER BY requested_at
      `;
      const settings = yield* serverSettings.getSettings;
      const { isCoordinator } = coordinatorView(settings);
      const [thread] = yield* sql<{ readonly instance: string | null }>`
        SELECT provider_instance_id AS instance
        FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
      `;
      const recorded = yield* recordedTree(threadId);
      const profile = settings.coordinator.hermesProfilePath;
      // The coordinator's own thread, or work an outside sign-in started.
      const showsSkill =
        (thread?.instance != null && isCoordinator(thread.instance)) ||
        recorded?.key.startsWith("session:") === true;
      const skill =
        profile === "" || !showsSkill
          ? null
          : yield* checkSkill(profile, yield* path.fromFileUrl(ourSkillUrl)).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
            );
      return { mergeApprovals: rows.map(approvalOf), skill };
    },
    Effect.mapError(
      () =>
        new CoordinatorMergeApprovalError({
          message: "BD Code could not read this thread's coordinator status.",
        }),
    ),
  );

  return CoordinatorPolicy.of({
    reserve,
    bind,
    refuseFromTree,
    checkThreadWrite,
    checkSend,
    checkModelChange,
    gateMerge,
    threadStatus,
  });
});

export const layer = Layer.effect(CoordinatorPolicy, make);

const policyAndScope = Effect.all([
  Effect.serviceOption(CoordinatorPolicy),
  Effect.serviceOption(McpInvocationContext.McpInvocationContext),
]);

const withPolicy = <A>(
  use: (
    policy: CoordinatorPolicy["Service"],
    scope: Scope,
  ) => Effect.Effect<A, OrchestratorMcpFailure>,
  otherwise: A,
) =>
  Effect.flatMap(policyAndScope, ([policy, scope]) =>
    Option.isSome(policy) && Option.isSome(scope)
      ? use(policy.value, scope.value)
      : Effect.succeed(otherwise),
  );

/** Wraps a launch: refuses past a limit, otherwise records the threads it started. */
const guardStarts =
  <S>(request: StartRequest, started: (result: S) => ReadonlyArray<ThreadId>) =>
  <A extends S, E, R>(
    launch: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | OrchestratorMcpFailure, R> =>
    Effect.flatMap(policyAndScope, ([policy, scope]) =>
      Option.isNone(policy) || Option.isNone(scope)
        ? launch
        : Effect.flatMap(policy.value.reserve(scope.value, request), (startIds) =>
            startIds.length === 0
              ? launch
              : launch.pipe(
                  Effect.onExit((exit) =>
                    policy.value.bind(startIds, Exit.isSuccess(exit) ? started(exit.value) : []),
                  ),
                ),
          ),
    );

export const guardDelegation = (input: { readonly target?: TargetInput }) =>
  guardStarts(
    { count: 1, targets: [input.target] },
    (result: { childThreadId: ThreadId | null }) =>
      result.childThreadId === null ? [] : [result.childThreadId],
  );

export const guardCreation = (input: {
  readonly threads: ReadonlyArray<{ readonly target?: TargetInput }>;
}) =>
  guardStarts(
    { count: input.threads.length, targets: input.threads.map((thread) => thread.target) },
    (result: { threads: ReadonlyArray<{ threadId: ThreadId }> }) =>
      result.threads.map((thread) => thread.threadId),
  );

/** A replayed launch made its thread already, so only a new one counts. */
export const guardLaunch = (replaying: boolean, instanceId: string) =>
  guardStarts(
    { count: replaying ? 0 : 1, targets: [{ providerInstanceId: instanceId }] },
    (result: { projection: { thread: { id: ThreadId } } }) => [result.projection.thread.id],
  );

/** For a tool a coordinator's tree may not use at all, such as one that starts threads later. */
export const refuseFromTree = (what: string) =>
  withPolicy(
    (policy, scope) => policy.refuseFromTree(scope, { kind: "indirect", what }),
    undefined,
  );

/** A coordinator's tree may change only its own threads. */
export const checkThreadWrite = (threadId: ThreadId) =>
  withPolicy((policy, scope) => policy.checkThreadWrite(scope, threadId), undefined);

/** A send can start a run, so it needs room under the limits. */
export const checkSend = (threadId: ThreadId) =>
  withPolicy((policy, scope) => policy.checkSend(scope, threadId), undefined);

export const checkModelChange = (threadId: ThreadId, instanceId: string | undefined) =>
  instanceId === undefined
    ? Effect.void
    : withPolicy(
        (policy, scope) => policy.checkModelChange(scope, threadId, instanceId),
        undefined,
      );

/** Holds a coordinator's merge until a person approves it in BD Code. */
export const gateMerge = (
  pullRequest: {
    readonly host: string;
    readonly repository: string;
    readonly number: number;
    readonly url: string;
  },
  input: {
    readonly expectedHeadSha: string;
    readonly method?: string | undefined;
    readonly auto?: boolean | undefined;
    readonly stack?: boolean | undefined;
  },
) =>
  withPolicy(
    (policy, scope) =>
      policy.gateMerge(scope, {
        ...pullRequest,
        headSha: input.expectedHeadSha,
        method: input.method ?? null,
        auto: input.auto === true,
        stack: input.stack === true,
      }),
    undefined,
  );

/** Who started a thread through MCP: the calling thread, else an outside sign-in. */
export const startedBy = (
  scope: Scope,
  caller: { readonly id: ThreadId; readonly title: string } | undefined,
): { readonly startedBy?: ThreadStartedBy } => {
  if (caller !== undefined)
    return { startedBy: { kind: "thread", id: caller.id, label: caller.title } };
  // A linked environment's work already names it as `linkOrigin`.
  if (scope.client === undefined || scope.client.linked === true) return {};
  return { startedBy: { kind: "sign-in", id: scope.client.sessionId, label: scope.client.label } };
};
