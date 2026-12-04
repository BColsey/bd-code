import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { BD_IDENTITY } from "../rebrand/identity.ts";
import { PushAlertPhase, buildPushNotification } from "./payload.ts";

const isAlertPhase = Schema.is(PushAlertPhase);

const BODY_BY_PHASE = {
  waiting_for_approval: "Needs your approval",
  waiting_for_input: "Needs your input",
  completed: "Finished",
  failed: "Failed",
} as const;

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
