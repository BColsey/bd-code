/**
 * The inert mode's network guard (bd/specs/rehearsal-isolation.md): no connection off loopback
 * and no Unix socket outside the server's home, from this process. It is the egress test's hook
 * (bd/egress-test/hook.mjs) with nothing allowed, every record sent to the inert ledger, and a
 * refusal behaving as a refused connection (ECONNREFUSED), which callers already handle.
 */
// @effect-diagnostics nodeBuiltinImport:off -- the hook wraps net and dns below the Effect runtime.
import { install } from "@bdcode/kit/egress-test/hook";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";

import { InertGuardError } from "./InertMode.ts";
import { ledger } from "./ledger.ts";

const inside = (home: string, candidate: string) =>
  candidate === home || candidate.startsWith(`${home}/`);

/** Installs the guard; a wrap already present (an egress preload) stays, under this one. */
export const installNetworkGuard = (home: string): void => {
  install({
    allowed: new Set(),
    onRefusal: (record) => {
      const host = record.host;
      const port = record.port;
      ledger().record(
        "network",
        `${String(host ?? "")}${typeof port === "number" ? `:${port}` : ""}`,
        Array.isArray(record.stack) ? (record.stack as ReadonlyArray<string>).map(String) : [],
      );
    },
    allowPipe: (path) => inside(home, path),
  });
};

const refusedCode = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

/** A connection that ends in an error, as the hook ends a refused one. */
const connectError = (port: number, host: string) =>
  new Promise<unknown>((resolve) => {
    const socket = NodeNet.connect({ port, host });
    socket.once("error", (error) => resolve(error));
    socket.once("connect", () => {
      socket.destroy();
      resolve(undefined);
    });
  });

/** The same over TLS: push senders and HTTPS clients connect through `tls.connect`, not `net`. */
const tlsConnectError = (port: number, host: string) =>
  new Promise<unknown>((resolve) => {
    const socket = NodeTls.connect({ port, host, servername: host });
    socket.once("error", (error) => resolve(error));
    socket.once("secureConnect", () => {
      socket.destroy();
      resolve(undefined);
    });
  });

const lookupError = (hostname: string) =>
  new Promise<unknown>((resolve) =>
    // net resolves through the CommonJS `dns` object, the one the hook wraps; the ESM namespace is a copy.
    NodeModule.createRequire(import.meta.url)("node:dns").lookup(hostname, (error: Error | null) =>
      resolve(error ?? undefined),
    ),
  );

/** Proves the wrap reaches connects and lookups on this runtime; fails closed when it does not. */
export const selfTestNetworkGuard = async (): Promise<void> => {
  const before = ledger().entries().length;
  const connect = await connectError(80, "example.com");
  if (refusedCode(connect) !== "ECONNREFUSED") {
    throw new InertGuardError({
      guard: "network",
      detail: `a connection to example.com was not refused (${String((connect as Error | undefined)?.message ?? "it connected")}), so the inert mode cannot be kept.`,
    });
  }
  const lookup = await lookupError("example.com");
  if (refusedCode(lookup) !== "ENOTFOUND") {
    throw new InertGuardError({
      guard: "network",
      detail: `a lookup of example.com was not refused (${String((lookup as Error | undefined)?.message ?? "it resolved")}), so the inert mode cannot be kept.`,
    });
  }
  const tls = await tlsConnectError(443, "example.com");
  if (refusedCode(tls) !== "ECONNREFUSED") {
    throw new InertGuardError({
      guard: "network",
      detail: `a TLS connection to example.com was not refused (${String((tls as Error | undefined)?.message ?? "it connected")}), so an HTTPS or push sender could leave from the inert mode.`,
    });
  }
  const recorded = ledger().entries().slice(before);
  if (recorded.length < 3 || !recorded.some((entry) => entry.kind === "network")) {
    throw new InertGuardError({
      guard: "network",
      detail:
        "the refused connection and lookup were not recorded, so a rehearsal could not prove inertness from the ledger.",
    });
  }
  // Loopback stays open: a closed loopback port refuses on its own and records nothing.
  const closed = await new Promise<number>((resolve) => {
    const server = NodeNet.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
  const loopback = await connectError(closed, "127.0.0.1");
  if (refusedCode(loopback) !== "ECONNREFUSED" || ledger().entries().length !== before + 3) {
    throw new InertGuardError({
      guard: "network",
      detail:
        "a loopback connection was refused or recorded by the guard; the server could not listen on loopback.",
    });
  }
};
