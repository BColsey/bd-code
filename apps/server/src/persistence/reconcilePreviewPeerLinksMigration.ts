import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

type MigrationRow = { readonly id: number; readonly name: string };
type Manifest = ReadonlyArray<readonly [id: number, name: string]>;

// T3 Code's 0.0.46 preview recorded PeerLinks as 61, on a schema identical to ids 1-60 here.
// Forgetting that row lets 61-69 run; 70 creates its table only if missing, and 71 adds `fenced`.
function isPreviewPeerLinksHistory(history: ReadonlyArray<MigrationRow>, manifest: Manifest) {
  const expected = new Set([
    ...manifest.filter(([id]) => id <= 60).map(([id, name]) => `${id}_${name}`),
    "61_PeerLinks",
  ]);
  return (
    history.length === expected.size &&
    history.every((row) => expected.has(`${row.id}_${row.name}`))
  );
}

/** The history as startup leaves it after this reconciliation. */
export function reconciledPreviewPeerLinksHistory(
  history: ReadonlyArray<MigrationRow>,
  manifest: Manifest,
): ReadonlyArray<MigrationRow> {
  return isPreviewPeerLinksHistory(history, manifest)
    ? history.filter((row) => row.id !== 61)
    : history;
}

export const reconcilePreviewPeerLinksMigration = Effect.fn("reconcilePreviewPeerLinksMigration")(
  function* (manifest: Manifest) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const tables = yield* sql`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
        `;
        if (tables.length === 0) return;
        const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
          SELECT migration_id, name FROM effect_sql_migrations
        `;
        const history = rows.map((row) => ({ id: row.migration_id, name: row.name }));
        if (!isPreviewPeerLinksHistory(history, manifest)) return;
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = 61 AND name = 'PeerLinks'`;
        yield* Effect.log("Re-running migrations 61-69 skipped by a preview build's 61_PeerLinks");
      }),
    );
  },
);
