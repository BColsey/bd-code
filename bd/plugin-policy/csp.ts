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
const FOLDER = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/[A-Za-z0-9._~\/-]*\/$/;

export function safeFolderSource(folder: string | undefined): string | undefined {
  return folder !== undefined && FOLDER.test(folder) && !folder.includes("/../")
    ? folder
    : undefined;
}

/** The policy for a panel document, without `sandbox`, so it also works as a `<meta>`. */
export function buildPanelCsp(options: PanelCspOptions = {}): string {
  const origins = [
    ...new Set(
      (options.network ?? [])
        .map(normalizeNetworkOrigin)
        .filter((origin): origin is string => origin !== undefined),
    ),
  ];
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

/** Headers for every response a panel frame gets. Nothing in them names a session. */
export function panelResponseHeaders(options: PanelCspOptions = {}): Record<string, string> {
  return {
    "content-security-policy": buildPanelCspHeader(options),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-dns-prefetch-control": "off",
    "cache-control": "no-store",
  };
}

const escapeAttribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

/**
 * A panel's HTML for an `<iframe srcdoc>`. The policy comes first, so it is in force before the
 * parser reaches any of the plugin's own markup; a policy the plugin adds can only narrow it.
 */
export function srcdocDocument(
  html: string,
  options: Omit<PanelCspOptions, "folder"> = {},
): string {
  const policy = escapeAttribute(buildPanelCsp({ ...options, helper: false }));
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<meta name="referrer" content="no-referrer">` +
    `<meta http-equiv="x-dns-prefetch-control" content="off">` +
    html
  );
}
