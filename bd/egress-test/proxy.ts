// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- A CONNECT proxy needs the server's `connect` event, which Effect's HttpServer does not expose.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import { isLoopback } from "./hook.mjs";

/**
 * The browser's recording proxy (bd/specs/egress-test.md): it tunnels and forwards loopback,
 * answers 502 to everything else, and records each host once with its first URL. playwright-core
 * sends loopback through the proxy too (`--proxy-bypass-list=<-loopback>`), hence the forwarding.
 */
export interface ProxyEntry {
  readonly time: string;
  readonly kind: "tunnel" | "refused";
  readonly method: string | null;
  readonly host: string;
  readonly port: number | null;
  /** The `host:port` of a CONNECT, or the request line's URL of a plain request. */
  readonly url: string;
}

export interface Proxy {
  /** Where the browser sends its traffic, `http://127.0.0.1:<port>`. */
  readonly url: string;
  readonly close: () => Promise<void>;
}

/** `host:port` as a CONNECT names it, with an IPv6 host in brackets. */
export const parseTarget = (target: string): { host: string; port: number | null } | null => {
  const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(target.trim());
  if (match === null) return null;
  return { host: (match[1] ?? match[2] ?? "").toLowerCase(), port: Number(match[3]) };
};

/** Where a plain proxied request goes: the absolute URL it names, or its Host header. */
export const parseRequest = (
  url: string,
  hostHeader: string | undefined,
): { host: string; port: number | null; path: string } | null => {
  try {
    const absolute = /^https?:\/\//.test(url) ? new URL(url) : null;
    const host = absolute?.hostname ?? parseTarget(hostHeader ?? "")?.host;
    if (host === undefined || host === "") return null;
    return {
      host: host.toLowerCase(),
      port: absolute?.port ? Number(absolute.port) : (parseTarget(hostHeader ?? "")?.port ?? null),
      path: absolute === null ? url : `${absolute.pathname}${absolute.search}`,
    };
  } catch {
    return null;
  }
};

export const startProxy = (logPath: string): Promise<Proxy> =>
  new Promise((resolve, reject) => {
    const seen = new Set<string>();
    // Each host is recorded once, with its first URL: the modules of one page are not a report.
    const write = (host: string, entry: Omit<ProxyEntry, "time" | "host">) => {
      if (seen.has(host)) return;
      seen.add(host);
      NodeFS.appendFileSync(
        logPath,
        `${JSON.stringify({ time: new Date().toISOString(), host, ...entry })}\n`,
      );
    };
    const badGateway = `HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`;
    const sockets = new Set<NodeNet.Socket>();
    const server = NodeHttp.createServer((request, response) => {
      const target = parseRequest(request.url ?? "", request.headers.host);
      const host = target?.host ?? (request.headers.host ?? "").toLowerCase();
      const port = target?.port ?? null;
      const method = request.method ?? null;
      if (target === null || !isLoopback(target.host)) {
        write(host, { kind: "refused", method, port, url: request.url ?? "" });
        response.writeHead(502);
        response.end();
        return;
      }
      write(host, { kind: "tunnel", method, port, url: request.url ?? "" });
      const headers = { ...request.headers };
      delete headers["proxy-connection"];
      const upstream = NodeHttp.request({
        host: target.host,
        port: target.port ?? 80,
        method: request.method,
        path: target.path,
        headers,
      });
      upstream.once("response", (answered) => {
        response.writeHead(answered.statusCode ?? 502, answered.headers);
        answered.pipe(response);
      });
      upstream.once("error", () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      request.pipe(upstream);
    });
    server.on("connect", (request, socket) => {
      const target = parseTarget(request.url ?? "");
      const host = target?.host ?? (request.url ?? "").toLowerCase();
      const port = target?.port ?? null;
      if (target === null || !isLoopback(target.host)) {
        write(host, { kind: "refused", method: "CONNECT", port, url: request.url ?? "" });
        socket.end(badGateway);
        return;
      }
      write(host, { kind: "tunnel", method: "CONNECT", port, url: request.url ?? "" });
      const upstream = NodeNet.connect({ host: target.host, port: target.port ?? 0 });
      upstream.once("error", () => socket.destroy());
      upstream.once("connect", () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      socket.once("error", () => upstream.destroy());
      socket.once("close", () => upstream.destroy());
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    server.on("clientError", (_error, socket) => socket.destroy());
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("The proxy has no port."));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
