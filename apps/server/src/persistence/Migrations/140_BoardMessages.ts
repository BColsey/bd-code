import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The worker message board (bd/specs/board.md). Its own tables: the event log is pruned to a
// replay window, and the board keeps its history. Idempotent, since merges renumber this file.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One row per poster. author_key holds the credential's thread or sign-in session and never
  // leaves the server; worker_id is what clients see.
  yield* sql`
    CREATE TABLE IF NOT EXISTS board_workers (
      worker_id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      thread_id TEXT,
      provider_instance_id TEXT,
      message_count INTEGER NOT NULL DEFAULT 0,
      last_sequence INTEGER NOT NULL DEFAULT 0,
      last_posted_at TEXT NOT NULL
    )
  `;
  // Append-only. AUTOINCREMENT never reuses a sequence, so paging cursors stay valid.
  yield* sql`
    CREATE TABLE IF NOT EXISTS board_messages (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      worker_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      posted_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS board_channels (
      channel TEXT PRIMARY KEY,
      message_count INTEGER NOT NULL DEFAULT 0,
      last_sequence INTEGER NOT NULL DEFAULT 0,
      last_posted_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS board_messages_channel ON board_messages (channel, sequence)
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS board_messages_posted_at ON board_messages (posted_at)`;
  yield* sql`CREATE INDEX IF NOT EXISTS board_workers_recent ON board_workers (last_sequence)`;
  yield* sql`CREATE INDEX IF NOT EXISTS board_channels_recent ON board_channels (last_sequence)`;
});
