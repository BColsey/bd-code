// @effect-diagnostics nodeBuiltinImport:off - the source check reads the module itself.
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NpmRelease from "./npmRelease.ts";

// Fork (bd/adr/0009): the lookup served the self-update planner and reached npm or the public
// registry. With no self-update it answers every spec with the reason and reaches nothing.

it.effect.each(["latest", "nightly", "1.2.3"])(
  "npm release lookup refuses %s without a dependency to reach anything",
  (spec) =>
    Effect.gen(function* () {
      // `make` requires no runner and no HTTP client, so there is nothing it could reach through.
      const service = yield* NpmRelease.make;
      const error = yield* service.get({ spec }).pipe(Effect.flip);
      expect(error._tag).toBe("ServerNpmReleaseError");
      expect(error.reason).toBe(NpmRelease.NO_SELF_UPDATE_REASON);
      expect(error.reason).toContain("does not update itself");
    }),
);

it("npmRelease imports nothing that can open a connection or run npm", () => {
  const text = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "npmRelease.ts"), "utf8");
  expect(text).not.toContain("effect/http");
  expect(text).not.toContain("registry.npmjs.org");
  expect(text).not.toContain("resolveCommandPath");
  expect(text).not.toContain("ProcessRunner");
});
