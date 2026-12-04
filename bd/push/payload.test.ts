// @effect-diagnostics nodeBuiltinImport:off -- the channel id is pinned to the app's own Kotlin and TS sources on disk.
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as Schema from "effect/Schema";

import { BD_IDENTITY } from "../rebrand/identity.ts";
import { ANDROID_ALERT_CHANNEL_ID, PushAlertPhase, buildPushNotification } from "./payload.ts";

const isAlertPhase = Schema.is(PushAlertPhase);

const BODY_BY_PHASE = {
  waiting_for_approval: "Needs your approval",
  waiting_for_input: "Needs your input",
  completed: "Finished",
  failed: "Failed",
} as const;

describe("ANDROID_ALERT_CHANNEL_ID", () => {
  // The app creates the channel in two places; the FCM payload and the expo-notifications plugin
  // config (app.config.test.ts) name the same id. A rename in either place fails here.
  const kotlin = NodeFS.readFileSync(
    new URL(
      "../../apps/mobile/modules/t3-agent-notifications/android/src/main/java/expo/modules/t3agentnotifications/AgentNotifications.kt",
      import.meta.url,
    ),
    "utf8",
  );
  const permissions = NodeFS.readFileSync(
    new URL(
      "../../apps/mobile/src/features/agent-awareness/notificationPermissions.ts",
      import.meta.url,
    ),
    "utf8",
  );

  it("is the channel the Android module creates for agent alerts", () => {
    assert.include(kotlin, `ALERT_CHANNEL = "${ANDROID_ALERT_CHANNEL_ID}"`);
    assert.include(kotlin, `NotificationChannel(ALERT_CHANNEL, "Agent alerts"`);
  });

  it("is the channel the app sets up before it asks for permission", () => {
    assert.include(
      permissions,
      `Notifications.setNotificationChannelAsync("${ANDROID_ALERT_CHANNEL_ID}", {`,
    );
  });
});

describe("buildPushNotification", () => {
  it("keeps thread and project titles out unless the option is set", () => {
    const phases = Object.entries(BODY_BY_PHASE) as [keyof typeof BODY_BY_PHASE, string][];
    for (const [phase, body] of phases) {
      const notification = buildPushNotification({
        environmentId: "env",
        threadId: "thread",
        phase,
        includeTitles: false,
        projectTitle: "Secret project",
        threadTitle: "Secret thread",
      });
      assert.deepStrictEqual(notification, {
        title: BD_IDENTITY.productName,
        body,
        data: { environmentId: "env", threadId: "thread", deepLink: "/threads/env/thread" },
      });
      assert.notInclude(JSON.stringify(notification), "Secret");
    }
  });

  it("with the option set, uses the thread title and names the project in the body", () => {
    assert.deepStrictEqual(
      buildPushNotification({
        environmentId: "env",
        threadId: "thread",
        phase: "completed",
        includeTitles: true,
        projectTitle: "Project",
        threadTitle: "Thread",
      }),
      {
        title: "Thread",
        body: "Finished: Project",
        data: { environmentId: "env", threadId: "thread", deepLink: "/threads/env/thread" },
      },
    );
    // A missing thread title falls back to the product name, and long titles are cut.
    const long = "x".repeat(200);
    const cut = buildPushNotification({
      environmentId: "env",
      threadId: "thread",
      phase: "failed",
      includeTitles: true,
      projectTitle: long,
    });
    assert.strictEqual(cut.title, BD_IDENTITY.productName);
    assert.strictEqual(cut.body, `Failed: ${"x".repeat(119)}…`);
    assert.isTrue(cut.body.length <= 120 + "Failed: ".length);
  });

  it("builds the data the phone's notificationPayload.ts reads, for any id", () => {
    const notification = buildPushNotification({
      environmentId: "env/with?specials",
      threadId: "a b#c",
      phase: "waiting_for_input",
      includeTitles: false,
    });
    assert.deepStrictEqual(notification.data, {
      environmentId: "env/with?specials",
      threadId: "a b#c",
      deepLink: "/threads/env%2Fwith%3Fspecials/a%20b%23c",
    });
    // The phone accepts only `/threads/<a>/<b>` with no query or fragment.
    const { deepLink } = notification.data;
    assert.strictEqual(deepLink.trim(), deepLink);
    assert.isFalse(deepLink.startsWith("//"));
    assert.isFalse(deepLink.includes("?"));
    assert.isFalse(deepLink.includes("#"));
    const parts = deepLink.split("/");
    assert.strictEqual(parts.length, 4);
    assert.strictEqual(decodeURIComponent(parts[2]!), notification.data.environmentId);
    assert.strictEqual(decodeURIComponent(parts[3]!), notification.data.threadId);
  });

  it("knows the four phases that alert and no other", () => {
    assert.deepStrictEqual(isAlertPhase("running"), false);
    assert.deepStrictEqual(isAlertPhase("waiting_for_input"), true);
    assert.deepStrictEqual(Object.keys(BODY_BY_PHASE).toSorted(), [
      "completed",
      "failed",
      "waiting_for_approval",
      "waiting_for_input",
    ]);
  });
});
