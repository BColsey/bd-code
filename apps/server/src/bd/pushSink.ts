/**
 * Sends a push notification when a thread needs a person or finishes (bd/specs/relay-and-mobile.md,
 * J8). `AgentAwarenessRelay` hands over every thread it publishes; with Push notifications off,
 * nothing is read and nothing leaves the machine. The phone a person is using is not left out.
 */
import * as AlertPolicy from "@bdcode/kit/push/alertPolicy";
import * as Apns from "@bdcode/kit/push/apns";
import * as PushCredentials from "@bdcode/kit/push/credentials";
import * as PushDevices from "@bdcode/kit/push/devices";
import type { ActivePushRegistration } from "@bdcode/kit/push/devices";
import * as Fcm from "@bdcode/kit/push/fcm";
import {
  buildPushNotification,
  PushSendError,
  type PushAlertPhase,
  type PushNotification,
  type SendResult,
} from "@bdcode/kit/push/payload";
import { BD_IDENTITY } from "@bdcode/kit/rebrand/identity";
import {
  isListedThreadLineage,
  PushDeviceError,
  type RuntimeRequestId,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import {
  projectThreadAwarenessV2,
  subagentAwaitsUser,
  type SubagentRequestAwareness,
} from "@t3tools/shared/agentAwareness";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as PushCredentialStore from "./pushCredentialStore.ts";

export class PushSink extends Context.Service<
  PushSink,
  {
    /** The relay's hook. Returns at once: the work runs on the sink's own worker. */
    readonly threadActivity: (threadId: ThreadId) => Effect.Effect<void>;
    /** Waits until every thread handed over has been handled. A held completion is confirmed by its timer. */
    readonly drain: Effect.Effect<void>;
  }
>()("t3/bd/pushSink") {}

interface ResolvedThread {
  /** The thread that alerts: a subagent's or side chat's top-level thread. */
  readonly threadId: ThreadId;
  readonly state: RelayAgentActivityState | null;
  /** The request behind a wait: the thread's own, or the waiting child's that drives its phase. */
  readonly requestId: RuntimeRequestId | null;
  readonly runCompletedAtMs: number | null;
}

interface Message {
  readonly threadId: ThreadId;
  /** The timer of a held completion fired: read the thread again instead of recording it. */
  readonly confirm: boolean;
}

const CONCURRENCY = 4;

const epochMs = (at: DateTime.Utc | null | undefined): number | null =>
  at == null ? null : DateTime.toEpochMillis(at);

function ownRequestId(shell: AgentAwarenessThread): RuntimeRequestId | null {
  const request = shell.pendingRuntimeRequest;
  return request !== null && request.kind !== "auth_refresh" ? request.id : null;
}

function toActivity(resolved: ResolvedThread): AlertPolicy.ThreadActivity {
  return {
    threadId: resolved.threadId,
    state: resolved.state,
    requestId: resolved.requestId,
    runCompletedAtMs: resolved.runCompletedAtMs,
  };
}

/** Ported from the relay: a completion that was snoozed before it happened is not news. */
function snoozedCompletion(shell: AgentAwarenessThread, state: RelayAgentActivityState | null) {
  if (state?.phase !== "completed" || shell.latestRunCompletedAt == null) return false;
  const completedAt = DateTime.toEpochMillis(shell.latestRunCompletedAt);
  if (shell.snoozedAt != null && completedAt < DateTime.toEpochMillis(shell.snoozedAt))
    return false;
  return isSnoozed(shell, completedAt);
}

/** Only our own builds are sent to: the APNs topic is the registration's bundle id, which a paired client chooses. */
const isOwnApp = (registration: ActivePushRegistration): boolean =>
  registration.bundleId === BD_IDENTITY.appId ||
  registration.bundleId.startsWith(`${BD_IDENTITY.appId}.`);

export const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService.ServerSettingsService;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const devices = yield* PushDevices.PushDevices;
  const credentials = yield* PushCredentials.PushCredentials;
  const apns = yield* Apns.ApnsSender;
  const fcm = yield* Fcm.FcmSender;
  const scope = yield* Effect.scope;
  const tracker = new AlertPolicy.AlertTracker((yield* DateTime.now).epochMilliseconds);

  const readThread = (threadId: ThreadId) =>
    threads
      .getAgentAwarenessSnapshot(threadId)
      .pipe(Effect.map((snapshot) => snapshot.threads[0] ?? null));

  // The helpers below are untraced: they run per event inside the sink's own span.
  const findTopLevelThreadId = Effect.fnUntraced(function* (child: AgentAwarenessThread) {
    const seen = new Set<ThreadId>([child.id]);
    let current: AgentAwarenessThread | null = child;
    while (
      current?.lineage.relationshipToParent === "subagent" ||
      current?.lineage.sideChat === true
    ) {
      const parentId: ThreadId | null = current.lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) return null;
      seen.add(parentId);
      current = yield* readThread(parentId);
    }
    return current?.id ?? null;
  });

  /** The newest live subagent under a thread that waits on the user, as the thread's pending request. */
  const waitingChildOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    const candidates = (yield* threads.listActiveShellIndex()).filter(
      (entry) =>
        entry.mayBeLive &&
        entry.lineage.relationshipToParent === "subagent" &&
        entry.lineage.rootThreadId === threadId,
    );
    let pending: SubagentRequestAwareness | null = null;
    for (const candidate of candidates) {
      const child = yield* readThread(candidate.id);
      if (child === null || child.pendingRuntimeRequest === null) continue;
      if (!subagentAwaitsUser(child) || (yield* findTopLevelThreadId(child)) !== threadId) continue;
      if (pending === null || DateTime.isGreaterThan(child.updatedAt, pending.updatedAt)) {
        pending = {
          requestId: child.pendingRuntimeRequest.id,
          updatedAt: child.updatedAt,
          waitsForInput: child.pendingRuntimeRequest.kind === "user_input",
        };
      }
    }
    return pending;
  });

  const resolveListed = Effect.fnUntraced(function* (
    shell: AgentAwarenessThread,
    pending: SubagentRequestAwareness | null,
  ) {
    const runCompletedAtMs = epochMs(shell.latestRunCompletedAt);
    // An archived thread is gone, as far as the phone is concerned.
    if (shell.archivedAt !== null) {
      return { threadId: shell.id, state: null, requestId: null, runCompletedAtMs };
    }
    const environmentId = yield* environment.getEnvironmentId;
    const project = yield* projects.getById(shell.projectId);
    if (Option.isNone(project)) {
      return { threadId: shell.id, state: null, requestId: null, runCompletedAtMs };
    }
    const awareness = { environmentId, project: project.value, thread: shell };
    const state = projectThreadAwarenessV2({ ...awareness, pendingSubagentRequest: pending });
    // A child's request leaves the parent's own phase alone when the parent waits itself.
    const childDrivesWait =
      pending !== null && state?.phase !== projectThreadAwarenessV2(awareness)?.phase;
    return {
      threadId: shell.id,
      state: snoozedCompletion(shell, state) ? null : state,
      requestId: childDrivesWait && pending !== null ? pending.requestId : ownRequestId(shell),
      runCompletedAtMs,
    };
  });

  const resolve = Effect.fnUntraced(function* (threadId: ThreadId) {
    // A subagent or side chat has no state of its own: its wait is its top-level thread's, as in the relay.
    const shell = yield* readThread(threadId);
    if (shell === null) {
      return { threadId, state: null, requestId: null, runCompletedAtMs: null };
    }
    if (isListedThreadLineage(shell.lineage)) {
      if (shell.archivedAt !== null) return yield* resolveListed(shell, null);
      // Only a thread that waits on nothing of its own can be waiting on a child.
      const child = ownRequestId(shell) === null ? yield* waitingChildOf(threadId) : null;
      return yield* resolveListed(shell, child);
    }
    if (!subagentAwaitsUser(shell) || shell.pendingRuntimeRequest === null) return null;
    const parentId = yield* findTopLevelThreadId(shell);
    if (parentId === null) return null;
    const parent = yield* readThread(parentId);
    if (parent === null) return null;
    return yield* resolveListed(parent, {
      requestId: shell.pendingRuntimeRequest.id,
      updatedAt: shell.updatedAt,
      waitsForInput: shell.pendingRuntimeRequest.kind === "user_input",
    });
  });

  // Failures are logged with what names them and nothing of the request: no token, no body.
  const deviceFailure = (error: PushDeviceError) =>
    Effect.logWarning("push registration store failed", { operation: error.operation });
  const credentialFailure = (error: PushCredentials.PushCredentialError) =>
    Effect.logWarning("push credentials could not be read", { provider: error.provider });

  const deliver = Effect.fnUntraced(function* (input: {
    readonly platform: "ios" | "android";
    readonly deviceToken: string;
    readonly send: Effect.Effect<SendResult, PushSendError>;
  }) {
    const result = yield* input.send.pipe(
      Effect.catchTags({
        PushSendError: (error) =>
          Effect.logWarning("push request failed", {
            platform: input.platform,
            stage: error.stage,
            status: error.status,
          }).pipe(Effect.as(null)),
      }),
    );
    if (result === null) return;
    if (result._tag === "deadToken") {
      yield* devices
        .deleteDeadToken({ platform: input.platform, deviceToken: input.deviceToken })
        .pipe(Effect.catchTags({ PushDeviceError: deviceFailure }));
      return;
    }
    // Rejected: the registration stays and nothing is retried; the next activity tries again.
    if (result._tag === "rejected") {
      yield* Effect.logWarning("push notification rejected", {
        platform: input.platform,
        status: result.status,
      });
    }
  });

  const notify = Effect.fn("bd.push_sink.notify")(function* (
    resolved: ResolvedThread,
    phase: PushAlertPhase,
    current: ServerSettings,
  ) {
    if (resolved.state === null) return;
    const environmentId = yield* environment.getEnvironmentId;
    const notification: PushNotification = buildPushNotification({
      environmentId,
      threadId: resolved.threadId,
      phase,
      includeTitles: current.pushNotificationIncludeTitles,
      projectTitle: resolved.state.projectTitle,
      threadTitle: resolved.state.threadTitle,
    });
    const registrations = yield* devices.activeRegistrations().pipe(
      Effect.catchTags({
        PushDeviceError: (error) => deviceFailure(error).pipe(Effect.as(null)),
      }),
    );
    if (registrations === null) return;
    const own = registrations.filter(isOwnApp);
    const ios = own.filter((registration) => registration.platform === "ios");
    const android = own.filter((registration) => registration.platform === "android");
    // A platform without a registration reads no credential; one without a credential sends nothing.
    if (ios.length > 0) {
      const key = yield* credentials.apns.pipe(
        Effect.catchTags({
          PushCredentialError: (error) => credentialFailure(error).pipe(Effect.as(null)),
        }),
      );
      if (key !== null) {
        yield* Effect.forEach(
          ios,
          (registration) =>
            deliver({
              platform: "ios",
              deviceToken: registration.deviceToken,
              send: apns.send({
                credentials: {
                  ...key,
                  bundleId: registration.bundleId,
                  environment: registration.apnsEnvironment,
                },
                deviceToken: registration.deviceToken,
                notification,
              }),
            }),
          { concurrency: CONCURRENCY, discard: true },
        );
      }
    }
    if (android.length > 0) {
      const serviceAccount = yield* credentials.fcm.pipe(
        Effect.catchTags({
          PushCredentialError: (error) => credentialFailure(error).pipe(Effect.as(null)),
        }),
      );
      if (serviceAccount !== null) {
        yield* Effect.forEach(
          android,
          (registration) =>
            deliver({
              platform: "android",
              deviceToken: registration.deviceToken,
              send: fcm.send({
                credentials: serviceAccount,
                deviceToken: registration.deviceToken,
                notification,
                packageName: registration.bundleId,
              }),
            }),
          { concurrency: CONCURRENCY, discard: true },
        );
      }
    }
  });

  // Declared before `process`, which schedules a confirmation through it once the worker exists.
  let enqueueConfirm: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;

  const process = Effect.fnUntraced(function* (message: Message) {
    // First and alone: with the setting off nothing below runs, so no registration, credential or
    // push host is touched.
    const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (current?.enablePushNotifications !== true) return;
    const resolved = yield* resolve(message.threadId);
    if (resolved === null) return;
    const nowMs = (yield* DateTime.now).epochMilliseconds;
    const decision = message.confirm
      ? tracker.confirm(toActivity(resolved), nowMs)
      : tracker.observe(toActivity(resolved), nowMs);
    if (decision.kind === "none") return;
    if (decision.kind === "hold") {
      yield* Effect.forkIn(
        Effect.sleep(AlertPolicy.COMPLETION_CONFIRMATION_DELAY).pipe(
          Effect.andThen(enqueueConfirm(message.threadId)),
        ),
        scope,
      );
      return;
    }
    yield* notify(resolved, decision.phase, current);
  });

  const worker = yield* makeDrainableWorker(process);
  enqueueConfirm = (threadId) => worker.enqueue({ threadId, confirm: true });

  return PushSink.of({
    threadActivity: Effect.fn("PushSink.threadActivity")((threadId) =>
      worker.enqueue({ threadId, confirm: false }),
    ),
    drain: worker.drain,
  });
});

export const layer = Layer.effect(PushSink, make).pipe(
  Layer.provide(Apns.layer),
  Layer.provide(Fcm.layer),
  Layer.provide(PushDevices.layer),
  Layer.provide(PushCredentials.layer),
  Layer.provide(PushCredentialStore.layer),
);
