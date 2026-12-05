import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import snapshot from "./skillSnapshot.json" with { type: "json" };

export type SkillStatus = "same" | "missing" | "differs" | "unverifiable";

export const COORDINATOR_SKILL = "bd-coordinator";

/**
 * Our reviewed copy, inlined into the server build. `bd/hermes/snapshot.ts` writes it from
 * `bd/hermes/skills/bd-coordinator/SKILL.md`, which a packaged server does not ship.
 */
export const reviewedSkillText: string = snapshot.text;

const normalize = (text: string) => text.replace(/\r\n/gu, "\n").trimEnd();

/** Hermes can rewrite its own skills, so any change from our copy is reported. */
export const compareSkill = (ours: string | null, installed: string | null): SkillStatus => {
  if (ours === null) return "unverifiable";
  if (installed === null) return "missing";
  return normalize(ours) === normalize(installed) ? "same" : "differs";
};

/** Compares the profile's installed skill with the bundled copy. Reads only; a missing file is a result. */
export const checkSkill = Effect.fn("HermesSkill.check")(function* (profilePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const installedPath = path.join(profilePath, "skills", COORDINATOR_SKILL, "SKILL.md");
  const installed = yield* fileSystem
    .readFileString(installedPath)
    .pipe(Effect.orElseSucceed(() => null));
  return { status: compareSkill(reviewedSkillText, installed), installedPath };
});
