import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Mac from "effect/crypto/Mac";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Scope from "effect/Scope";
import * as Apns from "@bdcode/kit/push/apns";
import * as Credentials from "@bdcode/kit/push/credentials";
import * as PushDevices from "@bdcode/kit/push/devices";
import * as Fcm from "@bdcode/kit/push/fcm";
import { PushSendError, type PushNotification, type SendResult } from "@bdcode/kit/push/payload";
import { captureTelemetry } from "@bdcode/kit/push/testing";
import {
  AuthSessionId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PushSink from "./pushSink.ts";

const ENVIRONMENT_ID = EnvironmentId.make("push-sink-test");
const THREAD_ID = ThreadId.make("thread");
const CHILD_THREAD_ID = ThreadId.make("child");
const PROJECT_ID = ProjectId.make("project");
const BUNDLE_ID = "io.github.bcolsey.bdcode";
const IOS_TOKEN = "a0f1e2d3c4b5a69788796a5b4c3d2e1f00a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d";
const ANDROID_TOKEN = "dQw4w9WgXcQ:APA91bH-push-sink-test-token";

const unused = () => Effect.die("Unexpected test dependency call");
const now = DateTime.makeUnsafe("2023-11-14T22:13:20.000Z");

function thread(overrides: Partial<OrchestrationV2ThreadShell> = {}): AgentAwarenessThread {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const running = () => thread({ status: "running" });
const waiting = (requestId = "request-1") =>
  thread({
    status: "waiting",
    activityRunStatus: "running",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(requestId),
      kind: "command",
      createdAt: now,
    },
  });
/** A run that ended at `at`: `activityRunStatus` is clear once the run is over. */
const completed = (at: DateTime.Utc) => thread({ status: "completed", latestRunCompletedAt: at });
/** A subagent whose own run waits on the user, which makes its parent wait. */
const waitingChild = (requestId = "child-request") =>
  thread({
    id: CHILD_THREAD_ID,
    title: "Child",
    createdBy: "agent",
    creationSource: "mcp",
    status: "waiting",
    activityRunStatus: "running",
    lineage: {
      rootThreadId: THREAD_ID,
      parentThreadId: THREAD_ID,
      relationshipToParent: "subagent",
    },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(requestId),
      kind: "command",
      createdAt: now,
    },
  });

type Reply = SendResult | { readonly _tag: "fail"; readonly stage: string } | "hang";

