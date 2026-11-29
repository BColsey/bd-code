import { ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import { TestClock } from "effect/testing";

import * as TextGenerationRetry from "./TextGenerationRetry.ts";

const instanceId = ProviderInstanceId.make("text-generator");

const rateLimitError = (detail = "The model API failed") =>
  new TextGenerationError({
    operation: "generateThreadTitle",
    detail,
    cause: new Error("HTTP 429: rate limit reached"),
  });

const authError = new TextGenerationError({
  operation: "generateThreadTitle",
  detail: "The API key was rejected",
});

const captureWarnings = () => {
  const warnings: Array<unknown> = [];
  const logger = Logger.make(({ message }) => {
    warnings.push(message);
  });
  return { warnings, logger };
};

describe("TextGenerationRetry", () => {
  it.effect("waits one second and then two seconds before a successful retry", () => {
    let calls = 0;
    const effect: Effect.Effect<string, TextGenerationError> = Effect.suspend(() => {
      calls += 1;
      return calls < 3 ? Effect.fail(rateLimitError()) : Effect.succeed("generated");
    });

    return Effect.gen(function* () {
      const pending = yield* TextGenerationRetry.withRateLimitRetries(instanceId, effect).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      expect(calls).toBe(1);
      yield* TestClock.adjust("1 second");
      expect(calls).toBe(2);
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(pending)).toBe("generated");
      expect(calls).toBe(3);
    });
  });

  it.effect("gives up after two retries and logs one warning", () => {
    const failure = rateLimitError();
    let calls = 0;
    const effect: Effect.Effect<string, TextGenerationError> = Effect.suspend(() => {
      calls += 1;
      return Effect.fail(failure);
    });
    const { warnings, logger } = captureWarnings();

    return Effect.gen(function* () {
      const pending = yield* TextGenerationRetry.withRateLimitRetries(instanceId, effect).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("3 seconds");
      const error = yield* Effect.flip(Fiber.join(pending));
      expect(error).toBe(failure);
      expect(calls).toBe(3);
      expect(warnings).toEqual([
        ["text generation gave up after rate-limit retries", { instanceId, attempts: 3 }],
      ]);
    }).pipe(Effect.withLogger(logger));
  });

  it.effect("passes an authentication error through without waiting", () => {
    let calls = 0;
    const effect: Effect.Effect<string, TextGenerationError> = Effect.suspend(() => {
      calls += 1;
      return Effect.fail(authError);
    });

    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        TextGenerationRetry.withRateLimitRetries(instanceId, effect),
      );
      expect(error).toBe(authError);
      expect(calls).toBe(1);
    });
  });

  it.effect("uses the two-attempt backoff even when the provider includes a reset time", () => {
    const failure = rateLimitError("HTTP 429: reset after 5m");
    let calls = 0;
    const effect: Effect.Effect<string, TextGenerationError> = Effect.suspend(() => {
      calls += 1;
      return Effect.fail(failure);
    });
    const { warnings, logger } = captureWarnings();

    return Effect.gen(function* () {
      const pending = yield* TextGenerationRetry.withRateLimitRetries(instanceId, effect).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("3 seconds");
      expect(yield* Effect.flip(Fiber.join(pending))).toBe(failure);
      expect(calls).toBe(3);
      expect(warnings).toHaveLength(1);
    }).pipe(Effect.withLogger(logger));
  });

  it.effect("is transparent to a successful call", () =>
    Effect.gen(function* () {
      expect(
        yield* TextGenerationRetry.withRateLimitRetries(instanceId, Effect.succeed("generated")),
      ).toBe("generated");
    }),
  );
});
