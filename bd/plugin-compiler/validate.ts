import type { Code, Definition, Nodes, Root } from "mdast";

import { type CompileError, type HeaderField, type ParsedSource, lineAt } from "./parse.ts";

export const MAX_SOURCE_LENGTH = 1_048_576;
/** Characters of a `data:` image URL; about 375 KB of image. */
export const MAX_IMAGE_URL_LENGTH = 500_000;

export const COMPAT = ["bd", "m3-v1"] as const;
export type Compat = (typeof COMPAT)[number];

export const SLOTS = ["sidebar-tab", "right-panel", "thread-toolbar", "modal"] as const;
export type Slot = (typeof SLOTS)[number];

export type Permission = "prompt:inject" | "threads:create" | "files:open" | "storage";

export type BlockKind = "prompt" | "thread" | "file";

export interface Block {
  readonly kind: BlockKind;
  readonly node: Code;
  /** 1-based line of the opening fence in the original file. */
  readonly line: number;
  /** The `title` attribute, or the block kind when there is none. */
  readonly title: string;
  readonly titled: boolean;
  readonly provider?: string;
  readonly mode?: string;
  readonly paths?: ReadonlyArray<string>;
}

export interface ContributedCommand {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly thread?: true;
  readonly provider?: string;
  readonly mode?: string;
}

export interface PluginModel {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly author?: string;
  readonly icon?: string;
  readonly slot: Slot;
  readonly commands: boolean;
  readonly permissions: ReadonlyArray<Permission>;
  readonly contributes: ReadonlyArray<ContributedCommand>;
  readonly blocks: ReadonlyArray<Block>;
  readonly taskCount: number;
  readonly body: Root;
  readonly bodyText: string;
  readonly bodyStartLine: number;
}

export type ValidationResult =
  | { readonly ok: true; readonly model: PluginModel }
  | { readonly ok: false; readonly error: CompileError };

interface Header {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly author?: string;
  readonly icon?: string;
  readonly slot: Slot;
  readonly commands: boolean;
}

const HEADER_KEYS = [
  "id",
  "name",
  "version",
  "description",
  "author",
  "icon",
  "slot",
  "kind",
  "commands",
];
const ID_PATTERN = /^[a-z0-9._-]+$/;
const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i;
const BLOCK_KINDS: ReadonlyArray<BlockKind> = ["prompt", "thread", "file"];
const BLOCK_ATTRIBUTES: Readonly<Record<BlockKind, ReadonlyArray<string>>> = {
  prompt: ["title"],
  thread: ["title", "provider", "mode"],
  file: ["title"],
};
const DEFAULT_TITLE: Readonly<Record<BlockKind, string>> = {
  prompt: "Prompt",
  thread: "Thread",
  file: "Files",
};

const fail = (line: number, message: string): CompileError => ({ line, message });

const asId = (field: HeaderField): string | CompileError => {
  const value = field.value;
  if (typeof value !== "string") return fail(field.line, "The id must be text.");
  const trimmed = value.trim();
  const suggested = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!ID_PATTERN.test(trimmed) || /^\.+$/.test(trimmed) || trimmed.length > 128) {
    const hint = suggested && suggested !== trimmed ? ` Did you mean "${suggested}"?` : "";
    return fail(
      field.line,
      `The id "${trimmed}" must use only lower-case letters, digits, ".", "_" and "-", up to 128 characters.${hint}`,
    );
  }
  return trimmed;
};

const asText = (field: HeaderField, label: string, fallback: string): string | CompileError => {
  if (field.value === undefined) return fallback;
  if (typeof field.value !== "string" || field.value.trim() === "") {
    return fail(field.line, `The ${label} must be non-empty text.`);
  }
  return field.value.trim();
};

const asSlot = (field: HeaderField): Slot | CompileError => {
  if (field.value === undefined) return "right-panel";
  const value = field.value;
  if (typeof value !== "string" || !(SLOTS as ReadonlyArray<string>).includes(value)) {
    return fail(field.line, `The slot must be one of: ${SLOTS.join(", ")}.`);
  }
  return value as Slot;
};

const fieldOr = (byKey: Map<string, HeaderField>, key: string): HeaderField =>
  byKey.get(key) ?? { key, line: 1, value: undefined };

