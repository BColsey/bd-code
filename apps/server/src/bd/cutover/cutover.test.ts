// @effect-diagnostics nodeBuiltinImport:off -- The fixtures live in temporary folders the test creates and removes.
import { cutoverCommand } from "@bdcode/kit/cutover/cutover";
import { shellQuote } from "@bdcode/kit/cutover/common";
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
  countEnabledTasks,
  DEPENDENTS,
  exists,
  makePreviewInstall,
  makeStubs,
  BD_UNIT,
  OLD_UNIT,
  OLD_UNIT_FILE,
  output,
  readText,
  runningOldUnits,
  snapshot,
  stubBdUnit,
  testLayer,
  type Stubs,
} from "./testKit.ts";

const run = (args: ReadonlyArray<string>) =>
  Command.runWith(cutoverCommand, { version: "0.0.0" })([...args]);

interface Fixture {
  readonly root: string;
  readonly home: string;
  readonly install: { readonly home: string; readonly userdata: string; readonly database: string };
  readonly stubs: Stubs;
  readonly to: string;
  readonly port: number;
}

const withFixture = <A, E>(use: (fixture: Fixture) => Effect.Effect<A, E, never>) =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-cutover-"));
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
    return yield* use({ root, home, install, stubs, to: NodePath.join(home, "bd-home"), port });
  }).pipe(Effect.scoped);

const args = (
  { install, stubs, to, port }: Fixture,
  extra: ReadonlyArray<string> = [],
  units: { readonly bdUnit?: string } = {},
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
  units.bdUnit ?? BD_UNIT,
  "--host",
  "127.0.0.1",
  "--port",
  String(port),
  ...extra,
];

const failureOf = (exit: Exit.Exit<void, unknown>) => {
  assert.isTrue(Exit.isFailure(exit));
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
};

const verbs = (stubs: Stubs) => stubs.systemctlCalls().map((call) => call[1]);

