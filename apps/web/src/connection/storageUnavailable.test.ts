import { Persistence } from "@t3tools/client-runtime/platform";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { afterEach, vi } from "vite-plus/test";

import * as ConnectionStorage from "./storage";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("unavailable browser connection storage", () => {
  it.effect("surfaces UnknownError without resetting or overwriting the catalog", () =>
    Effect.gen(function* () {
      vi.stubGlobal("window", {});
      const transaction = vi.fn();
      const removeDatabase = vi.fn();
      const open = vi.fn(() => {
        const request = Object.assign(new EventTarget(), {
          result: { transaction },
          error: new DOMException("Backing store failed", "UnknownError"),
        });
        queueMicrotask(() => request.dispatchEvent(new Event("error")));
        return request;
      });
      vi.stubGlobal("indexedDB", { open, deleteDatabase: removeDatabase });

      yield* Effect.gen(function* () {
        const targets = yield* Persistence.ConnectionTargetStore;
        const failure = yield* Effect.flip(targets.list);
        expect(failure).toMatchObject({
          _tag: "ConnectionPersistenceError",
          operation: "list-targets",
        });
        expect(failure.message).toContain("UnknownError");
        expect(open).toHaveBeenCalledTimes(1);
        expect(transaction).not.toHaveBeenCalled();
        expect(removeDatabase).not.toHaveBeenCalled();
      }).pipe(Effect.provide(ConnectionStorage.layer));
    }),
  );
});
