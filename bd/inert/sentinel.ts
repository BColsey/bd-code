/**
 * The rehearsal's sentinel (bd/specs/rehearsal-isolation.md): modification state (path, size,
 * mtime, never contents) of folders outside the scratch home, before the server starts and after
 * it stops. The live server writes to them meanwhile, so a difference is reported, not blamed:
 * the proof that the copy's server wrote nothing outside its home is the file guard's ledger.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

export interface SentinelEntry {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}

export type Sentinel = ReadonlyArray<SentinelEntry>;

/** One folder's direct children (not recursive), each with size and mtime; a missing folder is one entry. */
export const listFolder = Effect.fn("inert.listFolder")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs
    .readDirectory(folder)
    .pipe(Effect.catchTags({ PlatformError: () => Effect.succeed([] as ReadonlyArray<string>) }));
  return yield* Effect.forEach(entries, (name) =>
    fs.stat(name).pipe(
      Effect.map((info) => ({
        path: name,
        size: Number(info.size),
        mtimeMs: Option.match(info.mtime, { onNone: () => -1, onSome: (date) => date.getTime() }),
      })),
      Effect.orElseSucceed(() => ({ path: name, size: -1, mtimeMs: -1 })),
    ),
  );
});

/** The sentinel set for a rehearsal: the source home's and its userdata's direct children, and each project folder's. */
export const takeSentinel = Effect.fn("inert.takeSentinel")(function* (input: {
  readonly sourceHome: string;
  /** Absolute workspace roots named in the copy's database. */
  readonly projectFolders: ReadonlyArray<string>;
}) {
  const path = yield* Path.Path;
  const folders = [
    input.sourceHome,
    path.join(input.sourceHome, "userdata"),
    ...input.projectFolders.flatMap((folder) => [folder, path.join(folder, ".git")]),
  ];
  const entries = yield* Effect.forEach(folders, (folder) => listFolder(folder));
  return entries.flat().toSorted((a, b) => a.path.localeCompare(b.path)) satisfies Sentinel;
});

export interface SentinelDiff {
  readonly unchanged: number;
  readonly changed: ReadonlyArray<{
    readonly path: string;
    readonly before: SentinelEntry | undefined;
    readonly after: SentinelEntry | undefined;
  }>;
}

export const diffSentinel = (before: Sentinel, after: Sentinel): SentinelDiff => {
  const beforeByPath = new Map(before.map((entry) => [entry.path, entry] as const));
  const afterByPath = new Map(after.map((entry) => [entry.path, entry] as const));
  const changed: Array<SentinelDiff["changed"][number]> = [];
  let unchanged = 0;
  for (const [path, entry] of beforeByPath) {
    const next = afterByPath.get(path);
    if (next !== undefined && next.size === entry.size && next.mtimeMs === entry.mtimeMs)
      unchanged += 1;
    else changed.push({ path, before: entry, after: next });
  }
  for (const [path, entry] of afterByPath) {
    if (!beforeByPath.has(path)) changed.push({ path, before: undefined, after: entry });
  }
  return { unchanged, changed: changed.toSorted((a, b) => a.path.localeCompare(b.path)) };
};

export const describeSentinel = (diff: SentinelDiff): string =>
  `Sentinel outside the scratch home: ${diff.unchanged} entries unchanged, ${diff.changed.length} changed${
    diff.changed.length === 0 ? "" : ` (${diff.changed.map((change) => change.path).join(", ")})`
  }.`;
