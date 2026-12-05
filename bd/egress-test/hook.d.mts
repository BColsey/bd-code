// Types for hook.mjs, which Node loads by `--import`; the `.mjs` keeps its own comments.
export const LOG_VARIABLE: "BD_EGRESS_LOG";
export const ALLOWED_VARIABLE: "BD_EGRESS_ALLOWED";

/** The eight 16-bit groups of an IPv6 address, or null when `text` is not one. */
export function ipv6Groups(text: string): Array<number> | null;
/** Loopback as the spec defines it: 127.0.0.0/8, ::1, IPv4-mapped loopback, localhost, *.localhost. */
export function isLoopback(input: string | number | null | undefined): boolean;

export interface Destination {
  readonly host?: string | undefined;
  readonly port?: number | string | undefined;
  readonly path?: string | null | undefined;
}
/**
 * Where a `Socket.prototype.connect` call points: the normalised `[options, callback]` list
 * `net.connect()` passes, or `(options)`, `(port, host)` or `(path)` given directly.
 */
export function destination(args: ReadonlyArray<unknown>): Destination;

export type Verdict =
  | { readonly kind: "pipe" }
  | { readonly kind: "loopback" }
  | { readonly kind: "allowed"; readonly host: string; readonly port: number | null }
  | { readonly kind: "refused"; readonly host: string; readonly port: number | null };

/** What the hook does with a connect call: lets a pipe or loopback through, and records the rest. */
export function decide(args: ReadonlyArray<unknown>, allowed: ReadonlySet<string>): Verdict;

export function parseAllowed(value: string | undefined): Set<string>;

/** Wraps `net.Socket.prototype.connect`, `dns.lookup` and `dns.promises.lookup`. */
export function install(options: {
  /** The JSON-lines log file; omitted when a caller records through `onRefusal` instead. */
  readonly log?: string | undefined;
  readonly allowed: ReadonlySet<string>;
  /** Receives every record in addition to the log. */
  readonly onRefusal?: ((record: Record<string, unknown>) => void) | undefined;
  /** Unix sockets this run may connect to; every pipe when omitted. */
  readonly allowPipe?: ((path: string) => boolean) | undefined;
}): void;

/** Whether {@link install} already wrapped this process. */
export function isInstalled(): boolean;
