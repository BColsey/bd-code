import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { COORDINATOR_SKILL, checkSkill, compareSkill, reviewedSkillText } from "./skillCheck.ts";
import { renderSnapshot } from "./snapshot.ts";

const here = Effect.succeed(import.meta.dirname);

describe("compareSkill", () => {
  it("ignores line endings and trailing space, and reports any other change", () => {
    assert.strictEqual(compareSkill("a\nb\n", "a\r\nb"), "same");
    assert.strictEqual(compareSkill("a\nb\n", "a\nc\n"), "differs");
    assert.strictEqual(compareSkill("a", null), "missing");
    assert.strictEqual(compareSkill(null, "a"), "unverifiable");
  });
});

it.layer(NodeServices.layer)("checkSkill", (it) => {
  it.effect("compares against the bundled copy, which matches the reviewed file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* here;
      const reviewed = yield* fileSystem.readFileString(
        path.join(dir, "skills", COORDINATOR_SKILL, "SKILL.md"),
      );
      // A packaged server ships only the snapshot, so it must be the reviewed text byte for byte.
      const snapshotFile = yield* fileSystem.readFileString(path.join(dir, "skillSnapshot.json"));
      assert.strictEqual(snapshotFile, renderSnapshot(reviewed));
      assert.strictEqual(reviewedSkillText, reviewed);
    }),
  );

  it.effect("reads the skill under the configured profile, never the real one", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // A stand-in profile in a temporary folder.
      const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "bd-hermes-" });

      const missing = yield* checkSkill(profile);
      assert.strictEqual(missing.status, "missing");
      assert.strictEqual(
        missing.installedPath,
        path.join(profile, "skills/bd-coordinator/SKILL.md"),
      );

      yield* fileSystem.makeDirectory(path.dirname(missing.installedPath), { recursive: true });
      yield* fileSystem.writeFileString(missing.installedPath, reviewedSkillText);
      assert.strictEqual((yield* checkSkill(profile)).status, "same");

      // Hermes can rewrite its own skills; CRLF and a lost trailing newline are not a rewrite.
      yield* fileSystem.writeFileString(
        missing.installedPath,
        reviewedSkillText.replaceAll("\n", "\r\n").trimEnd(),
      );
      assert.strictEqual((yield* checkSkill(profile)).status, "same");

      yield* fileSystem.writeFileString(missing.installedPath, "# Rewritten by Hermes\n");
      assert.strictEqual((yield* checkSkill(profile)).status, "differs");
    }).pipe(Effect.scoped),
  );
});
