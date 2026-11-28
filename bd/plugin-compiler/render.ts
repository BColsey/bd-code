import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHtml } from "hast-util-to-html";
import type {
  Element,
  ElementContent,
  Nodes,
  Properties,
  Root as HastRoot,
  RootContent,
  Text,
} from "hast";
import type { Code } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype, { type Options as RehypeOptions } from "remark-rehype";
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";
import { unified } from "unified";
import RUNTIME_SOURCE from "../plugin-runtime/runtime.js";

import type { Block, Compat, PluginModel } from "./validate.ts";

export const COMPILER_TOOL = "bdcode-plugin-compiler";
export const COMPILER_VERSION = "0.1.0";

export interface RenderedFile {
  readonly path: string;
  readonly content: string;
}

const V2_BLOCK = /[ \t]*\/\* bd:v2:start \*\/[\s\S]*?\/\* bd:v2:end \*\/\n?/;
const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
const BLOCK_TAGS = new Set([
  "ul",
  "ol",
  "pre",
  "blockquote",
  "table",
  "div",
  "p",
  "details",
  "section",
]);
const ARIA = ["ariaDescribedBy", "ariaHidden", "ariaLabel", "ariaLabelledBy"];
const DATA_ATTRIBUTES = [
  "dataBdBlock",
  "dataBdAction",
  "dataBdText",
  "dataBdProvider",
  "dataBdMode",
  "dataBdPath",
  "dataBdTask",
];

const STYLE = `
:root {
  color-scheme: light dark;
  --bd-bg: var(--background, light-dark(#ffffff, #09090b));
  --bd-fg: var(--foreground, light-dark(#18181b, #fafafa));
  --bd-muted: var(--muted-foreground, light-dark(#71717a, #a1a1aa));
  --bd-border: var(--border, light-dark(#e4e4e7, #27272a));
  --bd-soft: var(--muted, light-dark(#f4f4f5, #18181b));
  --bd-accent: var(--primary, light-dark(#2563eb, #3b82f6));
  --bd-accent-fg: var(--primary-foreground, #ffffff);
  --bd-code-bg: var(--card, light-dark(#f4f4f5, #18181b));
}
:root[data-bd-theme="light"] { color-scheme: light; }
:root[data-bd-theme="dark"] { color-scheme: dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 12px 16px 24px;
  background: var(--bd-bg);
  color: var(--bd-fg);
  font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  overflow-wrap: break-word;
}
h1, h2, h3 { line-height: 1.3; margin: 1.2em 0 0.5em; font-weight: 600; }
h1 { font-size: 18px; margin-top: 0.2em; }
h2 { font-size: 15px; }
h3 { font-size: 13px; }
p, ul, ol, table, blockquote { margin: 0 0 0.8em; }
a { color: var(--bd-accent); text-decoration: underline; text-underline-offset: 2px; }
code {
  font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: var(--bd-code-bg);
  padding: 1px 4px;
  border-radius: 4px;
}
pre {
  margin: 0;
  padding: 10px 12px;
  background: var(--bd-code-bg);
  border: 1px solid var(--bd-border);
  border-radius: 6px;
  overflow-x: auto;
  white-space: pre-wrap;
}
pre code { background: none; padding: 0; font-size: 12px; }
table { border-collapse: collapse; display: block; max-width: 100%; overflow-x: auto; }
th, td { border: 1px solid var(--bd-border); padding: 4px 8px; text-align: left; }
th { background: var(--bd-soft); }
blockquote { border-left: 3px solid var(--bd-border); padding-left: 12px; color: var(--bd-muted); }
hr { border: 0; border-top: 1px solid var(--bd-border); margin: 1.2em 0; }
img { max-width: 100%; height: auto; border-radius: 4px; }
ul, ol { padding-left: 1.4em; }
li { margin: 0.15em 0; }
:focus-visible { outline: 2px solid var(--bd-accent); outline-offset: 2px; }
.bd-context {
  margin: 0 0 0.8em;
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--bd-soft);
  color: var(--bd-muted);
  font-size: 12px;
}
.bd-status {
  position: sticky;
  bottom: 0;
  margin: 0;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--bd-soft);
  font-size: 12px;
  text-align: center;
}
.bd-status:empty { display: none; }
.bd-copy-area { position: fixed; top: 0; left: -9999px; opacity: 0; }
details.bd-section {
  margin: 0 0 0.8em;
  padding: 0 12px;
  border: 1px solid var(--bd-border);
  border-radius: 8px;
}
details.bd-section > summary { padding: 8px 0; cursor: pointer; }
details.bd-section > summary h2 { display: inline; margin: 0; font-size: 14px; }
details.bd-section[open] > summary { margin-bottom: 8px; border-bottom: 1px solid var(--bd-border); }
li.bd-task { list-style: none; margin-left: -1.4em; }
li.bd-task label { cursor: pointer; }
li.bd-task input { margin: 0 0.45em 0 0; accent-color: var(--bd-accent); vertical-align: middle; }
li.bd-task input:checked + span { color: var(--bd-muted); text-decoration: line-through; }
.bd-block {
  margin: 0 0 0.8em;
  border: 1px solid var(--bd-border);
  border-radius: 8px;
  overflow: hidden;
}
.bd-block pre { border: 0; border-radius: 0; background: var(--bd-bg); }
.bd-block-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  background: var(--bd-soft);
  border-bottom: 1px solid var(--bd-border);
  font-size: 12px;
}
.bd-block-title {
  min-width: 0;
  overflow: hidden;
  color: var(--bd-muted);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bd-block-actions { display: flex; flex-shrink: 0; gap: 6px; }
.bd-btn {
  padding: 5px 10px;
  border: 1px solid var(--bd-border);
  border-radius: 6px;
  background: var(--bd-bg);
  color: var(--bd-fg);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}
.bd-btn:hover { background: var(--bd-soft); }
.bd-btn-primary { background: var(--bd-accent); border-color: var(--bd-accent); color: var(--bd-accent-fg); }
.bd-btn-primary:hover { background: var(--bd-accent); filter: brightness(1.1); }
.bd-btn-link {
  padding: 4px 0;
  border: 0;
  background: none;
  color: var(--bd-accent);
  font-size: 13px;
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 2px;
  white-space: normal;
}
.bd-files { margin: 0; padding: 6px 12px; list-style: none; }
`.trim();

