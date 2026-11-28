// @effect-diagnostics nodeBuiltinImport:off -- the test checks real folders on disk.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";

import { compile, emit, EmitError, type CompiledPlugin, type Compat } from "./index.ts";

const fixture = NodeFS.readFileSync(
  new URL("./fixtures/release-checklist/source.md", import.meta.url),
  "utf8",
);

const plugin = (compat: Compat): CompiledPlugin => {
  const result = compile(fixture, { compat });
  if (!result.ok) throw new Error(result.error.message);
  return result.plugin;
};

const refused = (path: string) =>
  PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "FileSystem",
    method: "refused",
    pathOrDescriptor: path,
    description: "refused by the test",
  });

/** The real filesystem, except that writing a path ending in `name` is refused. */
const refusingWrite = (fs: FileSystem.FileSystem, name: string): FileSystem.FileSystem => ({
  ...fs,
  writeFileString: (path, data, options) =>
    path.endsWith(name) ? Effect.fail(refused(path)) : fs.writeFileString(path, data, options),
});

/** The real filesystem, except that the first rename onto `target` (the swap) is refused. */
const refusingSwap = (fs: FileSystem.FileSystem, target: string): FileSystem.FileSystem => {
  let swaps = 0;
  return {
    ...fs,
    rename: (from, to) =>
      to === target && swaps++ === 0 ? Effect.fail(refused(to)) : fs.rename(from, to),
  };
};

const sorted = (paths: ReadonlyArray<string>): ReadonlyArray<string> => [...paths].sort();
const names = Effect.map(
  FileSystem.FileSystem,
  (fs) => (directory: string) => Effect.map(fs.readDirectory(directory), sorted),
);

describe("emit", () => {
  it.effect("replaces a folder's contents with only the compiled files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const list = yield* names;
      const parent = yield* fs.makeTempDirectoryScoped();
      const target = `${parent}/release-checklist`;
      yield* fs.makeDirectory(target);
      yield* fs.writeFileString(`${target}/stale.txt`, "old");

      const written = yield* emit(target, plugin("bd"));

      assert.deepEqual(sorted(written), [
        `${target}/index.html`,
        `${target}/plugin.json`,
        `${target}/source.md`,
      ]);
      assert.deepEqual(yield* list(target), ["index.html", "plugin.json", "source.md"]);
      assert.deepEqual(yield* list(parent), ["release-checklist"]);
      assert.strictEqual(
        yield* fs.readFileString(`${target}/plugin.json`),
        plugin("bd").files[0]?.content,
      );
      assert.strictEqual(yield* fs.exists(`${target}/stale.txt`), false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("creates missing parent folders and nested file paths", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const parent = yield* fs.makeTempDirectoryScoped();
      const nested: CompiledPlugin = {
        id: "nested",
        files: [
          { path: "plugin.json", content: "{}" },
          { path: "assets/deep/note.txt", content: "hi" },
        ],
      };

      const written = yield* emit(`${parent}/a/b/nested`, nested);

      assert.deepEqual(sorted(written), [
        `${parent}/a/b/nested/assets/deep/note.txt`,
        `${parent}/a/b/nested/plugin.json`,
      ]);
      assert.strictEqual(
        yield* fs.readFileString(`${parent}/a/b/nested/assets/deep/note.txt`),
        "hi",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves the folder as it was when a write fails part-way", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const list = yield* names;
      const parent = yield* fs.makeTempDirectoryScoped();
      const target = `${parent}/release-checklist`;
      yield* fs.makeDirectory(target);
      yield* fs.writeFileString(`${target}/keep.txt`, "untouched");

      const outcome = yield* emit(target, plugin("bd")).pipe(
        Effect.provideService(FileSystem.FileSystem, refusingWrite(fs, "index.html")),
        Effect.result,
      );

      if (Result.isSuccess(outcome)) throw new Error("emit should have failed");
      const error = outcome.failure;
      assert.include(error.message, "index.html");
      assert.isTrue(error.path.endsWith("index.html"));
      assert.deepEqual(yield* list(target), ["keep.txt"]);
      assert.strictEqual(yield* fs.readFileString(`${target}/keep.txt`), "untouched");
      assert.deepEqual(yield* list(parent), ["release-checklist"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("puts the previous folder back when the swap fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const list = yield* names;
      const parent = yield* fs.makeTempDirectoryScoped();
      const target = `${parent}/release-checklist`;
      yield* fs.makeDirectory(target);
      yield* fs.writeFileString(`${target}/keep.txt`, "untouched");

      const outcome = yield* emit(target, plugin("bd")).pipe(
        Effect.provideService(FileSystem.FileSystem, refusingSwap(fs, target)),
        Effect.result,
      );

      assert.isTrue(Result.isFailure(outcome));
      assert.deepEqual(yield* list(target), ["keep.txt"]);
      assert.strictEqual(yield* fs.readFileString(`${target}/keep.txt`), "untouched");
      assert.deepEqual(yield* list(parent), ["release-checklist"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses to replace a file with the plugin folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const parent = yield* fs.makeTempDirectoryScoped();
      const target = `${parent}/release-checklist`;
      yield* fs.writeFileString(target, "a file");

      const outcome = yield* emit(target, plugin("m3-v1")).pipe(Effect.result);

      assert.isTrue(Result.isFailure(outcome));
      if (Result.isFailure(outcome)) assert.instanceOf(outcome.failure, EmitError);
      assert.strictEqual(yield* fs.readFileString(target), "a file");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
