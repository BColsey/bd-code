// @effect-diagnostics nodeBuiltinImport:off -- The fixtures live in temporary folders the test creates and removes.
import { migrationTimings, rehearseCommand } from "@bdcode/kit/cutover/rehearse";
import { CutoverRefusedError, removeScratchHome, SCRATCH_MARKER } from "@bdcode/kit/cutover/common";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { Command } from "effect/cli";
import * as Schema from "effect/Schema";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  countEnabledTasks,
  exists,
  isAlive,
  makePreviewInstall,
  makeStubs,
  output,
  PREVIEW_TASKS,
  readText,
  snapshot,
  testLayer,
} from "./testKit.ts";

const run = (args: ReadonlyArray<string>) =>
  Command.runWith(rehearseCommand, { version: "0.0.0" })([...args]);

const withFixture = <A, E>(
  use: (fixture: {
    readonly root: string;
    readonly home: string;
    readonly install: {
      readonly home: string;
      readonly userdata: string;
      readonly database: string;
    };
    readonly stubs: ReturnType<typeof makeStubs>;
  }) => Effect.Effect<A, E, never>,
) =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-rehearse-"));
    const home = NodePath.join(root, "home");
    NodeFS.mkdirSync(home);
    const install = yield* makePreviewInstall(root);
    const stubs = makeStubs(NodePath.join(root, "stubs"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
    );
    return yield* use({ root, home, install, stubs });
  }).pipe(Effect.scoped);

interface Paths {
  readonly root: string;
  readonly home: string;
  readonly install: { readonly home: string };
}

const failureOf = (exit: Exit.Exit<void, unknown>): unknown => {
  assert.isTrue(Exit.isFailure(exit));
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
};

const isRefusal = Schema.is(CutoverRefusedError);

const refusal = (exit: Exit.Exit<void, unknown>): string => {
  const failure = failureOf(exit);
  assert.isTrue(isRefusal(failure));
  return isRefusal(failure) ? failure.reason : "";
};

const scratchArgs = (
  stubs: ReturnType<typeof makeStubs>,
  install: { readonly home: string },
  scratch: string,
  extra: ReadonlyArray<string> = [],
) => ["--bdcode", stubs.bdcode, "--from", install.home, "--scratch", scratch, ...extra];

