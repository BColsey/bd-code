# Markdown to plugin compiler

Implementation guide: section 6, with the manifest in 5.4 and the bridge in 5.1 (version 1, which
exists today) and 5.5 (version 2, which does not exist yet). Read those sections first. This spec
fixes the interface and the boundaries; the guide fixes the format.

## What it is

One markdown file in, one panel plugin out: three files, no code written by the author, the same
bytes for the same input.

```ts
// bd/plugin-compiler/index.ts
export type Compat = "bd" | "m3-v1";

export interface CompileOptions {
  /** "bd" writes a version 2 manifest. "m3-v1" loads on an unmodified M3 Code (guide 6.3). */
  readonly compat?: Compat;
}

export type CompileResult =
  | { readonly ok: true; readonly plugin: CompiledPlugin }
  | { readonly ok: false; readonly error: CompileError };

export interface CompileError {
  /** 1-based line of the header or body the error is about. Never 0 for a located error. */
  readonly line: number;
  readonly message: string;
}

export interface CompiledPlugin {
  readonly id: string;
  /** `plugin.json`, `index.html`, `source.md`, in that order, with "/" as the separator. */
  readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
}

export function compile(source: string, options?: CompileOptions): CompileResult;
/** Writes a compiled plugin to a folder. Returns the paths it wrote. */
export const emit: (
  directory: string,
  plugin: CompiledPlugin,
) => Effect.Effect<ReadonlyArray<string>, EmitError, FileSystem.FileSystem | Path.Path>;
```

The stages in guide 6.4 (`parse.ts`, `validate.ts`, `render.ts`, `emit.ts`) are how the package is
laid out; only `index.ts` is the public interface.

## Rules that must hold

1. **No throws for any input.** `compile` returns an error with a line number for invalid input.
   It does not throw for any string.
2. **No partial output.** `emit` writes into a temporary folder beside the target and renames it
   into place. If anything fails, the target folder is as it was.
3. **Deterministic.** The same source and options give byte-identical files. No timestamps, no
   machine-specific paths, no random ids.
4. **Inert output.** `index.html` contains no script, event handler, `javascript:` link or remote
   image that came from the markdown. Raw HTML in the source is removed. Images are inlined as
   `data:` URLs up to a size limit given in `validate.ts`; a remote image is an error that names
   the line.
5. **Permissions follow the body** (guide 6.1): a `prompt` block adds `prompt:inject`, a `thread`
   block adds `threads:create`, a `file` block adds `files:open`, a task list adds `storage`. The
   author never writes a permission list, and the manifest never grants one the body does not need.
6. **No network.** `index.html` makes no network request of any kind: styles and script are
   inline, and the bridge client is embedded, never fetched.
7. **Free of the app.** `compile` is pure: no I/O, no Effect, no Node builtins, nothing from
   `apps/` or `packages/` beyond the markdown libraries the package declares. Only `emit` touches
   the filesystem, and it uses Effect's `FileSystem` and `Path`, because the repository's type
   checker rejects Node builtins in TypeScript.
8. **Version 1 compatibility.** `compat: "m3-v1"` omits `apiVersion`, `permissions` and the other
   version 2 fields, reads its plugin id from the `m3_plugin_id` query parameter, and keeps
   checkbox state in browser storage, exactly as guide 6.3 says. `compat: "bd"` sends version 2
   commands only when the host's `plugin:ready` reply says they are granted, and falls back to
   browser storage for checkbox state when `storage:get` is refused or absent.

## The runtime

`bd/plugin-runtime/runtime.js` is one plain script, embedded in every compiled `index.html`. It:

- wires each `prompt` button to `prompt:inject`, each `thread` button to `thread:create` (with the
  block's `provider` and `mode` when given), each `file` link to `file:open`, and each copy button;
- loads and saves task-list checkbox state under a key derived from the plugin id and the item;
- follows the host's theme and colours its own controls from CSS variables the host sets;
- uses `window.BDPlugin` when present and `window.M3Plugin` otherwise;
- contains no dependency and makes no network request.

Read `m3/plugin-host/sdk/m3-plugin-sdk.ts` and `m3/plugin-host/bridgeProtocol.ts` for the message
shapes, and `m3/plugin-host/manifest.ts` for what a manifest may contain.

## Tests

In `bd/plugin-compiler/`, run from the repository root with `vp test run bd/plugin-compiler`:

- **Golden files.** Each folder in `fixtures/` holds `source.md` and an `expected/` folder. Every
  fixture compiles to exactly its expected files. The example in guide 6.1 is one of them.
- **Determinism.** Each fixture compiles twice with identical output.
- **No throws.** For a corpus of malformed inputs (unclosed fences, a bad header, an empty file, a
  header that is not YAML, an id with wrong characters, a 10 MB body, a lone surrogate), `compile`
  returns an error with `line >= 1` and never throws.
- **Sanitiser.** A fixture full of `<script>`, `onerror=`, remote images and `javascript:` links
  compiles to output in which none of them appears as markup.
- **Permissions.** A source with one of each block type gets exactly the four permissions, and a
  source with none of them gets none.
- **Compatibility.** The `m3-v1` output of the example fixture has no `apiVersion`, no
  `permissions`, and no version 2 command in its script.
- **Emit.** `emit` into a folder that already holds a file replaces the folder's contents only
  with the compiled plugin's files; when writing fails part-way, the folder is as it was.

Out of scope here, because they need the host: installing a compiled plugin and clicking it in the
app (guide 6.6, end to end). They are checked when milestone 2 provides the bridge.
