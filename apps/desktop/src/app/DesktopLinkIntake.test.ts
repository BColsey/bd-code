import * as NodePathLayer from "@effect/platform-node/NodePath";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLinkIntake from "./DesktopLinkIntake.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";

const PAIR_LINK = "bdcode://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dabc";

type Listener = (...args: readonly unknown[]) => void;

const layerEnvironment = (isDevelopment: boolean, platform: NodeJS.Platform) =>
  Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
    appDataDirectory: "/tmp/app-data",
    isDevelopment,
    platform,
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

const layerElectronApp = (
  events: string[] = [],
  listeners: Map<string, Listener> = new Map(),
  lock: () => boolean = () => true,
) =>
  Layer.succeed(ElectronApp.ElectronApp, {
    setPath: (name: string, value: string) =>
      Effect.sync(() => {
        events.push(`setPath:${name}:${value}`);
      }),
    requestSingleInstanceLock: Effect.sync(() => {
      events.push("requestSingleInstanceLock");
      return lock();
    }),
    quit: Effect.sync(() => {
      events.push("quit");
    }),
    on: (eventName: string, listener: Listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          events.push(`on:${eventName}`);
          listeners.set(eventName, listener);
        }),
        () =>
          Effect.sync(() => {
            listeners.delete(eventName);
          }),
      ).pipe(Effect.asVoid),
  } as unknown as ElectronApp.ElectronApp["Service"]);

const layerIntake = (input: {
  readonly events: string[];
  readonly listeners: Map<string, Listener>;
  readonly isDevelopment?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly lock?: () => boolean;
  readonly args?: readonly string[];
}) =>
  DesktopLinkIntake.layer.pipe(
    Layer.provide(layerElectronApp(input.events, input.listeners, input.lock)),
    Layer.provide(layerEnvironment(input.isDevelopment ?? false, input.platform ?? "darwin")),
    Layer.provide(FileSystem.layerNoop({ exists: () => Effect.succeed(false) })),
    Layer.provide(NodePathLayer.layerPosix),
    Layer.provide(
      Layer.succeedContext(Context.make(HostProcess.Arguments, input.args ?? ["bdcode"])),
    ),
  );

const layerSinks = (received: string[], activations: { count: number }) =>
  Layer.mergeAll(
    Layer.succeed(DesktopWebLinks.DesktopWebLinks, {
      receive: (url: string) =>
        Effect.sync(() => {
          received.push(url);
        }),
      setRendererReady: () => Effect.void,
    }),
    Layer.succeed(DesktopWindow.DesktopWindow, {
      activate: Effect.sync(() => {
        activations.count += 1;
      }),
    } as unknown as DesktopWindow.DesktopWindow["Service"]),
  );

const STARTUP_EVENTS = [
  "setPath:userData:/tmp/app-data/bdcode",
  "requestSingleInstanceLock",
  "on:open-url",
  "on:second-instance",
];

