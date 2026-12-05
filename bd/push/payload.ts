/**
 * What the push senders send, and what they report back.
 *
 * A notification has a title, a body that names the thread's phase, and the `data` the phone's
 * `notificationPayload.ts` reads to open the thread. Thread and project titles leave the server
 * only when the owner chose that (bd/specs/relay-and-mobile.md, D3).
 */
import * as Schema from "effect/Schema";

import { BD_IDENTITY } from "../rebrand/identity.ts";

/** The phases that can raise an alert. Which phase changes alert is the rule in J8. */
export const PushAlertPhase = Schema.Literals([
  "waiting_for_approval",
  "waiting_for_input",
  "completed",
  "failed",
]);
export type PushAlertPhase = typeof PushAlertPhase.Type;

/**
 * The Android channel BD Code's alerts arrive on, created by the app as "Agent alerts" in
 * `AgentNotifications.kt` and `notificationPermissions.ts`. payload.test.ts pins them together.
 */
export const ANDROID_ALERT_CHANNEL_ID = "agent-alerts";

export interface PushNotification {
  readonly title: string;
  readonly body: string;
  /** Opens the thread on the phone. Carries no title unless the owner chose titles. */
  readonly data: {
    readonly environmentId: string;
    readonly threadId: string;
    /** `/threads/<environment>/<thread>`, as `apps/mobile/.../notificationPayload.ts` reads it. */
    readonly deepLink: string;
  };
}

export interface PushNotificationInput {
  readonly environmentId: string;
  readonly threadId: string;
  readonly phase: PushAlertPhase;
  /** Decision D3: whether thread and project titles leave the server. */
  readonly includeTitles: boolean;
  readonly projectTitle?: string | undefined;
  readonly threadTitle?: string | undefined;
}

const BODY_BY_PHASE = {
  waiting_for_approval: "Needs your approval",
  waiting_for_input: "Needs your input",
  completed: "Finished",
  failed: "Failed",
} as const satisfies Record<PushAlertPhase, string>;

// APNs truncates alert titles around this length and the payload has a 4 KB budget.
const MAX_TITLE_LENGTH = 120;

function truncate(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  const head = trimmed.slice(0, maxLength - 1);
  // Do not leave half a surrogate pair at the cut.
  const clean = /[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head;
  return `${clean.trimEnd()}…`;
}

function threadDeepLink(environmentId: string, threadId: string): string {
  return `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

export const buildPushNotification = (input: PushNotificationInput): PushNotification => {
  const phaseText = BODY_BY_PHASE[input.phase];
  const threadTitle = input.includeTitles
    ? truncate(input.threadTitle ?? "", MAX_TITLE_LENGTH)
    : "";
  const projectTitle = input.includeTitles
    ? truncate(input.projectTitle ?? "", MAX_TITLE_LENGTH)
    : "";
  return {
    title: threadTitle.length > 0 ? threadTitle : BD_IDENTITY.productName,
    body: projectTitle.length > 0 ? `${phaseText}: ${projectTitle}` : phaseText,
    data: {
      environmentId: input.environmentId,
      threadId: input.threadId,
      deepLink: threadDeepLink(input.environmentId, input.threadId),
    },
  };
};

export type SendResult =
  | { readonly _tag: "sent" }
  /** The provider no longer knows this device token: delete the registration. */
  | { readonly _tag: "deadToken"; readonly reason: string | null }
  /** The provider refused this notification for another reason; the registration stays. */
  | { readonly _tag: "rejected"; readonly status: number; readonly reason: string | null };

/** A request that did not complete. The attributes name the provider, the stage and the status only. */
export class PushSendError extends Schema.TaggedError<PushSendError>()("PushSendError", {
  provider: Schema.Literals(["apns", "fcm"]),
  stage: Schema.String,
  status: Schema.NullOr(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Push request to ${this.provider} failed during ${this.stage}${this.status === null ? "" : ` (status ${this.status})`}.`;
  }
}