const readHeader = (
  fields: ReadonlyArray<HeaderField>,
  headerLine: number,
): Header | CompileError => {
  const byKey = new Map<string, HeaderField>();
  for (const field of fields) {
    if (!HEADER_KEYS.includes(field.key)) {
      const reason =
        field.key === "permissions"
          ? " Permissions follow the body: a prompt block, a thread block, a file block and a task list add theirs."
          : "";
      return fail(
        field.line,
        `Unknown header field "${field.key}". Allowed: ${HEADER_KEYS.join(", ")}.${reason}`,
      );
    }
    byKey.set(field.key, field);
  }
  const idField = byKey.get("id");
  const nameField = byKey.get("name");
  if (!idField) return fail(headerLine, "The header needs an id.");
  if (!nameField)
    return fail(idField.line, 'The header needs a name, for example "name: Release checklist".');
  const id = asId(idField);
  if (typeof id !== "string") return id;
  const name = asText(nameField, "name", "");
  if (typeof name !== "string") return name;
  const version = asText(fieldOr(byKey, "version"), "version", "0.1.0");
  if (typeof version !== "string") return version;
  const description = asText(fieldOr(byKey, "description"), "description", "");
  if (typeof description !== "string") return description;
  const author = asText(fieldOr(byKey, "author"), "author", "");
  if (typeof author !== "string") return author;
  const icon = asText(fieldOr(byKey, "icon"), "icon", "");
  if (typeof icon !== "string") return icon;
  const slot = asSlot(fieldOr(byKey, "slot"));
  if (typeof slot !== "string") return slot;

  const kind = byKey.get("kind");
  if (kind) {
    if (kind.value === "spec") {
      return fail(
        kind.line,
        'kind "spec" files are handed to an agent (guide section 7); this compiler builds panels.',
      );
    }
    if (kind.value !== "panel") return fail(kind.line, 'The kind must be "panel" or "spec".');
  }
  const commands = byKey.get("commands");
  if (commands && typeof commands.value !== "boolean") {
    return fail(commands.line, "commands must be true or false.");
  }
  return {
    id,
    name,
    version,
    ...(description ? { description } : {}),
    ...(author ? { author } : {}),
    ...(icon ? { icon } : {}),
    slot,
    commands: commands?.value === true,
  };
};

/** `key="value"`, `key=value` and bare `key` tokens; the whole string must be consumed. */
const parseAttributes = (meta: string | null | undefined): Record<string, string> | string => {
  const attributes: Record<string, string> = {};
  const text = (meta ?? "").trim();
  let index = 0;
  while (index < text.length) {
    const name = /^[A-Za-z][\w-]*/.exec(text.slice(index));
    if (!name) return text.slice(index);
    index += name[0].length;
    let value = "";
    if (text[index] === "=") {
      index++;
      const quoted = /^"([^"]*)"|^'([^']*)'/.exec(text.slice(index));
      if (quoted) {
        value = quoted[1] ?? quoted[2] ?? "";
        index += quoted[0].length;
      } else {
        const bare = /^[^\s"']+/.exec(text.slice(index));
        if (!bare) return text.slice(index);
        value = bare[0];
        index += bare[0].length;
      }
    }
    attributes[name[0]] = value;
    while (text[index] === " ") index++;
  }
  return attributes;
};

const isUnclosed = (node: Code, bodyText: string): boolean => {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return false;
  const text = bodyText.slice(start, end);
  const first = text.split("\n")[0]?.trimStart().charAt(0);
  if (first !== "`" && first !== "~") return false;
  const last = text.trimEnd().split("\n").pop()?.trimStart() ?? "";
  return !(last.startsWith(first) && /^(`{3,}|~{3,})\s*$/.test(last));
};

const checkImage = (url: string, line: number): CompileError | undefined => {
  if (url.length > MAX_IMAGE_URL_LENGTH) {
    return fail(
      line,
      `The image is ${url.length} characters; the limit is ${MAX_IMAGE_URL_LENGTH}.`,
    );
  }
  if (!DATA_IMAGE.test(url)) {
    const shown = url.length > 60 ? `${url.slice(0, 57)}...` : url;
    return fail(line, `Images must be inlined as data:image/...;base64 URLs; "${shown}" is not.`);
  }
  return undefined;
};

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "command";

/** The palette entry is named after the prompt's first line when the block has no title. */
const firstLine = (text: string): string => {
  const line =
    text
      .split("\n")
      .find((candidate) => candidate.trim() !== "")
      ?.trim() ?? "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

const contributed = (
  id: string,
  blocks: ReadonlyArray<Block>,
): ReadonlyArray<ContributedCommand> => {
  const seen = new Map<string, number>();
  return blocks
    .filter((block) => block.kind !== "file")
    .map((block) => {
      const base = `${id}.${slug(block.title)}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return {
        id: count === 1 ? base : `${base}-${count}`,
        title: block.titled ? block.title : firstLine(block.node.value) || block.title,
        prompt: block.node.value,
        ...(block.kind === "thread" ? { thread: true as const } : {}),
        ...(block.provider ? { provider: block.provider } : {}),
        ...(block.mode ? { mode: block.mode } : {}),
      };
    });
};

