import { ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";
import { classifyRateLimitMessage } from "@t3tools/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_RETRY_SCHEDULE = Schedule.exponential("1 second");

const causeMessages = (cause: unknown): ReadonlyArray<string> => {
  const messages: Array<string> = [];
  const seen = new Set<unknown>();
  let current = cause;
  for (let depth = 0; depth < 8 && current !== null && current !== undefined; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current === "string") {
      messages.push(current);
      break;
    }
    if (typeof current !== "object") break;
    const record = current as Record<string, unknown>;
    for (const field of ["detail", "message", "errorMessage"] as const) {
      const value = record[field];
      if (typeof value === "string") messages.push(value);
    }
    current = record.cause;
  }
  return messages;
};

const isRateLimited = (error: TextGenerationError): boolean =>
  classifyRateLimitMessage([error.detail, ...causeMessages(error.cause)].join("\n")) !== undefined;

export const withRateLimitRetries = Effect.fn("TextGenerationRetry.withRateLimitRetries")(
  function* <A>(instanceId: ProviderInstanceId, effect: Effect.Effect<A, TextGenerationError>) {
    return yield* effect.pipe(
      Effect.retry({
        schedule: RATE_LIMIT_RETRY_SCHEDULE,
        times: RATE_LIMIT_RETRIES,
        while: isRateLimited,
      }),
      Effect.tapError((error) =>
        isRateLimited(error)
          ? Effect.logWarning("text generation gave up after rate-limit retries", {
              instanceId,
              attempts: RATE_LIMIT_RETRIES + 1,
            })
          : Effect.void,
      ),
    );
  },
);
