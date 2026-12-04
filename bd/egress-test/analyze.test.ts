// @effect-diagnostics nodeBuiltinImport:off -- the fixture allow-list is the real file.
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";

import {
  AllowList,
  analyze,
  appFrames,
  type HookRecord,
  labelProcess,
  render,
  SETTING_NAMES,
  stateLabel,
} from "./analyze.ts";

const allowListFixture = AllowList.make(
  JSON.parse(NodeFS.readFileSync(new URL("./allow-list.json", import.meta.url), "utf8")),
);

const npm: HookRecord = {
  time: "2026-11-28T10:00:00.000Z",
  pid: 42,
  ppid: 1,
  entry: "/checkout/apps/server/src/bin.ts",
  kind: "connect",
  host: "registry.npmjs.org",
  port: 443,
  refused: false,
  stack: [],
};

/** Every state a session can run in, with the one setting it has on. */
const EVERY_STATE = ["off", ...SETTING_NAMES] as const;

/** A connection the server's push sender would make, as the hook records it. */
const push: HookRecord = {
  ...npm,
  host: "api.push.apple.com",
  stack: [
    "at stack (file:///checkout/bd/egress-test/hook.mjs:1:1)",
    "at send (/checkout/bd/push/apns.ts:120:30)",
  ],
};

