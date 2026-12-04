import type { Plugin } from "vite-plus";

/**
 * `@effect/platform-node`'s NodeHttpClient loads `./Undici.js` lazily, and that module re-exports
 * the `undici` package with ESM imports. Bundled into one chunk, those imports are hoisted to the
 * top, where a Node single-executable cannot resolve them (apps/server/scripts/cli.ts rejects the
 * build). Point the lazy import at a shim that loads undici through createRequire instead. Only the
 * single-executable needs it: the plain bundle resolves externals from disk.
 */
const NODE_HTTP_CLIENT = "@effect/platform-node/dist/NodeHttpClient.js";
const SHIM = `${import.meta.dirname}/undici-sea-shim.ts`;

export function undiciSeaPlugin(): Plugin {
  return {
    name: "bdcode:undici-sea",
    resolveId(source, importer) {
      return source === "./Undici.js" && importer?.endsWith(NODE_HTTP_CLIENT) ? SHIM : undefined;
    },
  };
}
