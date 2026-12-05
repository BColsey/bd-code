// @effect-diagnostics nodeBuiltinImport:off -- reads the compiler's golden manifests from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { validatePluginManifest } from "../../m3/plugin-host/manifest.ts";
import { normalizeNetworkOrigin } from "./manifest.ts";

const v1Static = {
  id: "prompt-dashboard",
  name: "Prompt Dashboard",
  version: "1.0.0",
  runtime: { type: "static", entry: "index.html" },
  slots: ["sidebar-tab", "modal"],
  subscriptions: ["thread:updated", "agent:spawned"],
};
const v1Sidecar = {
  id: "vikunja-sync",
  runtime: { type: "sidecar", command: "node", args: ["server.mjs"], env: { "A=B": "x" } },
};
const v2Panel = {
  id: "notes",
  name: "Notes",
  apiVersion: 2,
  permissions: ["prompt:inject", "storage", "storage"],
  network: ["https://API.example.com:443/"],
  contributes: { commands: [{ id: "notes.draft", title: "Draft", prompt: "  Draft it.\n" }] },
  generatedBy: { tool: "bdcode-plugin-compiler", version: "0.1.0", sourceSha256: "a".repeat(64) },
};

const goldenManifests = (): ReadonlyArray<string> => {
  const fixtures = NodePath.join(import.meta.dirname, "../plugin-compiler/fixtures");
  return NodeFS.readdirSync(fixtures).flatMap((fixture) =>
    ["expected", "expected-m3-v1"]
      .map((folder) => NodePath.join(fixtures, fixture, folder, "plugin.json.snapshot"))
      .filter((path) => NodeFS.existsSync(path)),
  );
};

describe("manifest version 1", () => {
  it.each([
    ["static", v1Static],
    ["sidecar", v1Sidecar],
    ["minimal", { name: "Just a name" }],
  ])("a version 1 %s manifest validates with no version 2 fields", (_label, raw) => {
    const result = validatePluginManifest(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.apiVersion).toBeUndefined();
    expect(result.manifest.permissions).toBeUndefined();
  });

  it("ignores version 2 fields, valid or not, when apiVersion is absent or 1", () => {
    for (const apiVersion of [undefined, 1]) {
      const result = validatePluginManifest({
        ...v1Static,
        apiVersion,
        permissions: ["root:everything"],
        network: ["*"],
        contributes: "nonsense",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.manifest).not.toHaveProperty("permissions");
      expect(result.manifest).not.toHaveProperty("network");
      expect(result.manifest).not.toHaveProperty("contributes");
    }
  });
});

describe("manifest version 2", () => {
  it("passes the version 2 fields through in normal form", () => {
    const result = validatePluginManifest(v2Panel);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.apiVersion).toBe(2);
    expect(result.manifest.permissions).toEqual(["prompt:inject", "storage"]);
    expect(result.manifest.network).toEqual(["https://api.example.com"]);
    expect(result.manifest.contributes?.commands[0]?.prompt).toBe("  Draft it.\n");
    expect(result.manifest.generatedBy?.tool).toBe("bdcode-plugin-compiler");
  });

  it("accepts every manifest the compiler writes", () => {
    const paths = goldenManifests();
    expect(paths.length).toBeGreaterThan(3);
    for (const path of paths) {
      const result = validatePluginManifest(JSON.parse(NodeFS.readFileSync(path, "utf8")));
      expect(result, path).toMatchObject({ ok: true });
    }
  });

  it.each([
    ["an unknown apiVersion", { apiVersion: 3 }, /apiVersion/],
    ["an apiVersion that is a string", { apiVersion: "2" }, /apiVersion/],
    ["an unknown permission", { permissions: ["prompt:inject", "shell"] }, /Unknown permission/],
    ["a permission list that is not a list", { permissions: "storage" }, /list/],
    ["a wildcard origin", { network: ["https://*.example.com"] }, /network/],
    ["an http origin", { network: ["http://example.com"] }, /network/],
    ["an origin with a path", { network: ["https://example.com/api"] }, /network/],
    ["an IPv6 origin", { network: ["https://[::1]"] }, /network/],
    ["the sidecar permission on a static panel", { permissions: ["sidecar"] }, /sidecar/],
    [
      "a prompt command without prompt:inject",
      { contributes: { commands: [{ id: "a", title: "A", prompt: "x" }] } },
      /prompt:inject/,
    ],
    [
      "a thread command without threads:create",
      {
        permissions: ["prompt:inject"],
        contributes: { commands: [{ id: "a", title: "A", prompt: "x", thread: true }] },
      },
      /threads:create/,
    ],
    [
      "a command id with upper case",
      {
        permissions: ["prompt:inject"],
        contributes: { commands: [{ id: "Bad", title: "A", prompt: "x" }] },
      },
      /id/,
    ],
    ["a generatedBy without a hash", { generatedBy: { tool: "x", version: "1" } }, /generatedBy/],
  ])("refuses %s", (_label, fields, error) => {
    const result = validatePluginManifest({ id: "p", apiVersion: 2, ...fields });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(error);
  });

  it("ties a sidecar runtime to the sidecar permission and checks its env names", () => {
    const runtime = { type: "sidecar", command: "node", args: [] };
    expect(validatePluginManifest({ id: "h", apiVersion: 2, runtime }).ok).toBe(false);
    expect(
      validatePluginManifest({ id: "h", apiVersion: 2, permissions: ["sidecar"], runtime }).ok,
    ).toBe(true);
    const badEnv = validatePluginManifest({
      id: "h",
      apiVersion: 2,
      permissions: ["sidecar"],
      runtime: { ...runtime, env: { "LD_PRELOAD=x": "y" } },
    });
    expect(badEnv.ok).toBe(false);
  });
});

describe("normalizeNetworkOrigin", () => {
  it.each([
    ["https://Example.com", "https://example.com"],
    ["wss://socket.example.com:8443", "wss://socket.example.com:8443"],
    ["https://example.com/", "https://example.com"],
    ["https://example.com/.", undefined],
    ["https://example.com?", undefined],
    ["https://user@example.com", undefined],
    ["https://example.com; script-src *", undefined],
    [" https://example.com", undefined],
    ["data:text/html,hi", undefined],
    [42, undefined],
  ])("%s → %s", (raw, expected) => {
    expect(normalizeNetworkOrigin(raw)).toBe(expected);
  });
});
