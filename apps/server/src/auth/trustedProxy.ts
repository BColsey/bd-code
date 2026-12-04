import * as NodeNet from "node:net";

/**
 * Forwarded headers say where a request came from, and any client can write them, so they count
 * only from a proxy the owner named in `BDCODE_TRUSTED_PROXIES`: traffic a proxy or tunnel
 * delivers from `127.0.0.1` is then judged by the client it forwards for, not taken for this
 * machine (docs/user/remote-access.md).
 */
export const TRUSTED_PROXIES_ENV = "BDCODE_TRUSTED_PROXIES";
export const DEFAULT_TRUSTED_PROXIES: ReadonlyArray<string> = ["127.0.0.0/8", "::1/128"];

const normalizePeerAddress = (value: string | null | undefined): string | undefined => {
  const trimmed = value?.trim() ?? "";
  // An IPv4-mapped peer is the IPv4 client; Node's BlockList checks it as IPv4 only.
  const unmapped = /^::ffff:/i.test(trimmed) ? trimmed.slice(7) : trimmed;
  return unmapped ? unmapped.replace(/^\[|\]$/g, "") : undefined;
};

export const parseTrustedProxies = (value: string | null | undefined): ReadonlyArray<string> => {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return entries.length === 0 ? DEFAULT_TRUSTED_PROXIES : entries;
};

const blockListFor = (networks: ReadonlyArray<string>): NodeNet.BlockList => {
  const list = new NodeNet.BlockList();
  for (const network of networks) {
    const [address, prefix, ...extra] = network.split("/");
    const family = NodeNet.isIP(address ?? "");
    if (family === 0 || extra.length > 0) continue;
    if (prefix === undefined) {
      list.addAddress(address!, family === 4 ? "ipv4" : "ipv6");
    } else if (/^\d{1,3}$/.test(prefix)) {
      list.addSubnet(address!, Number(prefix), family === 4 ? "ipv4" : "ipv6");
    }
  }
  return list;
};

let cache:
  | { readonly networks: ReadonlyArray<string>; readonly list: NodeNet.BlockList }
  | undefined;
const blockList = (networks: ReadonlyArray<string>): NodeNet.BlockList => {
  if (cache?.networks !== networks) cache = { networks, list: blockListFor(networks) };
  return cache.list;
};

let cachedNetworks: ReadonlyArray<string> | undefined;
/** The configured proxies, read once from the service's environment. */
const trustedProxies = (): ReadonlyArray<string> => {
  cachedNetworks ??= parseTrustedProxies(process.env[TRUSTED_PROXIES_ENV]);
  return cachedNetworks;
};

/** Whether `peer`, the address a connection came from, is a configured proxy. */
export const isTrustedProxy = (
  peer: string,
  networks: ReadonlyArray<string> = trustedProxies(),
): boolean => {
  const normalized = normalizePeerAddress(peer);
  if (normalized === undefined) return false;
  const family = NodeNet.isIP(normalized);
  return family !== 0 && blockList(networks).check(normalized, family === 4 ? "ipv4" : "ipv6");
};

export interface PeerView {
  /** The address the connection came from, IPv4-mapped forms normalised. */
  readonly peer: string | undefined;
  /** Whether `peer` is a configured proxy; only then are forwarded headers its word. */
  readonly trusted: boolean;
  /**
   * The client to judge: `peer`, or for a trusted proxy the nearest `X-Forwarded-For` entry that
   * is not itself a trusted proxy, so an appending proxy cannot pass a client's own `127.0.0.1`
   * through; only proxies in the list leaves the first, which is loopback.
   */
  readonly client: string | undefined;
}

type ForwardedInput = {
  readonly remoteAddress: string | null | undefined;
  readonly headers: Record<string, string | ReadonlyArray<string> | undefined>;
  readonly trusted?: ReadonlyArray<string>;
};

export const peerView = (input: ForwardedInput): PeerView => {
  const networks = input.trusted ?? trustedProxies();
  const peer = normalizePeerAddress(input.remoteAddress);
  // An in-process request has no peer to judge. Only the web handler used by tests makes one.
  if (peer === undefined) return { peer, trusted: true, client: undefined };
  if (!isTrustedProxy(peer, networks)) return { peer, trusted: false, client: peer };
  const header = input.headers["x-forwarded-for"];
  const raw = typeof header === "string" ? header : Array.isArray(header) ? header.join(",") : "";
  const entries = raw
    .split(",")
    .map((entry) => normalizePeerAddress(entry))
    .filter((entry): entry is string => entry !== undefined);
  let client = entries[0] ?? peer;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (!isTrustedProxy(entry, networks)) {
      client = entry;
      break;
    }
  }
  return { peer, trusted: true, client };
};

/** Whether a request's `X-Forwarded-Proto: https` is a configured proxy's word. */
export const isForwardedHttps = (input: ForwardedInput): boolean =>
  peerView(input).trusted && input.headers["x-forwarded-proto"] === "https";
