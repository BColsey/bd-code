import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as Credentials from "./credentials.ts";

describe("PushCredentials", () => {
  it.effect("has nothing stored until J9, so nothing can be sent", () =>
    Effect.gen(function* () {
      const credentials = yield* Credentials.PushCredentials;
      expect(yield* credentials.apns).toBeNull();
      expect(yield* credentials.fcm).toBeNull();
    }).pipe(Effect.provide(Credentials.layer)),
  );
});