describe("bdcode cutover rehearse", () => {
  it.effect("reads each migration's time from the server log's own timestamps", () =>
    Effect.gen(function* () {
      const log = [
        "[23:59:58.000] INFO (#24): Running database migrations",
        "[23:59:58.005] INFO (#24): Re-running migrations 61-69 skipped by a preview build's 61_PeerLinks",
        "[23:59:58.010] INFO (#24): Upgrading database { migration: '61_PullRequestReviewGuides', progress: '1 of 4' }",
        "[23:59:59.210] INFO (#24): Upgrading database {",
        "  migration: '64_CanonicalizeThreadPullRequestLinks',",
        "  progress: '2 of 4'",
        "}",
        "[23:59:59.405] WARN (#24): something else { migration: 'not-a-start' }",
        "[23:59:59.310] INFO (#24): Upgrading database { migration: '65_CodexUsageNativeTurnIndex', progress: '3 of 4' }",
        "[23:59:59.900] INFO (#24): Upgrading database { migration: '66_RepairClientSettlementTimestamps', progress: '4 of 4' }",
        "[00:00:00.100] INFO (#24): Migrations ran successfully {",
        "  migrations: []",
        "}",
      ].join("\n");
      const timings = migrationTimings(log);
      // 61 runs until 64 starts; 64 until 65; 65 until 66; 66 over midnight until the finished line.
      assert.deepStrictEqual(timings.migrations, [
        { name: "61_PullRequestReviewGuides", millis: 1200 },
        { name: "64_CanonicalizeThreadPullRequestLinks", millis: 100 },
        { name: "65_CodexUsageNativeTurnIndex", millis: 590 },
        { name: "66_RepairClientSettlementTimestamps", millis: 200 },
      ]);
      assert.strictEqual(timings.totalMillis, 2100);
      assert.include(timings.summary, "Migrations' time: 2s 100ms for 4 migrations");
      assert.include(
        timings.summary,
        "slowest: 61_PullRequestReviewGuides 1s 200ms, 65_CodexUsageNativeTurnIndex 590ms, 66_RepairClientSettlementTimestamps 200ms",
      );
      assert.strictEqual(migrationTimings("no lines here").totalMillis, null);
    }),
  );

  it.live(
    "copies with secrets, disables the copy's tasks, starts and stops its own server, and leaves the source byte for byte",
    () =>
      withFixture(({ home, install, stubs }) =>
        Effect.gen(function* () {
          const before = snapshot(install.home);
          const scratch = NodePath.join(home, "scratch-home");

          yield* run(scratchArgs(stubs, install, scratch, ["--with-secrets", "--keep"]));
          const printed = yield* output;

          assert.strictEqual(
            countEnabledTasks(NodePath.join(scratch, "userdata", "statev2.sqlite")),
            0,
          );
          assert.strictEqual(countEnabledTasks(install.database), 2);
          assert.isTrue(exists(NodePath.join(scratch, SCRATCH_MARKER)));
          assert.isTrue(
            exists(NodePath.join(scratch, "userdata", "secrets", "server-signing-key.bin")),
          );
          assert.deepStrictEqual(snapshot(install.home), before);

          const calls = stubs.bdcodeCalls();
          const imported = calls.find((call) => call[0] === "import");
          assert.deepStrictEqual(imported?.slice(1), [
            "--from",
            install.home,
            "--base-dir",
            scratch,
            "--with-secrets",
          ]);
          const served = calls.find((call) => call[0] === "serve");
          assert.deepStrictEqual(served?.slice(1, 5), [
            "--base-dir",
            scratch,
            "--host",
            "127.0.0.1",
          ]);
          assert.isTrue(served?.[5] === "--port" && Number(served[6]) > 0);
          assert.strictEqual(served?.[7], "--inert");
          assert.isTrue(exists(NodePath.join(scratch, "bd-inert-home")));
          const sigterm = calls.find((call) => call[0] === "SIGTERM");
          assert.isDefined(sigterm);
          assert.isFalse(isAlive(Number(sigterm?.[1])));
          assert.strictEqual(
            JSON.parse(readText(NodePath.join(scratch, "userdata", "server-runtime.json"))).pid,
            sigterm?.[1],
          );

          assert.include(printed, `Scratch home: ${scratch}`);
          assert.include(printed, "free,");
          assert.include(
            printed,
            `2 disabled (${PREVIEW_TASKS.enabled.join(", ")}); none enabled.`,
          );
          assert.include(
            printed,
            "Copy fidelity: exact. The import counted the source inside the read transaction whose snapshot it copied (as of ",
          );
          assert.include(
            printed,
            "projects 2, threads 3, messages 9, thread items 0, scheduled tasks 3, sessions 2; messages with attachments 3",
          );
          assert.include(
            printed,
            "After the first start, against the snapshot the copy was taken as:",
          );
          assert.include(printed, "Attachment files: 2 in the copy; the source holds 2 now");
          assert.include(
            printed,
            "Copy: 0.0 GB in 0; the live -wal 0 B before, 0 B at its peak during the copy, 0 B after.",
          );
          assert.include(printed, "Migrations' time: the server logged no migration lines");
          assert.include(printed, "the snapshot held 3 total, 2 enabled");
          assert.include(printed, "2 provider instances");
          assert.include(printed, "signing key present");
          assert.include(printed, "cannot be checked without a browser");
          assert.include(printed, "the process this script spawned");
          assert.include(printed, "stopped.");
          assert.include(printed, "latest 61_PeerLinks");
          assert.include(printed, "Secrets are copied (--with-secrets)");
          assert.include(
            printed,
            "Also neutralised in the copy: 0 armed usage-limit recoveries disarmed",
          );
          assert.include(printed, "Left as they are: 0 runs in flight and 0 queued");
          assert.include(printed, "Containment in force:");
          assert.include(printed, "three ways on");
          assert.include(
            printed,
            "Inert mode: guards proven at start by 3 refusals (1 process, 1 filesystem, 1 network)",
          );
          assert.include(printed, "Refused while the server ran: nothing.");
          assert.include(printed, "Sentinel outside the scratch home:");
          assert.include(printed, "Inert: yes.");
          assert.include(printed, "their use was refused by the mode");
          assert.notInclude(printed, "WARNING");
        }).pipe(Effect.provide(testLayer(stubs, home))),
      ),
  );

  it.live("fails before any start when the copy lacks a row its snapshot counted", () =>
    withFixture(({ home, install, stubs }) =>
      Effect.gen(function* () {
        NodeFS.writeFileSync(NodePath.join(stubs.dir, "import-lose-rows"), "");
        const scratch = NodePath.join(home, "lost-a-row");
        const exit = yield* Effect.exit(run(scratchArgs(stubs, install, scratch, ["--keep"])));
        const failure = String(failureOf(exit));
        assert.include(failure, "comparing the copy with the rows its snapshot counted");
        assert.include(failure, "threads: 3 -> 2");
        assert.deepStrictEqual(
          stubs.bdcodeCalls().map((call) => call[0]),
          ["--version", "import"],
          "nothing was started on a copy that is not the source's snapshot",
        );
        assert.isTrue(exists(NodePath.join(scratch, "userdata", "bd-import-snapshot.json")));
      }).pipe(Effect.provide(testLayer(stubs, home))),
    ),
  );

  it.live("fails after the start when the server ran without the mode: no ledger, no proof", () =>
    withFixture(({ home, install, stubs }) =>
      Effect.gen(function* () {
        // The stub ignores --inert: no ledger is written, so the rehearsal cannot prove anything.
        NodeFS.writeFileSync(NodePath.join(stubs.dir, "serve-not-inert"), "");
        const scratch = NodePath.join(home, "not-inert");
        const exit = yield* Effect.exit(run(scratchArgs(stubs, install, scratch, ["--keep"])));
        const failure = String(failureOf(exit));
        assert.include(failure, "proving the rehearsal inert");
        assert.include(failure, "did not run in the inert mode");
        const sigterm = stubs.bdcodeCalls().find((call) => call[0] === "SIGTERM");
        assert.isDefined(sigterm);
        assert.isFalse(isAlive(Number(sigterm?.[1])));
        assert.isFalse(exists(NodePath.join(scratch, "userdata", "logs", "inert-ledger.jsonl")));
      }).pipe(Effect.provide(testLayer(stubs, home))),
    ),
  );

  it.live("copies no secrets unless asked, and says so", () =>
    withFixture(({ home, install, stubs }) =>
      Effect.gen(function* () {
        const scratch = NodePath.join(home, "no-secrets");
        yield* run(scratchArgs(stubs, install, scratch, ["--keep"]));
        const printed = yield* output;
        assert.notInclude(printed, "Secrets are copied");
        assert.include(printed, "not copied (no --with-secrets)");
        assert.isFalse(exists(NodePath.join(scratch, "userdata", "secrets")));
      }).pipe(Effect.provide(testLayer(stubs, home))),
    ),
  );

  it.live("deletes the scratch home unless --keep, and only with its marker", () =>
    withFixture(({ home, install, stubs }) =>
      Effect.gen(function* () {
        const scratch = NodePath.join(home, "deleted-afterwards");
        yield* run(scratchArgs(stubs, install, scratch));
        assert.isFalse(exists(scratch));
        assert.deepStrictEqual(
          stubs.bdcodeCalls().find((call) => call[0] === "SIGTERM")?.[0],
          "SIGTERM",
        );

        // A folder without the marker, or with one that is not this script's, is refused and kept.
        const noMarker = NodePath.join(home, "no-marker");
        NodeFS.mkdirSync(noMarker);
        NodeFS.writeFileSync(NodePath.join(noMarker, "keep.txt"), "mine");
        const exit = yield* Effect.exit(removeScratchHome(noMarker));
        assert.isTrue(Exit.isFailure(exit));
        assert.include(refusal(exit), "refusing to delete");
        NodeFS.writeFileSync(NodePath.join(noMarker, SCRATCH_MARKER), '{"version":2}');
        const forged = yield* Effect.exit(removeScratchHome(noMarker));
        assert.include(refusal(forged), "not this script's");
        assert.isTrue(exists(NodePath.join(noMarker, "keep.txt")));
      }).pipe(Effect.provide(testLayer(stubs, home))),
    ),
  );

  it.live(
    "stops the server it spawned when a check after readiness fails, and deletes the copy",
    () =>
      withFixture(({ home, install, stubs }) =>
        Effect.gen(function* () {
          // The record appears but nothing listens: the port probe fails after the server is up.
          NodeFS.writeFileSync(NodePath.join(stubs.dir, "serve-no-listen"), "");
          const scratch = NodePath.join(home, "fails-after-ready");
          const exit = yield* Effect.exit(run(scratchArgs(stubs, install, scratch)));
          assert.include(String(failureOf(exit)), "probing the server's port");
          const sigterm = stubs.bdcodeCalls().find((call) => call[0] === "SIGTERM");
          assert.isDefined(sigterm);
          assert.isFalse(isAlive(Number(sigterm?.[1])));
          assert.isFalse(exists(scratch));
        }).pipe(Effect.provide(testLayer(stubs, home))),
      ),
  );

  it.live("reports a server that exits before it is ready, with its log", () =>
    withFixture(({ home, install, stubs }) =>
      Effect.gen(function* () {
        NodeFS.writeFileSync(NodePath.join(stubs.dir, "serve-exit"), "");
        const scratch = NodePath.join(home, "exits-early");
        const exit = yield* Effect.exit(run(scratchArgs(stubs, install, scratch, ["--keep"])));
        const failure = String(failureOf(exit));
        assert.include(failure, "exited with code 3 before it was ready");
        assert.include(failure, "stub serve exiting");
        assert.isTrue(exists(NodePath.join(scratch, "rehearse-server.log")));
      }).pipe(Effect.provide(testLayer(stubs, home))),
    ),
  );

  it.live(
    "refuses when the disk cannot hold the copy and the migrations, before creating anything",
    () =>
      withFixture(({ home, install, stubs }) =>
        Effect.gen(function* () {
          const scratch = NodePath.join(home, "needs-room");
          const exit = yield* Effect.exit(
            run(scratchArgs(stubs, install, scratch, ["--growth-fraction", "1e9"])),
          );
          const reason = refusal(exit);
          assert.include(reason, "not enough room on");
          assert.include(reason, "free,");
          assert.include(reason, "needed (");
          assert.isFalse(exists(scratch));
          assert.deepStrictEqual(
            stubs.bdcodeCalls().map((call) => call[0]),
            ["--version"],
          );
        }).pipe(Effect.provide(testLayer(stubs, home))),
      ),
  );

  it.live(
    "prints what the copy will do to a live source's log and disk, and refuses when that disk could be endangered",
    () =>
      withFixture(({ home, install, stubs }) =>
        Effect.gen(function* () {
          // A write-ahead log with frames beside the database, as a running server leaves it: the
          // connection that wrote it is closed, and its log is put back where it was.
          const wal = `${install.database}-wal`;
          const database = new NodeSqlite.DatabaseSync(install.database);
          database.exec("PRAGMA journal_mode=WAL; CREATE TABLE live_probe(k INTEGER PRIMARY KEY)");
          database.exec("INSERT INTO live_probe VALUES (1)");
          database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
          database.exec("INSERT INTO live_probe VALUES (2)");
          NodeFS.copyFileSync(wal, `${wal}.kept`);
          database.close();
          NodeFS.copyFileSync(`${wal}.kept`, wal);
          NodeFS.rmSync(`${wal}.kept`);
          const walBytes = NodeFS.statSync(wal).size;
          assert.isAbove(walBytes, 0);

          const scratch = NodePath.join(home, "live-source");
          yield* run(scratchArgs(stubs, install, scratch, ["--keep"]));
          const printed = yield* output;
          assert.match(
            printed,
            new RegExp(
              `Source log: [\\d.]+ [KMG]?B in ${install.database.replaceAll(".", "\\.")}-wal, so a server has it open\\. The copy holds one read snapshot on the database for about \\d+s \\([\\d.]+ [KMG]B at 100 MB/s, the slowest seen\\), and the server's checkpoints cannot recycle the log meanwhile: it may grow by up to [\\d.]+ [KMG]?B at 100 MB/s, the most a writer has been seen to put there\\. Free on the source's disk: [\\d.]+ GB(, shared with the copy)?; after the copy and the growth: [\\d.]+ GB \\(margin 4\\.0 GB\\)\\.`,
            ),
          );
          assert.match(
            printed,
            /The source's -wal after the import: [\d.]+ [KMG]?B; the copy never wrote to it\./,
          );
          assert.strictEqual(
            NodeFS.statSync(wal).size,
            walBytes,
            "the stub import left the log alone",
          );

          // A rate no disk survives: refused with the numbers before anything is created or run.
          const endangered = NodePath.join(home, "endangered");
          const exit = yield* Effect.exit(
            run(scratchArgs(stubs, install, endangered, ["--wal-rate", "1000000000000000"])),
          );
          const reason = refusal(exit);
          assert.include(reason, "the live install's disk could be endangered by the copy");
          assert.include(
            reason,
            "for about 1s, during which the server's checkpoints cannot recycle its -wal and it may grow by",
          );
          assert.include(
            reason,
            "Stop the server first, as the real cutover does, or pass --wal-rate",
          );
          assert.isFalse(exists(endangered));
          assert.strictEqual(stubs.bdcodeCalls().filter((call) => call[0] === "import").length, 1);
        }).pipe(Effect.provide(testLayer(stubs, home))),
      ),
  );

  it.live.each([
    ["~/.bdcode", ({ home }: Paths) => NodePath.join(home, ".bdcode")],
    ["~/.t3", ({ home }: Paths) => NodePath.join(home, ".t3")],
    ["~/.m3", ({ home }: Paths) => NodePath.join(home, ".m3")],
    ["an existing folder", ({ home }: Paths) => home],
    ["the source itself", ({ install }: Paths) => install.home],
    [
      "a folder inside the source",
      ({ install }: Paths) => NodePath.join(install.home, "userdata", "copy"),
    ],
    ["a folder the source is inside", ({ root }: Paths) => root],
    [
      "a folder whose parent does not exist",
      ({ home }: Paths) => NodePath.join(home, "missing", "scratch"),
    ],
  ] as const)("refuses a scratch home that is %s", ([, scratchOf]) =>
    withFixture(({ root, home, install, stubs }) =>
      Effect.gen(function* () {
        const scratch = scratchOf({ root, home, install });
        const before = snapshot(install.home);
        const exit = yield* Effect.exit(run(scratchArgs(stubs, install, scratch)));
        const reason = refusal(exit);
        assert.isDefined(reason);
        assert.deepStrictEqual(snapshot(install.home), before);
        assert.deepStrictEqual(
          stubs.bdcodeCalls().map((call) => call[0]),
          ["--version"],
        );
        assert.notInclude(reason, "undefined");
      }).pipe(Effect.provide(testLayer(stubs, home))),
    ),
  );
});
