// Content security policy for plugin panels (guide 5.6). Pure, so it can be tested on its own.
import { normalizeNetworkOrigin } from "./manifest.ts";

export interface PanelCspOptions {
  /** Origins the user granted. Anything that is not an exact https/wss origin is dropped. */
  readonly network?: ReadonlyArray<string>;
  /**
   * Absolute URL of a multi-file panel's own folder, ending in "/". Its files may load from there.
   * Never the bare origin: `'self'` would be the whole app.
   */
  readonly folder?: string;
  /** A helper process's page reaches its helper through its own folder. */
  readonly helper?: boolean;
}

// Characters a CSP source may hold without breaking the policy's grammar. IPv6 hosts cannot appear
// in a CSP source at all, so a panel served on one fails closed.
const FOLDER = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/[A-Za-z0-9._~/-]*\/$/;

export function safeFolderSource(folder: string | undefined): string | undefined {
  return folder !== undefined && FOLDER.test(folder) && !folder.includes("/../")
    ? folder
    : undefined;
}

const grantedOrigins = (options: PanelCspOptions) => [
  ...new Set(
    (options.network ?? [])
      .map(normalizeNetworkOrigin)
      .filter((origin): origin is string => origin !== undefined),
  ),
];

/** The policy for a panel document, without `sandbox`. */
export function buildPanelCsp(options: PanelCspOptions = {}): string {
  const origins = grantedOrigins(options);
  const folder = safeFolderSource(options.folder);
  const own = folder ? ` ${folder}` : "";
  const connect = [...(options.helper && folder ? [folder] : []), ...origins];
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${own}`,
    `style-src 'unsafe-inline'${own}`,
    `img-src data: blob:${own}`,
    ...(folder ? [`font-src${own}`, `media-src${own}`] : []),
    `connect-src ${connect.length > 0 ? connect.join(" ") : "'none'"}`,
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** The response header form: the same policy plus an opaque origin even outside a frame. */
export function buildPanelCspHeader(options: PanelCspOptions = {}): string {
  return `${buildPanelCsp(options)}; sandbox allow-scripts`;
}

/**
 * Chromium's `Connection-Allowlist` (shipped in Chromium 152). Every connection the document, or a
 * local frame it makes, opens must match a pattern, and WebRTC is refused: CSP has no directive a
 * browser enforces for it (attack test 8). Other browsers ignore the header. Folders and origins
 * hold only characters with no meaning in a URL pattern or a structured-field string.
 */
export function buildConnectionAllowlist(options: PanelCspOptions = {}): string {
  const folder = safeFolderSource(options.folder);
  const patterns = [
    ...(folder ? [`${folder}*`] : []),
    ...grantedOrigins(options).map((origin) => `${origin}/*`),
  ];
  return `(${patterns.map((pattern) => `"${pattern}"`).join(" ")}); webrtc=block`;
}

// Chromium 152-156 still send ICE checks to a remote candidate a page names under `webrtc=block`
// (fixed in 157), so the panel's own document loses the constructors before its first script. A
// srcdoc child still has them, but there the same Chromium kills its renderer (attack test 8).
const NO_WEBRTC =
  "<script>delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection</script>";
// Only whitespace may come before the doctype: skipping a comment the way a regex reads it could
// put the insertion after a script the browser runs first.
const LEADING_DOCTYPE = /^[\t\n\f\r ]*<!doctype[^>]*>/i;

/**
 * A panel's HTML, as UTF-8 without a byte-order mark, with `NO_WEBRTC` as its first script: after a
 * leading doctype, otherwise at the very start. The response's charset then decides the encoding.
 */
export function withoutWebRtc(html: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(html);
  const at = LEADING_DOCTYPE.exec(text)?.[0].length ?? 0;
  return new TextEncoder().encode(`${text.slice(0, at)}${NO_WEBRTC}${text.slice(at)}`);
}

/** Headers for every response a panel frame gets. Nothing in them names a session. */
export function panelResponseHeaders(options: PanelCspOptions = {}): Record<string, string> {
  return {
    "content-security-policy": buildPanelCspHeader(options),
    "connection-allowlist": buildConnectionAllowlist(options),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-dns-prefetch-control": "off",
    "cache-control": "no-store",
  };
}
