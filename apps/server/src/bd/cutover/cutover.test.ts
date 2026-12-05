// @effect-diagnostics nodeBuiltinImport:off -- The fixtures live in temporary folders the test creates and removes.
import { cutoverCommand } from "@bdcode/kit/cutover/cutover";
import { shellQuote } from "@bdcode/kit/cutover/common";
import { MISSED_RUN_ERROR } from "@bdcode/kit/cutover/release";
import { rollbackCommand } from "@bdcode/kit/cutover/rollback";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as NetService from "@t3tools/shared/Net";
import { Command } from "effect/cli";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  countEnabledTasks,
  DEPENDENTS,
  exists,
  insertMinimum,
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

const common = (
  { install, stubs, to, port }: Fixture,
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
];

const args = (fixture: Fixture, step: string, extra: ReadonlyArray<string> = [], units = {}) => [
  step,
  ...common(fixture, units),
  ...extra,
];

const failureOf = (exit: Exit.Exit<void, unknown>) => {
  assert.isTrue(Exit.isFailure(exit));
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
};

const refusal = (exit: Exit.Exit<void, unknown>): string => String(failureOf(exit));

const verbs = (stubs: Stubs) => stubs.systemctlCalls().map((call) => call[1]);

const readState = (to: string) =>
  JSON.parse(readText(NodePath.join(to, "cutover", "state.json"))) as Record<string, unknown>;

const openCopy = (to: string) =>
  new NodeSqlite.DatabaseSync(NodePath.join(to, "userdata", "statev2.sqlite"));

const readRow = (to: string, sql: string, ...params: ReadonlyArray<string>) => {
  const db = openCopy(to);
  try {
    return db.prepare(sql).get(...params) as Record<string, unknown> | undefined;
  } finally {
    db.close();
  }
};

/** Waiting work in the copy, as a live install holds it: an arm, a queued turn, a peer link, a second overdue task. */
const addWaitingWork = (to: string, peerPort: number) => {
  const db = openCopy(to);
  try {
    db.exec("BEGIN");
    db.prepare(
      "UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = 'thread-1'",
    ).run(
      JSON.stringify({
        limitRecovery: {
          runId: "run-armed",
          resetAt: "2026-12-01T00:00:00.000Z",
          autoResume: true,
        },
      }),
    );
    insertMinimum(db, "orchestration_v2_projection_runs", {
      run_id: "run-queued",
      thread_id: "thread-2",
      ordinal: 1,
      status: "queued",
      payload_json: '{"queueHeld":false}',
    });
    insertMinimum(db, "peer_environment_links", {
      environment_id: "peer-stub",
      secret_name: "peer-link-token",
      label: "The other machine",
      urls_json: JSON.stringify([`http://127.0.0.1:${peerPort}`]),
      access: "full",
      linked_at: "2026-12-01T00:00:00.000Z",
      expires_at: "2099-01-01T00:00:00.000Z",
    });
    insertMinimum(db, "scheduled_tasks", {
      task_id: "task-hourly",
      title: "Hourly",
      enabled: 1,
      next_run_at: "2026-12-01T09:00:00.000Z",
      schedule_json: '{"type":"interval","everyMs":3600000}',
      project_id: "project-1",
    });
    db.exec("COMMIT");
  } finally {
    db.close();
  }
};

const waitingWork = (to: string) => ({
  arm: readRow(
    to,
    "SELECT json_extract(payload_json, '$.limitRecovery.autoResume') AS autoResume FROM orchestration_v2_projection_threads WHERE thread_id = 'thread-1'",
  )?.autoResume,
  queued: readRow(
    to,
    "SELECT json_extract(payload_json, '$.queueHeld') AS held FROM orchestration_v2_projection_runs WHERE run_id = 'run-queued'",
  )?.held,
  links: readRow(to, "SELECT COUNT(*) AS count FROM peer_environment_links")?.count,
  hourly: readRow(
    to,
    "SELECT next_run_at, last_run_status, last_run_error FROM scheduled_tasks WHERE task_id = 'task-hourly'",
  ),
  briefing: readRow(
    to,
    "SELECT next_run_at, last_run_status, last_run_error FROM scheduled_tasks WHERE task_id = 'task-briefing'",
  ),
  enabled: readRow(to, "SELECT COUNT(*) AS count FROM scheduled_tasks WHERE enabled = 1")?.count,
});

