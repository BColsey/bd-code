// @effect-diagnostics nodeBuiltinImport:off -- frame tokens are random bytes from node:crypto.
import * as NodeCrypto from "node:crypto";

export const FRAME_TOKEN_TTL_MS = 5 * 60_000;
const MAX_TOKENS_PER_PLUGIN = 16;

interface FrameToken {
  readonly pluginId: string;
  readonly mintedAt: number;
  expiresAt: number;
}

/**
 * Capabilities for a plugin's frame path (guide 5.6). Held in memory only, so a restart revokes
 * them all. A token names one plugin and carries no session.
 */
export class FrameTokens {
  private readonly tokens = new Map<string, FrameToken>();
  private readonly now: () => number;
  private readonly random: () => string;

  constructor(
    now: () => number,
    random: () => string = () => NodeCrypto.randomBytes(32).toString("base64url"),
  ) {
    this.now = now;
    this.random = random;
  }

  mint(pluginId: string): { readonly token: string; readonly expiresAt: number } {
    const now = this.now();
    const own: Array<[string, FrameToken]> = [];
    for (const [token, entry] of this.tokens) {
      if (entry.expiresAt <= now) this.tokens.delete(token);
      else if (entry.pluginId === pluginId) own.push([token, entry]);
    }
    own.sort((a, b) => a[1].mintedAt - b[1].mintedAt);
    for (const [token] of own.slice(0, Math.max(0, own.length - MAX_TOKENS_PER_PLUGIN + 1))) {
      this.tokens.delete(token);
    }
    const token = this.random();
    const expiresAt = now + FRAME_TOKEN_TTL_MS;
    this.tokens.set(token, { pluginId, mintedAt: now, expiresAt });
    return { token, expiresAt };
  }

  /** The new expiry, or undefined when the token is unknown or already expired. */
  renew(token: string): number | undefined {
    const entry = this.live(token);
    if (!entry) return undefined;
    entry.expiresAt = this.now() + FRAME_TOKEN_TTL_MS;
    return entry.expiresAt;
  }

  verify(pluginId: string, token: string): boolean {
    return this.live(token)?.pluginId === pluginId;
  }

  pluginOf(token: string): string | undefined {
    return this.live(token)?.pluginId;
  }

  revoke(token: string): void {
    this.tokens.delete(token);
  }

  revokePlugin(pluginId: string): void {
    for (const [token, entry] of this.tokens) {
      if (entry.pluginId === pluginId) this.tokens.delete(token);
    }
  }

  revokeAll(): void {
    this.tokens.clear();
  }

  private live(token: string): FrameToken | undefined {
    const entry = this.tokens.get(token);
    if (!entry) return undefined;
    if (entry.expiresAt > this.now()) return entry;
    this.tokens.delete(token);
    return undefined;
  }
}