const element = (
  tagName: string,
  properties: Properties,
  children: ReadonlyArray<ElementContent>,
): Element => ({
  type: "element",
  tagName,
  properties,
  children: [...children],
});
const text = (value: string): Text => ({ type: "text", value });

const button = (label: string, className: ReadonlyArray<string>, properties: Properties): Element =>
  element("button", { type: "button", className: [...className], ...properties }, [text(label)]);

const pre = (value: string, className: ReadonlyArray<string>): Element =>
  element("pre", {}, [
    element("code", className.length ? { className: [...className] } : {}, [text(`${value}\n`)]),
  ]);

const bar = (title: string, actions: ReadonlyArray<Element>): Element =>
  element("div", { className: ["bd-block-bar"] }, [
    ...(title ? [element("span", { className: ["bd-block-title"] }, [text(title)])] : []),
    ...(actions.length > 0 ? [element("span", { className: ["bd-block-actions"] }, actions)] : []),
  ]);

const copyButton = (value: string): Element =>
  button("Copy", ["bd-btn"], { dataBdAction: "copy", dataBdText: value });

const codeHandler = (blocks: ReadonlyMap<Code, Block>) =>
  ({
    code(_state, node: Code) {
      const block = blocks.get(node);
      if (!block) {
        return element("div", { className: ["bd-block"], dataBdBlock: "code" }, [
          bar(node.lang ?? "", [copyButton(node.value)]),
          pre(node.value, node.lang ? [`language-${node.lang}`] : []),
        ]);
      }
      if (block.kind === "file") {
        return element("div", { className: ["bd-block"], dataBdBlock: "file" }, [
          bar(block.title, []),
          element(
            "ul",
            { className: ["bd-files"] },
            (block.paths ?? []).map((path) =>
              element("li", {}, [
                button(path, ["bd-btn", "bd-btn-link"], { dataBdAction: "file", dataBdPath: path }),
              ]),
            ),
          ),
        ]);
      }
      const primary =
        block.kind === "prompt"
          ? button("Insert prompt", ["bd-btn", "bd-btn-primary"], {
              dataBdAction: "prompt",
              dataBdText: node.value,
            })
          : button("Start thread", ["bd-btn", "bd-btn-primary"], {
              dataBdAction: "thread",
              dataBdText: node.value,
              ...(block.provider ? { dataBdProvider: block.provider } : {}),
              ...(block.mode ? { dataBdMode: block.mode } : {}),
            });
      return element("div", { className: ["bd-block"], dataBdBlock: block.kind }, [
        bar(block.title, [primary, copyButton(node.value)]),
        pre(node.value, []),
      ]);
    },
  }) satisfies NonNullable<RehypeOptions["handlers"]>;

