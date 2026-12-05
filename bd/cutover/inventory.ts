/**
 * What a BD Code home holds that its first live start would act on (bd/specs/rehearsal-isolation.md,
 * section 5), read from its database after the import and the one inert start. The cutover prints
 * the first few of each and writes the whole of it under the home's cutover/ folder; nothing here
 * changes a row. Plain Schema and node:sqlite, so the CLI and the tests read it alike.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
// @effect-diagnostics nodeBuiltinImport:off -- the home is read with node:sqlite, read-only, as `bdcode import` reads the source
import * as NodeSqlite from "node:sqlite";

import { tableExists } from "./snapshot.ts";

/** Under the home: the full inventory, for the owner and for the release record. */
export const INVENTORY_FILE = "cutover/inventory.json";

const ThreadRef = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  projectId: Schema.String,
  projectTitle: Schema.NullOr(Schema.String),
});

export const RunItem = Schema.Struct({
  ...ThreadRef.fields,
  runId: Schema.String,
  ordinal: Schema.Number,
  status: Schema.String,
  held: Schema.Boolean,
});
export type RunItem = typeof RunItem.Type;

export const ArmedItem = Schema.Struct({
  ...ThreadRef.fields,
  resetAt: Schema.String,
  pastReset: Schema.Boolean,
});
export type ArmedItem = typeof ArmedItem.Type;

export const TaskItem = Schema.Struct({
  taskId: Schema.String,
  title: Schema.String,
  /** The stored schedule, as JSON text. */
  schedule: Schema.String,
  nextRunAt: Schema.NullOr(Schema.String),
  lastRunAt: Schema.NullOr(Schema.String),
  lastRunStatus: Schema.String,
  lastRunError: Schema.NullOr(Schema.String),
  /** Due, as the scheduler lists due tasks: its next run passed and no run is recorded as running. */
  overdue: Schema.Boolean,
});
export type TaskItem = typeof TaskItem.Type;

export const PeerLinkItem = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  urls: Schema.Array(Schema.String),
  access: Schema.String,
  linkedAt: Schema.String,
  expiresAt: Schema.NullOr(Schema.String),
});
export type PeerLinkItem = typeof PeerLinkItem.Type;

const EffectCount = Schema.Struct({
  type: Schema.String,
  status: Schema.String,
  count: Schema.Number,
});

export const Inventory = Schema.Struct({
  version: Schema.Literal(1),
  /** When the inventory was read. */
  at: Schema.String,
  home: Schema.String,
  runsInFlight: Schema.Struct({
    total: Schema.Number,
    byStatus: Schema.Record(Schema.String, Schema.Number),
    items: Schema.Array(RunItem),
  }),
  queuedTurns: Schema.Struct({
    total: Schema.Number,
    held: Schema.Number,
    items: Schema.Array(RunItem),
  }),
  armedRecoveries: Schema.Struct({
    total: Schema.Number,
    pastReset: Schema.Number,
    items: Schema.Array(ArmedItem),
  }),
  scheduledTasks: Schema.Struct({
    enabled: Schema.Number,
    overdue: Schema.Number,
    /** Rows whose last run is recorded as running: the service resets them at its first start. */
    stuckRunning: Schema.Number,
    items: Schema.Array(TaskItem),
  }),
  pullRequestWatches: Schema.Struct({
    threadsWithWatch: Schema.Number,
    links: Schema.Number,
  }),
  peerLinks: Schema.Struct({ total: Schema.Number, items: Schema.Array(PeerLinkItem) }),
  /** Unsettled outbox effects by type and status: each re-executes on the first live start. */
  pendingEffects: Schema.Array(EffectCount),
});
export type Inventory = typeof Inventory.Type;

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Inventory));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Inventory));
export const decodeInventory = (contents: string): Effect.Effect<Inventory, Schema.SchemaError> =>
  decodeJson(contents);
export const encodeInventory = (inventory: Inventory): Effect.Effect<string, Schema.SchemaError> =>
  encodeJson(inventory);

const RUN_STATUSES = ["preparing", "starting", "running", "waiting"] as const;

const string = (value: unknown): string => String(value ?? "");

