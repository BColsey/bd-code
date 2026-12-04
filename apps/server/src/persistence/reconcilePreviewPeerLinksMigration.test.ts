import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import PeerLinks from "./Migrations/070_PeerLinks.ts";

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

// Its `.schema` output is byte-identical to the 0.0.46 preview database's.
const seedPreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 60 });
  yield* Migrator.make({})({ loader: Migrator.fromRecord({ "61_PeerLinks": PeerLinks }) });
  yield* sql`
    INSERT INTO peer_environment_links
      (environment_id, secret_name, label, urls_json, access, linked_at, expires_at)
    VALUES
      ('env-x570', 'peer-link-x570', 'X570', '["https://x570.example"]', 'full',
       '2026-11-01T00:00:00.000Z', '2027-11-01T00:00:00.000Z')
  `;
  yield* sql`
    INSERT INTO scheduled_tasks (
      task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
      workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode, created_by,
      creation_source, created_at, updated_at, next_run_at, last_run_status, run_count,
      webhook_token
    )
    VALUES (
      'task-digest', 'Digest', 'Summarise the day', 1,
      '{"type":"interval","everyMs":3600000}', 'project-1', 'thread-1', '{"type":"root"}',
      '{"instanceId":"codex","model":"gpt-5"}', 'full-access', 'default', 'user', 'mcp',
      '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z', '2026-12-05T09:00:00.000Z',
      'succeeded', 7, 'token-1'
    )
  `;
});

describe("preview PeerLinks history", () => {
  it.effect("upgrades a 61_PeerLinks preview history and keeps its links and tasks", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      const [link] = yield* sql`SELECT * FROM peer_environment_links`;
      const [task] = yield* sql`SELECT * FROM scheduled_tasks`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 61),
      );
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);

      const links = yield* sql`SELECT * FROM peer_environment_links`;
      assert.strictEqual(links.length, 1);
      // Links made before the fence must be made again.
      assert.deepStrictEqual(links[0], { ...link, fenced: 0 });
      const tasks = yield* sql`SELECT * FROM scheduled_tasks`;
      assert.strictEqual(tasks.length, 1);
      assert.deepInclude(tasks[0], { ...task, thread_mode: "continue" });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([
    [
      "another migration recorded as 61",
      "UPDATE effect_sql_migrations SET name = 'UnknownFork' WHERE migration_id = 61",
    ],
    [
      "a later migration recorded",
      "INSERT INTO effect_sql_migrations (migration_id, name) VALUES (62, 'ThreadFailureLookupIndex')",
    ],
    [
      "a site-local migration below V2",
      "UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = 30",
    ],
  ] as const)("still refuses a preview history with %s", ([, change]) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql.unsafe(change);
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "61_PullRequestReviewGuides (recorded: ");
      assert.deepStrictEqual(yield* history, before);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'pull_request_review_guides'`,
        [],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("leaves this build's own migration 61 alone", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 61 });

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > 61),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
