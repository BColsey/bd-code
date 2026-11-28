import { COMPAT, type Compat, validateSource } from "./validate.ts";
import { describe, parseSource, type CompileError } from "./parse.ts";
import { renderPlugin } from "./render.ts";

export type { Compat } from "./validate.ts";
export type { CompileError } from "./parse.ts";
export { emit, EmitError } from "./emit.ts";

export interface CompileOptions {
  /** "bd" writes a version 2 manifest. "m3-v1" loads on an unmodified M3 Code (guide 6.3). */
  readonly compat?: Compat;
}

export type CompileResult =
  | { readonly ok: true; readonly plugin: CompiledPlugin }
  | { readonly ok: false; readonly error: CompileError };

export interface CompiledPlugin {
  readonly id: string;
  /** `plugin.json`, `index.html`, `source.md`, in that order, with "/" as the separator. */
  readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
}

export const compile = (source: string, options?: CompileOptions): CompileResult => {
  try {
    const compat = options?.compat ?? "bd";
    if (!(COMPAT as ReadonlyArray<string>).includes(compat)) {
      return {
        ok: false,
        error: { line: 1, message: `compat must be one of: ${COMPAT.join(", ")}.` },
      };
    }
    const parsed = parseSource(source);
    if (!parsed.ok) return parsed;
    const validated = validateSource(parsed.source);
    if (!validated.ok) return validated;
    return {
      ok: true,
      plugin: { id: validated.model.id, files: renderPlugin(validated.model, { compat, source }) },
    };
  } catch (error) {
    return {
      ok: false,
      error: { line: 1, message: `The compiler could not read this file: ${describe(error)}` },
    };
  }
};
