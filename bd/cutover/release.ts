/**
 * The cutover's release step (bd/specs/release-1-cutover.md, phase 3): one choice per category of
 * waiting work, the safe option by default, applied to BD Code's own home through the rows
 * production writes and recorded; nothing deleted that the owner might want back. Runs in flight
 * are marked by the server itself, which the command starts and stops (runs: interrupt).
 */
import type { ScheduledTaskSchedule } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
// @effect-diagnostics nodeBuiltinImport:off -- the home is changed with node:sqlite, as `bdcode import` copies the source
import * as NodeSqlite from "node:sqlite";

// The product's own next-slot calculation, so an overdue task moves to where the scheduler itself
// would have put it; never a date worked out here.
import { nextScheduledRunAt } from "../../apps/server/src/scheduledTasks/Schedule.ts";
import { disarmLimitRecoveries } from "../inert/neutralise.ts";
import {
  ArmedItem,
  type Inventory,
  PeerLinkItem,
  readInventory,
  RunItem,
  TaskItem,
} from "./inventory.ts";

/** Under the home: what the release did, for the owner and for a hand undo. */
export const RELEASE_FILE = "cutover/release.json";

/** The product's own words for a run it skipped because the server was down. */
export const MISSED_RUN_ERROR =
  "Missed a scheduled run because the server was not running at that time.";

export const ReleaseChoices = Schema.Struct({
  /** Armed usage-limit recoveries: `disarm` stops each from sending "Continue where you left off."; `keep` leaves them. */
  recoveries: Schema.Literals(["keep", "disarm"]),
  /** Queued turns: `hold` holds each for a person (the product's own queue hold); `keep` leaves them. */
  queued: Schema.Literals(["keep", "hold"]),
  /** Runs in flight: `interrupt` marks them as a shutdown does and writes no continuation; `recover` leaves them to the first start. */
  runs: Schema.Literals(["recover", "interrupt"]),
  /** Scheduled tasks: `skip-overdue` moves each overdue one to its next slot; `disable` disables every enabled one; `keep` leaves them. */
  tasks: Schema.Literals(["keep", "skip-overdue", "disable"]),
  /** Peer links: `remove` deletes the rows (recorded); `keep` leaves them. */
  peerLinks: Schema.Literals(["keep", "remove"]),
});
export type ReleaseChoices = typeof ReleaseChoices.Type;

/** Every choice its safe option: nothing fires on the first live start. */
export const DEFAULT_RELEASE_CHOICES: ReleaseChoices = {
  recoveries: "disarm",
  queued: "hold",
  runs: "interrupt",
  tasks: "skip-overdue",
  peerLinks: "remove",
};

export const ReleaseRecord = Schema.Struct({
  version: Schema.Literal(1),
  at: Schema.String,
  choices: ReleaseChoices,
  /** The arms as they were, so each thread can be continued by hand. */
  recoveriesDisarmed: Schema.Array(ArmedItem),
  /** The queued runs set to held, where they were not already. */
  queuedHeld: Schema.Array(
    Schema.Struct({ threadId: Schema.String, runId: Schema.String, title: Schema.String }),
  ),
  /** Restart continuations and queue retries in the outbox set to cancelled (runs: interrupt, queued: hold). */
  effectsCancelled: Schema.Array(
    Schema.Struct({ effectId: Schema.String, threadId: Schema.String, type: Schema.String }),
  ),
  tasksRescheduled: Schema.Array(
    Schema.Struct({
      taskId: Schema.String,
      title: Schema.String,
      schedule: Schema.String,
      from: Schema.NullOr(Schema.String),
      to: Schema.NullOr(Schema.String),
      lastRunStatus: Schema.String,
      lastRunError: Schema.NullOr(Schema.String),
    }),
  ),
  tasksDisabled: Schema.Array(Schema.Struct({ taskId: Schema.String, title: Schema.String })),
  peerLinksRemoved: Schema.Array(PeerLinkItem),
  /** What the owner still does by hand after these choices. */
  notes: Schema.Array(Schema.String),
});
export type ReleaseRecord = typeof ReleaseRecord.Type;