describe("analyze", () => {
  it("fails a host that is not on the allow-list, with the stack that opened it", () => {
    const analysis = analyze({
      hook: [
        {
          time: npm.time,
          pid: npm.pid,
          ppid: npm.ppid,
          entry: npm.entry,
          kind: "start",
        },
        {
          ...npm,
          host: "api.github.com",
          refused: true,
          stack: [
            "at stack (file:///checkout/bd/egress-test/hook.mjs:1:1)",
            "at net.Socket.connect (file:///checkout/bd/egress-test/hook.mjs:2:2)",
            "at node:internal/deps/undici/undici:5798:24",
            "at Object.connect (node:internal/tls/wrap:1936:13)",
            "at fetchCloudRelease (/checkout/apps/server/src/cloud/npmRelease.ts:66:45)",
          ],
        },
      ],
      proxy: [],
      allowList: allowListFixture,
      setting: "enableProviderUpdateChecks",
    });
    const [failure] = analysis.attempts;
    assert.deepStrictEqual(failure?.verdict, { ok: false, reason: "unlisted", entry: null });
    assert.strictEqual(failure?.process, "server");
    const report = render(analysis);
    assert.include(
      report,
      "FAIL 2026-11-28T10:00:00.000Z server (pid 42) api.github.com:443 [hook: connect] not on the allow-list",
    );
    assert.include(
      report,
      "at fetchCloudRelease (/checkout/apps/server/src/cloud/npmRelease.ts:66:45)",
    );
    assert.notInclude(report, "undici");
    assert.deepStrictEqual(analysis.processes, [
      { entry: "/checkout/apps/server/src/bin.ts", process: "server", pids: [42] },
    ]);
  });

  it("fails a host its setting stops whenever that setting is off, and passes it when on", () => {
    const proxy = [
      {
        time: "2026-11-28T10:00:01.000Z",
        kind: "refused" as const,
        method: "CONNECT",
        host: "releases.openai.com",
        port: 443,
        url: "releases.openai.com:443",
      },
    ];
    const off = analyze({ hook: [npm], proxy, allowList: allowListFixture, setting: "off" });
    assert.deepStrictEqual(
      off.attempts.map((attempt) => attempt.verdict.ok),
      [false, false],
    );
    assert.include(render(off), "stopped by enableProviderUpdateChecks, which is off");
    assert.include(render(off), "browser releases.openai.com:443 [proxy: refused]");
    assert.include(render(off), "releases.openai.com:443");

    const on = analyze({
      hook: [npm],
      proxy,
      allowList: allowListFixture,
      setting: "enableProviderUpdateChecks",
    });
    assert.deepStrictEqual(
      on.attempts.map((attempt) => attempt.verdict.ok),
      [true, true],
    );
    const report = render(on);
    assert.include(report, "0 failure(s)");
    assert.include(report, "with Provider update checks on");
    assert.include(
      report,
      "Allow-listed hosts attempted: registry.npmjs.org (1), releases.openai.com (1)",
    );
    // The fixture is the real allow-list, so name the hosts it reached rather than the rest.
    const never = report
      .split("\n")
      .find((line) => line.startsWith("Allow-listed hosts never attempted:"));
    assert.isDefined(never);
    assert.notInclude(never ?? "", "registry.npmjs.org");
    assert.notInclude(never ?? "", "releases.openai.com");
  });

  it("fails a push host while Push notifications is off, in every other setting, and passes it only with it on", () => {
    // With push off the attempt fails in both other states: a setting on does not open another
    // setting's hosts.
    for (const setting of ["off", "enableProviderUpdateChecks"] as const) {
      const analysis = analyze({ hook: [push], proxy: [], allowList: allowListFixture, setting });
      assert.deepStrictEqual(
        analysis.attempts.map((attempt) => attempt.verdict.ok),
        [false],
      );
      const [attempt] = analysis.attempts;
      assert.strictEqual(attempt?.verdict.ok, false);
      assert.strictEqual(
        attempt?.verdict.ok === false ? attempt.verdict.reason : "ok",
        "setting-off",
      );
      assert.strictEqual(attempt?.verdict.entry?.setting, "enablePushNotifications");
      const report = render(analysis);
      assert.include(
        report,
        "FAIL 2026-11-28T10:00:00.000Z server (pid 42) api.push.apple.com:443 [hook: connect] stopped by enablePushNotifications, which is off",
      );
      assert.include(report, "at send (/checkout/bd/push/apns.ts:120:30)");
    }
    const on = analyze({
      hook: [push],
      proxy: [],
      allowList: allowListFixture,
      setting: "enablePushNotifications",
    });
    assert.deepStrictEqual(
      on.attempts.map((attempt) => attempt.verdict.ok),
      [true],
    );
    const report = render(on);
    assert.include(report, "with Push notifications on: 0 failure(s)");
    assert.include(report, "Allow-listed hosts attempted: api.push.apple.com (1)");
  });

  it("fails a host outside the allow-list in every setting", () => {
    for (const setting of EVERY_STATE) {
      const analysis = analyze({
        hook: [{ ...npm, host: "api.github.com", refused: true }],
        proxy: [],
        allowList: allowListFixture,
        setting,
      });
      assert.deepStrictEqual(
        analysis.attempts.map((attempt) => attempt.verdict),
        [{ ok: false, reason: "unlisted", entry: null }],
      );
      assert.include(render(analysis), "api.github.com:443 [hook: connect] not on the allow-list");
    }
  });

  it("names the run's setting in the report", () => {
    assert.strictEqual(stateLabel("off"), "every setting off");
    assert.strictEqual(stateLabel("enableProviderUpdateChecks"), "Provider update checks on");
    assert.strictEqual(stateLabel("enablePushNotifications"), "Push notifications on");
    const report = render(
      analyze({ hook: [], proxy: [], allowList: allowListFixture, setting: "off" }),
    );
    assert.include(report, "with every setting off: 0 failure(s)");
  });

  it("ignores loopback the proxy tunnelled, and names a lookup as one", () => {
    const analysis = analyze({
      hook: [{ ...npm, kind: "lookup", host: "example.com", port: null }],
      proxy: [
        {
          time: "2026-11-28T10:00:02.000Z",
          kind: "tunnel",
          method: "CONNECT",
          host: "127.0.0.1",
          port: 5733,
          url: "127.0.0.1:5733",
        },
      ],
      allowList: allowListFixture,
      setting: "enableProviderUpdateChecks",
    });
    assert.deepStrictEqual(
      analysis.attempts.map((attempt) => attempt.host),
      ["example.com"],
    );
    assert.include(
      render(analysis),
      "server (pid 42) example.com (lookup) [hook: lookup] not on the allow-list",
    );
  });

  it("prints frames outside Node's own modules, keeping the first few", () => {
    assert.deepStrictEqual(
      appFrames([
        "at stack (file:///x/bd/egress-test/hook.mjs:1:1)",
        "at async node:internal/process/task_queues:95:5",
        "at new Promise (<anonymous>)",
        "at a (/x/apps/server/a.ts:1:1)",
      ]),
      ["at new Promise (<anonymous>)", "at a (/x/apps/server/a.ts:1:1)"],
    );
  });

  it("labels the process by its entry script", () => {
    assert.strictEqual(labelProcess("/c/apps/server/src/bin.ts"), "server");
    assert.strictEqual(
      labelProcess("/c/apps/server/scripts/dev-replay-agent.ts"),
      "provider child (Replay (dev))",
    );
    assert.strictEqual(labelProcess("/c/node_modules/vite/bin/vite.js"), "web client");
    assert.strictEqual(labelProcess("/c/node_modules/vite-plus/dist/bin.js"), "dev runner");
    assert.strictEqual(labelProcess("/c/apps/web/scripts/warm-dep-cache.ts"), "dev runner");
    assert.strictEqual(labelProcess("/c/scripts/scenarios/start-app.ts"), "scenario harness");
    assert.strictEqual(labelProcess("/c/other.mjs"), "node (other.mjs)");
  });
});
