import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

export class ProviderCooldown extends Context.Service<
  ProviderCooldown,
  {
    readonly isEmpty: Effect.Effect<boolean>;
    readonly cool: (input: {
      readonly providerInstanceId: ProviderInstanceId;
      readonly notBefore: DateTime.Utc;
    }) => Effect.Effect<void>;
    readonly until: (
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<DateTime.Utc | undefined>;
    readonly wait: (
      providerInstanceId: ProviderInstanceId,
      budgetEndsAt: DateTime.Utc,
    ) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ProviderCooldown") {}

const make = Effect.gen(function* () {
  const cooldowns = yield* Ref.make(new Map<ProviderInstanceId, DateTime.Utc>());
  const cool = Effect.fn("ProviderCooldown.cool")(function* (input: {
    readonly providerInstanceId: ProviderInstanceId;
    readonly notBefore: DateTime.Utc;
  }) {
    yield* Ref.update(cooldowns, (current) => {
      const existing = current.get(input.providerInstanceId);
      if (
        existing !== undefined &&
        DateTime.toEpochMillis(existing) >= DateTime.toEpochMillis(input.notBefore)
      ) {
        return current;
      }
      return new Map(current).set(input.providerInstanceId, input.notBefore);
    });
  });
  const until = Effect.fn("ProviderCooldown.until")(function* (
    providerInstanceId: ProviderInstanceId,
  ) {
    const now = yield* DateTime.now;
    return yield* Ref.modify(cooldowns, (current) => {
      const deadline = current.get(providerInstanceId);
      if (deadline === undefined || DateTime.toEpochMillis(deadline) > DateTime.toEpochMillis(now))
        return [deadline, current] as const;
      const next = new Map(current);
      next.delete(providerInstanceId);
      return [undefined, next] as const;
    });
  });
  const wait = Effect.fn("ProviderCooldown.wait")(function* (
    providerInstanceId: ProviderInstanceId,
    budgetEndsAt: DateTime.Utc,
  ) {
    for (;;) {
      const deadline = yield* until(providerInstanceId);
      const now = yield* DateTime.now;
      if (
        deadline === undefined ||
        DateTime.toEpochMillis(deadline) > DateTime.toEpochMillis(budgetEndsAt)
      )
        return;
      const remaining = DateTime.toEpochMillis(deadline) - DateTime.toEpochMillis(now);
      if (remaining <= 0) return;
      yield* Effect.sleep(Duration.millis(remaining));
    }
  });
  return ProviderCooldown.of({
    isEmpty: Ref.get(cooldowns).pipe(Effect.map((current) => current.size === 0)),
    cool,
    until,
    wait,
  });
});

export const layer = Layer.effect(ProviderCooldown, make);
