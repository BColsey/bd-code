import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";

import { compile, type Compat, type CompiledPlugin } from "./index.ts";

const fixture = `---
id: release-checklist
name: Release checklist
---

- [ ] Main is green

\`\`\`prompt title="Draft"
Read the commits.
\`\`\`
`;

const compiled = (compat: Compat): CompiledPlugin => {
  const result = compile(fixture, { compat });
  if (!result.ok) throw new Error(result.error.message);
  return result.plugin;
};

const scriptOf = (compat: Compat): string => {
  const html = compiled(compat).files[1]?.content ?? "";
  return html.slice(
    html.indexOf("<script>\n") + "<script>\n".length,
    html.lastIndexOf("\n</script>"),
  );
};

interface FakeEvent {
  readonly target: Element;
  preventDefault: () => void;
}

const ATTRIBUTE_GROUP = /\[\s*([-\w]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/;
const SELECTOR = /^([a-z]*)((?:\[[^\]]*\])*)$/;

/** The little bit of DOM the runtime touches: attribute selectors, delegation, text and checkboxes. */
class Element {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  children: Array<Element | string> = [];
  readonly listeners = new Map<string, Array<(event: FakeEvent) => void>>();
  readonly style = {
    vars: {} as Record<string, string>,
    setProperty: (_name: string, _value: string) => {},
  };
  parent: Element | null = null;
  checked = false;
  hidden = false;
  value = "";

  constructor(tagName: string, attributes: Record<string, string> = {}) {
    this.tagName = tagName.toLowerCase();
    for (const [name, value] of Object.entries(attributes))
      this.attributes.set(name.toLowerCase(), value);
    this.style.setProperty = (name, value) => {
      this.style.vars[name] = value;
    };
  }

  get dataset(): Record<string, string> {
    const dataset: Record<string, string> = {};
    for (const [name, value] of this.attributes) {
      if (!name.startsWith("data-")) continue;
      dataset[
        name.slice(5).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())
      ] = value;
    }
    return dataset;
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(value: string) {
    this.attributes.set("class", value);
  }
  get textContent(): string {
    return this.children
      .map((child) => (typeof child === "string" ? child : child.textContent))
      .join("");
  }
  set textContent(value: string) {
    this.children = [value];
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }
  appendChild(child: Element): Element {
    this.children.push(child);
    child.parent = this;
    return child;
  }
  removeChild(child: Element): void {
    this.children = this.children.filter((candidate) => candidate !== child);
  }
  addEventListener(type: string, listener: (event: FakeEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ target: this, preventDefault: () => {} });
    }
  }

  matches(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed.startsWith(".")) return this.className.split(/\s+/).includes(trimmed.slice(1));
    const parsed = SELECTOR.exec(trimmed);
    if (!parsed) return false;
    if (parsed[1] && parsed[1] !== this.tagName) return false;
    for (const group of parsed[2]?.match(/\[[^\]]*\]/g) ?? []) {
      const [, name, double, single, bare] = ATTRIBUTE_GROUP.exec(group) ?? [];
      if (!name || !this.attributes.has(name.toLowerCase())) return false;
      const expected = double ?? single ?? bare;
      if (expected !== undefined && this.attributes.get(name.toLowerCase()) !== expected)
        return false;
    }
    return true;
  }
  closest(selector: string): Element | null {
    let node: Element | null = this;
    while (node && !node.matches(selector)) node = node.parent;
    return node;
  }
  querySelectorAll(selector: string): Array<Element> {
    const found: Array<Element> = [];
    const visit = (node: Element): void => {
      for (const child of node.children) {
        if (typeof child === "string") continue;
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector: string): Element | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

interface Message {
  readonly version: number;
  readonly type: string;
  readonly id?: string;
  readonly pluginId?: string;
  readonly command?: string;
  readonly payload?: Record<string, unknown>;
}

interface Harness {
  readonly root: Element;
  readonly document: Element;
  readonly posted: Array<Message>;
  readonly local: Map<string, string>;
  readonly copied: Array<string>;
  readonly button: (attributes: Record<string, string>) => Element;
  readonly click: (target: Element) => void;
  readonly command: (name: string) => Message | undefined;
  readonly respond: (
    id: string,
    outcome: { ok: true; result: unknown } | { ok: false; error: string },
  ) => void;
}

interface BootOptions {
  readonly compat: Compat;
  readonly search?: string;
  readonly sdk?: {
    readonly via: "BDPlugin" | "M3Plugin";
    readonly command: (name: string) => Promise<unknown>;
  };
  readonly storageThrows?: boolean;
}

const boot = (options: BootOptions): Harness => {
  const root = new Element("html", {
    "data-bd-compat": options.compat,
    ...(options.compat === "bd" ? { "data-bd-plugin": "release-checklist" } : {}),
  });
  const document = new Element("#document");
  const body = new Element("body");
  const posted: Array<Message> = [];
  const local = new Map<string, string>();
  const copied: Array<string> = [];
  const windowListeners = new Map<string, (event: { data: unknown }) => void>();
  const window = {
    location: { search: options.search ?? "" },
    parent: { postMessage: (message: Message) => void posted.push(message) },
    localStorage: {
      getItem: (key: string) => {
        if (options.storageThrows) throw new Error("SecurityError");
        return local.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (options.storageThrows) throw new Error("SecurityError");
        local.set(key, value);
      },
    },
    addEventListener: (type: string, listener: (event: { data: unknown }) => void) =>
      windowListeners.set(type, listener),
    ...(options.sdk
      ? {
          // With both present, BDPlugin must win; M3Plugin is the only SDK in the other case.
          M3Plugin:
            options.sdk.via === "M3Plugin"
              ? { command: options.sdk.command }
              : {
                  command: () => Promise.reject(new Error("M3Plugin was used instead of BDPlugin")),
                },
          ...(options.sdk.via === "BDPlugin" ? { BDPlugin: { command: options.sdk.command } } : {}),
        }
      : {}),
  };
  Object.assign(document, {
    documentElement: root,
    body,
    createElement: (tagName: string) => new Element(tagName),
    execCommand: () => true,
    querySelector: (selector: string) => root.querySelector(selector),
    querySelectorAll: (selector: string) => root.querySelectorAll(selector),
  });
  root.appendChild(body);
  body.appendChild(new Element("p", { class: "bd-status" }));
  body.appendChild(new Element("p", { class: "bd-context", hidden: "" }));
  body
    .appendChild(new Element("main"))
    .appendChild(new Element("li"))
    .appendChild(new Element("label"))
    .appendChild(new Element("input", { type: "checkbox", "data-bd-task": "Main is green" }));
  const context = NodeVM.createContext({
    window,
    document,
    navigator: {
      clipboard: {
        writeText: (text: string) => {
          copied.push(text);
          return Promise.resolve();
        },
      },
    },
    URLSearchParams,
    setTimeout,
    clearTimeout,
  });
  new NodeVM.Script(scriptOf(options.compat)).runInContext(context);
  return {
    root,
    document,
    posted,
    local,
    copied,
    button: (attributes) => {
      const button = new Element("button", { type: "button", ...attributes });
      body.appendChild(button);
      return button;
    },
    click: (target) => {
      for (const listener of document.listeners.get("click") ?? [])
        listener({ target, preventDefault: () => {} });
    },
    command: (name) => posted.find((message) => message.command === name),
    respond: (id, outcome) =>
      windowListeners.get("message")?.({
        data: {
          version: 1,
          type: options.compat === "bd" ? "bd:response" : "m3:response",
          id,
          ...outcome,
        },
      }),
  };
};

const settle = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const commands = (harness: Harness): Array<string> =>
  harness.posted.flatMap((m) => (m.command ? [m.command] : []));
const taskIn = (harness: Harness): Element =>
  harness.document.querySelectorAll("input[type=checkbox][data-bd-task]")[0]!;
const readyId = (harness: Harness): string => harness.command("plugin:ready")?.id ?? "";

describe("runtime", () => {
  it("is a valid script in both compatibility modes", () => {
    for (const compat of ["bd", "m3-v1"] as const) {
      expect(
        () => new NodeVM.Script(scriptOf(compat), { filename: `runtime-${compat}.js` }),
      ).not.toThrow();
    }
    expect(scriptOf("bd")).toContain("storage:get");
    for (const command of ["storage:get", "storage:set", "context:get", "theme:get"]) {
      expect(scriptOf("m3-v1").includes(command), command).toBe(false);
    }
    expect(scriptOf("bd")).not.toContain("</script");
  });

  it("wires prompt, thread, file and copy buttons to bridge commands", async () => {
    const h = boot({ compat: "bd" });
    h.click(h.button({ "data-bd-action": "prompt", "data-bd-text": "Read the commits." }));
    h.click(
      h.button({
        "data-bd-action": "thread",
        "data-bd-text": "Run the checks.",
        "data-bd-provider": "codex",
        "data-bd-mode": "plan",
      }),
    );
    h.click(h.button({ "data-bd-action": "file", "data-bd-path": "docs/RELEASING.md" }));
    h.click(h.button({ "data-bd-action": "copy", "data-bd-text": "line one\nline two" }));
    await settle();

    expect(h.posted).toEqual([
      expect.objectContaining({ command: "plugin:ready", payload: {} }),
      {
        version: 1,
        type: "bd:command",
        id: expect.any(String),
        pluginId: "release-checklist",
        command: "prompt:inject",
        payload: { text: "Read the commits." },
      },
      expect.objectContaining({
        command: "thread:create",
        payload: { text: "Run the checks.", provider: "codex", mode: "plan" },
      }),
      expect.objectContaining({ command: "file:open", payload: { path: "docs/RELEASING.md" } }),
    ]);
    expect(h.copied).toEqual(["line one\nline two"]);
    expect(h.document.querySelector(".bd-status")?.textContent).toBe("Copied");
  });

  it("keeps checkbox state in browser storage when the host grants nothing", async () => {
    const h = boot({ compat: "bd" });
    h.respond(readyId(h), { ok: true, result: { url: "https://app/", pathname: "/" } });
    await settle();
    expect(taskIn(h).getAttribute("data-bd-task")).toBe("Main is green");

    taskIn(h).checked = true;
    taskIn(h).dispatch("change");
    await settle();

    expect(h.local.get("release-checklist:task:Main is green")).toBe("1");
    expect(commands(h)).toEqual(["plugin:ready"]);
  });

  it("reads and writes the host's storage when the ready reply grants it", async () => {
    const h = boot({ compat: "bd" });
    h.respond(readyId(h), {
      ok: true,
      result: { apiVersion: 2, permissions: ["storage"], theme: "dark" },
    });
    await settle();
    expect(h.root.getAttribute("data-bd-theme")).toBe("dark");
    const get = h.command("storage:get");
    expect(get?.payload).toEqual({ key: "release-checklist:task:Main is green" });

    h.respond(get?.id ?? "", { ok: true, result: "1" });
    await settle();
    expect(taskIn(h).checked).toBe(true);

    taskIn(h).checked = false;
    taskIn(h).dispatch("change");
    await settle();
    expect(h.command("storage:set")?.payload).toEqual({
      key: "release-checklist:task:Main is green",
      value: "0",
    });
    expect(h.local.get("release-checklist:task:Main is green")).toBe("0");
  });

  it("falls back to browser storage when the host refuses storage", async () => {
    const h = boot({ compat: "bd" });
    h.respond(readyId(h), { ok: true, result: { apiVersion: 2, permissions: ["storage"] } });
    await settle();
    h.respond(h.command("storage:get")?.id ?? "", { ok: false, error: "storage is not granted" });
    await settle();

    taskIn(h).checked = true;
    taskIn(h).dispatch("change");
    await settle();

    expect(commands(h)).toContain("storage:get");
    expect(commands(h)).not.toContain("storage:set");
    expect(h.local.get("release-checklist:task:Main is green")).toBe("1");
  });

  it("follows the host's theme and context", async () => {
    const h = boot({ compat: "bd" });
    h.respond(readyId(h), {
      ok: true,
      result: {
        apiVersion: 2,
        permissions: [],
        context: { projectId: "p1", projectName: "bd-code", threadTitle: "Fix" },
      },
    });
    await settle();
    expect(commands(h)).toEqual(["plugin:ready", "theme:get"]);
    h.respond(h.command("theme:get")?.id ?? "", {
      ok: true,
      result: { theme: { mode: "light", variables: { "--background": "#fff" } } },
    });
    await settle();

    expect(h.root.getAttribute("data-bd-theme")).toBe("light");
    expect(h.root.style.vars["--background"]).toBe("#fff");
    expect(h.root.getAttribute("data-bd-project")).toBe("p1");
    const line = h.document.querySelector(".bd-context");
    expect(line?.textContent).toBe("Project: bd-code \u00b7 Thread: Fix");
    expect(line?.hidden).toBe(false);
  });

  it("uses window.BDPlugin when present and window.M3Plugin otherwise", async () => {
    const calls: Array<string> = [];
    const record = (name: string) => {
      calls.push(name);
      return Promise.resolve({});
    };
    const bd = boot({ compat: "bd", sdk: { via: "BDPlugin", command: record } });
    await settle();
    expect(calls).toEqual(["plugin:ready"]);
    expect(bd.posted).toEqual([]);

    calls.length = 0;
    const legacy = boot({ compat: "bd", sdk: { via: "M3Plugin", command: record } });
    await settle();
    expect(calls).toEqual(["plugin:ready"]);
    expect(legacy.posted).toEqual([]);
  });

  it("reads the plugin id from the query in m3-v1 mode and from the page in bd mode", () => {
    expect(
      boot({ compat: "m3-v1", search: "?m3_plugin_id=legacy" }).command("plugin:ready")?.pluginId,
    ).toBe("legacy");
    expect(
      boot({ compat: "m3-v1", search: "?bd_plugin_id=here" }).command("plugin:ready")?.pluginId,
    ).toBe("here");
    expect(boot({ compat: "m3-v1" }).command("plugin:ready")?.pluginId).toBe("unknown");
    expect(
      boot({ compat: "bd", search: "?m3_plugin_id=other" }).command("plugin:ready")?.pluginId,
    ).toBe("release-checklist");
  });

  it("speaks bd: names in bd mode and version 1's m3: names in m3-v1 mode", () => {
    expect(boot({ compat: "bd" }).command("plugin:ready")?.type).toBe("bd:command");
    expect(boot({ compat: "m3-v1" }).command("plugin:ready")?.type).toBe("m3:command");
  });

  it("keeps working when browser storage is refused", () => {
    const h = boot({ compat: "m3-v1", search: "?m3_plugin_id=legacy", storageThrows: true });
    expect(() => {
      taskIn(h).checked = true;
      taskIn(h).dispatch("change");
    }).not.toThrow();
    expect(commands(h)).toEqual(["plugin:ready"]);
  });
});
