import { BD_IDENTITY } from "@bdcode/kit/rebrand/identity";
import type { StorageCleanupReportEntry } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * `bdcode import` writes this beside the copied database. The copy shares thread ids, and with
 * them checkpoint refs and worktrees, with the install it came from, so storage cleanup here
 * holds back while the file exists. Deleting it ends the hold.
 */
export const IMPORT_HOLD_FILE = "bd-preserve-imported";

/** The hold file beside a database that was imported; null for one that was not. */
export const importedHoldFile = Effect.fn("ImportHold.file")(function* (databasePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(path.dirname(databasePath), IMPORT_HOLD_FILE);
  // A folder that cannot be read counts as a hold: a kept worktree costs disk, a deleted one costs work.
  return (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => true))) ? file : null;
});

/** Puts an imported database's hold on its cleanup report; true when cleanup must stop here. */
export const holdImportedWorktrees = Effect.fn("ImportHold.worktrees")(function* (
  databasePath: string,
  entries: StorageCleanupReportEntry[],
) {
  const file = yield* importedHoldFile(databasePath);
  if (file === null) return false;
  entries.push({
    kind: "worktree",
    outcome: "kept",
    reason: `Imported database: checkpoint refs and worktrees stay until ${file} is deleted`,
    path: null,
    projectPath: null,
    threadId: null,
    threadTitle: null,
    bytes: null,
    files: null,
  });
  return true;
});

/** Writes the hold beside a freshly imported database, naming the install it came from. */
export const writeImportHold = Effect.fn("ImportHold.write")(function* (
  userdata: string,
  sourceDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(userdata, IMPORT_HOLD_FILE);
  yield* fs.writeFileString(
    file,
    [
      `Imported from ${sourceDir} on ${DateTime.formatIso(yield* DateTime.now)}.`,
      `${BD_IDENTITY.productName}'s storage cleanup keeps every checkpoint ref and worktree while this file exists, because that install may still use them.`,
      "Delete this file once that install is retired.",
      "",
    ].join("\n"),
  );
  return file;
});