/** A sender that records every call and answers from a script. `hang` waits for `release`. */
function fakeSender(provider: "apns" | "fcm") {
  const calls: Array<{ deviceToken: string; notification: PushNotification }> = [];
  const replies: Array<Reply> = [];
  const inFlight = { current: 0, max: 0 };
  let gate: {
    readonly started: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
  } | null = null;
  const send = (input: { deviceToken: string; notification: PushNotification }) =>
    Effect.suspend(() => {
      calls.push({ deviceToken: input.deviceToken, notification: input.notification });
      inFlight.current += 1;
      inFlight.max = Math.max(inFlight.max, inFlight.current);
      const settle = <A>(result: A) =>
        Effect.sync(() => {
          inFlight.current -= 1;
          return result;
        });
      const reply = replies.shift() ?? { _tag: "sent" };
      if (reply === "hang") {
        const opened =
          gate !== null && inFlight.current === 4
            ? Deferred.succeed(gate.started, undefined)
            : Effect.void;
        return opened.pipe(
          Effect.andThen(Deferred.await(gate!.release)),
          Effect.andThen(settle({ _tag: "sent" as const })),
        );
      }
      if (reply._tag === "fail") {
        return settle(null).pipe(
          Effect.andThen(
            Effect.fail(new PushSendError({ provider, stage: reply.stage, status: null })),
          ),
        );
      }
      return settle(reply);
    });
  return {
    calls,
    replies,
    inFlight,
    send,
    hang: Effect.fnUntraced(function* (count: number) {
      gate = { started: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
      replies.push(...Array.from({ length: count }, (): Reply => "hang"));
      return gate;
    }),
  };
}

const apnsKey: Credentials.ApnsKeyCredentials = {
  teamId: "TEAM123",
  keyId: "KEY456",
  privateKey: Redacted.make("fake-key"),
};

interface Harness {
  readonly sink: PushSink.PushSink["Service"];
  readonly settings: ServerSettings.ServerSettingsService["Service"];
  readonly devices: PushDevices.PushDevices["Service"];
  readonly sessions: SessionStore.SessionStore["Service"];
  readonly apns: ReturnType<typeof fakeSender>;
  readonly fcm: ReturnType<typeof fakeSender>;
  readonly setThread: (shell: AgentAwarenessThread) => Effect.Effect<void>;
  readonly setCredentials: (apns: boolean, fcm: boolean) => Effect.Effect<void>;
  readonly counters: { threadReads: number; credentialReads: number };
  /** Registers one iPhone and one Android phone, each on its own session. */
  readonly registerPhones: (options?: { bundleId?: string }) => Effect.Effect<{
    ios: { readonly sessionId: AuthSessionId };
    android: { readonly sessionId: AuthSessionId };
  }>;
}

const phone = (subject: string) => ({
  subject,
  client: { label: `Phone ${subject}`, deviceType: "mobile" as const },
});

/** One built context per test: the real registrations on an in-memory database, fake senders. */
const harness: Effect.Effect<
  Harness,
  never,
  Scope.Scope | FileSystem.FileSystem | Path.Path | Mac.Mac | SecureRandom.SecureRandom
> = Effect.gen(function* () {
  const shells = yield* Ref.make(new Map<ThreadId, AgentAwarenessThread>());
  const counters = { threadReads: 0, credentialReads: 0 };
  const apns = fakeSender("apns");
  const fcm = fakeSender("fcm");
  const stored = yield* Ref.make({ apns: false, fcm: false });
  const project = {
    id: PROJECT_ID,
    title: "Project",
    workspaceRoot: "/workspace",
    defaultModelSelection: null,
    scripts: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  const unusedProjectService = {
    create: unused,
    bootstrap: unused,
    update: unused,
    delete: unused,
    getByWorkspaceRoot: unused,
    workspaceScanDirectory: unused,
    snapshot: unused,
    listPage: unused,
    getShell: unused,
    listShells: unused,
    getById: () => Effect.succeedSome(project),
  } as unknown as ProjectService.ProjectService["Service"];
  const layerThreads = Layer.succeed(ThreadManagement.ThreadManagementService, {
    getAgentAwarenessSnapshot: (threadId?: ThreadId) =>
      Effect.map(Ref.get(shells), (current) => {
        counters.threadReads += 1;
        const shell = threadId === undefined ? undefined : current.get(threadId);
        return { snapshotSequence: 0, threads: shell === undefined ? [] : [shell] };
      }),
    listActiveShellIndex: () =>
      Effect.map(Ref.get(shells), (current) =>
        [...current.values()]
          .filter((shell) => shell.lineage.relationshipToParent === "subagent")
          .map((shell) => ({
            id: shell.id,
            projectId: shell.projectId,
            lineage: shell.lineage,
            settledOverride: shell.settledOverride,
            settledAt: null,
            pinnedAt: null,
            pinOrderKey: null,
            snoozedUntil: shell.snoozedUntil,
            mayBeLive: true,
            hasRemoteTasks: false,
          })),
      ),
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);
  const layerSenders = Layer.mergeAll(
    Layer.succeed(Apns.ApnsSender, { send: apns.send } as Apns.ApnsSender["Service"]),
    Layer.succeed(Fcm.FcmSender, { send: fcm.send } as Fcm.FcmSender["Service"]),
    Layer.succeed(Credentials.PushCredentials, {
      setApns: unused,
      clearApns: unused,
      setFcm: unused,
      clearFcm: unused,
      apns: Effect.suspend(() => {
        counters.credentialReads += 1;
        return Ref.get(stored).pipe(Effect.map((s) => (s.apns ? apnsKey : null)));
      }),
      fcm: Effect.suspend(() => {
        counters.credentialReads += 1;
        return Ref.get(stored).pipe(
          Effect.map((s) =>
            s.fcm
              ? { projectId: "p", clientEmail: "e@p.iam", privateKey: Redacted.make("k") }
              : null,
          ),
        );
      }),
    }),
  );
  const layer = Layer.effect(PushSink.PushSink, PushSink.make).pipe(
    Layer.provideMerge(PushDevices.layer),
    Layer.provideMerge(SessionStore.layer),
    Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(ENVIRONMENT_ID),
      }),
    ),
    Layer.provideMerge(layerThreads),
    Layer.provideMerge(Layer.succeed(ProjectService.ProjectService, unusedProjectService)),
    Layer.provideMerge(layerSenders),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-push-sink-test-" })),
  );
  const context = yield* Layer.build(layer);
  const sink = yield* PushSink.PushSink.pipe(Effect.provide(context));
  const settings = yield* ServerSettings.ServerSettingsService.pipe(Effect.provide(context));
  const devices = yield* PushDevices.PushDevices.pipe(Effect.provide(context));
  const sessions = yield* SessionStore.SessionStore.pipe(Effect.provide(context));
  // Past the sink's start, so a completion dated now is work that ended after it.
  yield* TestClock.adjust("1 second");
  return {
    sink,
    settings,
    devices,
    sessions,
    apns,
    fcm,
    counters,
    setThread: (shell: AgentAwarenessThread) =>
      Ref.update(shells, (current) => new Map(current).set(shell.id, shell)),
    setCredentials: (apnsOn: boolean, fcmOn: boolean) =>
      Ref.set(stored, { apns: apnsOn, fcm: fcmOn }),
    registerPhones: (options: { bundleId?: string } = {}) =>
      Effect.gen(function* () {
        const bundleId = options.bundleId ?? BUNDLE_ID;
        const { sessionId: ios } = yield* sessions.issue(phone("iphone"));
        yield* devices.register(ios, {
          platform: "ios",
          deviceToken: IOS_TOKEN,
          bundleId,
          apnsEnvironment: "production",
        });
        const { sessionId: android } = yield* sessions.issue(phone("android"));
        yield* devices.register(android, {
          platform: "android",
          deviceToken: ANDROID_TOKEN,
          bundleId,
        });
        return { ios: { sessionId: ios }, android: { sessionId: android } };
      }).pipe(Effect.orDie),
  };
}).pipe(Effect.orDie);

