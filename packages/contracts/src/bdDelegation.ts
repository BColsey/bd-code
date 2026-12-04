import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const DelegationKind = Schema.Literals(["assessment", "implementation"]);
export const DelegationAdmission = Schema.Struct({
  kind: DelegationKind,
  state: Schema.Literals(["queued", "admitted"]),
  workspaceKey: Schema.String,
});
const concurrency = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 }));
const budget = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10000 }));
export const DelegationSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  assessmentConcurrency: concurrency.pipe(Schema.withDecodingDefault(Effect.succeed(4))),
  implementationConcurrency: concurrency.pipe(Schema.withDecodingDefault(Effect.succeed(2))),
  assessmentTaskBudget: budget.pipe(Schema.withDecodingDefault(Effect.succeed(128))),
  implementationTaskBudget: budget.pipe(Schema.withDecodingDefault(Effect.succeed(32))),
});
export const DelegationSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  assessmentConcurrency: Schema.optionalKey(concurrency),
  implementationConcurrency: Schema.optionalKey(concurrency),
  assessmentTaskBudget: Schema.optionalKey(budget),
  implementationTaskBudget: Schema.optionalKey(budget),
});
export type DelegationSettings = typeof DelegationSettings.Type;
export type DelegationKind = typeof DelegationKind.Type;
