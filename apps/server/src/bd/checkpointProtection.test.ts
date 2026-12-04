import * as NodeServices from "@effect/platform-node/NodeServices";
import { BD_IDENTITY } from "@bdcode/kit/rebrand/identity";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type { StorageCleanupReportEntry } from "@t3tools/contracts";

import {
  IMPORT_HOLD_FILE,
  holdImportedWorktrees,
  importedHoldFile,
  writeImportHold,
} from "./checkpointProtection.ts";

it.effect("holds cleanup only for the marked data directory", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "bd-import-hold-" });
    const copiedData = path.join(root, "copy", "userdata");
    const originalData = path.join(root, "original", "userdata");
    yield* fs.makeDirectory(copiedData, { recursive: true });
    yield* fs.makeDirectory(originalData, { recursive: true });
    const copiedDatabase = path.join(copiedData, "statev2.sqlite");
    assert.isNull(yield* importedHoldFile(copiedDatabase));
    yield* fs.writeFileString(path.join(copiedData, IMPORT_HOLD_FILE), "hold");
    const hold = path.join(copiedData, IMPORT_HOLD_FILE);
    assert.strictEqual(yield* importedHoldFile(copiedDatabase), hold);
    assert.isNull(yield* importedHoldFile(path.join(originalData, "statev2.sqlite")));
    // The report names the file to delete; an unimported database adds nothing.
    const imported: StorageCleanupReportEntry[] = [];
    assert.isTrue(yield* holdImportedWorktrees(copiedDatabase, imported));
    assert.deepEqual(imported, [
      {
        kind: "worktree",
        outcome: "kept",
        reason: `Imported database: checkpoint refs and worktrees stay until ${hold} is deleted`,
        path: null,
        projectPath: null,
        threadId: null,
        threadTitle: null,
        bytes: null,
        files: null,
      },
    ]);
    const own: StorageCleanupReportEntry[] = [];
    assert.isFalse(yield* holdImportedWorktrees(path.join(originalData, "statev2.sqlite"), own));
    assert.isEmpty(own);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps cleanup back when it cannot look for the hold file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const inaccessible = FileSystem.FileSystem.of({
      ...fs,
      exists: (candidate) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "exists",
            pathOrDescriptor: candidate,
          }),
        ),
    });
    assert.isNotNull(
      yield* importedHoldFile("/isolated/copy/userdata/statev2.sqlite").pipe(
        Effect.provideService(FileSystem.FileSystem, inaccessible),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("writes the hold an import leaves beside the database, naming its source", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userdata = yield* fs.makeTempDirectoryScoped({ prefix: "bd-import-hold-write-" });
    const file = yield* writeImportHold(userdata, "/home/someone/.t3");
    assert.strictEqual(file, path.join(userdata, IMPORT_HOLD_FILE));
    const contents = yield* fs.readFileString(file);
    assert.include(contents, "Imported from /home/someone/.t3 on ");
    assert.include(contents, `${BD_IDENTITY.productName}'s storage cleanup`);
    assert.strictEqual(yield* importedHoldFile(path.join(userdata, "statev2.sqlite")), file);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
