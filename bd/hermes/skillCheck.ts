import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export type SkillStatus = "same" | "missing" | "differs" | "unverifiable";

export const COORDINATOR_SKILL = "bd-coordinator";

/** Our reviewed copy. A packaged server does not ship `bd/`, so it may be absent there. */
export const ourSkillUrl = new URL(`./skills/${COORDINATOR_SKILL}/SKILL.md`, import.meta.url);

const normalize = (text: string) => text.replace(/\r\n/gu, "\n").trimEnd();

/** Hermes can rewrite its own skills, so any change from our copy is reported. */
export const compareSkill = (ours: string | null, installed: string | null): SkillStatus => {
  if (ours === null) return "unverifiable";
  if (installed === null) return "missing";
  return normalize(ours) === normalize(installed) ? "same" : "differs";
};

/** Compares the profile's installed skill with ours. Reads only; a missing file is a result. */
export const checkSkill = Effect.fn("HermesSkill.check")(function* (
  profilePath: string,
  oursPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const installedPath = path.join(profilePath, "skills", COORDINATOR_SKILL, "SKILL.md");
  const read = (file: string) =>
    fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  const status = compareSkill(yield* read(oursPath), yield* read(installedPath));
  return { status, installedPath };
});
