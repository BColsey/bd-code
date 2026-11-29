import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  addFallbackChainPrimary,
  fallbackRankCount,
  MAX_FALLBACKS_PER_CHAIN,
  listFallbackChainRows,
  parseFallbackChainKey,
  removeFallbackCell,
  removeFallbackChain,
  setFallbackCell,
  type FallbackChains,
} from "./modelFallbackChains";

const sel = (instanceId: string, model: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});
const sonnet = sel("claude", "claude-sonnet-4-5");
const haiku = sel("claude", "claude-haiku-4-5");
const gpt = sel("codex", "gpt-5.6-luna");

describe("model fallback chain edits", () => {
  it("parses the chain key back into the primary selection", () => {
    expect(parseFallbackChainKey("claude::claude-sonnet-4-5")).toEqual(sonnet);
    expect(parseFallbackChainKey("openrouter::anthropic/claude-3")).toEqual(
      sel("openrouter", "anthropic/claude-3"),
    );
    expect(parseFallbackChainKey("::model")).toBeNull();
    expect(parseFallbackChainKey("claude::")).toBeNull();
    expect(parseFallbackChainKey("no-separator")).toBeNull();
  });

  it("lists one row per well-formed chain and skips keys it cannot read", () => {
    const chains = {
      "claude::claude-sonnet-4-5": [haiku],
      "codex::gpt-5.6-luna": [],
      broken: [gpt],
    };
    const rows = listFallbackChainRows(chains);
    expect(rows.map((row) => row.key)).toEqual([
      "claude::claude-sonnet-4-5",
      "codex::gpt-5.6-luna",
    ]);
    expect(rows[0]?.primary).toEqual(sonnet);
    expect(rows[1]?.chain).toEqual([]);
  });

  it("shows one empty rank column and caps the matrix width", () => {
    expect(fallbackRankCount([])).toBe(2);
    expect(fallbackRankCount([{ chain: [] }, { chain: [haiku, gpt] }])).toBe(3);
    expect(fallbackRankCount([{ chain: Array.from({ length: 10 }, () => haiku) }])).toBe(
      MAX_FALLBACKS_PER_CHAIN,
    );
  });

  it("fills a cell in place and treats cells past the end as appends", () => {
    let chains: FallbackChains = { "claude::claude-sonnet-4-5": [haiku, gpt] };
    chains = setFallbackCell(chains, "claude::claude-sonnet-4-5", 0, gpt);
    expect(chains["claude::claude-sonnet-4-5"]).toEqual([gpt, gpt]);
    chains = setFallbackCell(chains, "claude::claude-sonnet-4-5", 4, haiku);
    expect(chains["claude::claude-sonnet-4-5"]).toEqual([gpt, gpt, haiku]);
  });

  it("moves later fallbacks up on removal and drops the row with its last fallback", () => {
    let chains: FallbackChains = {
      "claude::claude-sonnet-4-5": [haiku, gpt],
      "codex::gpt-5.6-luna": [sonnet],
    };
    chains = removeFallbackCell(chains, "claude::claude-sonnet-4-5", 0);
    expect(chains["claude::claude-sonnet-4-5"]).toEqual([gpt]);
    chains = removeFallbackCell(chains, "claude::claude-sonnet-4-5", 0);
    expect(chains["claude::claude-sonnet-4-5"]).toBeUndefined();
    expect(chains["codex::gpt-5.6-luna"]).toEqual([sonnet]);
    expect(removeFallbackChain(chains, "codex::gpt-5.6-luna")).toEqual({});
  });

  it("starts an empty chain only for a primary without one", () => {
    const chains = addFallbackChainPrimary({}, sonnet);
    expect(chains["claude::claude-sonnet-4-5"]).toEqual([]);
    expect(addFallbackChainPrimary(chains, sonnet)).toEqual(chains);
    expect(
      addFallbackChainPrimary({ ...chains, "claude::claude-sonnet-4-5": [haiku] }, sonnet)[
        "claude::claude-sonnet-4-5"
      ],
    ).toEqual([haiku]);
  });
});
