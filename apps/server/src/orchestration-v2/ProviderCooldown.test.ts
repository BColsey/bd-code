import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import { TestClock } from "effect/testing";

import * as ProviderCooldown from "./ProviderCooldown.ts";

const instanceId = ProviderInstanceId.make("cooling-provider");

it.effect("counts rate limits per instance in the local log", () => {
  const logs: Array<unknown> = [];
  return Effect.gen(function* () {
    const cooldown = yield* ProviderCooldown.ProviderCooldown;
    const now = yield* DateTime.now;
    const other = ProviderInstanceId.make("other-provider");
    yield* cooldown.cool({ providerInstanceId: instanceId, notBefore: now });
    yield* cooldown.cool({ providerInstanceId: instanceId, notBefore: now });
    yield* cooldown.cool({ providerInstanceId: other, notBefore: now });
    assert.deepEqual(logs, [
      ["Provider rate-limited", { providerInstanceId: instanceId, rateLimitCount: 1 }],
      ["Provider rate-limited", { providerInstanceId: instanceId, rateLimitCount: 2 }],
      ["Provider rate-limited", { providerInstanceId: other, rateLimitCount: 1 }],
    ]);
  }).pipe(
    Effect.provide(ProviderCooldown.layer),
    Effect.withLogger(
      Logger.make(({ message }) => {
        logs.push(message);
      }),
    ),
  );
});

it.effect("extends an existing wait when another thread hits the same instance's limit", () =>
  Effect.gen(function* () {
    const cooldown = yield* ProviderCooldown.ProviderCooldown;
    const now = yield* DateTime.now;
    assert.isTrue(yield* cooldown.isEmpty);
    yield* cooldown.cool({
      providerInstanceId: instanceId,
      notBefore: DateTime.add(now, { seconds: 2 }),
    });
    const pending = yield* cooldown
      .wait(instanceId, DateTime.add(now, { seconds: 20 }))
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* cooldown.cool({
      providerInstanceId: instanceId,
      notBefore: DateTime.add(now, { seconds: 10 }),
    });
    yield* TestClock.adjust("2 seconds");
    assert.isUndefined(pending.pollUnsafe());
    yield* TestClock.adjust("8 seconds");
    yield* Fiber.join(pending);
    assert.isUndefined(yield* cooldown.until(instanceId));
    assert.isTrue(yield* cooldown.isEmpty);
  }).pipe(Effect.provide(ProviderCooldown.layer)),
);

it.effect("does not wait beyond the budget or delay a different instance", () =>
  Effect.gen(function* () {
    const cooldown = yield* ProviderCooldown.ProviderCooldown;
    const now = yield* DateTime.now;
    const deadline = DateTime.add(now, { seconds: 10 });
    yield* cooldown.cool({ providerInstanceId: instanceId, notBefore: deadline });
    yield* cooldown.cool({
      providerInstanceId: instanceId,
      notBefore: DateTime.add(now, { seconds: 1 }),
    });
    assert.equal(
      DateTime.toEpochMillis((yield* cooldown.until(instanceId))!),
      DateTime.toEpochMillis(deadline),
    );
    yield* cooldown.wait(instanceId, DateTime.add(now, { seconds: 5 }));
    yield* cooldown.wait(ProviderInstanceId.make("other-provider"), deadline);
  }).pipe(Effect.provide(ProviderCooldown.layer)),
);