describe("bdcode cutover", () => {
  it.live("without --execute prints every command and check, and changes nothing", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const { install, stubs, to, port } = fixture;
        const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);
        const before = snapshot(install.home);
        // T3 Code's unit kept its name: the path this machine no longer takes, but one the script still serves.
        stubBdUnit(stubs, OLD_UNIT);

        yield* run(args(fixture, [], { bdUnit: OLD_UNIT }));
        const printed = yield* output;

        assert.include(printed, "Dry run: nothing is changed. Add --execute to cut over.");
        assert.include(
          printed,
          `Units: old ${OLD_UNIT}, BD Code ${OLD_UNIT} (in ${stubs.unitDir}, from the folder of ${OLD_UNIT}'s unit file)`,
        );
        assert.include(printed, "both services share one unit file, so the old one is kept aside");
        assert.include(printed, `active: ${OLD_UNIT} ${DEPENDENTS[0]}`);
        assert.include(printed, `would run: systemctl --user stop ${OLD_UNIT} ${DEPENDENTS[0]}`);
        assert.include(printed, "would check: the old units are inactive");
        assert.include(
          printed,
          `would run: cp -a ${shellQuote(unitFile)} ${shellQuote(NodePath.join(to, "cutover", `${OLD_UNIT}.previous`))}`,
        );
        assert.include(printed, `would run: rm -rf ${shellQuote(unitFile)}`);
        assert.include(printed, "would run: systemctl --user daemon-reload");
        assert.include(
          printed,
          `would run: ${shellQuote(stubs.bdcode)} import --from ${shellQuote(install.home)} --base-dir ${shellQuote(to)}`,
        );
        assert.include(printed, `would run: write ${NodePath.join(to, "service.env")}`);
        assert.include(
          printed,
          `would run: ${shellQuote(stubs.bdcode)} service install --base-dir ${shellQuote(to)}`,
        );
        assert.include(printed, `would check: ${OLD_UNIT} is active`);
        assert.include(printed, `would check: a server answers on 127.0.0.1:${port}`);
        assert.include(printed, "would check: the scheduled tasks came across");
        assert.notInclude(printed, "would run: systemctl --user disable");

        assert.isFalse(exists(to));
        assert.strictEqual(readText(unitFile), OLD_UNIT_FILE);
        assert.deepStrictEqual(snapshot(install.home), before);
        assert.deepStrictEqual(verbs(stubs), ["show", "is-active"]);
        assert.deepStrictEqual(
          stubs.bdcodeCalls().map((call) => call[0]),
          ["--version"],
        );
      }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
    ),
  );

  it.live(
    "--execute stops the old units, keeps their unit file aside, imports, installs, verifies; a rerun skips what is done",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { install, stubs, to, port } = fixture;
          const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);
          const backup = NodePath.join(to, "cutover", `${OLD_UNIT}.previous`);
          const before = snapshot(install.home);
          stubBdUnit(stubs, OLD_UNIT);

          yield* run(args(fixture, ["--execute", "--with-secrets"], { bdUnit: OLD_UNIT }));
          const printed = yield* output;

          assert.deepStrictEqual(verbs(stubs), [
            "show",
            "is-active",
            "stop",
            "is-active",
            "daemon-reload",
            "is-active",
          ]);
          assert.deepStrictEqual(stubs.systemctlCalls()[2], [
            "--user",
            "stop",
            OLD_UNIT,
            DEPENDENTS[0],
          ]);
          assert.isFalse(exists(NodePath.join(to, "cutover", `${OLD_UNIT}.d`)));
          assert.strictEqual(readText(backup), OLD_UNIT_FILE);
          assert.include(readText(unitFile), `Environment=T3CODE_HOME=${to}`);
          assert.isTrue(exists(NodePath.join(to, "userdata", "secrets", "server-signing-key.bin")));
          // The real cutover keeps the tasks enabled: BD Code's scheduler runs them from now on.
          assert.strictEqual(countEnabledTasks(NodePath.join(to, "userdata", "statev2.sqlite")), 2);
          assert.strictEqual(
            readText(NodePath.join(to, "service.env")),
            `T3CODE_HOST=127.0.0.1\nT3CODE_PORT=${port}\n`,
          );
          const state = JSON.parse(readText(NodePath.join(to, "cutover", "state.json")));
          assert.deepStrictEqual(
            {
              imported: state.imported,
              previousUnitFile: state.previousUnitFile,
              bdUnitFile: state.bdUnitFile,
            },
            { imported: true, previousUnitFile: backup, bdUnitFile: unitFile },
          );
          assert.deepStrictEqual(
            {
              bd: stubs.unitState().active[OLD_UNIT],
              timer: stubs.unitState().active[DEPENDENTS[0]],
            },
            { bd: true, timer: false },
          );
          assert.deepStrictEqual(
            stubs.bdcodeCalls().map((call) => call[0]),
            ["--version", "import", "service"],
          );
          assert.deepStrictEqual(snapshot(install.home), before);

          assert.include(printed, "checked: the old units are inactive");
          assert.include(printed, `checked: ${OLD_UNIT} is active`);
          assert.include(printed, `checked: a server answers on 127.0.0.1:${port}`);
          assert.include(printed, "Scheduled tasks: 3 of 3 in the source, 2 enabled");
          assert.include(printed, "Cut over. BD Code serves 127.0.0.1:" + String(port));
          assert.include(
            printed,
            "Manual steps left (phase 3, steps 5 to 7 of bd/specs/release-1-cutover.md):",
          );
          assert.include(
            printed,
            `7. Start the dependents again: systemctl --user start ${DEPENDENTS.join(" ")}`,
          );
          assert.include(
            printed,
            `Until phase 4, roll back with: node bd/cutover/rollback.ts --to ${to} --execute`,
          );

          // A rerun detects each step as done and still verifies.
          stubs.setUnitState({
            ...stubs.unitState(),
            active: { ...stubs.unitState().active, [DEPENDENTS[0]]: false },
          });
          yield* run(args(fixture, ["--execute"], { bdUnit: OLD_UNIT }));
          const again = yield* output;
          assert.include(again, `${OLD_UNIT} and its dependents are already inactive.`);
          assert.include(again, `is already BD Code's unit.`);
          assert.include(again, "already holds a database; the import is skipped.");
          assert.include(again, `already names 127.0.0.1:${port}.`);
          assert.include(again, "Cut over.");
          assert.deepStrictEqual(verbs(stubs).slice(-4), [
            "show",
            "is-active",
            "is-active",
            "is-active",
          ]);

          const both = yield* Effect.exit(
            run(args(fixture, ["--execute", "--dry-run"], { bdUnit: OLD_UNIT })),
          );
          assert.include(String(failureOf(both)), "Pass --execute or --dry-run, not both.");
        }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
      ),
  );

  it.live(
    "a failure after the old units were stopped prints the exact rollback and does not run it",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { install, stubs, to } = fixture;
          const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);
          const backup = NodePath.join(to, "cutover", `${OLD_UNIT}.previous`);
          const before = snapshot(install.home);
          NodeFS.writeFileSync(NodePath.join(stubs.dir, "import-fail"), "");
          stubBdUnit(stubs, OLD_UNIT);

          const exit = yield* Effect.exit(run(args(fixture, ["--execute"], { bdUnit: OLD_UNIT })));
          assert.include(String(failureOf(exit)), "exited with code 1");

          const calls = stubs.systemctlCalls();
          assert.include(
            calls.map((call) => call.join(" ")),
            `--user stop ${OLD_UNIT} ${DEPENDENTS[0]}`,
          );
          assert.include(
            calls.map((call) => call.join(" ")),
            "--user daemon-reload",
          );
          assert.isFalse(calls.some((call) => call[1] === "start"));
          assert.isFalse(exists(unitFile));
          assert.strictEqual(readText(backup), OLD_UNIT_FILE);
          assert.strictEqual(
            JSON.parse(readText(NodePath.join(to, "cutover", "state.json"))).imported,
            undefined,
          );

          const printed = yield* output;
          assert.include(
            printed,
            "The cutover failed after the old units were stopped. Roll back with:",
          );
          assert.include(printed, "  systemctl --user stop t3code.service");
          assert.include(printed, `  cp -a ${shellQuote(backup)} ${shellQuote(unitFile)}`);
          assert.include(printed, "  systemctl --user daemon-reload");
          assert.include(printed, `  systemctl --user start ${OLD_UNIT} ${DEPENDENTS.join(" ")}`);
          assert.include(printed, `or: node bd/cutover/rollback.ts --to ${to} --execute`);
          assert.deepStrictEqual(snapshot(install.home), before);
        }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
      ),
  );

  it.live(
    "--rollback-on-failure runs the printed rollback and the old service is active again",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { stubs, to } = fixture;
          const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);
          NodeFS.writeFileSync(NodePath.join(stubs.dir, "import-fail"), "");
          stubBdUnit(stubs, OLD_UNIT);

          const exit = yield* Effect.exit(
            run(args(fixture, ["--execute", "--rollback-on-failure"], { bdUnit: OLD_UNIT })),
          );
          assert.isTrue(Exit.isFailure(exit));

          const calls = stubs.systemctlCalls().map((call) => call.join(" "));
          assert.deepStrictEqual(calls.slice(-3), [
            "--user daemon-reload",
            `--user start ${OLD_UNIT} ${DEPENDENTS.join(" ")}`,
            `--user is-active ${OLD_UNIT}`,
          ]);
          assert.strictEqual(readText(unitFile), OLD_UNIT_FILE);
          assert.deepStrictEqual(
            {
              old: stubs.unitState().active[OLD_UNIT],
              timer: stubs.unitState().active[DEPENDENTS[0]],
            },
            { old: true, timer: true },
          );
          const printed = yield* output;
          assert.include(printed, "Rolling back now (--rollback-on-failure):");
          assert.include(
            printed,
            `running: cp -a ${shellQuote(NodePath.join(to, "cutover", `${OLD_UNIT}.previous`))} ${shellQuote(unitFile)}`,
          );
          assert.include(printed, `checked: ${OLD_UNIT} is active again`);
        }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
      ),
  );

  it.live("under its own name: the old unit is disabled, and nothing is moved", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const { stubs, to } = fixture;
        const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);

        yield* run(args(fixture));
        const dry = yield* output;
        assert.include(dry, "would run: systemctl --user disable t3code.service");
        assert.notInclude(dry, "would run: cp -a");
        assert.notInclude(dry, "would run: rm -rf");
        assert.strictEqual(readText(unitFile), OLD_UNIT_FILE);

        yield* run(args(fixture, ["--execute"]));
        const calls = stubs.systemctlCalls().map((call) => call.join(" "));
        assert.include(calls, "--user disable t3code.service");
        assert.strictEqual(readText(unitFile), OLD_UNIT_FILE);
        const state = JSON.parse(readText(NodePath.join(to, "cutover", "state.json")));
        assert.deepStrictEqual(
          { disabled: state.oldUnitDisabled, previous: state.previousUnitFile, unit: state.bdUnit },
          { disabled: true, previous: undefined, unit: BD_UNIT },
        );
        assert.deepStrictEqual(
          {
            old: stubs.unitState().active[OLD_UNIT],
            bd: stubs.unitState().active[BD_UNIT],
          },
          { old: false, bd: true },
        );
        assert.include(yield* output, "Cut over.");
      }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
    ),
  );
});