/** The record while it is built: every field writable, the arrays still arrays. */
type ReleaseDraft = { -readonly [K in keyof ReleaseRecord]: ReleaseRecord[K] };
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(ReleaseRecord));
export const encodeReleaseRecord = (
  record: ReleaseRecord,
): Effect.Effect<string, Schema.SchemaError> => encodeJson(record);

export interface ReleaseNow {
  readonly ms: number;
  /** UTC, as the server stores times. */
  readonly iso: string;
  /** The server's local zone, as fixed-time schedules are judged in. */
  readonly local: DateTime.DateTime;
}

/** Now, in the shapes the scheduler and the projections use. */
export const releaseNow: Effect.Effect<ReleaseNow> = Effect.gen(function* () {
  // The zone the scheduler judges fixed-time schedules in: the server's local one.
  const local = yield* DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);
  return {
    ms: DateTime.toEpochMillis(local),
    iso: DateTime.formatIso(DateTime.toUtc(local)),
    local,
  };
});

/** What a choice would touch, read from the home before anything changes. */
export interface ReleaseTargets {
  readonly inFlight: number;
  readonly armed: ReadonlyArray<ArmedItem>;
  /** Queued runs not held yet. */
  readonly unheld: ReadonlyArray<RunItem>;
  readonly overdue: ReadonlyArray<TaskItem>;
  readonly enabled: ReadonlyArray<TaskItem>;
  readonly peerLinks: ReadonlyArray<PeerLinkItem>;
  /** Unsettled effects that start work: restart continuations, and queue retries. */
  readonly continuations: ReadonlyArray<{ effectId: string; threadId: string; type: string }>;
  readonly queueRetries: ReadonlyArray<{ effectId: string; threadId: string; type: string }>;
}

const string = (value: unknown): string => String(value ?? "");

export const readReleaseTargets = (
  database: NodeSqlite.DatabaseSync,
  now: ReleaseNow,
): ReleaseTargets => {
  const inventory: Inventory = readInventory(database, {
    home: "",
    nowMs: now.ms,
    nowIso: now.iso,
  });
  const effects = (types: ReadonlyArray<string>) =>
    database
      .prepare(
        `SELECT effect_id, thread_id, effect_type FROM orchestration_v2_effect_outbox
         WHERE status IN ('pending', 'running') AND effect_type IN (${types.map((type) => `'${type}'`).join(", ")})
         ORDER BY effect_id`,
      )
      .all()
      .map((row) => ({
        effectId: string(row.effect_id),
        threadId: string(row.thread_id),
        type: string(row.effect_type),
      }));
  return {
    inFlight: inventory.runsInFlight.total,
    armed: inventory.armedRecoveries.items,
    unheld: inventory.queuedTurns.items.filter((run) => !run.held),
    overdue: inventory.scheduledTasks.items.filter((task) => task.overdue),
    enabled: inventory.scheduledTasks.items,
    peerLinks: inventory.peerLinks.items,
    continuations: effects(["provider-runtime.continue"]),
    queueRetries: effects(["queue-hold.retry"]),
  };
};

const few = <A>(items: ReadonlyArray<A>, show: (item: A) => string, limit = 5): string => {
  const shown = items.slice(0, limit).map((item) => show(item));
  return items.length > limit
    ? `${shown.join("; ")}; and ${items.length - limit} more`
    : shown.join("; ");
};

/** The next slot of a task's schedule from now, as the scheduler would compute it; null when it has none. */
const nextSlot = (schedule: ScheduledTaskSchedule, now: ReleaseNow): string | null => {
  try {
    const next = nextScheduledRunAt(schedule, now.local);
    return next !== null && Number.isFinite(DateTime.toEpochMillis(next))
      ? DateTime.formatIso(DateTime.toUtc(next))
      : null;
  } catch {
    return null;
  }
};

