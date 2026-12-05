import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopHostCancelDesktopUpdate,
  DesktopHostCommitDesktopUpdate,
  DesktopHostRequestDesktopUpdate,
  DesktopUpdateStatusReport,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopHostMonitor from "../hostMonitor/DesktopHostMonitor.ts";
import * as DesktopRemoteUpdates from "./DesktopRemoteUpdates.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";

// Fork (bd/adr/0009): a server's request to update the desktop app that hosts it is answered with
// a failure that names the reason. Nothing is checked, downloaded or installed, and no commit is
// ever asked for.

// Updater handlers run through runPromise, which needs real microtasks between test-runtime yields.
const settle = Effect.gen(function* () {
  for (let i = 0; i < 20; i += 1) {
    yield* Effect.yieldNow;
    yield* Effect.promise(() => Promise.resolve());
  }
});

const request = (requestId: string): DesktopHostRequestDesktopUpdate => ({
  version: 1,
  type: "requestDesktopUpdate",
  requestId,
});

interface Harness {
  readonly layer: Layer.Layer<any, never, never>;
  readonly reports: DesktopUpdateStatusReport[];
  readonly requests: Queue.Queue<DesktopHostRequestDesktopUpdate>;
  readonly commits: Queue.Queue<DesktopHostCommitDesktopUpdate>;
}

const makeHarness = Effect.gen(function* () {
  const requests = yield* Queue.unbounded<DesktopHostRequestDesktopUpdate>();
  const commits = yield* Queue.unbounded<DesktopHostCommitDesktopUpdate>();
  const cancellations = yield* Queue.unbounded<DesktopHostCancelDesktopUpdate>();
  const reports: DesktopUpdateStatusReport[] = [];
  const publisher = DesktopHostMonitor.DesktopHostMonitor.of({
    latest: Effect.succeedNone,
    changes: Stream.empty,
    encoded: Stream.empty,
    handleControlForSource: () => Effect.void,
    removeControlSource: () => Effect.void,
    publishUpdateReport: (report) =>
      Effect.sync(() => {
        reports.push(report);
      }),
    updateRequests: Stream.fromQueue(requests),
    updateCommits: Stream.fromQueue(commits),
    updateCancellations: Stream.fromQueue(cancellations),
  });
  const environment = {
    appVersion: "1.2.3",
    runtimeInfo: { hostArch: "x64", appArch: "x64", runningUnderArm64Translation: false },
    defaultDesktopSettings: { updateChannel: "latest" },
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"];
  const layer = DesktopUpdates.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        DesktopState.layer,
        Layer.succeed(ElectronWindow.ElectronWindow, {
          sendAll: () => Effect.void,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
        // No backend runs beside the host: a track switch has no WSL database to consider.
        Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
          list: Effect.succeed([]),
        } as unknown as DesktopBackendPool.DesktopBackendPool["Service"]),
        Layer.succeed(DesktopHostMonitor.DesktopHostMonitor, publisher),
      ),
    ),
  );
  return { layer, reports, requests, commits } satisfies Harness;
});

/** Builds the harness layer once for the whole test, so the listener's forks see the configured service. */
const runRemoteUpdatesTest = (
  body: (harness: Harness) => Effect.Effect<void, never, DesktopUpdates.DesktopUpdates>,
) =>
  Effect.gen(function* () {
    const harness = yield* makeHarness;
    return yield* Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* DesktopRemoteUpdates.listen;
      yield* settle;
      yield* body(harness);
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)), Effect.scoped);
  });

describe("DesktopRemoteUpdates (bd/adr/0009)", () => {
  it.effect("answers a request with a failure that names the reason, and installs nothing", () =>
    runRemoteUpdatesTest(({ reports, requests, commits }) =>
      Effect.gen(function* () {
        yield* Queue.offer(requests, request("req-1"));
        yield* settle;

        const done = reports.filter((report) => report.outcome !== undefined);
        assert.equal(done.length, 1);
        assert.equal(done[0]?.requestId, "req-1");
        assert.equal(done[0]?.outcome, "failed");
        assert.equal(done[0]?.reason, DesktopUpdates.NO_SELF_UPDATE_REASON);
        assert.equal(done[0]?.state.status, "disabled");
        // Every published state was the disabled one; nothing was checked or downloaded.
        assert.deepEqual([...new Set(reports.map((report) => report.state.status))], ["disabled"]);
        // A commit for the refused request is never asked for.
        assert.equal(yield* Queue.size(commits), 0);
      }),
    ),
  );

  it.effect("a track switch is refused the same way", () =>
    runRemoteUpdatesTest(({ reports, requests }) =>
      Effect.gen(function* () {
        yield* Queue.offer(requests, {
          ...request("req-switch"),
          channel: "nightly",
          targetVersion: "9.9.9-nightly.20260101.1",
        });
        yield* settle;

        const done = reports.filter((report) => report.outcome !== undefined);
        assert.equal(done.length, 1);
        assert.equal(done[0]?.requestId, "req-switch");
        assert.equal(done[0]?.outcome, "failed");
        assert.include(done[0]?.reason ?? "", DesktopUpdates.NO_SELF_UPDATE_REASON);
        assert.equal(done[0]?.state.channel, "nightly");
        assert.isNull(done[0]?.state.availableVersion);
      }),
    ),
  );
});