/** Every second-level heading opens a collapsible section that lasts until the next heading. */
const groupSections = (tree: HastRoot): HastRoot => {
  const children: Array<RootContent> = [];
  let section: Element | undefined;
  for (const child of tree.children) {
    if (child.type === "element" && (child.tagName === "h1" || child.tagName === "h2")) {
      if (child.tagName === "h2") {
        section = element("details", { className: ["bd-section"], open: true }, [
          element("summary", {}, [child]),
        ]);
        children.push(section);
        continue;
      }
      section = undefined;
    }
    if (section && child.type !== "doctype") section.children.push(child);
    else children.push(child);
  }
  return { ...tree, children };
};

const textOf = (nodes: ReadonlyArray<Nodes>): string =>
  nodes
    .map((node) =>
      node.type === "text" ? node.value : node.type === "element" ? textOf(node.children) : "",
    )
    .join("");

const taskKey = (label: string, seen: Map<string, number>): string => {
  const base = label.replace(/\s+/g, " ").trim().slice(0, 80) || "task";
  const count = (seen.get(base) ?? 0) + 1;
  seen.set(base, count);
  return count === 1 ? base : `${base}#${count}`;
};

/** Turns the default `<input disabled>` task item into a labelled checkbox with a storage key. */
const wireTasks = (tree: HastRoot): void => {
  const seen = new Map<string, number>();
  const visit = (node: Nodes): void => {
    if (
      node.type === "element" &&
      node.tagName === "li" &&
      node.properties.className?.includes("task-list-item")
    ) {
      wireTask(node, seen);
    }
    if ("children" in node) node.children.forEach(visit);
  };
  visit(tree);
};

const wireTask = (item: Element, seen: Map<string, number>): void => {
  // A tight item holds the input and its inline content directly; a loose one wraps them in a <p>.
  const first = item.children.find((child) => child.type === "element");
  const paragraph = first?.type === "element" && first.tagName === "p" ? first : undefined;
  const inline = paragraph ? paragraph.children : item.children;
  const input = inline[0];
  if (!input || input.type !== "element" || input.tagName !== "input") return;
  const rest = inline.slice(1);
  const leading = rest[0]?.type === "text" && rest[0].value.trim() === "" ? rest.slice(1) : rest;
  const split = leading.findIndex(
    (child) => child.type === "element" && BLOCK_TAGS.has(child.tagName),
  );
  const phrasing = split === -1 ? leading : leading.slice(0, split);
  const trailing = split === -1 ? [] : leading.slice(split);
  input.properties = {
    type: "checkbox",
    dataBdTask: taskKey(textOf(phrasing), seen),
    ...(input.properties.checked === true ? { checked: true } : {}),
  };
  const label = element("label", { className: ["bd-task-label"] }, [
    input,
    element("span", {}, phrasing),
  ]);
  item.properties = { ...item.properties, className: ["bd-task"] };
  if (paragraph) paragraph.children = [label];
  else item.children = [label, ...trailing];
};