/** Reads the inventory from a database the caller opened; read-only is all it needs. */
export const readInventory = (
  database: NodeSqlite.DatabaseSync,
  input: {
    readonly home: string;
    /** Now, as the scheduler judges due tasks by it, and as the record names it. */
    readonly nowMs: number;
    readonly nowIso: string;
  },
): Inventory => {
  const at = input.nowIso;
  const threadJoin = `
    LEFT JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
    LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
  `;
  const runItem = (row: Record<string, unknown>): RunItem => ({
    threadId: string(row.thread_id),
    title: string(row.thread_title),
    projectId: string(row.project_id),
    projectTitle:
      row.project_title === null || row.project_title === undefined
        ? null
        : string(row.project_title),
    runId: string(row.run_id),
    ordinal: Number(row.ordinal),
    status: string(row.status),
    held: Number(row.held) === 1,
  });
  const runs = (where: string): Array<RunItem> =>
    database
      .prepare(
        `SELECT run.run_id, run.thread_id, run.ordinal, run.status, json_extract(run.payload_json, '$.queueHeld') AS held,
           thread.title AS thread_title, thread.project_id, project.title AS project_title
         FROM orchestration_v2_projection_runs AS run ${threadJoin}
         WHERE run.${where} ORDER BY run.requested_at, run.run_id`,
      )
      .all()
      .map((row) => runItem(row as Record<string, unknown>));
  const inFlight = runs(`status IN (${RUN_STATUSES.map((status) => `'${status}'`).join(", ")})`);
  const byStatus: Record<string, number> = {};
  for (const run of inFlight) byStatus[run.status] = (byStatus[run.status] ?? 0) + 1;
  const queued = runs("status = 'queued'");

  const armed = (
    database
      .prepare(
        `SELECT thread.thread_id, thread.title, thread.project_id, project.title AS project_title,
           json_extract(thread.payload_json, '$.limitRecovery.resetAt') AS reset_at
         FROM orchestration_v2_projection_threads AS thread
         LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
         WHERE json_valid(thread.payload_json) AND json_extract(thread.payload_json, '$.limitRecovery.autoResume') = 1
         ORDER BY thread.thread_id`,
      )
      .all() as unknown as Array<Record<string, unknown>>
  ).map((row): ArmedItem => ({
    threadId: string(row.thread_id),
    title: string(row.title),
    projectId: string(row.project_id),
    projectTitle:
      row.project_title === null || row.project_title === undefined
        ? null
        : string(row.project_title),
    resetAt: string(row.reset_at),
    pastReset: Date.parse(string(row.reset_at)) <= input.nowMs,
  }));

  const taskItem = (row: Record<string, unknown>, enabled: boolean): TaskItem => {
    const nextRunAt =
      row.next_run_at === null || row.next_run_at === undefined ? null : string(row.next_run_at);
    const lastRunStatus = string(row.last_run_status);
    return {
      taskId: string(row.task_id),
      title: string(row.title),
      schedule: string(row.schedule_json),
      nextRunAt,
      lastRunAt:
        row.last_run_at === null || row.last_run_at === undefined ? null : string(row.last_run_at),
      lastRunStatus,
      lastRunError:
        row.last_run_error === null || row.last_run_error === undefined
          ? null
          : string(row.last_run_error),
      overdue:
        enabled &&
        nextRunAt !== null &&
        Date.parse(nextRunAt) <= input.nowMs &&
        lastRunStatus !== "running" &&
        Number.isFinite(Date.parse(nextRunAt)),
    };
  };
  const taskQuery = (where: string) =>
    (
      database
        .prepare(
          `SELECT * FROM scheduled_tasks WHERE ${where} ORDER BY next_run_at IS NULL, next_run_at, task_id`,
        )
        .all() as unknown as Array<Record<string, unknown>>
    ).map((row) => taskItem(row, Number(row.enabled) === 1));
  const enabledTasks = taskQuery("enabled = 1");
  const stuckRunning = taskQuery("last_run_status = 'running'");

  const count = (sql: string): number => {
    try {
      return Number(database.prepare(sql).get()?.count);
    } catch {
      return 0;
    }
  };
  const links = tableExists(database, "projection_thread_pull_requests")
    ? count("SELECT COUNT(*) AS count FROM projection_thread_pull_requests")
    : 0;
  const peerLinks = (
    tableExists(database, "peer_environment_links")
      ? (database
          .prepare(
            "SELECT environment_id, label, urls_json, access, linked_at, expires_at FROM peer_environment_links ORDER BY environment_id",
          )
          .all() as unknown as Array<Record<string, unknown>>)
      : []
  ).map((row) => ({
    environmentId: string(row.environment_id),
    label: string(row.label),
    urls: parseUrls(row.urls_json),
    access: string(row.access),
    linkedAt: string(row.linked_at),
    expiresAt:
      row.expires_at === null || row.expires_at === undefined ? null : string(row.expires_at),
  }));
  const pendingEffects = tableExists(database, "orchestration_v2_effect_outbox")
    ? (
        database
          .prepare(
            "SELECT effect_type, status, COUNT(*) AS count FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running') GROUP BY effect_type, status ORDER BY effect_type, status",
          )
          .all() as unknown as Array<Record<string, unknown>>
      ).map((row) => ({
        type: string(row.effect_type),
        status: string(row.status),
        count: Number(row.count),
      }))
    : [];

  return {
    version: 1,
    at,
    home: input.home,
    runsInFlight: { total: inFlight.length, byStatus, items: inFlight },
    queuedTurns: {
      total: queued.length,
      held: queued.filter((run) => run.held).length,
      items: queued,
    },
    armedRecoveries: {
      total: armed.length,
      pastReset: armed.filter((item) => item.pastReset).length,
      items: armed,
    },
    scheduledTasks: {
      enabled: enabledTasks.length,
      overdue: enabledTasks.filter((task) => task.overdue).length,
      stuckRunning: stuckRunning.length,
      items: enabledTasks,
    },
    pullRequestWatches: {
      threadsWithWatch: count(
        "SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads AS thread WHERE json_valid(thread.payload_json) AND json_type(thread.payload_json, '$.pullRequests') = 'array' AND EXISTS (SELECT 1 FROM json_each(thread.payload_json, '$.pullRequests') AS link WHERE json_type(link.value, '$.watch') IS NOT NULL)",
      ),
      links,
    },
    peerLinks: { total: peerLinks.length, items: peerLinks },
    pendingEffects,
  };
};

