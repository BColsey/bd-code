import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { createModelSelection, modelFallbackChainKey } from "@t3tools/shared/model";

/**
 * Edits to `ServerSettings.modelFallbackChains`: one chain per primary selection, dense
 * (no gaps), in the user's order. The settings panel shows one row per chain and an ordered
 * list of its fallbacks; these helpers keep the stored shape valid whatever the user clicks.
 */
export type FallbackChain = ReadonlyArray<ModelSelection>;
export type FallbackChains = Readonly<Record<string, FallbackChain>>;

/**
 * The chain key is `${instanceId}::${model}`. Instance ids are slugs, so the
 * first separator is the one that was written.
 */
export function parseFallbackChainKey(key: string): ModelSelection | null {
  const separator = key.indexOf("::");
  if (separator <= 0 || separator + 2 >= key.length) return null;
  return createModelSelection(
    ProviderInstanceId.make(key.slice(0, separator)),
    key.slice(separator + 2),
  );
}

export function listFallbackChainRows(chains: FallbackChains): ReadonlyArray<{
  readonly key: string;
  readonly chain: FallbackChain;
  readonly primary: ModelSelection;
}> {
  const rows: Array<{ key: string; chain: FallbackChain; primary: ModelSelection }> = [];
  for (const [key, chain] of Object.entries(chains)) {
    const primary = parseFallbackChainKey(key);
    if (primary !== null) rows.push({ key, chain, primary });
  }
  return rows;
}

/** Set a cell. Cells past the end of the chain are append positions, so the chain stays dense. */
export function setFallbackCell(
  chains: FallbackChains,
  key: string,
  rank: number,
  selection: ModelSelection,
): FallbackChains {
  const chain = [...(chains[key] ?? [])];
  if (rank < chain.length) {
    chain[rank] = selection;
  } else {
    chain.push(selection);
  }
  return { ...chains, [key]: chain };
}

/** Remove a cell; later fallbacks move up. The row disappears with its last fallback. */
export function removeFallbackCell(
  chains: FallbackChains,
  key: string,
  rank: number,
): FallbackChains {
  const chain = [...(chains[key] ?? [])];
  chain.splice(rank, 1);
  return chain.length > 0 ? { ...chains, [key]: chain } : removeFallbackChain(chains, key);
}

/** Move a cell to another rank; the cells between the two shift by one. A no-op returns the same map. */
export function moveFallbackCell(
  chains: FallbackChains,
  key: string,
  from: number,
  to: number,
): FallbackChains {
  if (from === to) return chains;
  const chain = [...(chains[key] ?? [])];
  const moved = chain[from];
  if (moved === undefined || to < 0 || to >= chain.length) return chains;
  chain.splice(from, 1);
  chain.splice(to, 0, moved);
  return { ...chains, [key]: chain };
}

export function removeFallbackChain(chains: FallbackChains, key: string): FallbackChains {
  return Object.fromEntries(Object.entries(chains).filter(([entryKey]) => entryKey !== key));
}

/** Start an empty chain for a primary that has none. A primary with a chain is left alone. */
export function addFallbackChainPrimary(
  chains: FallbackChains,
  selection: ModelSelection,
): FallbackChains {
  const key = modelFallbackChainKey(selection);
  return chains[key] === undefined ? { ...chains, [key]: [] } : chains;
}
