import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import type { CompiledPlugin } from "./index.ts";

export class EmitError extends Schema.TaggedError<EmitError>()("EmitError", {
  path: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `Could not write the plugin to ${this.path}: ${this.reason}`;
  }
}

const emitError = (path: string) => (error: PlatformError.PlatformError) =>
  new EmitError({ path, reason: error.message });

/**
 * Writes a compiled plugin to a folder. The files are written to a temporary folder beside the
 * target and renamed into place, so the target either keeps its previous contents or holds the
 * whole plugin. Returns the paths written.
 */
export const emit = Effect.fn("bd-plugin-compiler.emit")(function* (
  directory: string,
  plugin: CompiledPlugin,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.resolve(directory);
  const parent = path.dirname(target);
  yield* fs.makeDirectory(parent, { recursive: true }).pipe(Effect.mapError(emitError(parent)));
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const staging = yield* fs
        .makeTempDirectoryScoped({
          directory: parent,
          prefix: `.${path.basename(target)}.staging-`,
        })
        .pipe(Effect.mapError(emitError(parent)));
      for (const file of plugin.files) {
        const out = path.join(staging, file.path);
        const folder = path.dirname(out);
        if (folder !== staging) {
          yield* fs
            .makeDirectory(folder, { recursive: true })
            .pipe(Effect.mapError(emitError(folder)));
        }
        yield* fs.writeFileString(out, file.content).pipe(Effect.mapError(emitError(out)));
      }
      const previous = `${staging}.previous`;
      const existing = yield* fs.stat(target).pipe(Effect.orElseSucceed(() => undefined));
      if (existing !== undefined && existing.type !== "Directory") {
        return yield* new EmitError({
          path: target,
          reason: "it is a file; pass the plugin folder instead.",
        });
      }
      const existed = existing !== undefined;
      if (existed) {
        yield* fs.rename(target, previous).pipe(Effect.mapError(emitError(target)));
      }
      yield* fs.rename(staging, target).pipe(
        Effect.mapError(emitError(target)),
        Effect.tapError(() =>
          existed ? fs.rename(previous, target).pipe(Effect.ignore) : Effect.void,
        ),
      );
      if (existed) {
        yield* fs
          .remove(previous, { recursive: true, force: true })
          .pipe(Effect.mapError(emitError(previous)));
      }
      return plugin.files.map((file) => path.join(target, file.path));
    }),
  );
});