const walk = (root: Root, visit: (node: Nodes) => void): void => {
  const stack: Array<Nodes> = [...root.children].reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) continue;
    visit(node);
    if ("children" in node) {
      for (let index = node.children.length - 1; index >= 0; index--) {
        const child = node.children[index];
        if (child) stack.push(child);
      }
    }
  }
};

export const validateSource = (parsed: ParsedSource): ValidationResult => {
  const header = readHeader(parsed.fields, parsed.headerLine);
  if ("line" in header) return { ok: false, error: header };

  const definitions = new Map<string, Definition>();
  walk(parsed.body, (node) => {
    if (node.type === "definition") definitions.set(node.identifier.toUpperCase(), node);
  });

  const blocks: Array<Block> = [];
  let taskCount = 0;
  let problem: CompileError | undefined;
  walk(parsed.body, (node) => {
    if (problem) return;
    const line =
      parsed.bodyStartLine + lineAt(parsed.bodyText, node.position?.start.offset ?? 0) - 1;
    switch (node.type) {
      case "code": {
        if (isUnclosed(node, parsed.bodyText)) {
          problem = fail(line, "The code fence is never closed: add a matching ``` or ~~~ line.");
          return;
        }
        if (!node.lang || !(BLOCK_KINDS as ReadonlyArray<string>).includes(node.lang)) return;
        const kind = node.lang as BlockKind;
        const attributes = parseAttributes(node.meta);
        if (typeof attributes === "string") {
          problem = fail(line, `Unexpected "${attributes}" in the ${kind} block's attributes.`);
          return;
        }
        const allowed = BLOCK_ATTRIBUTES[kind];
        const unknown = Object.keys(attributes).find((key) => !allowed.includes(key));
        if (unknown) {
          problem = fail(
            line,
            `Unknown attribute "${unknown}" on the ${kind} block; allowed: ${allowed.join(", ")}.`,
          );
          return;
        }
        const given = attributes.title?.trim();
        const title = given || DEFAULT_TITLE[kind];
        if (kind === "file") {
          const paths = node.value
            .split("\n")
            .map((path) => path.trim())
            .filter((path) => path !== "");
          if (paths.length === 0) {
            problem = fail(line, "The file block lists no files: put one path per line.");
            return;
          }
          blocks.push({ kind, node, line, title, titled: Boolean(given), paths });
          return;
        }
        blocks.push({
          kind,
          node,
          line,
          title,
          titled: Boolean(given),
          ...(attributes.provider ? { provider: attributes.provider } : {}),
          ...(attributes.mode ? { mode: attributes.mode } : {}),
        });
        return;
      }
      case "image":
        problem = checkImage(node.url, line);
        return;
      case "imageReference": {
        const definition = definitions.get(node.identifier.toUpperCase());
        if (definition) problem = checkImage(definition.url, line);
        return;
      }
      case "listItem":
        if (typeof node.checked === "boolean") taskCount++;
        return;
      default:
    }
  });
  if (problem) return { ok: false, error: problem };

  const permissions: Array<Permission> = [];
  if (blocks.some((block) => block.kind === "prompt")) permissions.push("prompt:inject");
  if (blocks.some((block) => block.kind === "thread")) permissions.push("threads:create");
  if (blocks.some((block) => block.kind === "file")) permissions.push("files:open");
  if (taskCount > 0) permissions.push("storage");

  return {
    ok: true,
    model: {
      ...header,
      permissions,
      contributes: header.commands ? contributed(header.id, blocks) : [],
      blocks,
      taskCount,
      body: parsed.body,
      bodyText: parsed.bodyText,
      bodyStartLine: parsed.bodyStartLine,
    },
  };
};