const parseSchedule = (schedule: string): ScheduledTaskSchedule | null => {
  try {
    return JSON.parse(schedule) as ScheduledTaskSchedule;
  } catch {
    return null;
  }
};

/** What each choice would do, in words, before anything runs. */
export const planRelease = (
  choices: ReleaseChoices,
  targets: ReleaseTargets,
): ReadonlyArray<string> => {
  const lines: Array<string> = [];
  lines.push(
    choices.recoveries === "disarm"
      ? `Armed usage-limit recoveries: ${targets.armed.length} would be disarmed${targets.armed.length === 0 ? "" : ` (${few(targets.armed, (item) => `${JSON.stringify(item.title)}, resets ${item.resetAt}`)})`}; each thread is continued by hand instead.`
      : `Armed usage-limit recoveries: kept; the first live start sends "Continue where you left off." to each of the ${targets.armed.length} whose reset has passed.`,
  );
  lines.push(
    choices.queued === "hold"
      ? `Queued turns: ${targets.unheld.length} would be held for a person${choices.runs === "interrupt" ? " (the shutdown reconciliation below holds them too)" : ""}; resume them in the app.`
      : `Queued turns: kept${choices.runs === "interrupt" ? ", but the shutdown reconciliation below holds them as any shutdown does (choose runs: recover to let them go)" : "; the first live start's recovery holds each of them for a person, as after any restart"}.`,
  );
  lines.push(
    choices.runs === "interrupt"
      ? `Runs in flight: ${targets.inFlight}. The home would start once more in the inert mode and stop, so its own shutdown reconciliation marks them as "Server shut down" and holds their queues; ${targets.continuations.length} pending restart continuation(s) would be cancelled. Nothing resumes by itself; continue a thread by sending a message.`
      : `Runs in flight: kept; the first live start's recovery resumes or cancels each as a restart does, by the project's continue-after-update setting.`,
  );
  if (choices.tasks === "keep") {
    lines.push(
      `Scheduled tasks: kept; the first live start fires each of the ${targets.overdue.length} overdue one(s) within its first ticks.`,
    );
  } else if (choices.tasks === "skip-overdue") {
    lines.push(
      `Scheduled tasks: ${targets.overdue.length} overdue would move to their next slot${targets.overdue.length === 0 ? "" : ` (${few(targets.overdue, (task) => `${JSON.stringify(task.title)}`)})`}; run any by hand.`,
    );
  } else {
    lines.push(
      `Scheduled tasks: ${targets.enabled.length} enabled would be disabled; re-enable them in the app.`,
    );
  }
  lines.push(
    choices.peerLinks === "remove"
      ? `Peer links: ${targets.peerLinks.length} would be removed${targets.peerLinks.length === 0 ? "" : ` (${few(targets.peerLinks, (link) => `${JSON.stringify(link.label)}`)})`}, recorded; re-pair the other machine.`
      : `Peer links: kept; they cannot authenticate until re-paired, since the import carries a new environment identity.`,
  );
  return lines;
};

/**
 * Applies the choices in one transaction and returns the record. `interrupted` says whether the
 * server's shutdown reconciliation already ran (runs: interrupt); the record is read after it.
 */
