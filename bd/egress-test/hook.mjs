// The egress test's preload (bd/specs/egress-test.md). Node loads it with `--import` before any
// application code, so it cannot use Effect and uses node: builtins and `process` on purpose. The
// wrapping happens in `install`, which runs only when `BD_EGRESS_LOG` names a log file, so the
// tests import this file unwrapped.
import * as NodeDns from "node:dns";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";

// net.js resolves names through the CommonJS `dns` object, which only `require` hands out: the
// ESM namespace is an immutable snapshot, and wrapping its `lookup` does not reach net.
const dns = NodeModule.createRequire(import.meta.url)("node:dns");

/** The log file: JSON lines, one record per attempt, appended by every hooked process. */
export const LOG_VARIABLE = "BD_EGRESS_LOG";
/** Comma-separated hosts a run allows besides loopback; the runner derives them from the allow-list. */
export const ALLOWED_VARIABLE = "BD_EGRESS_ALLOWED";

const octets = (text) => {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const values = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return values.some((value) => value > 255 || Number.isNaN(value)) ? null : values;
};

/** The eight 16-bit groups of an IPv6 address, or null when `text` is not one. */
export const ipv6Groups = (text) => {
  const address = text.split("%")[0].toLowerCase();
  if (!NodeNet.isIPv6(address)) return null;
  const [head = "", tail] = address.split("::");
  const part = (section) => (section === "" ? [] : section.split(":"));
  const sides = [part(head), tail === undefined ? [] : part(tail)];
  const groups = [];
  for (const side of sides)
    for (const group of side) {
      if (!group.includes(".")) {
        groups.push(Number.parseInt(group, 16));
        continue;
      }
      const embedded = octets(group);
      groups.push((embedded[0] << 8) | embedded[1], (embedded[2] << 8) | embedded[3]);
    }
  if (tail === undefined) return groups;
  return [
    ...groups.slice(0, sides[0].length),
    ...Array(8 - groups.length).fill(0),
    ...groups.slice(sides[0].length),
  ];
};

/** Loopback as the spec defines it: 127.0.0.0/8, ::1, IPv4-mapped loopback, localhost, *.localhost. */
export const isLoopback = (input) => {
  const host = String(input ?? "localhost")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (host === "" || host === "localhost" || host.endsWith(".localhost")) return true;
  const v4 = octets(host);
  // 0.0.0.0 connects to this machine, like 127.0.0.1 does.
  if (v4 !== null) return v4[0] === 127 || v4.every((value) => value === 0);
  const groups = ipv6Groups(host);
  if (groups === null) return false;
  const bytes = groups.flatMap((group) => [group >> 8, group & 255]);
  const leadingZero = (count) => bytes.slice(0, count).every((value) => value === 0);
  if (leadingZero(15) && bytes[15] === 1) return true;
  if (leadingZero(10) && bytes[10] === 255 && bytes[11] === 255)
    return bytes[12] === 127 || bytes.slice(12).every((value) => value === 0);
  // The unspecified address, ::, connects to this machine too.
  return bytes.every((value) => value === 0);
};

/**
 * Where a `Socket.prototype.connect` call points. `net.connect()` hands over the
 * already-normalised `[options, callback]` list as its single argument, while `tls.connect()`
 * and user code pass `(options)`, `(port, host)` or `(path)` directly. A Unix socket is a `path`
 * whose type is `string`; the https agent passes `path: null`, which is a network destination.
 */
export const destination = (args) => {
  const list = Array.isArray(args[0]) ? args[0] : args;
  const [first, second] = list;
  if (typeof first === "object" && first !== null)
    return { host: first.host, port: first.port, path: first.path };
  if (typeof first === "string") return { path: first };
  return { host: second, port: first };
};

const portNumber = (port) =>
  typeof port === "number" && Number.isInteger(port)
    ? port
    : typeof port === "string" && /^\d+$/.test(port)
      ? Number(port)
      : null;

/** What a connect call points at: a pipe, loopback, or a host the allow-list permits or does not. */
export const decide = (args, allowed) => {
  const { host, port, path } = destination(args);
  if (typeof path === "string") return { kind: "pipe" };
  const name = String(host ?? "localhost");
  if (isLoopback(name)) return { kind: "loopback" };
  const key = name.toLowerCase();
  return allowed.has(key)
    ? { kind: "allowed", host: name, port: portNumber(port) }
    : { kind: "refused", host: name, port: portNumber(port) };
};

export const parseAllowed = (value) =>
  new Set(
    String(value ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host !== ""),
  );

