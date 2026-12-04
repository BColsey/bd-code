import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings as ServerSettingsSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";
import { decideMerge } from "./coordinatorApprovalRpc.ts";

const hermes = ProviderInstanceId.make("hermes");
const claude = ProviderInstanceId.make("claudeAgent");
const coordinator = ThreadId.make("coordinator");

type Limits = Partial<ServerSettingsSnapshot["coordinator"]>;

const settingsLayer = (limits: Limits) =>
  ServerSettings.layerTest({
    providerInstances: {
      [hermes]: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        config: { agentId: "hermes-agent" },
      },
      [claude]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
    },
    coordinator: limits,
  });

const threadScope = (
  threadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:bd-coordinator"),
  requestNamespace: `provider-session:${threadId}`,
  thread: { threadId, providerSessionId: `provider-session:${threadId}`, providerInstanceId },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const asCoordinator = threadScope(coordinator, hermes);

const signIn: McpInvocationContext.McpInvocationScope = {
  ...asCoordinator,
  requestNamespace: "client:hermes",
  thread: undefined,
  client: { sessionId: "session-hermes", label: "Hermes", access: "approval-required" },
};

const as =
  (scope: McpInvocationContext.McpInvocationScope) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, McpInvocationContext.McpInvocationContext, scope);

const isMcpFailure = Schema.is(OrchestratorMcpFailure);

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.isTrue(Exit.isFailure(exit), "expected a refusal");
  const reason = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
  const error = reason?._tag === "Fail" ? reason.error : undefined;
  assert.isTrue(isMcpFailure(error), "expected an OrchestratorMcpFailure");
  return isMcpFailure(error) ? error : undefined;
};

/**
 * The policy over a real SQLite file, rebuilt per `boot` like a server restart. `launch` stands in
 * for ThreadLaunchService: it records each new thread with a running run, as the projection does.
 */
const harness = Effect.fn("CoordinatorPolicyTest.harness")(function* (limits: Limits = {}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "bd-coordinator-" });
  const dbPath = path.join(directory, "state.sqlite");
  let launched = 0;
  let nextThread = 0;

  const boot = <A, E>(
    body: Effect.Effect<A, E, CoordinatorPolicy.CoordinatorPolicy | SqlClient.SqlClient>,
  ) =>
    Effect.provide(
      body,
      CoordinatorPolicy.layer.pipe(
        Layer.provideMerge(SqlitePersistence.layerFromPath(dbPath)),
        Layer.provide(settingsLayer(limits)),
        Layer.provide(NodeServices.layer),
      ),
    );

  const launchThreads = Effect.fn("CoordinatorPolicyTest.launch")(function* (count: number) {
    const sql = yield* SqlClient.SqlClient;
    const threads: Array<{ threadId: ThreadId }> = [];
    for (let index = 0; index < count; index += 1) {
      nextThread += 1;
      launched += 1;
      const threadId = ThreadId.make(`worker-${nextThread}`);
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES (${`run:${threadId}`}, ${threadId}, 1, 'claudeAgent', 'running', '', '{}')
      `;
      threads.push({ threadId });
    }
    return { threads };
  });

  const createThreads = (count: number, instanceId: string = claude) =>
    launchThreads(count).pipe(
      CoordinatorPolicy.guardCreation({
        threads: Array.from({ length: count }, () => ({
          target: { providerInstanceId: instanceId },
        })),
      }),
    );

  const delegate = (target: { providerInstanceId?: string; driverKind?: string } | undefined) =>
    launchThreads(1).pipe(
      Effect.map(({ threads }) => ({ childThreadId: threads[0]!.threadId })),
      CoordinatorPolicy.guardDelegation({ target }),
    );

  const finish = Effect.fn("CoordinatorPolicyTest.finish")(function* (threadId: ThreadId) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE orchestration_v2_projection_runs SET status = 'completed' WHERE thread_id = ${threadId}
    `;
  });

  return {
    boot,
    createThreads,
    delegate,
    finish,
    launched: () => launched,
  };
});

const merge = {
  host: "github.com",
  repository: "bcolsey/bdcode",
  number: 7,
  url: "https://github.com/bcolsey/bdcode/pull/7",
};
const mergeInput = { expectedHeadSha: "abc123", method: "squash" };

