import type { Plugin } from "vite-plus";

/**
 * NodeHttpClient loads `./Undici.js` lazily, whose ESM imports of `undici` a single-executable
 * cannot resolve once hoisted (build-exe rejects them). Point that one import at a shim that
 * loads undici through createRequire; the plain bundle resolves externals from disk.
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
