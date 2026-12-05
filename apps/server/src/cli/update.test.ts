// @effect-diagnostics nodeBuiltinImport:off - the source check reads the module itself.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { Command } from "effect/cli";

import { NO_SELF_UPDATE_REASON, updateCommand } from "./update.ts";

const run = (args: ReadonlyArray<string>) =>
  Command.runWith(updateCommand, { version: "0.0.0-test" })(args).pipe(
    Effect.provide(NodeServices.layer),
  );

// Fork (bd/adr/0009): `bdcode update` explains how to install a release by hand and exits
// non-zero. It needs no HTTP client, launcher or process runner, so there is nothing it could
// download through.

it.effect("bdcode update fails with the reason and downloads nothing", () =>
  Effect.gen(function* () {
    const error = yield* run([]).pipe(Effect.flip);
    expect(error).toMatchObject({ _tag: "CliUpdateError", reason: NO_SELF_UPDATE_REASON });
  }),
);

it.effect("the arguments it once took are now unknown, so no script can trigger a download", () =>
  Effect.gen(function* () {
    for (const args of [
      ["1.2.3"],
      ["--channel", "nightly"],
      ["--channel", "stable", "--allow-downgrade", "99.0.0", "--yes"],
    ]) {
      const error = yield* run(args).pipe(Effect.flip);
      expect(error._tag).not.toBe("CliUpdateError");
    }
  }),
);

it("says how to install a release by hand and names no download", () => {
  expect(NO_SELF_UPDATE_REASON).toContain("BD Code does not update itself");
  expect(NO_SELF_UPDATE_REASON).toContain("scripts/install.sh");
  expect(NO_SELF_UPDATE_REASON).not.toMatch(/https?:\/\//);
  const text = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "update.ts"), "utf8");
  expect(text).not.toContain("effect/http");
  expect(text).not.toContain("ensurePinnedRuntimeInstalled");
  expect(text).not.toContain("cliRelease");
});
