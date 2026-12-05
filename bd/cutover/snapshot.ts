/**
 * What `bdcode import` records about the copy it made, and the cutover scripts compare that copy
 * against (bd/specs/rehearsal-isolation.md, section 6). Plain Schema and node:sqlite only: the
 * import is the installed CLI, the scripts run from a bare checkout, and both read this alike.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
// @effect-diagnostics nodeBuiltinImport:off -- the copy and the source are read with node:sqlite, as `bdcode import` reads the source
import * as NodeSqlite from "node:sqlite";

/** Beside the copied database in userdata, like the import's hold file. */
export const IMPORT_SNAPSHOT_FILE = "bd-import-snapshot.json";

/** Tables whose row counts the cutover reports on. */
export const COUNTED_TABLES = {
  projects: "projection_projects",
  threads: "orchestration_v2_projection_threads",
  messages: "orchestration_v2_projection_messages",
  threadItems: "orchestration_v2_projection_turn_items",
  scheduledTasks: "scheduled_tasks",
  sessions: "auth_sessions",
} as const;

export type CountedTable = keyof typeof COUNTED_TABLES;

const AppliedMigration = Schema.Struct({ id: Schema.Number, name: Schema.String });

/** Row counts as one read of a database gives them. */
export const CountSnapshot = Schema.Struct({
  tables: Schema.Struct({
    projects: Schema.NullOr(Schema.Number),
    threads: Schema.NullOr(Schema.Number),
    messages: Schema.NullOr(Schema.Number),
    threadItems: Schema.NullOr(Schema.Number),
    scheduledTasks: Schema.NullOr(Schema.Number),
    sessions: Schema.NullOr(Schema.Number),
  }),
  attachments: Schema.Struct({ messagesWithAttachments: Schema.NullOr(Schema.Number) }),
  scheduledTasks: Schema.Struct({
    total: Schema.NullOr(Schema.Number),
    enabled: Schema.NullOr(Schema.Number),
    enabledWithNextRun: Schema.NullOr(Schema.Number),
  }),
  migrations: Schema.Struct({ applied: Schema.Array(AppliedMigration) }),
});
export type CountSnapshot = typeof CountSnapshot.Type;

/**
 * How the copy was made. `backup`: a live database, copied by SQLite's backup in one step while
 * the counts were read inside the same read transaction, so they are the copy's own.
 * `file-copy`: a closed database, copied as a file and counted as that file.
 */
export const ImportSnapshot = Schema.Struct({
  ...CountSnapshot.fields,
  version: Schema.Literal(1),
  method: Schema.Literals(["backup", "file-copy"]),
  /** The database that was copied. */
  source: Schema.String,
  /** When the copy's read transaction began, or when the file copy started. */
  asOf: Schema.String,
  copied: Schema.Struct({ bytes: Schema.Number, millis: Schema.Number }),
});
export type ImportSnapshot = typeof ImportSnapshot.Type;

const SnapshotJson = Schema.fromJsonString(ImportSnapshot);
const decodeSnapshot = Schema.decodeEffect(SnapshotJson);
const encodeSnapshot = Schema.encodeEffect(SnapshotJson);

export const decodeImportSnapshot = (
  contents: string,
): Effect.Effect<ImportSnapshot, Schema.SchemaError> => decodeSnapshot(contents);

export const encodeImportSnapshot = (
  snapshot: ImportSnapshot,
): Effect.Effect<string, Schema.SchemaError> => encodeSnapshot(snapshot);

export const tableExists = (database: NodeSqlite.DatabaseSync, table: string): boolean =>
  database
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) !== undefined;

/** Row count of a table the schema names here, or null when the database has no such table. */
export const countRows = (database: NodeSqlite.DatabaseSync, table: string): number | null =>
  tableExists(database, table)
    ? Number(database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count)
    : null;

const scalar = (database: NodeSqlite.DatabaseSync, sql: string): number | null => {
  try {
    return Number(database.prepare(sql).get()?.count);
  } catch {
    return null;
  }
};

