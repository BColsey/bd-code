import { describe, expect, it } from "vite-plus/test";

import { FRAME_TOKEN_TTL_MS, FrameTokens } from "./frameTokens.ts";

const setup = () => {
  const clock = { now: 1_000_000 };
  let next = 0;
  const tokens = new FrameTokens(
    () => clock.now,
    () => `token-${next++}`,
  );
  return { clock, tokens };
};

describe("FrameTokens", () => {
  it("opens one plugin's frame and no other", () => {
    const { tokens } = setup();
    const { token } = tokens.mint("notes");
    expect(tokens.verify("notes", token)).toBe(true);
    expect(tokens.verify("board", token)).toBe(false);
    expect(tokens.verify("notes", "token-unknown")).toBe(false);
  });

  it("expires after five minutes", () => {
    const { clock, tokens } = setup();
    const { token, expiresAt } = tokens.mint("notes");
    expect(expiresAt).toBe(clock.now + FRAME_TOKEN_TTL_MS);
    clock.now += FRAME_TOKEN_TTL_MS - 1;
    expect(tokens.verify("notes", token)).toBe(true);
    clock.now += 1;
    expect(tokens.verify("notes", token)).toBe(false);
    expect(tokens.renew(token)).toBeUndefined();
  });

  it("renews a live token from the time of renewal", () => {
    const { clock, tokens } = setup();
    const { token } = tokens.mint("notes");
    clock.now += FRAME_TOKEN_TTL_MS - 1;
    expect(tokens.renew(token)).toBe(clock.now + FRAME_TOKEN_TTL_MS);
    clock.now += FRAME_TOKEN_TTL_MS - 1;
    expect(tokens.verify("notes", token)).toBe(true);
    expect(tokens.pluginOf(token)).toBe("notes");
  });

  it("revokes one token, one plugin's tokens, or all of them", () => {
    const { tokens } = setup();
    const first = tokens.mint("notes").token;
    const second = tokens.mint("notes").token;
    const other = tokens.mint("board").token;
    tokens.revoke(first);
    expect(tokens.verify("notes", first)).toBe(false);
    expect(tokens.verify("notes", second)).toBe(true);
    tokens.revokePlugin("notes");
    expect(tokens.verify("notes", second)).toBe(false);
    expect(tokens.verify("board", other)).toBe(true);
    tokens.revokeAll();
    expect(tokens.verify("board", other)).toBe(false);
  });

  it("keeps at most sixteen tokens per plugin, dropping the oldest", () => {
    const { clock, tokens } = setup();
    const minted = Array.from({ length: 17 }, () => {
      clock.now += 1;
      return tokens.mint("notes").token;
    });
    expect(tokens.verify("notes", minted[0] ?? "")).toBe(false);
    expect(minted.slice(1).every((token) => tokens.verify("notes", token))).toBe(true);
  });
});