it.layer(NodeServices.layer)("CoordinatorPolicy", (it) => {
  it.effect("a fifty-thread brief is stopped at the active and hourly limits", () =>
    Effect.gen(function* () {
      const h = yield* harness({ maxActiveThreads: 3, maxThreadsPerHour: 10 });
      yield* h.boot(
        Effect.gen(function* () {
          const all = failureOf(yield* Effect.exit(h.createThreads(50).pipe(as(asCoordinator))));
          assert.equal(all?.code, "capability_denied");
          assert.include(all?.message, "at most 3 threads may run at once");
          assert.equal(h.launched(), 0);

          const results = [];
          for (let index = 0; index < 50; index += 1)
            results.push(yield* Effect.exit(h.createThreads(1).pipe(as(asCoordinator))));
          assert.equal(results.filter(Exit.isSuccess).length, 3);
          assert.equal(h.launched(), 3);
          assert.include(failureOf(results[3]!)?.message, "at most 3 threads may run at once");

          // A finished thread frees its place; the hour still counts every start.
          for (let index = 1; index <= 3; index += 1)
            yield* h.finish(ThreadId.make(`worker-${index}`));
          for (let index = 0; index < 50; index += 1) {
            const exit = yield* Effect.exit(h.createThreads(1).pipe(as(asCoordinator)));
            if (Exit.isFailure(exit)) {
              assert.include(failureOf(exit)?.message, "at most 10 threads may start per hour");
              break;
            }
            yield* h.finish(ThreadId.make(`worker-${h.launched()}`));
          }
          assert.equal(h.launched(), 10);

          yield* TestClock.adjust("61 minutes");
          yield* h.createThreads(1).pipe(as(asCoordinator));
          assert.equal(h.launched(), 11);
        }),
      );
    }),
  );

  it.effect("the daily token cap stops new threads", () =>
    Effect.gen(function* () {
      const h = yield* harness({ maxTokensPerDay: 1000 });
      yield* h.boot(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const usage = JSON.stringify({ turnTokenUsage: { inputTokens: 900, outputTokens: 100 } });
          yield* sql`
            INSERT INTO orchestration_v2_projection_provider_turns
              (provider_turn_id, thread_id, provider_thread_id, node_id, ordinal, status,
               started_at, payload_json)
            VALUES ('turn-1', ${coordinator}, 'native-1', 'node-1', 1, 'completed',
              '1970-01-01T00:00:00.000Z', ${usage})
          `;
          const refused = failureOf(yield* Effect.exit(h.createThreads(1).pipe(as(asCoordinator))));
          assert.include(refused?.message, "daily token limit reached (1000 of 1000");
          assert.equal(h.launched(), 0);

          yield* TestClock.adjust("25 hours");
          yield* h.createThreads(1).pipe(as(asCoordinator));
          assert.equal(h.launched(), 1);
        }),
      );
    }),
  );

  it.effect("a worker that tries to start the coordinator is refused", () =>
    Effect.gen(function* () {
      const h = yield* harness({ maxDepth: 2 });
      yield* h.boot(
        Effect.gen(function* () {
          yield* h.delegate({ providerInstanceId: claude }).pipe(as(asCoordinator));
          const asWorker = as(threadScope(ThreadId.make("worker-1"), claude));
          const loop = "cannot use a coordinator as its provider";

          for (const target of [{ providerInstanceId: hermes }, { driverKind: "acpRegistry" }]) {
            const refused = failureOf(yield* Effect.exit(h.delegate(target).pipe(asWorker)));
            assert.equal(refused?.code, "capability_denied");
          }
          assert.include(
            failureOf(yield* Effect.exit(h.delegate({ providerInstanceId: hermes }).pipe(asWorker)))
              ?.message,
            loop,
          );
          assert.include(
            failureOf(yield* Effect.exit(h.createThreads(1, hermes).pipe(asWorker)))?.message,
            loop,
          );
          assert.include(
            failureOf(
              yield* Effect.exit(
                CoordinatorPolicy.checkModelChange(ThreadId.make("worker-1"), hermes).pipe(
                  asWorker,
                ),
              ),
            )?.message,
            loop,
          );
          // The coordinator cannot start a second coordinator either.
          assert.include(
            failureOf(yield* Effect.exit(h.delegate(undefined).pipe(as(asCoordinator))))?.message,
            loop,
          );
          assert.equal(h.launched(), 1);

          yield* h.delegate({ providerInstanceId: claude }).pipe(asWorker);
          assert.equal(h.launched(), 2);
        }),
      );
    }),
  );

  it.effect("the default depth keeps workers from starting threads", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.boot(
        Effect.gen(function* () {
          yield* h.delegate({ providerInstanceId: claude }).pipe(as(asCoordinator));
          const asWorker = as(threadScope(ThreadId.make("worker-1"), claude));
          const refused = failureOf(
            yield* Effect.exit(h.delegate({ providerInstanceId: claude }).pipe(asWorker)),
          );
          assert.include(refused?.message, "delegation depth limit is 1");
          assert.equal(h.launched(), 1);
        }),
      );
    }),
  );

  it.effect("a child the delegation queue holds counts as active, so the two share one count", () =>
    Effect.gen(function* () {
      const h = yield* harness({ maxActiveThreads: 1 });
      yield* h.boot(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* h.delegate({ providerInstanceId: claude }).pipe(as(asCoordinator));
          yield* h.finish(ThreadId.make("worker-1"));
          // ADR 0008: a child waits for admission in a `preparing` run; a set-aside one is `queued`.
          for (const status of ["preparing", "queued"]) {
            yield* sql`
              UPDATE orchestration_v2_projection_runs SET status = ${status}
              WHERE thread_id = ${ThreadId.make("worker-1")}
            `;
            const refused = failureOf(
              yield* Effect.exit(
                h.delegate({ providerInstanceId: claude }).pipe(as(asCoordinator)),
              ),
            );
            assert.include(refused?.message, "at most 1 thread may run at once; 1 running");
            yield* h.finish(ThreadId.make("worker-1"));
          }
          yield* h.delegate({ providerInstanceId: claude }).pipe(as(asCoordinator));
          assert.equal(h.launched(), 2);
        }),
      );
    }),
  );

  it.effect("a tree changes only its own threads", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.boot(
        Effect.gen(function* () {
          yield* h.delegate({ providerInstanceId: claude }).pipe(as(asCoordinator));
          const other = ThreadId.make("someone-elses");
          for (const scope of [asCoordinator, threadScope(ThreadId.make("worker-1"), claude)]) {
            const refused = failureOf(
              yield* Effect.exit(CoordinatorPolicy.checkThreadWrite(other).pipe(as(scope))),
            );
            assert.include(refused?.message, "only threads it started");
          }
          yield* CoordinatorPolicy.checkThreadWrite(ThreadId.make("worker-1")).pipe(
            as(asCoordinator),
          );
          // A thread outside any coordinator's tree is not limited.
          yield* CoordinatorPolicy.checkThreadWrite(other).pipe(
            as(threadScope(ThreadId.make("plain"), claude)),
          );
        }),
      );
    }),
  );

  it.effect("a merge attempted by the coordinator waits for a person", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.boot(
        Effect.gen(function* () {
          const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
          const attempt = Effect.exit(
            CoordinatorPolicy.gateMerge(merge, mergeInput).pipe(as(asCoordinator)),
          );

          const waiting = failureOf(yield* attempt);
          assert.equal(waiting?.code, "capability_denied");
          assert.include(waiting?.message, "needs a person's approval");
          failureOf(yield* attempt);
          const [pending] = (yield* policy.threadStatus(coordinator)).mergeApprovals;
          assert.equal((yield* policy.threadStatus(coordinator)).mergeApprovals.length, 1);
          assert.equal(pending?.status, "pending");

          yield* decideMerge({ approvalId: pending!.id, decision: "approve" });
          // Approved for this head and method only, and for one attempt.
          failureOf(
            yield* Effect.exit(
              CoordinatorPolicy.gateMerge(merge, { ...mergeInput, expectedHeadSha: "def456" }).pipe(
                as(asCoordinator),
              ),
            ),
          );
          assert.isTrue(Exit.isSuccess(yield* attempt));
          failureOf(yield* attempt);

          const auto = failureOf(
            yield* Effect.exit(
              CoordinatorPolicy.gateMerge(merge, { ...mergeInput, auto: true }).pipe(
                as(asCoordinator),
              ),
            ),
          );
          assert.include(auto?.message, "auto-merge");
          const fromSignIn = failureOf(
            yield* Effect.exit(CoordinatorPolicy.gateMerge(merge, mergeInput).pipe(as(signIn))),
          );
          assert.include(fromSignIn?.message, "merge pull requests");

          // A person's own threads merge as before.
          yield* CoordinatorPolicy.gateMerge(merge, mergeInput).pipe(
            as(threadScope(ThreadId.make("plain"), claude)),
          );
        }),
      );
    }),
  );

  it.effect("a person can take back an approval, and a declined merge stays declined", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.boot(
        Effect.gen(function* () {
          const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
          const attempt = Effect.exit(
            CoordinatorPolicy.gateMerge(merge, mergeInput).pipe(as(asCoordinator)),
          );
          failureOf(yield* attempt);
          const [pending] = (yield* policy.threadStatus(coordinator)).mergeApprovals;
          yield* decideMerge({ approvalId: pending!.id, decision: "approve" });
          yield* decideMerge({ approvalId: pending!.id, decision: "decline" });
          assert.include(failureOf(yield* attempt)?.message, "declined");
          const again = yield* Effect.exit(
            decideMerge({ approvalId: pending!.id, decision: "approve" }),
          );
          assert.isTrue(Exit.isFailure(again));
        }),
      );
    }),
  );

  it.effect("after a restart, the counters and the pending approval persist", () =>
    Effect.gen(function* () {
      const h = yield* harness({ maxActiveThreads: 3, maxThreadsPerHour: 4 });
      yield* h.boot(
        Effect.gen(function* () {
          yield* h.createThreads(3).pipe(as(asCoordinator));
          failureOf(
            yield* Effect.exit(
              CoordinatorPolicy.gateMerge(merge, mergeInput).pipe(as(asCoordinator)),
            ),
          );
        }),
      );

      yield* h.boot(
        Effect.gen(function* () {
          const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
          const active = failureOf(yield* Effect.exit(h.createThreads(1).pipe(as(asCoordinator))));
          assert.include(active?.message, "at most 3 threads may run at once");

          for (let index = 1; index <= 3; index += 1)
            yield* h.finish(ThreadId.make(`worker-${index}`));
          yield* h.createThreads(1).pipe(as(asCoordinator));
          const hourly = failureOf(yield* Effect.exit(h.createThreads(1).pipe(as(asCoordinator))));
          assert.include(hourly?.message, "at most 4 threads may start per hour");

          const [pending] = (yield* policy.threadStatus(coordinator)).mergeApprovals;
          assert.equal(pending?.status, "pending");
          assert.equal(pending?.headSha, mergeInput.expectedHeadSha);
          yield* decideMerge({ approvalId: pending!.id, decision: "approve" });
        }),
      );

      yield* h.boot(CoordinatorPolicy.gateMerge(merge, mergeInput).pipe(as(asCoordinator)));
    }),
  );

  it.effect(
    "the skill check runs for a coordinator thread and a sign-in's threads, and nobody else",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        // A stand-in profile in a temporary folder, never the real ~/.hermes.
        const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "bd-hermes-" });
        const insertThread = (
          sql: SqlClient.SqlClient,
          threadId: string,
          instance: string | null,
        ) =>
          sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json, provider_instance_id
          ) VALUES (${threadId}, 'project', ${threadId}, 'claudeAgent', 'auto', 'default',
            '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z', '{}', ${instance})
        `;
        const installed = path.join(profile, "skills/bd-coordinator/SKILL.md");

        const h = yield* harness({ hermesProfilePath: profile });
        yield* h.boot(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
            yield* insertThread(sql, "coordinator", "hermes");
            yield* insertThread(sql, "plain", "claudeAgent");
            // A thread an outside sign-in started, which is where seat B shows up in the app.
            yield* h.createThreads(1).pipe(as(signIn));
            yield* insertThread(sql, "worker-1", "claudeAgent");
            const skillOf = (threadId: string) =>
              Effect.map(policy.threadStatus(ThreadId.make(threadId)), (status) => status.skill);
            for (const threadId of ["coordinator", "worker-1"]) {
              const skill = yield* skillOf(threadId);
              assert.isNotNull(skill);
              assert.equal(skill?.installedPath, installed);
            }
            assert.isNull(yield* skillOf("plain"));
          }),
        );

        // Off until a profile is configured.
        const off = yield* harness();
        yield* off.boot(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
            yield* insertThread(sql, "coordinator", "hermes");
            assert.isNull((yield* policy.threadStatus(coordinator)).skill);
          }),
        );
      }),
  );

  it.effect("only the app's WebSocket handlers can decide a merge", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.join(yield* path.fromFileUrl(new URL(".", import.meta.url)), "..");
      const importers: Array<string> = [];
      for (const name of yield* fileSystem.readDirectory(root, { recursive: true })) {
        if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
        const source = yield* fileSystem.readFileString(path.join(root, name));
        if (source.includes("coordinatorApprovalRpc")) importers.push(name);
      }
      assert.deepEqual(importers, ["ws.ts"]);
    }),
  );
});
