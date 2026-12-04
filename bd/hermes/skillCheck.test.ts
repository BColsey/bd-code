import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { checkSkill, compareSkill } from "./skillCheck.ts";

describe("compareSkill", () => {
  it("ignores line endings and trailing space, and reports any other change", () => {
    assert.strictEqual(compareSkill("a\nb\n", "a\r\nb"), "same");
    assert.strictEqual(compareSkill("a\nb\n", "a\nc\n"), "differs");
    assert.strictEqual(compareSkill("a", null), "missing");
    assert.strictEqual(compareSkill(null, "a"), "unverifiable");
  });
});

it.layer(NodeServices.layer)("checkSkill", (it) => {
  it.effect("reads the skill under the configured profile, never the real one", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const ours = path.join(root, "ours.md");
      yield* fileSystem.writeFileString(ours, "# Coordinator\n");
      const profile = path.join(root, "profile");

      const missing = yield* checkSkill(profile, ours);
      assert.strictEqual(missing.status, "missing");
      assert.strictEqual(
        missing.installedPath,
        path.join(profile, "skills/bd-coordinator/SKILL.md"),
      );

      yield* fileSystem.makeDirectory(path.dirname(missing.installedPath), { recursive: true });
      yield* fileSystem.writeFileString(missing.installedPath, "# Coordinator\n");
      assert.strictEqual((yield* checkSkill(profile, ours)).status, "same");

      yield* fileSystem.writeFileString(missing.installedPath, "# Rewritten by Hermes\n");
      assert.strictEqual((yield* checkSkill(profile, ours)).status, "differs");

      assert.strictEqual(
        (yield* checkSkill(profile, path.join(root, "absent.md"))).status,
        "unverifiable",
      );
    }).pipe(Effect.scoped),
  );
});