const pushOn = (h: Harness) => h.settings.updateSettings({ enablePushNotifications: true });

/** The thread runs, then waits: the first activity that alerts. */
const threadWaits = (h: Harness) =>
  Effect.gen(function* () {
    yield* h.setThread(running());
    yield* h.sink.threadActivity(THREAD_ID);
    yield* h.sink.drain;
    yield* h.setThread(waiting());
    yield* h.sink.threadActivity(THREAD_ID);
    yield* h.sink.drain;
  });

const minimalNotification = (phase: string) => ({
  title: "BD Code",
  body: phase,
  data: {
    environmentId: ENVIRONMENT_ID,
    threadId: THREAD_ID,
    deepLink: `/threads/${ENVIRONMENT_ID}/${THREAD_ID}`,
  },
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("PushSink", (it) => {
  it.effect("with the setting off, reads nothing and sends nothing", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      yield* h.setThread(waiting());
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      expect(h.apns.calls).toEqual([]);
      expect(h.fcm.calls).toEqual([]);
      expect(h.counters).toEqual({ threadReads: 0, credentialReads: 0 });
    }),
  );

  it.effect("with the setting on but no credential stored, reads it and sends nothing", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones();
      yield* threadWaits(h);
      expect(h.counters.credentialReads).toBe(2);
      expect(h.apns.calls).toEqual([]);
      expect(h.fcm.calls).toEqual([]);
    }),
  );

  it.effect("with no phone registered, reads no credential and sends nothing", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.setCredentials(true, true);
      yield* threadWaits(h);
      expect(h.counters.credentialReads).toBe(0);
      expect(h.apns.calls).toEqual([]);
    }),
  );

  it.effect(
    "sends one minimal notification per phone when a thread waits, and none on a repeat",
    () =>
      Effect.gen(function* () {
        const h = yield* harness;
        yield* pushOn(h);
        yield* h.registerPhones();
        yield* h.setCredentials(true, true);
        yield* threadWaits(h);
        expect(h.apns.calls).toEqual([
          { deviceToken: IOS_TOKEN, notification: minimalNotification("Needs your approval") },
        ]);
        expect(h.fcm.calls).toEqual([
          { deviceToken: ANDROID_TOKEN, notification: minimalNotification("Needs your approval") },
        ]);
        // The same wait again, under another title and time: nothing.
        yield* h.setThread(waiting("request-1"));
        yield* h.sink.threadActivity(THREAD_ID);
        yield* h.sink.drain;
        expect(h.apns.calls).toHaveLength(1);
        expect(h.fcm.calls).toHaveLength(1);
        // A new request is a new wait.
        yield* h.setThread(waiting("request-2"));
        yield* h.sink.threadActivity(THREAD_ID);
        yield* h.sink.drain;
        expect(h.apns.calls).toHaveLength(2);
        expect(h.fcm.calls).toHaveLength(2);
      }),
  );

  it.effect("sends a thread that needs input as waiting_for_input", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      yield* h.setThread(running());
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      yield* h.setThread(
        thread({
          status: "waiting",
          activityRunStatus: "running",
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("question"),
            kind: "user_input",
            createdAt: now,
          },
        }),
      );
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      expect(h.apns.calls[0]?.notification.body).toBe("Needs your input");
    }),
  );

  it.effect("includes titles only with the second setting, and never message text", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      yield* threadWaits(h);
      expect(Object.keys(h.apns.calls[0]!.notification).toSorted()).toEqual([
        "body",
        "data",
        "title",
      ]);
      yield* h.settings.updateSettings({ pushNotificationIncludeTitles: true });
      yield* h.setThread(running());
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      yield* h.setThread(waiting("request-2"));
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      expect(h.apns.calls[1]?.notification).toMatchObject({
        title: "Thread",
        body: "Needs your approval: Project",
      });
    }),
  );

  it.effect(
    "holds a completion and sends it when the thread still shows it five seconds later",
    () =>
      Effect.gen(function* () {
        const h = yield* harness;
        yield* pushOn(h);
        yield* h.registerPhones();
        yield* h.setCredentials(true, true);
        yield* h.setThread(running());
        yield* h.sink.threadActivity(THREAD_ID);
        yield* h.sink.drain;
        yield* h.setThread(completed(yield* DateTime.now));
        yield* h.sink.threadActivity(THREAD_ID);
        yield* h.sink.drain;
        expect(h.apns.calls).toEqual([]);
        yield* TestClock.adjust("5 seconds");
        yield* h.sink.drain;
        expect(h.apns.calls).toEqual([
          { deviceToken: IOS_TOKEN, notification: minimalNotification("Finished") },
        ]);
        expect(h.fcm.calls).toEqual([
          { deviceToken: ANDROID_TOKEN, notification: minimalNotification("Finished") },
        ]);
        yield* TestClock.adjust("1 minute");
        yield* h.sink.drain;
        expect(h.apns.calls).toHaveLength(1);
      }),
  );

  it.effect("sends a failure the same way", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      yield* h.setThread(
        thread({
          status: "failed",
          latestRunCompletedAt: yield* DateTime.now,
        }),
      );
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      yield* TestClock.adjust("5 seconds");
      yield* h.sink.drain;
      expect(h.apns.calls[0]?.notification.body).toBe("Failed");
    }),
  );

  it.effect.each([
    ["a run that starts", () => running()],
    ["a thread that settles", () => thread({ status: "completed", settledOverride: "settled" })],
    ["a thread that is archived", () => thread({ status: "completed", archivedAt: now })],
  ] as const)("drops a held completion when the thread read again shows %s", ([, later]) =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      yield* h.setThread(completed(yield* DateTime.now));
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      yield* h.setThread(later());
      yield* TestClock.adjust("5 seconds");
      yield* h.sink.drain;
      expect(h.apns.calls).toEqual([]);
      expect(h.fcm.calls).toEqual([]);
    }),
  );

  it.effect("never alerts a completion from before the server started", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      yield* h.setThread(completed(DateTime.subtract(yield* DateTime.now, { seconds: 1 })));
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      yield* TestClock.adjust("5 seconds");
      yield* h.sink.drain;
      expect(h.apns.calls).toEqual([]);
    }),
  );

  it.effect("removes the registration of a dead token and keeps the others", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      const { ios, android } = yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      h.apns.replies.push({ _tag: "deadToken", reason: "Unregistered" });
      yield* threadWaits(h);
      expect(yield* h.devices.list(ios.sessionId)).toEqual([]);
      expect(yield* h.devices.list(android.sessionId)).toHaveLength(1);
      // The next activity no longer reaches the removed phone.
      yield* h.setThread(waiting("request-2"));
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      expect(h.apns.calls).toHaveLength(1);
      expect(h.fcm.calls).toHaveLength(2);
    }),
  );

  it.effect(
    "logs a rejection with its status only, keeps the registration and does not retry",
    () => {
      const telemetry = captureTelemetry();
      return Effect.gen(function* () {
        const h = yield* harness;
        yield* pushOn(h);
        const { ios } = yield* h.registerPhones();
        yield* h.setCredentials(true, true);
        h.apns.replies.push({ _tag: "rejected", status: 429, reason: "TooManyRequests" });
        yield* threadWaits(h);
        yield* h.sink.drain;
        expect(h.apns.calls).toHaveLength(1);
        expect(yield* h.devices.list(ios.sessionId)).toHaveLength(1);
        const recorded = telemetry.recorded();
        expect(recorded).toContain("push notification rejected");
        expect(recorded).toContain("429");
        expect(recorded).not.toContain(IOS_TOKEN);
        expect(recorded).not.toContain("Needs your approval");
        expect(recorded).not.toContain("TooManyRequests");
      }).pipe(Effect.provide(telemetry.layer));
    },
  );

  it.effect("logs a failed request with its stage and status only", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      h.fcm.replies.push({ _tag: "fail", stage: "authorize" });
      yield* threadWaits(h);
      expect(h.fcm.calls).toHaveLength(1);
      expect(yield* h.devices.activeRegistrations()).toHaveLength(2);
    }),
  );

  it.effect("alerts a subagent's top-level thread, and not that thread's own completion", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones();
      yield* h.setCredentials(true, true);
      yield* h.setThread(running());
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      // The parent's own run ends while the child waits: the wait is what the phone hears.
      yield* h.setThread(completed(yield* DateTime.now));
      yield* h.setThread(waitingChild());
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      yield* TestClock.adjust("5 seconds");
      yield* h.sink.drain;
      expect(h.apns.calls).toEqual([
        { deviceToken: IOS_TOKEN, notification: minimalNotification("Needs your approval") },
      ]);
      // The child's own event says the same thing: the parent, waiting.
      yield* h.sink.threadActivity(CHILD_THREAD_ID);
      yield* h.sink.drain;
      expect(h.apns.calls).toHaveLength(1);
      // A second child request is a new wait.
      yield* h.setThread(waitingChild("child-request-2"));
      yield* h.sink.threadActivity(CHILD_THREAD_ID);
      yield* h.sink.drain;
      expect(h.apns.calls).toHaveLength(2);
      expect(h.apns.calls[1]?.notification.data.threadId).toBe(THREAD_ID);
    }),
  );

  it.effect("skips a registration for another app", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      yield* h.registerPhones({ bundleId: "com.example.other" });
      yield* h.setCredentials(true, true);
      yield* threadWaits(h);
      expect(h.apns.calls).toEqual([]);
      expect(h.fcm.calls).toEqual([]);
    }),
  );

  it.effect("returns before a slow provider answers, and sends four at once at most", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* pushOn(h);
      for (let i = 0; i < 6; i++) {
        const { sessionId } = yield* h.sessions.issue(phone(`iphone-${i}`));
        yield* h.devices.register(sessionId, {
          platform: "ios",
          deviceToken: `token-${i}`,
          bundleId: BUNDLE_ID,
          apnsEnvironment: "production",
        });
      }
      yield* h.setCredentials(true, false);
      const gate = yield* h.apns.hang(6);
      yield* h.setThread(running());
      yield* h.sink.threadActivity(THREAD_ID);
      yield* h.sink.drain;
      yield* h.setThread(waiting());
      // The hook returns while the provider hangs; the worker has four requests open.
      yield* h.sink.threadActivity(THREAD_ID);
      yield* Deferred.await(gate.started);
      expect(h.apns.inFlight.max).toBe(4);
      yield* Deferred.succeed(gate.release, undefined);
      yield* h.sink.drain;
      expect(h.apns.calls).toHaveLength(6);
      expect(h.apns.inFlight.max).toBe(4);
    }),
  );
});