describe("bdcode cutover import", () => {
  it.live("without --execute prints every command and check, and changes nothing", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const { install, stubs, to } = fixture;
        const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);
        const before = snapshot(install.home);
        // T3 Code's unit kept its name: the path this machine no longer takes, but one the script still serves.
        stubBdUnit(stubs, OLD_UNIT);

        yield* run(args(fixture, "import", [], { bdUnit: OLD_UNIT }));
        const printed = yield* output;

        assert.include(printed, "Dry run: nothing is changed. Add --execute to run this step.");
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
        assert.include(printed, `would run: write ${NodePath.join(to, "bd-inert-home")}`);
        assert.include(
          printed,
          "would start the home once in the inert mode on a free loopback port",
        );
        assert.include(printed, `would check: the inert start was inert`);
        assert.notInclude(printed, "would run: systemctl --user disable");
        assert.notInclude(printed, "service install");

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
    "--execute stops the old units, keeps their unit file aside, imports, starts the home once inert, and records the inventory",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { install, stubs, to } = fixture;
          const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);
          const backup = NodePath.join(to, "cutover", `${OLD_UNIT}.previous`);
          const before = snapshot(install.home);
          stubBdUnit(stubs, OLD_UNIT);

          yield* run(
            args(fixture, "import", ["--execute", "--with-secrets"], { bdUnit: OLD_UNIT }),
          );
          const printed = yield* output;

          assert.deepStrictEqual(verbs(stubs), [
            "show",
            "is-active",
            "stop",
            "is-active",
            "daemon-reload",
          ]);
          assert.strictEqual(readText(backup), OLD_UNIT_FILE);
          assert.isFalse(exists(unitFile), "BD Code's unit is written by go-live, not yet");
          assert.isTrue(exists(NodePath.join(to, "userdata", "secrets", "server-signing-key.bin")));
          // The marker is there, so the home is inert however it is started until go-live.
          assert.isTrue(exists(NodePath.join(to, "bd-inert-home")));
          assert.isFalse(exists(NodePath.join(to, "service.env")));
          // One inert start of the home, on a loopback port, stopped again.
          const serves = stubs.bdcodeCalls().filter((call) => call[0] === "serve");
          assert.strictEqual(serves.length, 1);
          assert.deepStrictEqual(serves[0]?.slice(1, 5), ["--base-dir", to, "--host", "127.0.0.1"]);
          assert.isTrue(Number(serves[0]?.[6]) > 0 && serves[0]?.[5] === "--port");
          assert.strictEqual(serves[0]?.[7], "--inert");
          const sigterm = stubs.bdcodeCalls().find((call) => call[0] === "SIGTERM");
          assert.isDefined(sigterm);
          assert.deepStrictEqual(
            stubs.bdcodeCalls().map((call) => call[0]),
            ["--version", "import", "serve", "SIGTERM"],
            "nothing was installed or started for real",
          );
          assert.deepStrictEqual(snapshot(install.home), before);

          // The inventory, read from the home: the fixture's two enabled tasks, one overdue; nothing else.
          const inventory = JSON.parse(
            readText(NodePath.join(to, "cutover", "inventory.json")),
          ) as {
            runsInFlight: { total: number; byStatus: Record<string, number>; items: unknown[] };
            queuedTurns: { total: number };
            armedRecoveries: { total: number };
            scheduledTasks: {
              enabled: number;
              overdue: number;
              items: Array<{ taskId: string; overdue: boolean }>;
            };
            peerLinks: { total: number };
            pendingEffects: unknown[];
          };
          assert.deepStrictEqual(inventory.runsInFlight, { total: 0, byStatus: {}, items: [] });
          assert.strictEqual(inventory.queuedTurns.total, 0);
          assert.strictEqual(inventory.armedRecoveries.total, 0);
          assert.deepStrictEqual(
            {
              enabled: inventory.scheduledTasks.enabled,
              overdue: inventory.scheduledTasks.overdue,
            },
            { enabled: 2, overdue: 1 },
          );
          assert.deepStrictEqual(
            inventory.scheduledTasks.items.map((task) => [task.taskId, task.overdue]),
            [
              ["task-briefing", true],
              ["task-digest", false],
            ],
          );
          assert.strictEqual(inventory.peerLinks.total, 0);

          assert.include(printed, "checked: the old units are inactive");
          assert.include(printed, "Inert mode: guards proven at start by 3 refusals");
          assert.include(printed, "Refused while the server ran: nothing.");
          assert.include(
            printed,
            "The home is inert and holds what the import copied (projects 2, threads 3",
          );
          assert.include(printed, "Runs in flight: 0.");
          assert.include(printed, "Armed usage-limit recoveries: 0, 0 past their reset.");
          assert.include(printed, "Scheduled tasks: 2 enabled, 1 overdue, 0 recorded as mid-run.");
          assert.include(printed, ": next 2026-12-01T09:00:00.000Z (overdue), x-last_run_status");
          assert.include(printed, "Peer links: 0.");
          assert.include(
            printed,
            `The whole of it is in ${NodePath.join(to, "cutover", "inventory.json")}.`,
          );
          assert.include(printed, "cutover.ts release --bdcode");
          assert.include(printed, "cutover.ts go-live --bdcode");
          assert.include(
            printed,
            `Roll back from here with: node bd/cutover/rollback.ts --to ${to} --execute`,
          );
          const state = readState(to);
          assert.deepStrictEqual(
            {
              imported: state.imported,
              inventoried: state.inventoried,
              released: state.released,
              live: state.live,
            },
            { imported: true, inventoried: true, released: undefined, live: undefined },
          );

          // A rerun finds each step done and inventories again.
          stubs.setUnitState({ ...stubs.unitState(), active: { [OLD_UNIT]: false } });
          yield* run(args(fixture, "import", ["--execute"], { bdUnit: OLD_UNIT }));
          const again = yield* output;
          assert.include(again, `${OLD_UNIT} and its dependents are already inactive.`);
          assert.include(again, "already holds a database; the import is skipped.");
          assert.strictEqual(stubs.bdcodeCalls().filter((call) => call[0] === "serve").length, 2);

          const both = yield* Effect.exit(run(args(fixture, "import", ["--execute", "--dry-run"])));
          assert.include(refusal(both), "Pass --execute or --dry-run, not both.");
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

          const exit = yield* Effect.exit(
            run(args(fixture, "import", ["--execute"], { bdUnit: OLD_UNIT })),
          );
          assert.include(refusal(exit), "exited with code 1");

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
          assert.isFalse(exists(NodePath.join(to, "bd-inert-home")));
          assert.strictEqual(readState(to).imported, undefined);

          const printed = yield* output;
          assert.include(
            printed,
            "The step failed after the old units were stopped. Roll back with:",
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

  it.live("under its own name: the old unit is disabled, and nothing is moved", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const { stubs, to } = fixture;
        const unitFile = NodePath.join(stubs.unitDir, OLD_UNIT);

        yield* run(args(fixture, "import"));
        const dry = yield* output;
        assert.include(dry, "would run: systemctl --user disable t3code.service");
        assert.notInclude(dry, "would run: cp -a");
        assert.notInclude(dry, "would run: rm -rf");
        assert.strictEqual(readText(unitFile), OLD_UNIT_FILE);

        yield* run(args(fixture, "import", ["--execute"]));
        const calls = stubs.systemctlCalls().map((call) => call.join(" "));
        assert.include(calls, "--user disable t3code.service");
        assert.strictEqual(readText(unitFile), OLD_UNIT_FILE);
        const state = readState(to);
        assert.deepStrictEqual(
          {
            disabled: state.oldUnitDisabled,
            previous: state.previousUnitFile,
            unit: state.bdUnit,
            inventoried: state.inventoried,
          },
          { disabled: true, previous: undefined, unit: BD_UNIT, inventoried: true },
        );
        assert.deepStrictEqual(
          {
            old: stubs.unitState().active[OLD_UNIT],
            bd: stubs.unitState().active[BD_UNIT],
          },
          { old: false, bd: undefined },
        );
      }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
    ),
  );
});

