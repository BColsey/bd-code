// bd/specs/no-upstream-names.md section 3.3 item 2: a project that still has only its upstream
// project file keeps its settings. BD Code reads that file, never writes it.
import {
  BD_PROJECT_FILE_NAME,
  type ProjectReadFileInput,
  type ProjectReadFileResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";

export const LEGACY_PROJECT_FILE_NAME = "t3.json";

const noted = new Set<string>();

const noteLegacyRead = (legacyPath: string) =>
  Effect.suspend(() => {
    if (noted.has(legacyPath)) return Effect.void;
    noted.add(legacyPath);
    return Effect.logInfo(
      `${BD_PROJECT_FILE_NAME} is absent, so BD Code reads ${legacyPath} instead; rename it to ${BD_PROJECT_FILE_NAME}.`,
    );
  });

const legacyPathOf = (projectFilePath: string) =>
  `${projectFilePath.slice(0, -BD_PROJECT_FILE_NAME.length)}${LEGACY_PROJECT_FILE_NAME}`;

const isNotFound = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

/** Reads the project file at `projectFilePath`, or the legacy one beside it when only that exists. */
export const readProjectFileString = (
  fileSystem: FileSystem.FileSystem,
  projectFilePath: string,
): Effect.Effect<string, PlatformError.PlatformError> =>
  fileSystem.readFileString(projectFilePath).pipe(
    Effect.catchIf(isNotFound, (missing) => {
      const legacyPath = legacyPathOf(projectFilePath);
      return fileSystem.readFileString(legacyPath).pipe(
        Effect.tap(() => noteLegacyRead(legacyPath)),
        Effect.catchIf(isNotFound, () => Effect.fail(missing)),
      );
    }),
  );

/** `git show <ref>:<file>` for the project file, falling back to the legacy one in the same ref. */
export const showProjectFile = <E, R>(
  ref: string,
  show: (
    fileName: string,
  ) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, E, R>,
) =>
  show(BD_PROJECT_FILE_NAME).pipe(
    Effect.filterOrElse(
      (result) => result.exitCode === 0,
      (result) =>
        show(LEGACY_PROJECT_FILE_NAME).pipe(
          Effect.flatMap((legacy) =>
            legacy.exitCode === 0
              ? noteLegacyRead(`${ref}:${LEGACY_PROJECT_FILE_NAME}`).pipe(Effect.as(legacy))
              : Effect.succeed(result),
          ),
        ),
    ),
  );

/** A client reading an absent project file gets the legacy file's contents under the new name. */
export const withLegacyProjectFile =
  <E>(
    readFile: (input: ProjectReadFileInput) => Effect.Effect<ProjectReadFileResult, E>,
  ): ((input: ProjectReadFileInput) => Effect.Effect<ProjectReadFileResult, E>) =>
  (input) =>
    readFile(input).pipe(
      Effect.filterOrElse(
        (result) => result.exists !== false || input.relativePath !== BD_PROJECT_FILE_NAME,
        (result) =>
          readFile({ ...input, relativePath: LEGACY_PROJECT_FILE_NAME, allowMissing: true }).pipe(
            Effect.flatMap((legacy) =>
              legacy.exists === false
                ? Effect.succeed(result)
                : noteLegacyRead(`${input.cwd}/${LEGACY_PROJECT_FILE_NAME}`).pipe(
                    Effect.as({ ...legacy, relativePath: result.relativePath }),
                  ),
            ),
          ),
      ),
    );
