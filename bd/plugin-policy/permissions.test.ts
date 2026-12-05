import { describe, expect, it } from "vite-plus/test";

import {
  consentNeeded,
  decideCommand,
  decideEvent,
  grantOf,
  offeredCommands,
  termsOf,
  trustLevelOf,
  uncoveredTerms,
  type PolicyManifest,
} from "./permissions.ts";

const panel = (fields: Partial<PolicyManifest> = {}): PolicyManifest => ({
  id: "p",
  apiVersion: 2,
  permissions: [],
  network: [],
  runtime: { type: "static", entry: "index.html" },
  subscriptions: [],
  ...fields,
});
const helper: PolicyManifest = panel({
  permissions: ["sidecar"],
  runtime: { type: "sidecar", command: "node", args: ["server.mjs"], env: { MODE: "x" } },
});
const legacy: PolicyManifest = {
  id: "old",
  runtime: { type: "static", entry: "index.html" },
  subscriptions: [],
};

describe("trust levels", () => {
  it.each([
    ["a version 2 static plugin with no network", panel(), "panel"],
    [
      "a version 2 static plugin with network",
      panel({ network: ["https://a.example"] }),
      "connected-panel",
    ],
    ["a version 2 sidecar", helper, "helper-process"],
    ["a version 1 static plugin", legacy, "full-trust"],
    ["a version 1 sidecar", { ...legacy, runtime: helper.runtime }, "full-trust"],
  ] as const)("%s is %s", (_label, manifest, level) => {
    expect(trustLevelOf(manifest)).toBe(level);
  });

  it("never takes trust from generatedBy", () => {
    const claimed = panel({
      generatedBy: {
        tool: "bdcode-plugin-compiler",
        version: "0.1.0",
        sourceSha256: "0".repeat(64),
      },
    });
    expect(grantOf(claimed).permissions).toEqual([]);
  });
});

describe("decideCommand", () => {
  const v2 = grantOf(panel({ permissions: ["prompt:inject", "storage"] }));
  const old = grantOf(legacy);

  it.each([
    ["plugin:ready", true],
    ["context:get", true],
    ["theme:get", true],
    ["prompt:inject", true],
    ["storage:get", true],
    ["storage:set", true],
    ["thread:create", false],
    ["threads:send", false],
    ["file:open", false],
    ["toast:show", false],
    ["plugins:list", false],
    ["__proto__", false],
    ["constructor", false],
    ["shell:run", false],
  ])("a version 2 grant of prompt:inject and storage: %s → %s", (command, allowed) => {
    expect(decideCommand(v2, command).allowed).toBe(allowed);
  });

  it.each([
    ["thread:create", true],
    ["prompt:inject", true],
    ["file:open", true],
    ["toast:show", true],
    ["plugins:list", true],
    ["threads:send", false],
    ["storage:set", false],
  ])("the legacy grant: %s → %s", (command, allowed) => {
    expect(decideCommand(old, command).allowed).toBe(allowed);
  });

  it("says which permission a refusal is about", () => {
    expect(decideCommand(v2, "file:open")).toEqual({
      allowed: false,
      reason: 'This plugin does not have the "files:open" permission.',
    });
  });
});

describe("decideEvent", () => {
  it.each([
    [[], "thread:selected", { deliver: false }],
    [[], "plugins:reloaded", { deliver: true, content: false }],
    [["events:thread"], "thread:selected", { deliver: true, content: false }],
    [["events:thread"], "message:sent", { deliver: true, content: false }],
    [["events:thread", "events:content"], "message:sent", { deliver: true, content: true }],
    [["events:content"], "agent:status", { deliver: false }],
    [["events:thread"], "made:up", { deliver: false }],
  ] as const)("permissions %j, event %s → %j", (permissions, event, decision) => {
    expect(decideEvent(grantOf(panel({ permissions: [...permissions] })), event)).toEqual(decision);
  });

  it("narrows delivery to the subscriptions when there are any", () => {
    const grant = grantOf(
      panel({ permissions: ["events:thread"], subscriptions: ["agent:status"] }),
    );
    expect(decideEvent(grant, "thread:selected").deliver).toBe(false);
    expect(decideEvent(grant, "agent:status").deliver).toBe(true);
  });

  it("gives the legacy grant every event with content", () => {
    expect(decideEvent(grantOf(legacy), "message:sent")).toEqual({ deliver: true, content: true });
  });
});

describe("offeredCommands", () => {
  it("offers contributed commands whose permission is granted", () => {
    const manifest = panel({
      permissions: ["prompt:inject"],
      contributes: {
        commands: [
          { id: "a", title: "A", prompt: "a" },
          { id: "b", title: "B", prompt: "b", thread: true },
        ],
      },
    });
    expect(offeredCommands(manifest).map((command) => command.id)).toEqual(["a"]);
  });
});

describe("consent", () => {
  const base = termsOf(panel({ permissions: ["prompt:inject"] }));

  it("asks at every install", () => {
    expect(consentNeeded(undefined, base).required).toBe(true);
  });

  it("does not ask again for an update with the same or fewer permissions", () => {
    expect(consentNeeded(base, base)).toEqual({ required: false, reasons: [] });
    expect(consentNeeded(base, termsOf(panel())).required).toBe(false);
  });

  it.each([
    [
      "a new permission",
      termsOf(panel({ permissions: ["prompt:inject", "events:content"] })),
      /events:content/,
    ],
    [
      "a new origin",
      termsOf(panel({ permissions: ["prompt:inject"], network: ["https://a.example"] })),
      /a\.example/,
    ],
  ])("asks again for %s", (_label, next, reason) => {
    const decision = consentNeeded(base, next);
    expect(decision.required).toBe(true);
    expect(decision.reasons.join(" ")).toMatch(reason);
  });

  it("always asks again for helper processes and full-trust plugins", () => {
    expect(consentNeeded(termsOf(helper), termsOf(helper)).required).toBe(true);
    expect(consentNeeded(termsOf(legacy), termsOf(legacy)).required).toBe(true);
  });

  it("treats a changed helper command as not covered", () => {
    const changed = termsOf({
      ...helper,
      runtime: { type: "sidecar", command: "node", args: ["other.mjs"], env: { MODE: "x" } },
    });
    expect(uncoveredTerms(termsOf(helper), termsOf(helper))).toEqual([]);
    expect(uncoveredTerms(termsOf(helper), changed)).toEqual(["The program it runs changed."]);
  });
});