describe("DesktopLinkIntake", () => {
  it.each([
    {
      name: "packaged macOS",
      isDevelopment: false,
      platform: "darwin" as const,
      userData: "/tmp/app-data/bdcode",
    },
    {
      name: "packaged Linux",
      isDevelopment: false,
      platform: "linux" as const,
      userData: "/tmp/app-data/bdcode",
    },
    {
      name: "packaged Windows",
      isDevelopment: false,
      platform: "win32" as const,
      userData: "/tmp/app-data/bdcode",
    },
    {
      name: "development",
      isDevelopment: true,
      platform: "win32" as const,
      userData: "/tmp/app-data/bdcode-dev",
    },
  ])(
    "takes the lock and attaches the OS listeners before startup can yield ($name)",
    ({ isDevelopment, platform, userData }) => {
      const events: string[] = [];
      const listeners = new Map<string, Listener>();
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- The assertion is that the layer builds without yielding to the event loop, which drops a cold-launch open-url on macOS; it.effect would mask a regression to async.
      Effect.runSync(
        Effect.scoped(Layer.build(layerIntake({ events, listeners, isDevelopment, platform }))),
      );

      assert.deepStrictEqual(events, [
        `setPath:userData:${userData}`,
        "requestSingleInstanceLock",
        "on:open-url",
        "on:second-instance",
      ]);
      assert.deepStrictEqual([...listeners.keys()], []);
    },
  );

  it.effect.each(["darwin", "win32", "linux"] as const)(
    "quits a second launch before the application runtime starts on %s",
    (platform) =>
      Effect.gen(function* () {
        const events: string[] = [];
        const listeners = new Map<string, Listener>();
        const runtime = layerIntake({ events, listeners, platform, lock: () => false }).pipe(
          Layer.flatMap(() =>
            Layer.effectDiscard(
              Effect.sync(() => {
                events.push("initializeApplicationRuntime");
              }),
            ),
          ),
        );

        const exit = yield* Effect.exit(Effect.scoped(Layer.build(runtime)));

        assert.isTrue(Exit.hasInterrupts(exit));
        assert.deepStrictEqual(events, [
          "setPath:userData:/tmp/app-data/bdcode",
          "requestSingleInstanceLock",
          "quit",
        ]);
        assert.deepStrictEqual([...listeners.keys()], []);
      }),
  );

  it.effect(
    "delivers what arrived before start once, in arrival order, then hands over live",
    () => {
      const events: string[] = [];
      const listeners = new Map<string, Listener>();
      const received: string[] = [];
      const activations = { count: 0 };
      const launch = "bdcode://new?prompt=from-the-command-line";
      const first = "bdcode://new?prompt=first";
      const second = "bdcode://threads/env-1/thread-1?prompt=second";
      const third = "bdcode-dev://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dthird";
      const later = "bdcode://new?prompt=later";

      return Effect.gen(function* () {
        // The window is not there yet: Electron emits these before `ready` on a cold launch.
        listeners.get("open-url")!({ preventDefault: () => undefined }, first);
        listeners.get("second-instance")!({}, ["bdcode", second]);
        listeners.get("second-instance")!({}, ["bdcode", "--flag=1"]);
        listeners.get("open-url")!({ preventDefault: () => undefined }, third);
        assert.deepStrictEqual(received, []);
        assert.strictEqual(activations.count, 0);

        const intake = yield* DesktopLinkIntake.DesktopLinkIntake;
        yield* intake.start;
        assert.deepStrictEqual(received, [launch, first, second, third]);
        assert.strictEqual(activations.count, 1);

        listeners.get("open-url")!({ preventDefault: () => undefined }, later);
        listeners.get("second-instance")!({}, ["bdcode"]);
        assert.deepStrictEqual(received, [launch, first, second, third, later]);
        assert.strictEqual(activations.count, 2);

        // Nothing is held any more, so a second start hands nothing over again.
        yield* intake.start;
        assert.deepStrictEqual(received, [launch, first, second, third, later]);
        assert.strictEqual(activations.count, 2);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerIntake({
              events,
              listeners,
              args: ["bdcode", launch, "--switch=bdcode://new?prompt=never"],
            }),
            layerSinks(received, activations),
          ),
        ),
      );
    },
  );

  it.effect(
    "the first instance opens the link a second launch hands over, or brings the window forward when there is none",
    () => {
      const events: string[] = [];
      const listeners = new Map<string, Listener>();
      const received: string[] = [];
      const activations = { count: 0 };
      const preventDefault = { calls: 0 };

      return Effect.gen(function* () {
        yield* (yield* DesktopLinkIntake.DesktopLinkIntake).start;

        listeners.get("second-instance")!({}, ["bdcode", PAIR_LINK]);
        assert.deepStrictEqual(received, [PAIR_LINK]);
        assert.strictEqual(activations.count, 0);

        listeners.get("second-instance")!({}, ["bdcode"]);
        assert.deepStrictEqual(received, [PAIR_LINK]);
        assert.strictEqual(activations.count, 1);

        listeners.get("open-url")!({ preventDefault: () => preventDefault.calls++ }, PAIR_LINK);
        assert.deepStrictEqual(received, [PAIR_LINK, PAIR_LINK]);
        assert.strictEqual(preventDefault.calls, 1);
        // Nothing else of the app is touched by a hand-off.
        assert.deepStrictEqual(events, STARTUP_EVENTS);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(layerIntake({ events, listeners }), layerSinks(received, activations)),
        ),
      );
    },
  );

  it.each([
    {
      value: "bdcode://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dabc",
      kind: "pairing",
    },
    { value: "BDCODE://pair?pairingUrl=https%3A%2F%2Fvps.example.com", kind: "pairing" },
    { value: "bdcode-dev://pair/?pairingUrl=https%3A%2F%2Fvps.example.com", kind: "pairing" },
    { value: "bdcode://new?prompt=hi&repo=owner/name&provider=x&model=y", kind: "prompt" },
    { value: "bdcode-dev://threads/env-1/thread-1/?prompt=hi", kind: "prompt" },
    { value: "bdcode-preview://new?prompt=hi", kind: "prompt" },
    { value: "t3code://pair?pairingUrl=https%3A%2F%2Fvps.example.com", kind: null },
    { value: "t3code://new?prompt=hi", kind: null },
    { value: "https://example.com/pair?pairingUrl=x", kind: null },
    { value: "http://127.0.0.1:3773/new?prompt=hi", kind: null },
    { value: "file:///etc/passwd", kind: null },
    { value: "/etc/passwd", kind: null },
    { value: "C:\\Users\\alice\\page.html", kind: null },
    { value: "--url=bdcode://pair?pairingUrl=x", kind: null },
    { value: "-bdcode://new?prompt=hi", kind: null },
    { value: "--original-process-start-time=1234", kind: null },
    { value: "bdcode://app/settings/providers?instanceId=work&code=never-forward", kind: null },
    { value: "bdcode://app/auth/callback?code=clerk-code", kind: null },
    { value: "bdcode://evil.example/", kind: null },
    { value: "bdcode://pair", kind: null },
    { value: "bdcode://pair/extra?pairingUrl=x", kind: null },
    { value: "bdcode://new", kind: "prompt" },
    { value: "bdcode://threads/env-1", kind: null },
    { value: "bdcode://threads/env-1/thread-1/extra", kind: null },
    { value: "javascript:alert(1)", kind: null },
    { value: "bdcode:", kind: null },
    { value: "bdcode", kind: null },
    { value: "", kind: null },
    { value: undefined, kind: null },
    { value: 42, kind: null },
  ])("accepts only this app's pairing and prompt links: $value", ({ value, kind }) => {
    assert.strictEqual(DesktopLinkIntake.readAcceptedAppLink(value), kind === null ? null : value);
    assert.strictEqual(
      typeof value === "string" ? DesktopLinkIntake.readAppLinkKind(value) : null,
      kind,
    );
  });

  it.effect(
    "ignores a switch, another scheme, a web address, a file and a path from the OS and the command line",
    () => {
      const events: string[] = [];
      const listeners = new Map<string, Listener>();
      const received: string[] = [];
      const activations = { count: 0 };
      const preventDefault = { calls: 0 };
      const ignored = [
        "t3code://pair?pairingUrl=https%3A%2F%2Fvps.example.com",
        "https://example.com/page",
        "file:///Users/alice/page.html",
        "/Users/alice/page.html",
        "bdcode://app/settings/providers?instanceId=work&code=never-forward",
      ];

      return Effect.gen(function* () {
        yield* (yield* DesktopLinkIntake.DesktopLinkIntake).start;
        assert.deepStrictEqual(received, []);
        assert.strictEqual(activations.count, 0);

        for (const value of ignored) {
          listeners.get("open-url")!({ preventDefault: () => preventDefault.calls++ }, value);
          listeners.get("second-instance")!({}, ["bdcode", value, "--flag=1"]);
        }
        // A second launch without a link still brings the window forward, once per launch.
        assert.deepStrictEqual(received, []);
        assert.strictEqual(preventDefault.calls, 0);
        assert.strictEqual(activations.count, ignored.length);
        assert.deepStrictEqual(events, STARTUP_EVENTS);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerIntake({
              events,
              listeners,
              args: [
                "bdcode",
                "https://example.com/page",
                "file:///tmp/page.html",
                "C:\\page.html",
                "--url=bdcode://pair?pairingUrl=x",
              ],
            }),
            layerSinks(received, activations),
          ),
        ),
      );
    },
  );

  it.effect("a hostile link neither crashes nor moves the window", () => {
    const events: string[] = [];
    const listeners = new Map<string, Listener>();
    const received: string[] = [];
    const activations = { count: 0 };
    const preventDefault = { calls: 0 };
    const traversalPrompt = "bdcode://new?prompt=..%2F..%2F..%2Fetc%2Fpasswd";
    // Passed on as data, whatever they say: the renderer reads them with the same rules.
    const acceptedHostile = [
      "bdcode://new?prompt=https://evil.example/%2F..%2Fetc",
      "bdcode://new?prompt=%E0%A4%A",
      `bdcode://new?prompt=${"\u0000".repeat(10)}x`,
      `bdcode://new?prompt=${"a".repeat(200_000)}`,
      `bdcode://pair?pairingUrl=${"x".repeat(100_000)}`,
      traversalPrompt,
    ];
    // Not a link: an extra slash, a path that normalizes away, a host that swallows the rest, and
    // a percent-encoded host, which the URL parser keeps opaque for this scheme.
    const rejectedHostile = [
      "bdcode://pair//?pairingUrl=x",
      "bdcode://threads/a/b/../../settings",
      "bdcode://threads/%2e%2e/%2e%2e/settings?prompt=x",
      `bdcode://${"b".repeat(100_000)}://pair?pairingUrl=x`,
      "bdcode://%70air?pairingUrl=https%3A%2F%2Fvps.example.com",
    ];

    return Effect.gen(function* () {
      yield* (yield* DesktopLinkIntake.DesktopLinkIntake).start;

      for (const value of acceptedHostile) {
        listeners.get("open-url")!({ preventDefault: () => preventDefault.calls++ }, value);
      }
      for (const value of rejectedHostile) {
        listeners.get("open-url")!({ preventDefault: () => preventDefault.calls++ }, value);
        listeners.get("second-instance")!({}, ["bdcode", value]);
      }

      assert.deepStrictEqual(received, acceptedHostile);
      assert.strictEqual(preventDefault.calls, acceptedHostile.length);
      // Each launch without an accepted link brings the window forward and nothing more.
      assert.strictEqual(activations.count, rejectedHostile.length);
      assert.deepStrictEqual(events, STARTUP_EVENTS);
      // Whatever the renderer is asked to open is a route inside the app, never an address.
      for (const value of acceptedHostile) {
        const path = promptLinkAppPath(value);
        if (path === null) continue;
        const route = path.split("?")[0] ?? "";
        assert.isTrue(route === "/new" || /^\/[^/?]+\/[^/?]+$/.test(route));
      }
    }).pipe(
      Effect.provide(
        Layer.mergeAll(layerIntake({ events, listeners }), layerSinks(received, activations)),
      ),
    );
  });
});