describe("bdcode cutover release", () => {
  const imported = (fixture: Fixture) => run(args(fixture, "import", ["--execute"]));

  it.live("refuses before the inventory was recorded, and when the service is already live", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const { stubs, to } = fixture;
        const before = yield* Effect.exit(run(args(fixture, "release", ["--execute"])));
        assert.include(refusal(before), "the import was not done for");

        yield* imported(fixture);
        const after = yield* Effect.exit(
          run(args(fixture, "release", ["--execute"], { bdUnit: OLD_UNIT })),
        );
        // The preflight reads the recorded units, so a different --bd-unit is another cutover.
        assert.include(refusal(after), "records another cutover");
        stubs.setUnitState({
          ...stubs.unitState(),
          active: { ...stubs.unitState().active, [BD_UNIT]: true },
        });
        const live = yield* Effect.exit(run(args(fixture, "release", ["--execute"])));
        assert.include(refusal(live), "is already live on");
        assert.isFalse(exists(NodePath.join(to, "cutover", "release.json")));
      }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
    ),
  );

  it.live("dry run prints what each default would do, and changes nothing", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const { stubs, to } = fixture;
        yield* imported(fixture);
        addWaitingWork(to, 0);
        const before = waitingWork(to);
        const databaseBefore = snapshot(NodePath.join(to, "userdata"));

        yield* run(args(fixture, "release"));
        const printed = yield* output;

        assert.include(
          printed,
          "Choices: recoveries disarm, queued turns hold, runs in flight interrupt, scheduled tasks skip-overdue, peer links remove.",
        );
        assert.include(printed, "Armed usage-limit recoveries: 1 would be disarmed");
        assert.include(
          printed,
          "Queued turns: 1 would be held for a person (the shutdown reconciliation below holds them too)",
        );
        assert.include(
          printed,
          "Runs in flight: 0. The home would start once more in the inert mode and stop",
        );
        assert.include(printed, "Scheduled tasks: 2 overdue would move to their next slot");
        assert.include(printed, "Peer links: 1 would be removed");
        assert.include(printed, "Dry run: nothing is changed. Add --execute to release this way.");
        assert.deepStrictEqual(waitingWork(to), before);
        assert.deepStrictEqual(snapshot(NodePath.join(to, "userdata")), databaseBefore);
        assert.isFalse(exists(NodePath.join(to, "cutover", "release.json")));
        assert.strictEqual(readState(to).released, undefined);
        assert.deepStrictEqual(
          stubs.bdcodeCalls().map((call) => call[0]),
          ["--version", "import", "serve", "SIGTERM", "--version"],
          "no second start in a dry run",
        );
        assert.notInclude(printed, "service install");
      }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
    ),
  );

  it.live(
    "--execute with the defaults disarms, holds, interrupts through a second inert start, moves the overdue tasks, removes the link, and records all of it",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { stubs, to } = fixture;
          yield* imported(fixture);
          addWaitingWork(to, 0);
          const now = yield* Clock.currentTimeMillis;

          yield* run(args(fixture, "release", ["--execute"]));
          const printed = yield* output;

          // The second inert start, with the interrupt variable, stopped again: the stub logs the
          // reconciliation line the real server logs once it has written what a shutdown writes.
          const calls = stubs.bdcodeCalls();
          const serve = calls.find(
            (call) => call[0] === "serve" && call[7] === "--inert" && call !== calls[2],
          );
          assert.isDefined(serve, "a second inert start");
          assert.strictEqual(calls.at(-2)?.[0], "serve");
          assert.strictEqual(calls.at(-1)?.[0], "SIGTERM");
          const log = readText(NodePath.join(to, "cutover", "release-server.log"));
          assert.include(log, "shutdown reconciliation completed");

          const after = waitingWork(to);
          assert.strictEqual(after.arm, 0, "the arm is disarmed");
          assert.strictEqual(after.queued, 1, "the queued turn is held");
          assert.strictEqual(after.links, 0, "the peer link is removed");
          for (const task of [after.hourly, after.briefing]) {
            const next = Date.parse(String(task?.next_run_at));
            assert.isTrue(
              next >= now + 60_000,
              `next run ${String(task?.next_run_at)} is a future slot`,
            );
            assert.strictEqual(task?.last_run_status, "failed");
            assert.strictEqual(task?.last_run_error, MISSED_RUN_ERROR);
          }
          assert.strictEqual(countEnabledTasks(NodePath.join(to, "userdata", "statev2.sqlite")), 3);
          assert.isTrue(
            exists(NodePath.join(to, "bd-inert-home")),
            "the marker stays until go-live",
          );

          const record = JSON.parse(readText(NodePath.join(to, "cutover", "release.json"))) as {
            choices: Record<string, string>;
            recoveriesDisarmed: Array<{ threadId: string }>;
            queuedHeld: Array<{ runId: string }>;
            tasksRescheduled: Array<{ taskId: string; from: string | null; to: string | null }>;
            peerLinksRemoved: Array<{ environmentId: string }>;
            notes: Array<string>;
          };
          assert.deepStrictEqual(record.choices, {
            recoveries: "disarm",
            queued: "hold",
            runs: "interrupt",
            tasks: "skip-overdue",
            peerLinks: "remove",
          });
          assert.deepStrictEqual(
            record.recoveriesDisarmed.map((item) => item.threadId),
            ["thread-1"],
          );
          assert.deepStrictEqual(
            record.queuedHeld.map((item) => item.runId),
            ["run-queued"],
          );
          assert.deepStrictEqual(
            record.tasksRescheduled.map((task) => [task.taskId, task.from, task.to !== null]),
            [
              ["task-briefing", "2026-12-01T09:00:00.000Z", true],
              ["task-hourly", "2026-12-01T09:00:00.000Z", true],
            ],
          );
          assert.deepStrictEqual(
            record.peerLinksRemoved.map((link) => link.environmentId),
            ["peer-stub"],
          );
          assert.include(
            record.notes.join(" "),
            "1 thread(s) whose usage-limit recovery was disarmed",
          );
          assert.include(record.notes.join(" "), "1 queued turn(s) held for a person");
          assert.include(record.notes.join(" "), "1 peer link(s) were removed");

          assert.include(printed, "Shutdown reconciliation written; no restart continuation.");
          assert.include(printed, "Released:");
          assert.include(printed, "Armed usage-limit recoveries: 1 disarmed.");
          assert.include(
            printed,
            "Queued turns: held as a shutdown leaves them (1 more set to held by this step).",
          );
          assert.include(
            printed,
            "Runs in flight: marked as a shutdown leaves them, no restart continuation.",
          );
          assert.include(printed, "Scheduled tasks: 2 moved to their next slot.");
          assert.include(printed, "Peer links: 1 removed.");
          assert.include(printed, "Left for you to do by hand:");
          assert.include(printed, `Recorded in ${NodePath.join(to, "cutover", "release.json")}.`);
          assert.include(printed, "cutover.ts go-live --bdcode");
          assert.strictEqual(readState(to).released, true);
        }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
      ),
  );

  it.live(
    "each non-default choice leaves its category to the first live start, and only that one",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { stubs, to } = fixture;
          yield* imported(fixture);
          addWaitingWork(to, 0);
          const beforeKeep = stubs.bdcodeCalls().length;

          // Everything kept or recover: no row changes and no second start, since nothing is interrupted.
          yield* run(
            args(fixture, "release", [
              "--recoveries",
              "keep",
              "--queued",
              "keep",
              "--runs",
              "recover",
              "--tasks",
              "keep",
              "--peer-links",
              "keep",
              "--execute",
            ]),
          );
          const kept = yield* output;
          assert.deepStrictEqual(
            stubs
              .bdcodeCalls()
              .slice(beforeKeep)
              .map((call) => call[0]),
            ["--version"],
            "only the version probe: no second start",
          );
          const work = waitingWork(to);
          assert.strictEqual(work.arm, 1);
          assert.strictEqual(work.queued, 0);
          assert.strictEqual(work.links, 1);
          assert.strictEqual(work.hourly?.next_run_at, "2026-12-01T09:00:00.000Z");
          assert.strictEqual(work.enabled, 3);
          assert.include(kept, "Armed usage-limit recoveries: kept");
          assert.include(kept, "Scheduled tasks: kept");
          assert.include(kept, "Peer links: kept");
          assert.deepStrictEqual(
            (
              JSON.parse(readText(NodePath.join(to, "cutover", "release.json"))) as {
                notes: unknown[];
              }
            ).notes,
            [],
          );

          // One category at a time against the defaults, on a fresh copy each time.
          const cases = [
            {
              flags: ["--recoveries", "keep"],
              check: (w: ReturnType<typeof waitingWork>) =>
                w.arm === 1 &&
                w.queued === 1 &&
                w.links === 0 &&
                w.hourly?.next_run_at !== "2026-12-01T09:00:00.000Z",
            },
            {
              flags: ["--queued", "keep"],
              check: (w: ReturnType<typeof waitingWork>) =>
                w.arm === 0 &&
                w.queued === 0 &&
                w.links === 0 &&
                w.hourly?.next_run_at !== "2026-12-01T09:00:00.000Z",
            },
            {
              flags: ["--runs", "recover"],
              check: (w: ReturnType<typeof waitingWork>) =>
                w.arm === 0 && w.queued === 1 && w.links === 0,
            },
            {
              flags: ["--tasks", "keep"],
              check: (w: ReturnType<typeof waitingWork>) =>
                w.arm === 0 &&
                w.queued === 1 &&
                w.links === 0 &&
                w.hourly?.next_run_at === "2026-12-01T09:00:00.000Z",
            },
            {
              flags: ["--tasks", "disable"],
              check: (w: ReturnType<typeof waitingWork>) =>
                w.arm === 0 && w.queued === 1 && w.links === 0 && w.enabled === 0,
            },
            {
              flags: ["--peer-links", "keep"],
              check: (w: ReturnType<typeof waitingWork>) =>
                w.arm === 0 &&
                w.queued === 1 &&
                w.links === 1 &&
                w.hourly?.next_run_at !== "2026-12-01T09:00:00.000Z",
            },
          ] as const;
          for (const [index, { flags, check }] of cases.entries()) {
            const fresh = NodePath.join(fixture.home, `bd-home-${index}`);
            const freshFixture = { ...fixture, to: fresh };
            yield* run(args(freshFixture, "import", ["--execute"]));
            addWaitingWork(fresh, 0);
            const before = stubs.bdcodeCalls().length;
            yield* run(args(freshFixture, "release", [...flags, "--execute"]));
            const w = waitingWork(fresh);
            assert.isTrue(check(w), `${flags.join(" ")}: ${JSON.stringify(w)}`);
            const interrupted = !(flags as ReadonlyArray<string>).includes("recover");
            assert.deepStrictEqual(
              stubs
                .bdcodeCalls()
                .slice(before)
                .map((call) => call[0]),
              interrupted ? ["--version", "serve", "SIGTERM"] : ["--version"],
              `${flags.join(" ")}: a second start only for interrupt`,
            );
          }

          const typo = yield* Effect.exit(run(args(fixture, "release", ["--tasks", "snooze"])));
          assert.include(refusal(typo), "--tasks takes skip-overdue|disable|keep");
        }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
      ),
  );
});

