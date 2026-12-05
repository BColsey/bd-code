import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// BD Code's coordinator limits and merge approvals (bd/specs/coordinator-policy.md).
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One row per thread a coordinator tree started; thread_id is null while the start is in flight.
  yield* sql`
    CREATE TABLE IF NOT EXISTS bd_coordinator_threads (
      start_id TEXT PRIMARY KEY,
      tree_key TEXT NOT NULL,
      depth INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      boot_id TEXT NOT NULL,
      thread_id TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS bd_coordinator_threads_tree_idx ON bd_coordinator_threads(tree_key, started_at)`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS bd_coordinator_threads_thread_idx ON bd_coordinator_threads(thread_id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bd_merge_approvals (
      approval_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      number INTEGER NOT NULL,
      url TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      method TEXT,
      stack INTEGER NOT NULL,
      status TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      decided_at TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS bd_merge_approvals_pull_request_idx ON bd_merge_approvals(host, repository, number)`;
  yield* sql`CREATE INDEX IF NOT EXISTS bd_merge_approvals_thread_idx ON bd_merge_approvals(thread_id, status)`;
});