export const appliedMigrations = (
  database: NodeSqlite.DatabaseSync,
): Array<{ id: number; name: string }> =>
  tableExists(database, "effect_sql_migrations")
    ? database
        .prepare("SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id")
        .all()
        .map((row) => ({ id: Number(row.migration_id), name: String(row.name) }))
    : [];

/** Counts what the cutover reports on, in the caller's connection: inside its read transaction when it has one. */
export const countSnapshot = (database: NodeSqlite.DatabaseSync): CountSnapshot => {
  const tables = {
    projects: countRows(database, COUNTED_TABLES.projects),
    threads: countRows(database, COUNTED_TABLES.threads),
    messages: countRows(database, COUNTED_TABLES.messages),
    threadItems: countRows(database, COUNTED_TABLES.threadItems),
    scheduledTasks: countRows(database, COUNTED_TABLES.scheduledTasks),
    sessions: countRows(database, COUNTED_TABLES.sessions),
  };
  return {
    tables,
    attachments: {
      messagesWithAttachments: scalar(
        database,
        "SELECT COUNT(*) AS count FROM projection_thread_messages WHERE attachments_json IS NOT NULL AND attachments_json NOT IN ('[]', '')",
      ),
    },
    scheduledTasks: {
      total: tables.scheduledTasks,
      enabled: scalar(database, "SELECT COUNT(*) AS count FROM scheduled_tasks WHERE enabled = 1"),
      enabledWithNextRun: scalar(
        database,
        "SELECT COUNT(*) AS count FROM scheduled_tasks WHERE enabled = 1 AND next_run_at IS NOT NULL",
      ),
    },
    migrations: { applied: appliedMigrations(database) },
  };
};

export const latestMigration = (snapshot: CountSnapshot): { id: number; name: string } =>
  snapshot.migrations.applied.at(-1) ?? { id: 0, name: "none" };

export const migrationLabel = (migration: { id: number; name: string }) =>
  `${migration.id}_${migration.name}`;

/** The migrations `after` has that `before` does not, by id and name (a re-run id has a new name). */
export const migrationsBetween = (
  before: CountSnapshot,
  after: CountSnapshot,
): ReadonlyArray<{ id: number; name: string }> => {
  const known = new Set(
    before.migrations.applied.map((migration) => `${migration.id}:${migration.name}`),
  );
  return after.migrations.applied.filter(
    (migration) => !known.has(`${migration.id}:${migration.name}`),
  );
};

/** The counted tables a migration's source mentions, by their SQL names. */
export const mentionedTables = (source: string): ReadonlyArray<CountedTable> =>
  (Object.keys(COUNTED_TABLES) as Array<CountedTable>).filter((key) =>
    source.includes(COUNTED_TABLES[key]),
  );

/** The row counts compared: the tables and the messages with attachments. Which tasks are enabled is reported, not compared: the neutraliser changes it by design. */
const countKey = (snapshot: CountSnapshot) => ({
  ...snapshot.tables,
  "messages with attachments": snapshot.attachments.messagesWithAttachments,
});

/** What differs between two counts' rows, one line per difference, named by what was counted. */
export const differences = (
  expected: CountSnapshot,
  actual: CountSnapshot,
): ReadonlyArray<string> => {
  const left = countKey(expected);
  const right = countKey(actual);
  return (Object.keys(left) as Array<keyof typeof left>).flatMap((key) =>
    left[key] === right[key] ? [] : [`${key}: ${left[key] ?? "n/a"} -> ${right[key] ?? "n/a"}`],
  );
};

/** The row counts on one line. */
export const describeCounts = (snapshot: CountSnapshot): string =>
  (Object.keys(snapshot.tables) as Array<CountedTable>)
    .map((table) => `${COUNTED_LABELS[table]} ${snapshot.tables[table] ?? "n/a"}`)
    .join(", ") +
  `; messages with attachments ${snapshot.attachments.messagesWithAttachments ?? "n/a"}`;

const COUNTED_LABELS: Record<CountedTable, string> = {
  projects: "projects",
  threads: "threads",
  messages: "messages",
  threadItems: "thread items",
  scheduledTasks: "scheduled tasks",
  sessions: "sessions",
};
