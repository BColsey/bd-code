// Generated from bd/rebrand/identity.ts by bd/rebrand/rebrand.ts; run the tool instead of editing.
/**
 * The schemes this app's channels answer links on: production, development and preview.
 * Clients import them from here; no other file writes a scheme as a literal (ADR-0003).
 */
export const APP_LINK_SCHEMES = ["bdcode", "bdcode-dev", "bdcode-preview"] as const;
export const APP_LINK_SCHEME = APP_LINK_SCHEMES[0];
export const APP_LINK_DEV_SCHEME = APP_LINK_SCHEMES[1];
