import * as NetAddress from "effect/net/NetAddress";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as NodeNet from "node:net";

/**
 * Forwarded headers say where a request came from, and any client can write them, so they count
 * only from a proxy the owner named in `BDCODE_TRUSTED_PROXIES`: traffic a proxy or tunnel
 * delivers from `127.0.0.1` is then judged by the client it forwards for, not taken for this
 * machine (docs/user/remote-access.md).
 */
export const TRUSTED_PROXIES_ENV = "BDCODE_TRUSTED_PROXIES";
export const DEFAULT_TRUSTED_PROXIES: ReadonlyArray<string> = ["127.0.0.0/8", "::1/128"];

const parseAddress = (input: string): NetAddress.IpAddress | undefined => {
  // A forwarded entry may carry a port, as `203.0.113.9:41234` or `[::1]:443`.
  const inet = NetAddress.inetAddressFromString(input);
  if (Result.isSuccess(inet)) return inet.success.address;
  const bare = NetAddress.ipFromString(input.replace(/^\[|\]$/g, ""));
  return Result.isSuccess(bare) ? bare.success : undefined;
};

/**
 * The address a peer or a forwarded entry names, as one canonical form: brackets and a port suffix
 * dropped, case and compression normalised, an IPv4-mapped address as its IPv4 client, which is the
 * form the rest of the server compares. Anything else is undefined, and so neither a proxy nor a
 * client to judge.
 */
const normalizePeerAddress = (value: string | null | undefined): string | undefined => {
  const trimmed = value?.trim() ?? "";
  const address = trimmed === "" ? undefined : parseAddress(trimmed);
  if (address === undefined) return undefined;
  const mapped = NetAddress.isIpv6Address(address)
    ? Option.getOrUndefined(NetAddress.fromIpv4Mapped(address))
    : undefined;
  return NetAddress.formatIp(mapped ?? address);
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
  /** The address the connection came from, in canonical form; undefined when there was none. */
  readonly peer: string | undefined;
  /**
   * Whether `peer` is a configured proxy, or the request is this process's own; only then are
   * forwarded headers its word.
   */
  readonly trusted: boolean;
  /**
   * The client to judge: `peer`, or for a trusted proxy the nearest `X-Forwarded-For` entry that
   * is not itself a trusted proxy, so an appending proxy cannot pass a client's own `127.0.0.1`
   * through; only proxies in the list leaves the first. Undefined when there is no peer or a
   * trusted proxy names an entry that is not an address: then nobody is vouched for.
   */
  readonly client: string | undefined;
}

type ForwardedInput = {
  readonly remoteAddress: string | null | undefined;
  readonly headers: Record<string, string | ReadonlyArray<string> | undefined>;
  /** The connection the request came over; `markInProcessConnection` marks this process's own. */
  readonly source?: object;
  readonly trusted?: ReadonlyArray<string>;
};

/* The connections this process handed to its own handlers, as the web handler does for tests. */
const inProcessConnections = new WeakSet<object>();

/**
 * The connection behind a request is this process's own: server code hands the handler the
 * request, so its forwarded headers are that code's word. The mark is held in memory on the
 * connection object, which no network client can hold; the Node listener makes its own.
 */
export const markInProcessConnection = (connection: object): void => {
  inProcessConnections.add(connection);
};

export const peerView = (input: ForwardedInput): PeerView => {
  const networks = input.trusted ?? trustedProxies();
  const peer = normalizePeerAddress(input.remoteAddress);
  // No address names nothing: a socket closed before its address was read, a unix-socket listener
  // or a form the normaliser does not know has none too, and is judged as remote with its headers
  // ignored. Only a request this process made itself, marked so, has no peer and is believed.
  if (peer === undefined) {
    return input.source !== undefined && inProcessConnections.has(input.source)
      ? { peer, trusted: true, client: undefined }
      : { peer, trusted: false, client: undefined };
  }
  if (!isTrustedProxy(peer, networks)) return { peer, trusted: false, client: peer };
  const header = input.headers["x-forwarded-for"];
  const raw = typeof header === "string" ? header : Array.isArray(header) ? header.join(",") : "";
  const entries = raw === "" ? [] : raw.split(",").map((entry) => normalizePeerAddress(entry));
  // A proxy that names something that is not an address is not believed about any of them, and
  // its own address does not stand in for the client: who came is unknown, so nobody is vouched for.
  if (entries.some((entry) => entry === undefined))
    return { peer, trusted: true, client: undefined };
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