const now = () => new Date().toISOString();
const INSTALLED = Symbol.for("bdcode.egress.hook");

/**
 * Wraps `net.Socket.prototype.connect`, `dns.lookup` and `dns.promises.lookup`. Nothing off
 * loopback leaves the machine: an allow-listed host is a permitted attempt, recorded and then
 * blocked like any other, so the test is hermetic and the allow-list only decides what is a
 * failure. A refused lookup is answered here instead of asking a resolver.
 *
 * The inert mode (apps/server/src/bd/inert) installs the same wrap with no log file, a callback
 * for every record, and Unix sockets refused unless a pipe is inside the server's home.
 */
export const install = ({ log, allowed, onRefusal, allowPipe = () => true }) => {
  const about = { pid: process.pid, ppid: process.ppid, entry: process.argv[1] ?? "" };
  const write = (record) => {
    if (log !== undefined)
      NodeFS.appendFileSync(log, `${JSON.stringify({ time: now(), ...about, ...record })}\n`);
    if (onRefusal !== undefined) onRefusal({ time: now(), ...about, ...record });
  };
  // The analyzer prints the frames outside Node's own modules, so keep enough of the stack.
  Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 50);
  const stack = () =>
    (new Error("egress").stack ?? "")
      .split("\n")
      .slice(1)
      .map((line) => line.trim());
  // A start record proves the hook reached this process: the session checks the server and the
  // provider child are both here.
  write({ kind: "start", node: process.version, allowed: [...allowed].sort() });

  const connect = NodeNet.Socket.prototype.connect;
  NodeNet.Socket.prototype.connect = function (...args) {
    const verdict = decide(args, allowed);
    const pipeRefused = verdict.kind === "pipe" && !allowPipe(String(destination(args).path));
    if (verdict.kind === "refused" || verdict.kind === "allowed" || pipeRefused) {
      write({
        kind: "connect",
        host: pipeRefused ? String(destination(args).path) : verdict.host,
        port: pipeRefused ? null : verdict.port,
        refused: true,
        permitted: verdict.kind === "allowed",
        stack: stack(),
      });
      const error = new Error(
        pipeRefused
          ? `Egress refused pipe: ${destination(args).path}`
          : `Egress refused: ${verdict.host}:${verdict.port}`,
      );
      Object.assign(error, {
        code: "ECONNREFUSED",
        syscall: "connect",
        address: pipeRefused ? undefined : verdict.host,
        port: pipeRefused ? undefined : verdict.port,
      });
      process.nextTick(() => this.destroy(error));
      return this;
    }
    return connect.apply(this, args);
  };

  const refusedLookup = (hostname) =>
    Object.assign(new Error(`Egress refused lookup: ${hostname}`), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
      hostname,
    });
  const offLoopback = (hostname) => typeof hostname === "string" && !isLoopback(hostname);
  const permitted = (hostname) => allowed.has(hostname.toLowerCase());
  // A lookup is a request too, so every name off loopback is answered here, whatever the list
  // says, instead of asking a resolver.
  const lookup = dns.lookup;
  dns.lookup = function (hostname, options, callback) {
    if (offLoopback(hostname)) {
      write({
        kind: "lookup",
        host: hostname,
        port: null,
        refused: true,
        permitted: permitted(hostname),
        stack: stack(),
      });
      const done = typeof options === "function" ? options : callback;
      process.nextTick(() => done?.(refusedLookup(hostname)));
      return;
    }
    return typeof options === "function"
      ? lookup.call(this, hostname, options)
      : lookup.call(this, hostname, options, callback);
  };
  // The namespace holds the same `promises` object, so patching through it reaches callers.
  const promisedLookup = NodeDns.promises.lookup;
  NodeDns.promises.lookup = async (hostname, options) => {
    if (offLoopback(hostname)) {
      write({
        kind: "lookup",
        host: hostname,
        port: null,
        refused: true,
        permitted: permitted(hostname),
        stack: stack(),
      });
      throw refusedLookup(hostname);
    }
    return promisedLookup(hostname, options);
  };
  NodeNet.Socket.prototype.connect[INSTALLED] = true;
};

/** Whether {@link install} already wrapped this process. */
export const isInstalled = () => NodeNet.Socket.prototype.connect[INSTALLED] === true;

if (process.env[LOG_VARIABLE] !== undefined && process.env[LOG_VARIABLE] !== "") {
  install({
    log: process.env[LOG_VARIABLE],
    allowed: parseAllowed(process.env[ALLOWED_VARIABLE]),
  });
}