describe("bdcode cutover go-live and rollback", () => {
  it.live(
    "refuses until import and release ran and the marker's removal is asked; then goes live, and rollback works from every point",
    () =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const { install, stubs, to } = fixture;
          const before = snapshot(install.home);
          const goLive = (extra: ReadonlyArray<string> = []) =>
            run(args(fixture, "go-live", extra));
          const rollback = () =>
            Command.runWith(rollbackCommand, { version: "0.0.0" })(["--to", to, "--execute"]);

          // Before anything: refused, and nothing runs.
          const nothing = yield* Effect.exit(goLive(["--execute", "--remove-inert-marker"]));
          assert.include(refusal(nothing), "the import was not done for");
          // After the import, before the release: refused.
          yield* run(args(fixture, "import", ["--execute"]));
          const unreleased = yield* Effect.exit(goLive(["--execute", "--remove-inert-marker"]));
          assert.include(refusal(unreleased), "the release step was not done for");
          assert.include(
            refusal(unreleased),
            "`cutover release --execute` (its defaults release nothing",
          );
          // After the release, without the flag: refused, the marker stays.
          yield* run(args(fixture, "release", ["--execute"]));
          const unasked = yield* Effect.exit(goLive(["--execute"]));
          assert.include(
            refusal(unasked),
            "pass --remove-inert-marker to say the inventory was seen",
          );
          assert.isTrue(exists(NodePath.join(to, "bd-inert-home")));
          const installs = stubs.bdcodeCalls().filter((call) => call[0] === "service");
          assert.deepStrictEqual(installs, [], "no install until go-live");

          // Rollback from here, before go-live: BD Code's unit was never loaded, so it is not
          // stopped; the old unit file is put back and the old units started.
          stubs.setUnitState({
            ...stubs.unitState(),
            active: { [OLD_UNIT]: false, [DEPENDENTS[0]]: false },
          });
          yield* rollback();
          const rolled = stubs.systemctlCalls().map((call) => call.join(" "));
          assert.include(rolled, "--user is-active bdcode.service");
          assert.isFalse(rolled.includes("--user stop bdcode.service"));
          assert.include(rolled, `--user start ${OLD_UNIT} ${DEPENDENTS.join(" ")}`);
          assert.strictEqual(stubs.unitState().active[OLD_UNIT], true);
          assert.isTrue(
            exists(NodePath.join(to, "bd-inert-home")),
            "the home stays inert after a rollback",
          );

          // Go live for real.
          const printed0 = yield* output;
          yield* goLive(["--execute", "--remove-inert-marker"]);
          const printed = yield* output;
          assert.include(printed0, "Rolled back.");
          assert.isFalse(exists(NodePath.join(to, "bd-inert-home")));
          assert.include(
            readText(NodePath.join(stubs.unitDir, BD_UNIT)),
            `Environment=T3CODE_HOME=${to}`,
          );
          assert.strictEqual(
            readText(NodePath.join(to, "service.env")),
            `T3CODE_HOST=127.0.0.1\nT3CODE_PORT=${fixture.port}\n`,
          );
          assert.deepStrictEqual(
            stubs.bdcodeCalls().at(-1)?.[0],
            "service",
            "the install is go-live's last call",
          );
          assert.strictEqual(stubs.bdcodeCalls().filter((call) => call[0] === "service").length, 1);
          assert.strictEqual(stubs.unitState().active[BD_UNIT], true);
          const state = readState(to);
          assert.deepStrictEqual(
            {
              imported: state.imported,
              inventoried: state.inventoried,
              released: state.released,
              markerRemoved: state.markerRemoved,
              live: state.live,
            },
            { imported: true, inventoried: true, released: true, markerRemoved: true, live: true },
          );
          assert.include(printed, `checked: ${BD_UNIT} is active`);
          assert.include(printed, `checked: a server answers on 127.0.0.1:${fixture.port}`);
          assert.include(printed, "Scheduled tasks: 3 in");
          assert.include(printed, `Live. BD Code serves 127.0.0.1:${fixture.port} from ${to}.`);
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
          // Going live again is refused.
          const again = yield* Effect.exit(goLive(["--execute", "--remove-inert-marker"]));
          assert.include(refusal(again), "is already live on");
          assert.deepStrictEqual(snapshot(install.home), before);

          // Rollback after go-live stops the service and brings the old one back.
          yield* rollback();
          const rolledLater = stubs.systemctlCalls().map((call) => call.join(" "));
          assert.include(rolledLater, "--user stop bdcode.service");
          assert.strictEqual(stubs.unitState().active[BD_UNIT], false);
          assert.strictEqual(stubs.unitState().active[OLD_UNIT], true);
        }).pipe(Effect.provide(testLayer(fixture.stubs, fixture.home))),
      ),
  );
});
