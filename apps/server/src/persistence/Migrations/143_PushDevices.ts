import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// One phone per signed-in session (bd/specs/relay-and-mobile.md, J6). The row goes with the session
// (`ON DELETE CASCADE`) and the senders read it only while the session is live. The device token is
// a secret: nothing selects it into a log, a span or a client response.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS push_devices (
      session_id TEXT PRIMARY KEY REFERENCES auth_sessions(session_id) ON DELETE CASCADE,
      platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
      device_token TEXT NOT NULL,
      bundle_id TEXT NOT NULL,
      apns_environment TEXT CHECK (apns_environment IN ('sandbox', 'production')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (
        (platform = 'ios' AND apns_environment IS NOT NULL)
        OR (platform = 'android' AND apns_environment IS NULL)
      )
    ) WITHOUT ROWID
  `;
  // A dead token ends every registration that holds it, whichever session made it.
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_push_devices_token ON push_devices(platform, device_token)
  `;
});