const parseUrls = (value: unknown): Array<string> => {
  try {
    const parsed: unknown = JSON.parse(string(value));
    return Array.isArray(parsed) ? parsed.map(string) : [];
  } catch {
    return [];
  }
};

const where = (projectTitle: string | null, projectId: string) => `in ${projectTitle ?? projectId}`;

/** The first `limit` of a list on one line, and how many more there are. */
const few = <A>(items: ReadonlyArray<A>, limit: number, show: (item: A) => string): string => {
  const shown = items.slice(0, limit).map(show);
  return items.length > limit
    ? `${shown.join("; ")}; and ${items.length - limit} more`
    : shown.join("; ");
};

/** The inventory as the cutover prints it; the file under the home has every item. */
export const describeInventory = (inventory: Inventory, limit = 5): ReadonlyArray<string> => {
  const run = (item: RunItem) =>
    `${JSON.stringify(item.title)} ${where(item.projectTitle, item.projectId)} (#${item.ordinal} ${item.status}${item.held ? ", held" : ""})`;
  const lines = [
    `Runs in flight: ${inventory.runsInFlight.total}${
      Object.keys(inventory.runsInFlight.byStatus).length === 0
        ? ""
        : ` (${Object.entries(inventory.runsInFlight.byStatus)
            .map(([status, count]) => `${count} ${status}`)
            .join(", ")})`
    }.`,
  ];
  if (inventory.runsInFlight.total > 0)
    lines.push(`  ${few(inventory.runsInFlight.items, limit, run)}`);
  lines.push(
    `Queued turns: ${inventory.queuedTurns.total}, of which ${inventory.queuedTurns.held} already held for a person.`,
  );
  if (inventory.queuedTurns.total > 0)
    lines.push(`  ${few(inventory.queuedTurns.items, limit, run)}`);
  lines.push(
    `Armed usage-limit recoveries: ${inventory.armedRecoveries.total}, ${inventory.armedRecoveries.pastReset} past their reset.`,
  );
  if (inventory.armedRecoveries.total > 0) {
    lines.push(
      `  ${few(inventory.armedRecoveries.items, limit, (item) => `${JSON.stringify(item.title)} ${where(item.projectTitle, item.projectId)} (resets ${item.resetAt}${item.pastReset ? ", passed" : ""}))`)}`,
    );
  }
  lines.push(
    `Scheduled tasks: ${inventory.scheduledTasks.enabled} enabled, ${inventory.scheduledTasks.overdue} overdue, ${inventory.scheduledTasks.stuckRunning} recorded as mid-run.`,
  );
  if (inventory.scheduledTasks.enabled > 0) {
    lines.push(
      `  ${few(inventory.scheduledTasks.items, limit, (task) => `${JSON.stringify(task.title)}: next ${task.nextRunAt ?? "none"}${task.overdue ? " (overdue)" : ""}, ${task.lastRunStatus}`)}`,
    );
  }
  lines.push(
    `Pull request watches: ${inventory.pullRequestWatches.threadsWithWatch} threads with a watch, ${inventory.pullRequestWatches.links} links.`,
  );
  lines.push(`Peer links: ${inventory.peerLinks.total}.`);
  if (inventory.peerLinks.total > 0) {
    lines.push(
      `  ${few(inventory.peerLinks.items, limit, (link) => `${JSON.stringify(link.label)} (${link.environmentId}, ${link.access}; ${link.urls.join(", ") ?? "no url"})`)}`,
    );
  }
  lines.push(
    `Pending effects, re-run by the first live start: ${inventory.pendingEffects.length === 0 ? "none" : inventory.pendingEffects.map((effect) => `${effect.count} ${effect.type} (${effect.status})`).join(", ")}.`,
  );
  return lines;
};
