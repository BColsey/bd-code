import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { isMap, isNode, isScalar, parseDocument } from "yaml";

import { MAX_SOURCE_LENGTH } from "./validate.ts";

export interface CompileError {
  /** 1-based line of the header or body the error is about. Never 0 for a located error. */
  readonly line: number;
  readonly message: string;
}

export interface HeaderField {
  readonly key: string;
  readonly line: number;
  readonly value: unknown;
}

export interface ParsedSource {
  readonly fields: ReadonlyArray<HeaderField>;
  /** 1-based line of the opening --- line. */
  readonly headerLine: number;
  readonly body: Root;
  /** The body as parsed; mdast positions refer to this text, not to the whole file. */
  readonly bodyText: string;
  /** 1-based line of the first body line in the original file. */
  readonly bodyStartLine: number;
}

export type ParseResult =
  | { readonly ok: true; readonly source: ParsedSource }
  | { readonly ok: false; readonly error: CompileError };

/** 1-based line of an offset into `text`. */
export const lineAt = (text: string, offset: number): number => {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) {
    if (text.charCodeAt(index) === 10) line++;
  }
  return line;
};

export const describe = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === "string" ? error : "unexpected failure";

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const HEADER_END = /^(?:---|\.\.\.)$/;

export const parseSource = (raw: string): ParseResult => {
  if (raw.length > MAX_SOURCE_LENGTH) {
    return {
      ok: false,
      error: {
        line: 1,
        message: `The file is ${raw.length} characters; the limit is ${MAX_SOURCE_LENGTH}.`,
      },
    };
  }
  // A lone surrogate is not text: it cannot be written as UTF-8 and would differ between memory and disk.
  const source = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  const surrogate = LONE_SURROGATE.exec(source);
  if (surrogate) {
    return {
      ok: false,
      error: {
        line: lineAt(source, surrogate.index),
        message: "The file contains a lone surrogate, which is not valid text.",
      },
    };
  }
  const lines = source.split("\n");
  const line = (index: number): string => lines[index] ?? "";
  let open = 0;
  while (open < lines.length && line(open).trim() === "") open++;
  if (open >= lines.length || line(open).trimEnd() !== "---") {
    return {
      ok: false,
      error: {
        line: 1,
        message:
          "The file must start with a header: a --- line, the fields, then another --- line.",
      },
    };
  }
  let close = open + 1;
  while (close < lines.length && !HEADER_END.test(line(close).trimEnd())) close++;
  if (close >= lines.length) {
    return {
      ok: false,
      error: {
        line: open + 1,
        message: "The header is not closed: add a --- line after the last field.",
      },
    };
  }
  const headerStartLine = open + 2;
  const fields = parseHeader(lines.slice(open + 1, close).join("\n"), headerStartLine);
  if ("line" in fields) return { ok: false, error: fields };

  const bodyText = lines.slice(close + 1).join("\n");
  try {
    const body = unified().use(remarkParse).use(remarkGfm).parse(bodyText);
    return {
      ok: true,
      source: { fields, headerLine: open + 1, body, bodyText, bodyStartLine: close + 2 },
    };
  } catch (error) {
    return {
      ok: false,
      error: { line: close + 2, message: `The body could not be read: ${describe(error)}` },
    };
  }
};

const parseHeader = (
  text: string,
  startLine: number,
): ReadonlyArray<HeaderField> | CompileError => {
  let document;
  try {
    document = parseDocument(text, { strict: true });
  } catch (error) {
    return { line: startLine, message: `The header is not valid YAML: ${describe(error)}` };
  }
  const problem = document.errors[0];
  if (problem) {
    const line = problem.linePos ? problem.linePos[0].line + startLine - 1 : startLine;
    return { line, message: `The header is not valid YAML: ${problem.message.split("\n")[0]}` };
  }
  if (!isMap(document.contents)) {
    const message =
      document.contents === null || document.contents === undefined
        ? "The header is empty: it needs at least an id and a name."
        : "The header must be a list of field: value lines.";
    return { line: startLine - 1, message };
  }
  let record: Record<string, unknown>;
  try {
    record = document.toJS() as Record<string, unknown>;
  } catch (error) {
    return { line: startLine, message: `The header is not valid YAML: ${describe(error)}` };
  }
  return document.contents.items.map((pair) => {
    const key = pair.key;
    const name = isScalar(key) ? String(key.value) : "?";
    return {
      key: name,
      line: isNode(key) && key.range ? lineAt(text, key.range[0]) + startLine - 1 : startLine,
      value: record[name],
    };
  });
};
