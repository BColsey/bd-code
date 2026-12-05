// @effect-diagnostics nodeBuiltinImport:off -- the test reads the installed module the plugin redirects.
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { undiciSeaPlugin } from "./undiciSea.ts";

const resolve = (plugin: ReturnType<typeof undiciSeaPlugin>, source: string, importer?: string) => {
  const hook = plugin.resolveId;
  if (hook === undefined) throw new Error("the plugin has no resolveId hook");
  const handler = typeof hook === "function" ? hook : hook.handler;
  return handler.call({} as never, source, importer, { isEntry: false });
};

const platformNodeDist = NodePath.join(
  NodePath.dirname(
    NodeModule.createRequire(import.meta.url).resolve("@effect/platform-node/package.json"),
  ),
  "dist",
);

describe("undiciSeaPlugin", () => {
  it("redirects only NodeHttpClient's lazy Undici import to the shim", () => {
    const plugin = undiciSeaPlugin();
    const nodeHttpClient = NodePath.join(platformNodeDist, "NodeHttpClient.js");
    const shim = resolve(plugin, "./Undici.js", nodeHttpClient);
    assert.include(String(shim), "undici-sea-shim.ts");
    assert.isUndefined(resolve(plugin, "./Undici.js", NodePath.join(platformNodeDist, "Other.js")));
    assert.isUndefined(resolve(plugin, "./NodeHttpClient.js", nodeHttpClient));
    assert.isUndefined(resolve(plugin, "./Undici.js", undefined));
  });

  it("the shim exports every name NodeHttpClient reads from the namespace", () => {
    const nodeHttpClient = NodeFS.readFileSync(
      NodePath.join(platformNodeDist, "NodeHttpClient.js"),
      "utf8",
    );
    const read = new Set(
      [...nodeHttpClient.matchAll(/\b(?:_|undici)\.([A-Z][A-Za-z0-9]*)/g)].map((m) => m[1]!),
    );
    assert.isAtLeast(read.size, 1);
    const shim = NodeFS.readFileSync(new URL("./undici-sea-shim.ts", import.meta.url), "utf8");
    for (const name of read) assert.include(shim, `export const ${name} =`, name);
  });
});
