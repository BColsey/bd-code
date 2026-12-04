import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import Migration140 from "./140_BoardMessages.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("140_BoardMessages", (it) => {
  it.effect("runs again over existing board rows without touching them", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO board_messages (channel, worker_id, text, posted_at)
        VALUES ('general', 1, 'hello', '2026-12-04T00:00:00.000Z')
      `;
      yield* Migration140;
      yield* Migration140;
      const rows = yield* sql<{ readonly text: string }>`SELECT text FROM board_messages`;
      assert.deepStrictEqual(
        rows.map((row) => row.text),
        ["hello"],
      );
    }),
  );
});
