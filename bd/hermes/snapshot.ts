import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

/**
 * Bundles the reviewed skill for the server: `bd/hermes/skillSnapshot.json` is `SKILL.md` as a module
 * the build inlines, so a packaged server compares without shipping `bd/`. The skill's name is a
 * path here, not an import: `skillCheck.ts` reads the snapshot this writes.
 */

const SKILL = "bd-coordinator";

class SnapshotProblem extends Schema.TaggedError<SnapshotProblem>()("SnapshotProblem", {
  message: Schema.String,
}) {}

type SnapshotContext = FileSystem.FileSystem | Path.Path;
type SnapshotError = SnapshotProblem | PlatformError.PlatformError;

const RepositoryRoot = Effect.map(Path.Path, (path) =>
  path.resolve(import.meta.dirname, "..", ".."),
);

const resolveFromRoot = (segments: ReadonlyArray<string>) =>
  Effect.flatMap(RepositoryRoot, (root) =>
    Effect.map(Path.Path, (path) => path.join(root, ...segments)),
  );

const skillPath = resolveFromRoot(["bd/hermes/skills", SKILL, "SKILL.md"]);
const snapshotPath = resolveFromRoot(["bd/hermes/skillSnapshot.json"]);

const readFile = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(file));

/** The snapshot file's exact text for a skill text, so a test can compare without running this. */
export const renderSnapshot = (text: string) =>
  `${JSON.stringify({ skill: SKILL, text }, null, 2)}\n`;

const snapshot = Effect.fn("bd.hermes.snapshot")(function* (
  check: boolean,
): Effect.fn.Return<void, SnapshotError, SnapshotContext> {
  const expected = renderSnapshot(yield* Effect.flatMap(skillPath, readFile));
  const target = yield* snapshotPath;
  const fs = yield* FileSystem.FileSystem;
  if (check) {
    const current = yield* fs.readFileString(target).pipe(Effect.orElseSucceed(() => null));
    if (current !== expected) {
      return yield* new SnapshotProblem({
        message:
          "bd/hermes/skillSnapshot.json is out of date with bd/hermes/skills/bd-coordinator/SKILL.md. Run: node bd/hermes/snapshot.ts",
      });
    }
    return;
  }
  yield* fs.writeFileString(target, expected);
});

const command = Command.make(
  "snapshot",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Exit with an error if the snapshot is out of date; write nothing."),
      Flag.withDefault(false),
    ),
  },
  ({ check }) => snapshot(check),
).pipe(
  Command.withDescription(
    "Write bd/hermes/skillSnapshot.json from the reviewed coordinator skill. Safe to run more than once.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
