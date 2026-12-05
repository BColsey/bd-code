// Stands in for @effect/platform-node's Undici.js inside the single-executable; see undiciSea.ts.
// The real module re-exports `undici` with ESM imports, which a Node single-executable cannot
// resolve. createRequire loads the copy staged in node_modules beside the executable, as
// src/outboundHttp.ts does.
import * as NodeModule from "node:module";

const undici = NodeModule.createRequire(import.meta.url)("undici") as typeof import("undici");

export default undici;

// The names NodeHttpClient.js reads from the namespace it loads lazily. One it needs and this
// shim lacks fails the bundle with "not exported", so a newer @effect/platform-node is caught
// at build time rather than at runtime.
export const Agent = undici.Agent;
export const FormData = undici.FormData;
export const getGlobalDispatcher = undici.getGlobalDispatcher;
