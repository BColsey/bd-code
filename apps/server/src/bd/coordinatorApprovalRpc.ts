import {
  type CoordinatorDecideMergeInput,
  CoordinatorMergeApprovalError,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { type ApprovalRow, approvalOf, CoordinatorPolicy } from "./CoordinatorPolicy.ts";

/**
 * The only writer of a merge decision, reached only from the app's WebSocket RPC, which an MCP
 * session cannot use. `CoordinatorPolicy.test.ts` keeps every other importer out.
 */
export const decideMerge = Effect.fn("CoordinatorApprovals.decide")(
  function* (input: CoordinatorDecideMergeInput) {
    const sql = yield* SqlClient.SqlClient;
    const decidedAt = DateTime.formatIso(yield* DateTime.now);
    const status = input.decision === "approve" ? "approved" : "declined";
    // Declining also takes back an approval the coordinator has not used yet.
    const rows = yield* sql<ApprovalRow>`
      UPDATE bd_merge_approvals SET status = ${status}, decided_at = ${decidedAt}
      WHERE approval_id = ${input.approvalId}
        AND (status = 'pending' OR (status = 'approved' AND ${status} = 'declined'))
      RETURNING *
    `;
    const row = rows[0];
    if (row === undefined)
      return yield* new CoordinatorMergeApprovalError({
        message: "This merge was already decided or used.",
      });
    return approvalOf(row);
  },
  Effect.catchTags({
    SqlError: () =>
      Effect.fail(new CoordinatorMergeApprovalError({ message: "BD Code could not save it." })),
  }),
);

/** The app's coordinator RPCs, spread into the WebSocket handlers in `ws.ts`. */
export const handlers = Effect.gen(function* () {
  const policy = yield* CoordinatorPolicy;
  const sql = yield* SqlClient.SqlClient;
  return {
    [WS_METHODS.bdCoordinatorThreadStatus]: (input: { readonly threadId: ThreadId }) =>
      policy.threadStatus(input.threadId),
    [WS_METHODS.bdCoordinatorDecideMerge]: (input: CoordinatorDecideMergeInput) =>
      decideMerge(input).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
  };
});