const schema: SanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "button", "label"],
  // The default schema narrows className per tag (language-*, task-list-item); the panel sets its own.
  attributes: {
    ...defaultSchema.attributes,
    a: [...ARIA, "className", "dataFootnoteBackref", "dataFootnoteRef", "href"],
    code: ["className"],
    h2: ["className"],
    li: ["className"],
    ol: ["className"],
    ul: ["className"],
    section: ["className", "dataFootnotes"],
    button: ["type", "className", ...DATA_ATTRIBUTES],
    input: ["type", "checked", "className", "dataBdTask"],
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "className", ...DATA_ATTRIBUTES],
  },
  required: { input: { type: "checkbox" } },
  protocols: { ...defaultSchema.protocols, src: ["data"] },
};

const renderBody = (model: PluginModel): string => {
  const blocks = new Map(model.blocks.map((block) => [block.node, block] as const));
  const hast = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { handlers: codeHandler(blocks) })
    .runSync(model.body);
  const grouped = groupSections(hast);
  wireTasks(grouped);
  const clean = unified().use(rehypeSanitize, schema).runSync(grouped);
  return toHtml(clean);
};

const renderManifest = (model: PluginModel, compat: Compat, sourceSha256: string): string => {
  const base = {
    id: model.id,
    name: model.name,
    version: model.version,
    ...(model.description ? { description: model.description } : {}),
    ...(model.author ? { author: model.author } : {}),
    ...(model.icon ? { icon: model.icon } : {}),
    runtime: { type: "static" as const, entry: "index.html" },
    slots: [model.slot],
    subscriptions: [],
  };
  const version2 =
    compat === "bd"
      ? {
          apiVersion: 2,
          permissions: model.permissions,
          network: [],
          ...(model.contributes.length > 0 ? { contributes: { commands: model.contributes } } : {}),
          generatedBy: { tool: COMPILER_TOOL, version: COMPILER_VERSION, sourceSha256 },
        }
      : {};
  return `${JSON.stringify({ ...base, ...version2 }, null, 2)}\n`;
};

const renderIndexHtml = (
  model: PluginModel,
  compat: Compat,
  runtime: string,
  body: string,
): string =>
  [
    "<!doctype html>",
    `<html${compat === "bd" ? ` data-bd-plugin="${model.id}"` : ""} data-bd-compat="${compat}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    toHtml(element("title", {}, [text(model.name)])),
    "<style>",
    STYLE,
    "</style>",
    "</head>",
    "<body>",
    '<p class="bd-context" hidden></p>',
    '<main class="bd-main">',
    body,
    "</main>",
    '<p class="bd-status" role="status" aria-live="polite"></p>',
    "<script>",
    runtime,
    "</script>",
    "</body>",
    "</html>",
    "",
  ].join("\n");

export const runtimeFor = (compat: Compat): string =>
  compat === "bd" ? RUNTIME_SOURCE : RUNTIME_SOURCE.replace(V2_BLOCK, "");

/** The three files of a compiled plugin, in manifest, page, source order. */
export const renderPlugin = (
  model: PluginModel,
  options: { readonly compat: Compat; readonly source: string },
): ReadonlyArray<RenderedFile> => {
  const sourceSha256 = bytesToHex(sha256(new TextEncoder().encode(options.source)));
  return [
    { path: "plugin.json", content: renderManifest(model, options.compat, sourceSha256) },
    {
      path: "index.html",
      content: renderIndexHtml(
        model,
        options.compat,
        runtimeFor(options.compat),
        renderBody(model),
      ),
    },
    { path: "source.md", content: options.source },
  ];
};