export const applyRelease = (
  database: NodeSqlite.DatabaseSync,
  choices: ReleaseChoices,
  now: ReleaseNow,
  interrupted: boolean,
): ReleaseRecord => {
  const targets = readReleaseTargets(database, now);
  const recoveriesDisarmed: Array<ArmedItem> = [];
  const queuedHeld: Array<{ runId: string; threadId: string; title: string }> = [];
  const effectsCancelled: Array<{ effectId: string; threadId: string; type: string }> = [];
  const tasksRescheduled: Array<ReleaseRecord["tasksRescheduled"][number]> = [];
  const tasksDisabled: Array<{ taskId: string; title: string }> = [];
  const peerLinksRemoved: Array<PeerLinkItem> = [];
  database.exec("BEGIN IMMEDIATE");
  try {
    if (choices.recoveries === "disarm") {
      disarmLimitRecoveries(database);
      recoveriesDisarmed.push(...targets.armed);
    }
    if (choices.queued === "hold") {
      const held = database
        .prepare(
          `UPDATE orchestration_v2_projection_runs
           SET payload_json = json_set(payload_json, '$.queueHeld', json('true'))
           WHERE status = 'queued' AND NOT (json_valid(payload_json) AND json_extract(payload_json, '$.queueHeld') = 1)
           RETURNING run_id, thread_id`,
        )
        .all();
      const title = database.prepare(
        "SELECT title FROM orchestration_v2_projection_threads WHERE thread_id = ?",
      );
      queuedHeld.push(
        ...held.map((row) => ({
          runId: string(row.run_id),
          threadId: string(row.thread_id),
          title: string(title.get(String(row.thread_id))?.title),
        })),
      );
    }
    const cancelTypes = [
      ...(interrupted ? ["provider-runtime.continue"] : []),
      ...(choices.queued === "hold" ? ["queue-hold.retry"] : []),
    ];
    if (cancelTypes.length > 0) {
      const cancelled = database
        .prepare(
          `UPDATE orchestration_v2_effect_outbox
           SET status = 'cancelled', lease_owner = NULL, completed_at = ?, updated_at = ?, last_error = ?
           WHERE status IN ('pending', 'running') AND effect_type IN (${cancelTypes.map((type) => `'${type}'`).join(", ")})
           RETURNING effect_id, thread_id, effect_type`,
        )
        .all(
          now.iso,
          now.iso,
          "Cancelled by the BD Code cutover's release step: nothing resumes by itself on the first live start.",
        );
      effectsCancelled.push(
        ...cancelled.map((row) => ({
          effectId: string(row.effect_id),
          threadId: string(row.thread_id),
          type: string(row.effect_type),
        })),
      );
    }
    if (choices.tasks === "skip-overdue") {
      const update = database.prepare(
        `UPDATE scheduled_tasks
         SET next_run_at = ?,
             updated_at = ?,
             last_run_status = CASE WHEN last_run_status IS ? AND last_run_error IS ? THEN 'failed' ELSE last_run_status END,
             last_run_error = CASE WHEN last_run_status IS ? AND last_run_error IS ? THEN ? ELSE last_run_error END
         WHERE task_id = ? AND next_run_at IS ? AND last_run_at IS ?`,
      );
      for (const task of targets.overdue) {
        const schedule = parseSchedule(task.schedule);
        if (schedule === null) continue;
        const to = nextSlot(schedule, now);
        const changed = update.run(
          to,
          now.iso,
          task.lastRunStatus,
          task.lastRunError,
          task.lastRunStatus,
          task.lastRunError,
          MISSED_RUN_ERROR,
          task.taskId,
          task.nextRunAt,
          task.lastRunAt,
        );
        if (Number(changed.changes) === 0) continue;
        tasksRescheduled.push({
          taskId: task.taskId,
          title: task.title,
          schedule: task.schedule,
          from: task.nextRunAt,
          to,
          lastRunStatus: task.lastRunStatus,
          lastRunError: task.lastRunError,
        });
      }
    } else if (choices.tasks === "disable") {
      const disabled = database
        .prepare(
          "UPDATE scheduled_tasks SET enabled = 0 WHERE enabled = 1 RETURNING task_id, title",
        )
        .all();
      tasksDisabled.push(
        ...disabled.map((row) => ({ taskId: string(row.task_id), title: string(row.title) })),
      );
    }
    if (choices.peerLinks === "remove") {
      peerLinksRemoved.push(...targets.peerLinks);
      database.exec("DELETE FROM peer_environment_links");
    }
    const record: ReleaseDraft = {
      version: 1,
      at: now.iso,
      choices,
      recoveriesDisarmed,
      queuedHeld,
      effectsCancelled,
      tasksRescheduled,
      tasksDisabled,
      peerLinksRemoved,
      notes: [],
    };
    record.notes = [...notesFor(record)];
    database.exec("COMMIT");
    return record;
  } catch (cause) {
    database.exec("ROLLBACK");
    throw cause;
  }
};

