// @effect-diagnostics nodeBuiltinImport:off -- The marker is a file in a temporary home, and the ledger records the spawner's refusals.
import {
  ORCHESTRATION_V2_WS_METHODS,
  type AuthEnvironmentScope,
  RpcScopeAuthorization,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { EnvironmentAuthorizationError, WS_METHODS } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { INERT_ENV } from "@bdcode/kit/inert/shared";
import * as Ledger from "./ledger.ts";
import * as ServerConfig from "../../config.ts";
import * as ResourceMonitorBinary from "../../resourceMonitor/ResourceMonitorBinary.ts";
import * as InertModeModule from "./InertMode.ts";
import {
  disabledMode,
  type InertModeState,
  markerPath,
  markerPresent,
  parkedFiber,
  REFUSED_READ_METHODS,
  refusesMethod,
  refusingSpawner,
  rpcScopeAuthorization,
} from "./InertMode.ts";

const READ_SCOPE = "orchestration:read" as AuthEnvironmentScope;
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

const withLedger = <A>(use: () => A): A => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-inert-mode-"));
  Ledger.open(NodePath.join(root, "inert-ledger.jsonl"));
  try {
    return use();
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
};

const enabled: InertModeState = {
  ...disabledMode,
  enabled: true,
  source: "flag",
  home: "/nowhere",
};

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";

/** A scope check under `mode`, as the WebSocket handler builds it, run against one RPC. */
const authorize = (
  mode: InertModeState,
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  method: string,
) =>
  Effect.gen(function* () {
    const check = yield* RpcScopeAuthorization;
    return yield* check(
      Effect.void as never,
      {
        rpc: { _tag: method },
        payload: {},
      } as never,
    ).pipe(Effect.exit);
  }).pipe(
    Effect.provide(
      rpcScopeAuthorization(RpcAuthorization.layer(scopes)).pipe(
        Layer.provide(Layer.succeed(InertModeModule.InertMode, mode)),
      ),
    ),
  );

const OperateScope = "orchestration:operate" as AuthEnvironmentScope;

describe("the inert server mode", () => {
  it("refuses every RPC that is not a plain read, and the reads that reach out", () => {
    assert.isFalse(refusesMethod(ORCHESTRATION_V2_WS_METHODS.getThreadTitles));
    assert.isFalse(refusesMethod(WS_METHODS.projectsListEntries));
    assert.isTrue(refusesMethod(ORCHESTRATION_V2_WS_METHODS.dispatchCommand));
    assert.isTrue(refusesMethod(ORCHESTRATION_V2_WS_METHODS.launchThread));
    assert.isTrue(refusesMethod(WS_METHODS.projectsCreateNew));
    assert.isTrue(refusesMethod(WS_METHODS.serverUpdateSettings));
    assert.isTrue(refusesMethod(WS_METHODS.scheduledTasksRunNow));
    for (const method of REFUSED_READ_METHODS) {
      assert.isTrue(refusesMethod(method), method);
    }
    // A method nobody declared a scope for is refused too: the mode fails closed.
    assert.isTrue(refusesMethod("not.a.method"));
  });

  it.live(
    "refuses a write over RPC with the mode's message, and lets a read through to the scope check",
    () =>
      withLedger(() =>
        Effect.gen(function* () {
          Ledger.ledger().setPhase("run");
          const write = yield* authorize(
            enabled,
            [READ_SCOPE, OperateScope],
            ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
          );
          assert.isTrue(Exit.isFailure(write));
          const failure = Exit.isFailure(write) ? Cause.squash(write.cause) : undefined;
          assert.isTrue(isAuthorizationError(failure));
          assert.include(String((failure as { message?: string }).message), "inert");
          assert.include(
            String((failure as { message?: string }).message),
            ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
          );
          const recorded = Ledger.ledger().entries();
          assert.strictEqual(recorded.length, 1);
          assert.strictEqual(recorded[0]?.kind, "work");
          assert.strictEqual(recorded[0]?.target, ORCHESTRATION_V2_WS_METHODS.dispatchCommand);

          const read = yield* authorize(
            enabled,
            [READ_SCOPE],
            ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
          );
          assert.isTrue(Exit.isSuccess(read));
          const unscoped = yield* authorize(
            enabled,
            [],
            ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
          );
          assert.isTrue(Exit.isFailure(unscoped));
          assert.strictEqual(Ledger.ledger().entries().length, 1);
        }),
      ),
  );

  it.live("keeps the ordinary scope check when the mode is off", () =>
    Effect.gen(function* () {
      // A write is refused only by the session's scopes when the session lacks them, and runs with them.
      const write = yield* authorize(
        disabledMode,
        [READ_SCOPE],
        ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      );
      assert.isTrue(Exit.isFailure(write));
      const allowed = yield* authorize(
        disabledMode,
        [READ_SCOPE, OperateScope],
        ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      );
      assert.isTrue(Exit.isSuccess(allowed));
      const read = yield* authorize(
        disabledMode,
        [READ_SCOPE],
        ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
      );
      assert.isTrue(Exit.isSuccess(read));
    }),
  );

  it("names the environment variable and the marker it is switched on by", () => {
    assert.strictEqual(INERT_ENV, "BDCODE_INERT");
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-inert-marker-"));
    try {
      assert.isFalse(markerPresent(root));
      assert.strictEqual(markerPath(root), NodePath.join(root, "bd-inert-home"));
      NodeFS.writeFileSync(markerPath(root), "made by the rehearsal\n");
      assert.isTrue(markerPresent(root));
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it.live("starts no process at the spawner, and records the attempt", () =>
    withLedger(() =>
      Effect.gen(function* () {
        const spawned = yield* Effect.exit(
          refusingSpawner.spawn(ChildProcess.make("codex", ["--version"], { stdin: "ignore" })),
        );
        assert.isTrue(Exit.isFailure(spawned));
        const error = Exit.isFailure(spawned) ? Cause.squash(spawned.cause) : undefined;
        assert.strictEqual(
          (error as { _tag?: string; reason?: { _tag?: string } }).reason?._tag,
          "PermissionDenied",
        );
        const recorded = Ledger.ledger().entries();
        assert.strictEqual(recorded.length, 1);
        assert.strictEqual(recorded[0]?.kind, "process");
        assert.strictEqual(recorded[0]?.target, "codex --version");
      }),
    ),
  );

  it.live("parks a fiber: it finishes at once, having run nothing, and is counted", () => {
    let parked = 0;
    const mode: InertModeState = {
      ...disabledMode,
      enabled: true,
      source: "flag",
      home: "/nowhere",
      noteParked: () => void (parked += 1),
      parked: () => parked,
    };
    return Effect.gen(function* () {
      const fiber = yield* parkedFiber();
      const exit = yield* Fiber.await(fiber);
      assert.isTrue(Exit.isSuccess(exit));
      assert.strictEqual(parked, 1);
    }).pipe(Effect.provideService(InertModeModule.InertMode, mode));
  });
});

it.effect(
  "in the mode the resource monitor is looked for nowhere, so its supervisor starts nothing",
  () =>
    Effect.gen(function* () {
      const inert = InertModeModule.layerResourceMonitorBinary.pipe(
        Layer.provide(Layer.succeed(InertModeModule.InertMode, { ...disabledMode, enabled: true })),
      );
      // Off the mode this is the real lookup, so the test gives it what that needs and never uses.
      const lookup = yield* ResourceMonitorBinary.ResourceMonitorBinary.pipe(
        Effect.provide(
          inert.pipe(
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "bd-inert-monitor-" }),
            ),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      );
      assert.deepStrictEqual(
        yield* Effect.flip(lookup.resolve),
        new ResourceMonitorBinary.ResourceMonitorBinaryNotFound({
          platform: yield* HostProcess.Platform,
          architecture: yield* HostProcess.Architecture,
          candidates: [],
        }),
      );
    }),
);
