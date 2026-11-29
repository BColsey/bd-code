import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

export class ProviderCooldown extends Context.Service<
  ProviderCooldown,
  {
    readonly cool: (input: {
      readonly providerInstanceId: ProviderInstanceId;
      readonly notBefore: DateTime.Utc;
    }) => Effect.Effect<void>;
    readonly until: (
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<DateTime.Utc | undefined>;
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
    return (yield* Ref.get(cooldowns)).get(providerInstanceId);
  });
  return ProviderCooldown.of({ cool, until });
});

export const layer = Layer.effect(ProviderCooldown, make);