/** What the owner still does by hand after these choices, one line each. */
const notesFor = (record: ReleaseRecord): ReadonlyArray<string> => {
  const notes: Array<string> = [];
  if (record.recoveriesDisarmed.length > 0) {
    notes.push(
      `${record.recoveriesDisarmed.length} thread(s) whose usage-limit recovery was disarmed: open each and send a message when you want it continued (the list is in ${RELEASE_FILE}).`,
    );
  }
  if (record.queuedHeld.length > 0) {
    notes.push(
      `${record.queuedHeld.length} queued turn(s) held for a person: resume the queue, or send a message, in each thread.`,
    );
  }
  if (record.choices.runs === "interrupt") {
    notes.push(
      `Runs in flight were marked as a shutdown leaves them (cancelled with a "Server shut down" notice, or held): continue a thread by sending a message in it.`,
    );
  }
  if (record.tasksRescheduled.some((task) => task.to === null)) {
    notes.push(
      `${record.tasksRescheduled.filter((task) => task.to === null).length} one-time task(s) whose time passed have no next slot and will not run: run one by hand if you still want it.`,
    );
  }
  if (record.tasksDisabled.length > 0) {
    notes.push(
      `${record.tasksDisabled.length} scheduled task(s) were disabled: re-enable them in Scheduled tasks.`,
    );
  }
  if (record.peerLinksRemoved.length > 0) {
    notes.push(
      `${record.peerLinksRemoved.length} peer link(s) were removed, since they cannot authenticate the new environment: re-pair the other machine.`,
    );
  }
  return notes;
};

/** The record as the cutover prints it. */
export const describeRelease = (record: ReleaseRecord): ReadonlyArray<string> => {
  const lines = [
    `Armed usage-limit recoveries: ${record.choices.recoveries === "disarm" ? `${record.recoveriesDisarmed.length} disarmed` : "kept"}.`,
    `Queued turns: ${
      record.choices.queued === "hold"
        ? record.choices.runs === "interrupt"
          ? `held as a shutdown leaves them (${record.queuedHeld.length} more set to held by this step)`
          : `${record.queuedHeld.length} held`
        : `kept${record.choices.runs === "interrupt" ? " (the shutdown reconciliation holds them, as any shutdown does)" : ""}`
    }.`,
    `Runs in flight: ${record.choices.runs === "interrupt" ? "marked as a shutdown leaves them, no restart continuation" : "kept for the first start"}.`,
    `Effects cancelled: ${record.effectsCancelled.length}${record.effectsCancelled.length === 0 ? "" : ` (${[...new Set(record.effectsCancelled.map((effect) => effect.type))].join(", ")})`}.`,
    `Scheduled tasks: ${
      record.choices.tasks === "keep"
        ? "kept"
        : record.choices.tasks === "disable"
          ? `${record.tasksDisabled.length} disabled`
          : `${record.tasksRescheduled.length} moved to their next slot`
    }.`,
    `Peer links: ${record.choices.peerLinks === "remove" ? `${record.peerLinksRemoved.length} removed` : "kept"}.`,
  ];
  for (const task of record.tasksRescheduled) {
    lines.push(`  ${JSON.stringify(task.title)}: ${task.from} -> ${task.to ?? "no next slot"}`);
  }
  if (record.notes.length > 0) lines.push("Left for you to do by hand:");
  for (const note of record.notes) lines.push(`  ${note}`);
  return lines;
};
