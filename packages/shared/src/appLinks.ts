import { APP_LINK_SCHEMES } from "./appLinkSchemes.ts";

/** Schemes the browser engine loads itself; every other scheme names an app the OS opens. */
const BROWSER_PROTOCOLS = [
  "about:",
  "blob:",
  "chrome:",
  "data:",
  "devtools:",
  "file:",
  "filesystem:",
  "http:",
  "https:",
  "javascript:",
  "view-source:",
];

const browserProtocols: ReadonlySet<string> = new Set(BROWSER_PROTOCOLS);
const appLinkProtocols: ReadonlySet<string> = new Set(
  APP_LINK_SCHEMES.map((scheme) => `${scheme}:`),
);

/** Every channel's link prefix, as a router's `prefixes` lists them. */
export const APP_LINK_PREFIXES: ReadonlyArray<string> = APP_LINK_SCHEMES.map(
  (scheme) => `${scheme}://`,
);

/** Whether a URL protocol (`bdcode:`, `bdcode-dev:`, `bdcode-preview:`) is one of this app's channels. */
export function isAppLinkProtocol(protocol: string): boolean {
  return appLinkProtocols.has(protocol);
}

/** The normalized URL when it is an app link, such as `obsidian:` or `mailto:`, otherwise null. */
export function appLinkUrl(rawUrl: string): string | null {
  const url = URL.parse(rawUrl);
  return url === null || browserProtocols.has(url.protocol) ? null : url.href;
}
