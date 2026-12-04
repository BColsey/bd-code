import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { NonNegativeInt, ThreadId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** BD Code's limits on a coordinator (bd/specs/coordinator-policy.md). Edit in settings.json. */
export const CoordinatorSettings = Schema.Struct({
  providerInstanceIds: Schema.Array(ProviderInstanceId).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  maxDepth: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(1))),
  maxActiveThreads: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(3))),
  maxThreadsPerHour: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(10))),
  maxTokensPerDay: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(20_000_000))),
  mergeNeedsApproval: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  hermesProfilePath: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type CoordinatorSettings = typeof CoordinatorSettings.Type;

/** The sign-in or thread that started a thread through MCP. Only the server sets it. */
export const ThreadStartedBy = Schema.Struct({
  kind: Schema.Literals(["sign-in", "thread"]),
  id: TrimmedNonEmptyString,
  label: Schema.String,
});
export type ThreadStartedBy = typeof ThreadStartedBy.Type;

export const MergeApprovalStatus = Schema.Literals(["pending", "approved", "declined", "used"]);
export type MergeApprovalStatus = typeof MergeApprovalStatus.Type;

export const MergeApproval = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  host: Schema.String,
  repository: Schema.String,
  number: Schema.Number,
  url: Schema.String,
  headSha: TrimmedNonEmptyString,
  method: Schema.NullOr(Schema.String),
  stack: Schema.Boolean,
  status: MergeApprovalStatus,
  requestedAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type MergeApproval = typeof MergeApproval.Type;

export const CoordinatorSkillCheck = Schema.Struct({
  status: Schema.Literals(["same", "missing", "differs", "unverifiable"]),
  installedPath: Schema.String,
});
export type CoordinatorSkillCheck = typeof CoordinatorSkillCheck.Type;

export const CoordinatorThreadStatusInput = Schema.Struct({ threadId: ThreadId });
export const CoordinatorThreadStatus = Schema.Struct({
  /** Merges from this thread waiting for a person. */
  mergeApprovals: Schema.Array(MergeApproval),
  /** Set for a coordinator thread when the skill check is on. */
  skill: Schema.NullOr(CoordinatorSkillCheck),
});
export type CoordinatorThreadStatus = typeof CoordinatorThreadStatus.Type;

export const CoordinatorDecideMergeInput = Schema.Struct({
  approvalId: TrimmedNonEmptyString,
  decision: Schema.Literals(["approve", "decline"]),
});
export type CoordinatorDecideMergeInput = typeof CoordinatorDecideMergeInput.Type;

export class CoordinatorMergeApprovalError extends Schema.TaggedError<CoordinatorMergeApprovalError>()(
  "CoordinatorMergeApprovalError",
  { message: Schema.String },
) {}

export const BD_COORDINATOR_WS_METHODS = {
  bdCoordinatorThreadStatus: "bd.coordinator.threadStatus",
  bdCoordinatorDecideMerge: "bd.coordinator.decideMerge",
} as const;

export const WsBdCoordinatorThreadStatusRpc = Rpc.make(
  BD_COORDINATOR_WS_METHODS.bdCoordinatorThreadStatus,
  {
    payload: CoordinatorThreadStatusInput,
    success: CoordinatorThreadStatus,
    error: Schema.Union([CoordinatorMergeApprovalError, EnvironmentAuthorizationError]),
  },
);

/** A person's approval or refusal of a coordinator's merge. Nothing an agent calls reaches it. */
export const WsBdCoordinatorDecideMergeRpc = Rpc.make(
  BD_COORDINATOR_WS_METHODS.bdCoordinatorDecideMerge,
  {
    payload: CoordinatorDecideMergeInput,
    success: MergeApproval,
    error: Schema.Union([CoordinatorMergeApprovalError, EnvironmentAuthorizationError]),
  },
);
