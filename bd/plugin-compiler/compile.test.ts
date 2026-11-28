// @effect-diagnostics nodeBuiltinImport:off -- the golden tests read fixture folders from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { compile, type Compat, type CompiledPlugin } from "./index.ts";

const FIXTURES = NodePath.join(import.meta.dirname, "fixtures");
const COMPATS: ReadonlyArray<Compat> = ["bd", "m3-v1"];

type File = { readonly path: string; readonly content: string };

/** Expected files carry a `.snapshot` suffix so the repository's HTML formatter leaves them alone. */
const SNAPSHOT = ".snapshot";

const readFiles = (dir: string, prefix = ""): ReadonlyArray<File> =>
  NodeFS.readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = NodePath.join(dir, entry.name);
      return entry.isDirectory()
        ? readFiles(path, `${prefix}${entry.name}/`)
        : [{ path: `${prefix}${entry.name}`, content: NodeFS.readFileSync(path, "utf8") }];
    })
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => {
      expect(file.path.endsWith(SNAPSHOT), `expected file without ${SNAPSHOT}: ${file.path}`).toBe(
        true,
      );
      return { path: file.path.slice(0, -SNAPSHOT.length), content: file.content };
    });

const fixtureNames = (): ReadonlyArray<string> =>
  NodeFS.readdirSync(FIXTURES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

const fixture = (name: string): string =>
  NodeFS.readFileSync(NodePath.join(FIXTURES, name, "source.md"), "utf8");

const compiled = (source: string, compat: Compat = "bd"): CompiledPlugin => {
  const result = compile(source, { compat });
  if (!result.ok) throw new Error(result.error.message);
  return result.plugin;
};

const bytes = (plugin: CompiledPlugin): string =>
  plugin.files.map((file) => `${file.path}\n${file.content}`).join("\u0000");

const file = (plugin: CompiledPlugin, path: string): string =>
  plugin.files.find((f) => f.path === path)?.content ?? "";

const manifest = (plugin: CompiledPlugin): Record<string, unknown> =>
  JSON.parse(file(plugin, "plugin.json")) as Record<string, unknown>;

const script = (plugin: CompiledPlugin): string => {
  const html = file(plugin, "index.html");
  return html.slice(
    html.indexOf("<script>\n") + "<script>\n".length,
    html.lastIndexOf("\n</script>"),
  );
};

const expectMatches = (plugin: CompiledPlugin, dir: string, label: string): void => {
  const expected = readFiles(dir);
  const actual = [...plugin.files].sort((a, b) => a.path.localeCompare(b.path));
  expect(
    actual.map((f) => f.path),
    `${label}: file list`,
  ).toEqual(expected.map((f) => f.path));
  for (const [index, expectedFile] of expected.entries()) {
    expect(
      actual[index]?.content === expectedFile.content,
      `${label}: ${expectedFile.path} differs`,
    ).toBe(true);
  }
};

const MALFORMED: ReadonlyArray<[string, string]> = [
  ["empty file", ""],
  ["only whitespace", " \n\n"],
  ["no header", "# Title\n\nBody\n"],
  ["unclosed header", "---\nid: a\nname: A\n\n# Body\n"],
  ["header not YAML", "---\nid: [unclosed\nname: A\n---\nbody"],
  ["header is a list", "---\n- id\n- name\n---\n"],
  ["header is a scalar", "---\njust text\n---\n"],
  ["empty header", "---\n---\n"],
  ["tab indentation", "---\nid: a\n\tname: A\n---\n"],
  ["duplicate keys", "---\nid: a\nid: b\nname: A\n---\n"],
  ["missing id", "---\nname: A\n---\n"],
  ["missing name", "---\nid: a\n---\n"],
  ["id with wrong characters", "---\nid: Release Checklist!\nname: A\n---\n"],
  ["id only dots", "---\nid: ..\nname: A\n---\n"],
  ["id not text", "---\nid: [a, b]\nname: A\n---\n"],
  ["id too long", `---\nid: ${"a".repeat(129)}\nname: A\n---\n`],
  ["bad slot", "---\nid: a\nname: A\nslot: rightpanel\n---\n"],
  ["unknown field", "---\nid: a\nname: A\npermissions: [prompt:inject]\n---\n"],
  ["kind spec", "---\nid: a\nname: A\nkind: spec\n---\n"],
  ["commands not boolean", "---\nid: a\nname: A\ncommands: yes\n---\n"],
  ["version not text", "---\nid: a\nname: A\nversion: 0.1\n---\n"],
  ["unclosed prompt fence", "---\nid: a\nname: A\n---\n\n```prompt\nDo it"],
  ["unclosed plain fence", "---\nid: a\nname: A\n---\n\ntext\n\n```\ncode"],
  ["remote image", "---\nid: a\nname: A\n---\n\n![x](https://example.com/x.png)"],
  ["relative image", "---\nid: a\nname: A\n---\n\n![x](./logo.png)"],
  [
    "reference image remote",
    "---\nid: a\nname: A\n---\n\n![x][r]\n\n[r]: https://example.com/x.png",
  ],
  ["html data image", "---\nid: a\nname: A\n---\n\n![x](data:text/html;base64,PHNjcmlwdD4=)"],
  [
    "oversized image",
    `---\nid: a\nname: A\n---\n\n![x](data:image/png;base64,${"A".repeat(500_001)})`,
  ],
  ["empty file block", "---\nid: a\nname: A\n---\n\n```file\n\n```"],
  ["unknown attribute", '---\nid: a\nname: A\n---\n\n```thread unknown="x"\nRun.\n```'],
  ["broken attributes", '---\nid: a\nname: A\n---\n\n```prompt title="unclosed\nDo.\n```'],
  ["10 MB body", `---\nid: big\nname: Big\n---\n\n${"word ".repeat(2_000_000)}`],
  ["lone surrogate in header", "---\nid: a\nname: \uD800\n---\n"],
  ["lone surrogate in body", "---\nid: a\nname: A\n---\n\nbody \uD800"],
  [
    "lone surrogate in block",
    "---\nid: a\nname: A\n---\n\n```prompt\n\uD800\n```\n\n```file\nx\uD800y\n```",
  ],
];

const ODD_BUT_VALID: ReadonlyArray<[string, string]> = [
  ["crlf", "---\r\nid: a\r\nname: A\r\n---\r\n\r\n- [ ] a"],
  ["byte order mark", "\uFEFF---\nid: a\nname: A\n---\n"],
  ["nul bytes", "---\nid: a\nname: A\n---\n\n\u0000\u0000"],
  ["deep nesting", `---\nid: a\nname: A\n---\n\n${"> ".repeat(2000)}deep`],
  [
    "many checkboxes",
    `---\nid: a\nname: A\n---\n\n${Array.from({ length: 3000 }, (_, i) => `- [ ] item ${i}`).join("\n")}`,
  ],
  ["header closed with dots", "---\nid: a\nname: A\n...\nbody"],
  ["blank lines before header", "\n\n---\nid: a\nname: A\n---\nbody"],
  ["empty body", "---\nid: a\nname: A\n---\n"],
  ["html looking text", "---\nid: a\nname: A\n---\n\n&lt;script&gt;alert(1)&lt;/script&gt;"],
];

const LINES: ReadonlyArray<[string, string, number]> = [
  [
    "remote image on its line",
    "---\nid: a\nname: A\n---\n\ntext\n\n![x](https://example.com/x.png)",
    8,
  ],
  ["unclosed fence at the fence", "---\nid: a\nname: A\n---\n\n## Heading\n\n```thread\nRun.\n", 8],
  [
    "unknown attribute at the fence",
    '---\nid: a\nname: A\n---\n\n```prompt bogus="1"\nDo.\n```',
    6,
  ],
  ["bad id at the id", "---\nname: A\nid: Wrong Id\n---\n", 3],
  ["unknown field at the field", "---\nid: a\nname: A\nslot: modal\nextra: 1\n---\n", 5],
  ["yaml error at its line", "---\nid: a\nname: [unclosed\n---\n", 3],
  ["missing header at line one", "# nope", 1],
  ["unclosed header at the opening fence", "\n\n---\nid: a\nname: A", 3],
];

describe("compile", () => {
  it("compiles every fixture to exactly its expected files", () => {
    const names = fixtureNames();
    expect(names).toContain("release-checklist");
    for (const name of names) {
      const source = fixture(name);
      expectMatches(compiled(source), NodePath.join(FIXTURES, name, "expected"), name);
      const legacy = NodePath.join(FIXTURES, name, "expected-m3-v1");
      if (NodeFS.existsSync(legacy))
        expectMatches(compiled(source, "m3-v1"), legacy, `${name} (m3-v1)`);
    }
  });

  it("gives the same bytes for the same source and options", () => {
    for (const name of fixtureNames()) {
      for (const compat of COMPATS) {
        const source = fixture(name);
        expect(
          bytes(compiled(source, compat)) === bytes(compiled(source, compat)),
          `${name} ${compat}`,
        ).toBe(true);
      }
    }
  });

  it("returns an error with a line for malformed input and never throws", () => {
    for (const compat of COMPATS) {
      for (const [name, source] of MALFORMED) {
        const result = compile(source, { compat });
        expect(result.ok, `${name} (${compat})`).toBe(false);
        if (!result.ok) {
          expect(
            Number.isInteger(result.error.line) && result.error.line >= 1,
            `${name}: ${result.error.message}`,
          ).toBe(true);
          expect(result.error.message.length, name).toBeGreaterThan(0);
        }
      }
    }
  });

  it("names the line the error is about", () => {
    for (const [name, source, line] of LINES) {
      const result = compile(source);
      expect(result.ok, name).toBe(false);
      if (!result.ok) expect(result.error.line, name).toBe(line);
    }
  });

  it("compiles odd but valid input deterministically", () => {
    for (const [name, source] of ODD_BUT_VALID) {
      const plugin = compiled(source);
      expect(bytes(plugin) === bytes(compiled(source)), name).toBe(true);
    }
  });

  it("strips every script, handler, remote image and script URL from the sanitiser fixture", () => {
    const html = file(compiled(fixture("sanitiser")), "index.html");
    expect(html.match(/<script\b/gi)?.length).toBe(1);
    expect(html.match(/<\/script>/gi)?.length).toBe(1);
    expect(html.match(/<style\b/gi)?.length).toBe(1);
    for (const payload of [
      "onerror",
      "onclick",
      "onmouseover",
      "<iframe",
      "<form",
      "<input",
      "javascript:",
      "vbscript:",
      "data:text/html",
      "evil.example",
      "url(",
      "alert(",
      "raw div",
    ]) {
      expect(html.toLowerCase().includes(payload), payload).toBe(false);
    }
    expect(html).toContain('<a href="https://example.com/safe">site</a>');
  });

  it("grants exactly the permissions the body needs and none else", () => {
    const four = ["prompt:inject", "threads:create", "files:open", "storage"];
    expect(manifest(compiled(fixture("release-checklist"))).permissions).toEqual(four);
    expect(manifest(compiled(fixture("kitchen-sink"))).permissions).toEqual(four);
    const plain = manifest(compiled(fixture("plain-notes")));
    expect(plain.permissions).toEqual([]);
    expect(JSON.stringify(plain)).not.toContain("prompt:inject");
    const sanitiser = manifest(compiled(fixture("sanitiser")));
    expect(sanitiser.permissions).toEqual([]);
    expect("permissions" in manifest(compiled(fixture("release-checklist"), "m3-v1"))).toBe(false);
  });

  it("writes a version 1 plugin whose script knows no version 2 command", () => {
    const legacy = compiled(fixture("release-checklist"), "m3-v1");
    const json = manifest(legacy);
    for (const field of ["apiVersion", "permissions", "network", "contributes", "generatedBy"]) {
      expect(field in json, field).toBe(false);
    }
    expect(json).toMatchObject({
      id: "release-checklist",
      name: "Release checklist",
      version: "0.1.0",
      runtime: { type: "static", entry: "index.html" },
      slots: ["right-panel"],
      subscriptions: [],
    });
    const legacyScript = script(legacy);
    for (const command of ["storage:get", "storage:set", "context:get", "theme:get"]) {
      expect(legacyScript.includes(command), command).toBe(false);
      expect(file(legacy, "index.html").includes(command), command).toBe(false);
    }
    expect(legacyScript).toContain('params.get("m3_plugin_id")');
    expect(file(legacy, "index.html")).not.toContain("data-bd-plugin=");
    expect(file(legacy, "index.html")).toContain('data-bd-compat="m3-v1"');

    const modern = compiled(fixture("release-checklist"));
    expect(manifest(modern)).toMatchObject({
      apiVersion: 2,
      permissions: ["prompt:inject", "threads:create", "files:open", "storage"],
      network: [],
      generatedBy: { tool: "bdcode-plugin-compiler", version: "0.1.0" },
    });
    expect(file(modern, "index.html")).toContain('data-bd-plugin="release-checklist"');
    for (const command of ["storage:get", "storage:set", "context:get", "theme:get"]) {
      expect(script(modern)).toContain(command);
    }
  });

  it("keeps the page free of network loads and the original source for rebuilds", () => {
    for (const compat of COMPATS) {
      const plugin = compiled(fixture("release-checklist"), compat);
      const html = file(plugin, "index.html");
      expect(html).toContain("default-src 'none'");
      expect(html).toContain("connect-src 'none'");
      expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)="https?:/);
      expect(plugin.files.map((f) => f.path)).toEqual(["plugin.json", "index.html", "source.md"]);
      expect(file(plugin, "source.md")).toBe(fixture("release-checklist"));
    }
  });

  it("lists prompt and thread blocks as commands when the header asks for it", () => {
    const json = manifest(compiled(fixture("kitchen-sink"))) as {
      contributes?: { commands: unknown };
    };
    expect(json.contributes).toEqual({
      commands: [
        {
          id: "deploy-guide.prompt",
          title: "Summarise open incidents from the last 24 hours.",
          prompt: "Summarise open incidents from the last 24 hours.",
        },
        {
          id: "deploy-guide.plan-the-rollouts",
          title: "Plan the rollouts",
          prompt: "Draft a rollout plan for three regions with a pause after each.",
          thread: true,
          provider: "codex",
          mode: "plan",
        },
      ],
    });
    expect("contributes" in manifest(compiled(fixture("kitchen-sink"), "m3-v1"))).toBe(false);
    expect("contributes" in manifest(compiled(fixture("release-checklist")))).toBe(false);
  });

  it("rejects an unknown compat without throwing", () => {
    const result = compile(fixture("plain-notes"), { compat: "t3" as Compat });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.line).toBe(1);
  });
});
