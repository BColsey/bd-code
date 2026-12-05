// @effect-diagnostics nodeBuiltinImport:off -- The fixtures live in temporary folders the test creates and removes.
import { cutoverCommand } from "@bdcode/kit/cutover/cutover";
import { shellQuote } from "@bdcode/kit/cutover/common";
import { rollbackCommand } from "@bdcode/kit/cutover/rollback";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as NetService from "@t3tools/shared/Net";
import { Command } from "effect/cli";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  BD_UNIT,
  DEPENDENTS,
  makePreviewInstall,
  makeStubs,
  OLD_UNIT,
  OLD_UNIT_FILE,
  output,
  readText,
  runningOldUnits,
  stubBdUnit,
  testLayer,
  type Stubs,
} from "./testKit.ts";

const cutover = (args: ReadonlyArray<string>) =>
  Command.runWith(cutoverCommand, { version: "0.0.0" })([...args]);
const rollback = (args: ReadonlyArray<string>) =>
  Command.runWith(rollbackCommand, { version: "0.0.0" })([...args]);

interface Fixture {
  readonly home: string;
  readonly install: { readonly home: string };
  readonly stubs: Stubs;
  readonly to: string;
  readonly port: number;
}

const withFixture = <A, E>(use: (fixture: Fixture) => Effect.Effect<A, E, never>) =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-rollback-"));
    const home = NodePath.join(root, "home");
    NodeFS.mkdirSync(home);
    const install = yield* makePreviewInstall(root);
    const stubs = makeStubs(NodePath.join(root, "stubs"));
    stubs.setUnitState(runningOldUnits());
    const port = yield* NetService.NetService.pipe(
      Effect.flatMap((net) => net.reserveLoopbackPort()),
      Effect.provide(NetService.layer),
    );
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stubs.stopListener();
        NodeFS.rmSync(root, { recursive: true, force: true });
      }),
    );
    const fixture = { home, install, stubs, to: NodePath.join(home, "bd-home"), port };
    return yield* use(fixture);
  }).pipe(Effect.scoped);

const cutoverArgs = (
  { install, stubs, to, port }: Fixture,
  extra: ReadonlyArray<string> = [],
  bdUnit: string = BD_UNIT,
) => [
  "--bdcode",
  stubs.bdcode,
  "--from",
  install.home,
  "--to",
  to,
  "--old-unit",
  OLD_UNIT,
  "--dependents",
  DEPENDENTS.join(","),
  "--bd-unit",
  bdUnit,
  "--host",
  "127.0.0.1",
  "--port",
  String(port),
  ...extra,
];

const calls = (stubs: Stubs) => stubs.systemctlCalls().map((call) => call.join(" "));

/** The whole cutover, its three steps, as a person runs it before rolling back. */
const cutOver = (fixture: Fixture, bdUnit: string = BD_UNIT) =>
  Effect.gen(function* () {
    yield* cutover(["import", ...cutoverArgs(fixture, ["--execute"], bdUnit)]);
    yield* cutover(["release", ...cutoverArgs(fixture, ["--execute"], bdUnit)]);
    yield* cutover([
      "go-live",
      ...cutoverArgs(fixture, ["--execute", "--remove-inert-marker"], bdUnit),
    ]);
  });

const failureOf = (exit: Exit.Exit<void, unknown>) => {
  assert.isTrue(Exit.isFailure(exit));
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
};

describe("bdcode cutover rollback", () => {
  it.live(
    "from the cutover's record: dry run prints the commands, execute restores the old unit file and starts the old units",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { stubs, to } = fixture;
          const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);
          const backup = NodePath.join(to, "cutover", `${OLD_UNIT}.previous`);
          // The shared-name path: T3 Code's unit name kept for BD Code's.
          stubBdUnit(stubs, OLD_UNIT);
          yield* cutOver(fixture, OLD_UNIT);
          assert.include(readText(unitFile), `Environment=T3CODE_HOME=${to}`);
          const before = calls(stubs).length;

          yield* rollback(["--to", to]);
          const dry = yield* output;
          assert.include(dry, "Dry run: nothing is changed. Add --execute to roll back.");
          assert.include(dry, `would run: systemctl --user stop ${OLD_UNIT}`);
          assert.include(dry, `would run: cp -a ${shellQuote(backup)} ${shellQuote(unitFile)}`);
          assert.include(dry, "would run: systemctl --user daemon-reload");
          assert.include(
            dry,
            `would run: systemctl --user start ${OLD_UNIT} ${DEPENDENTS.join(" ")}`,
          );
          assert.include(dry, `would check: ${OLD_UNIT} is active`);
          assert.include(readText(unitFile), `Environment=T3CODE_HOME=${to}`);
          // The dry run's one call is the read-only probe that decides whether BD Code's unit is up.
          assert.deepStrictEqual(calls(stubs).slice(before), [`--user is-active ${OLD_UNIT}`]);
          const beforeExecute = calls(stubs).length;

          yield* rollback(["--to", to, "--execute"]);
          assert.deepStrictEqual(calls(stubs).slice(beforeExecute), [
            `--user is-active ${OLD_UNIT}`,
            `--user stop ${OLD_UNIT}`,
            "--user daemon-reload",
            `--user start ${OLD_UNIT} ${DEPENDENTS.join(" ")}`,
            `--user is-active ${OLD_UNIT}`,
          ]);
          assert.strictEqual(readText(unitFile), OLD_UNIT_FILE);
          assert.deepStrictEqual(
            {
              old: stubs.unitState().active[OLD_UNIT],
              timer: stubs.unitState().active[DEPENDENTS[1]],
            },
            { old: true, timer: true },
          );
          const printed = yield* output;
          assert.include(printed, `, put ${backup} back as ${unitFile}`);
          assert.include(printed, `checked: ${OLD_UNIT} is active`);
          assert.include(printed, `Rolled back. ${OLD_UNIT} runs the old install again`);
        }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
      ),
  );

  it.live(
    "without a record the flags drive it, and BD Code's unit under another name is disabled",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { stubs } = fixture;
          const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);

          const refused = yield* Effect.exit(rollback(["--to", "/nowhere"]));
          assert.include(String(failureOf(refused)), "pass --bd-unit and --old-unit");

          yield* rollback([
            "--to",
            fixture.to,
            "--bd-unit",
            BD_UNIT,
            "--old-unit",
            OLD_UNIT,
            "--dependents",
            DEPENDENTS.join(","),
            "--execute",
          ]);
          // BD Code's unit was never loaded here, so it is probed and not stopped.
          assert.deepStrictEqual(calls(stubs), [
            "--user is-active bdcode.service",
            "--user disable bdcode.service",
            `--user start ${OLD_UNIT} ${DEPENDENTS.join(" ")}`,
            `--user is-active ${OLD_UNIT}`,
          ]);
          assert.strictEqual(readText(unitFile), OLD_UNIT_FILE);
          assert.include(
            yield* output,
            `no ${NodePath.join(fixture.to, "cutover", "state.json")}; from the flags`,
          );
          assert.include(yield* output, "Rolled back.");

          const both = yield* Effect.exit(rollback(["--to", fixture.to, "--execute", "--dry-run"]));
          assert.include(String(failureOf(both)), "Pass --execute or --dry-run, not both.");
        }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
      ),
  );
});
