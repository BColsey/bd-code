/**
 * Neutralises the stored state of a copy that would make a server on it carry the live install's
 * work on (bd/specs/rehearsal-isolation.md): scheduled tasks, armed usage-limit recoveries, pull
 * request watches and peer links. Depth behind the inert mode; the counts reconcile the report.
 * Runs and queued turns stay: rewriting history would make the copy's report mean nothing.
 */
// @effect-diagnostics nodeBuiltinImport:off -- The copy is read and written with node:sqlite, as `bdcode import` reads the source.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as NodeSqlite from "node:sqlite";

import {
  canonicalPath,
  CutoverRefusedError,
  CutoverStepFailedError,
  isInside,
  SCRATCH_MARKER,
  scratchMarker,
} from "../cutover/common.ts";

export interface Neutralised {
  /** The tasks that were enabled in the copy, in id order. */
  readonly scheduledTasksDisabled: ReadonlyArray<string>;
  /** Threads whose usage-limit recovery was armed to resume; each is disarmed. */
  readonly limitRecoveriesDisarmed: ReadonlyArray<string>;
  /** Threads whose linked pull requests carried a watch; each watch is removed. */
  readonly pullRequestWatchesCleared: ReadonlyArray<string>;
  /** The linked environments in the copy; each row is removed. */
  readonly peerLinksRemoved: ReadonlyArray<string>;
  /** Left as they are, for the report: runs the live server had in flight. */
  readonly runsInFlight: { readonly running: number; readonly queued: number };
}

/** Tables and columns that may not exist in an older copy; each neutralisation skips a missing one. */
const tableExists = (db: NodeSqlite.DatabaseSync, table: string): boolean =>
  db
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) !== undefined;

const isStepFailed = Schema.is(CutoverStepFailedError);

const countWhere = (db: NodeSqlite.DatabaseSync, table: string, where: string): number =>
  tableExists(db, table)
    ? Number(db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`).get()?.count)
    : 0;

/** Disarms every armed usage-limit recovery in the database; the thread ids, in id order. */
export const disarmLimitRecoveries = (db: NodeSqlite.DatabaseSync): Array<string> => {
  if (!tableExists(db, "orchestration_v2_projection_threads")) return [];
  const armed = db
    .prepare(
      "SELECT thread_id, payload_json FROM orchestration_v2_projection_threads WHERE json_valid(payload_json) AND json_extract(payload_json, '$.limitRecovery.autoResume') = 1",
    )
    .all();
  const update = db.prepare(
    "UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = ?",
  );
  const disarmed: Array<string> = [];
  for (const row of armed) {
    const payload = JSON.parse(String(row.payload_json)) as {
      limitRecovery?: { autoResume?: unknown };
    };
    if (payload.limitRecovery === undefined || payload.limitRecovery === null) continue;
    payload.limitRecovery = { ...payload.limitRecovery, autoResume: false };
    update.run(JSON.stringify(payload), String(row.thread_id));
    disarmed.push(String(row.thread_id));
  }
  return disarmed;
};

const clearPullRequestWatches = (db: NodeSqlite.DatabaseSync): Array<string> => {
  if (!tableExists(db, "orchestration_v2_projection_threads")) return [];
  const withLinks = db
    .prepare(
      "SELECT thread_id, payload_json FROM orchestration_v2_projection_threads WHERE json_valid(payload_json) AND json_type(payload_json, '$.pullRequests') = 'array'",
    )
    .all();
  const update = db.prepare(
    "UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = ?",
  );
  const cleared: Array<string> = [];
  for (const row of withLinks) {
    const payload = JSON.parse(String(row.payload_json)) as {
      pullRequests?: Array<{ watch?: unknown }>;
    };
    if (payload.pullRequests === undefined) continue;
    let changed = false;
    const links = payload.pullRequests.map((link) => {
      if (link.watch === undefined) return link;
      changed = true;
      const { watch: _watch, ...rest } = link;
      return rest;
    });
    if (!changed) continue;
    update.run(JSON.stringify({ ...payload, pullRequests: links }), String(row.thread_id));
    cleared.push(String(row.thread_id));
  }
  return cleared;
};

const removePeerLinks = (db: NodeSqlite.DatabaseSync): Array<string> => {
  if (!tableExists(db, "peer_environment_links")) return [];
  const ids = db
    .prepare("SELECT environment_id FROM peer_environment_links ORDER BY environment_id")
    .all()
    .map((row) => String(row.environment_id));
  db.exec("DELETE FROM peer_environment_links");
  return ids;
};

/**
 * Disables every trigger of work in the copy, in one transaction, and verifies that no task is
 * left enabled; a copy with one is not started.
 */
export const neutraliseCopy = Effect.fn("inert.neutraliseCopy")(function* (input: {
  readonly databasePath: string;
  /** The folder holding {@link SCRATCH_MARKER}; the copy must be inside it. */
  readonly scratchHome: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const scratch = yield* canonicalPath(input.scratchHome);
  const database = yield* canonicalPath(input.databasePath);
  if (!isInside(scratch, database) || database === scratch) {
    return yield* new CutoverRefusedError({
      reason: `${input.databasePath} is not inside the scratch home ${input.scratchHome}; only a copy there is opened read-write.`,
    });
  }
  const marker = yield* fs
    .readFileString(scratchMarker(scratch))
    .pipe(Effect.orElseSucceed(() => ""));
  if (marker === "") {
    return yield* new CutoverRefusedError({
      reason: `${input.scratchHome} has no ${SCRATCH_MARKER}; only a copy this script made is opened read-write.`,
    });
  }
  return yield* Effect.try({
    try: () => {
      const copy = new NodeSqlite.DatabaseSync(database);
      try {
        copy.exec("BEGIN IMMEDIATE");
        try {
          const scheduledTasksDisabled = copy
            .prepare("SELECT task_id FROM scheduled_tasks WHERE enabled = 1 ORDER BY task_id")
            .all()
            .map((row) => String(row.task_id));
          copy.exec("UPDATE scheduled_tasks SET enabled = 0 WHERE enabled = 1");
          const limitRecoveriesDisarmed = disarmLimitRecoveries(copy);
          const pullRequestWatchesCleared = clearPullRequestWatches(copy);
          const peerLinksRemoved = removePeerLinks(copy);
          const remaining = Number(
            copy.prepare("SELECT COUNT(*) AS count FROM scheduled_tasks WHERE enabled = 1").get()
              ?.count,
          );
          if (remaining !== 0) {
            copy.exec("ROLLBACK");
            throw new CutoverStepFailedError({
              step: "neutralising the copy",
              detail: `${remaining} scheduled tasks are still enabled; the copy is not started`,
            });
          }
          const runsInFlight = {
            running: countWhere(
              copy,
              "orchestration_v2_projection_runs",
              "status IN ('starting', 'running', 'waiting')",
            ),
            queued: countWhere(copy, "orchestration_v2_projection_runs", "status = 'queued'"),
          };
          copy.exec("COMMIT");
          return {
            scheduledTasksDisabled,
            limitRecoveriesDisarmed,
            pullRequestWatchesCleared,
            peerLinksRemoved,
            runsInFlight,
          } satisfies Neutralised;
        } catch (cause) {
          copy.exec("ROLLBACK");
          throw cause;
        }
      } finally {
        copy.close();
      }
    },
    catch: (cause) =>
      isStepFailed(cause)
        ? cause
        : new CutoverStepFailedError({ step: "neutralising the copy", detail: String(cause) }),
  });
});
