// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- the proxy is plain Node, driven here over real sockets.
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { parseRequest, parseTarget, startProxy } from "./proxy.ts";

/** Opens a raw connection to the proxy, writes `request`, and once the head arrived writes `through` and resolves with the answer. */
const connectThrough = (proxy: { url: string }, request: string, through = "", until = "") =>
  new Promise<{ head: string; rest: string }>((resolve, reject) => {
    const socket = NodeNet.connect({
      host: "127.0.0.1",
      port: Number(new URL(proxy.url).port),
    });
    let text = "";
    let head: string | null = null;
    let rest = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      text += chunk;
      if (head === null && text.includes("\r\n\r\n")) {
        const at = text.indexOf("\r\n\r\n");
        head = text.slice(0, at);
        rest = text.slice(at + 4);
        if (through !== "") socket.write(through);
      } else if (head !== null) rest += chunk;
      if (head !== null && (through === "" || rest.includes(until === "" ? through : until))) {
        socket.end();
        resolve({ head, rest });
      }
    });
    socket.on("error", reject);
    socket.on("end", () => head === null && reject(new Error(`No answer to ${request}`)));
    socket.write(request);
  });

const read = (log: string) =>
  NodeFS.readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));

describe("proxy", () => {
  it("parses a CONNECT target, with IPv6 in brackets", () => {
    assert.deepStrictEqual(parseTarget("example.com:443"), { host: "example.com", port: 443 });
    assert.deepStrictEqual(parseTarget("[::1]:5733"), { host: "::1", port: 5733 });
    assert.strictEqual(parseTarget("not a target"), null);
  });

  it("parses a plain request's target from its URL or its Host header", () => {
    assert.deepStrictEqual(
      parseRequest("http://127.0.0.1:5733/src/main.ts?x=1", "127.0.0.1:5733"),
      {
        host: "127.0.0.1",
        port: 5733,
        path: "/src/main.ts?x=1",
      },
    );
    assert.deepStrictEqual(parseRequest("/api/session", "localhost:5733"), {
      host: "localhost",
      port: 5733,
      path: "/api/session",
    });
    assert.strictEqual(parseRequest("/x", undefined), null);
  });

  it("tunnels and forwards loopback, answers 502 to everything else, and records each host once", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bd-egress-proxy-"));
    const log = NodePath.join(dir, "proxy.jsonl");
    const echo = NodeNet.createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) => echo.listen(0, "127.0.0.1", resolve));
    const address = echo.address();
    assert.isTrue(address !== null && typeof address === "object");
    const port = address !== null && typeof address === "object" ? address.port : 0;
    assert.isTrue(port > 0);
    // A plain HTTP origin, which the browser reaches through the proxy like any other.
    const origin = NodeHttp.createServer((request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(`served ${request.url} to ${request.headers.host}`);
    });
    await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
    const originAddress = origin.address();
    const originPort =
      originAddress !== null && typeof originAddress === "object" ? originAddress.port : 0;
    assert.isTrue(originPort > 0);
    const proxy = await startProxy(log);
    try {
      const tunnel = await connectThrough(
        proxy,
        `CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`,
        "ping\n",
      );
      assert.isTrue(tunnel.head.startsWith("HTTP/1.1 200"), tunnel.head);
      assert.strictEqual(tunnel.rest, "ping\n");

      const external = await connectThrough(
        proxy,
        "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n",
      );
      assert.include(external.head, "502");

      const plain = await connectThrough(
        proxy,
        "GET http://fonts.googleapis.com/css HTTP/1.1\r\nHost: fonts.googleapis.com\r\n\r\n",
      );
      assert.include(plain.head, "502");

      const forwarded = await connectThrough(
        proxy,
        `GET http://127.0.0.1:${originPort}/src/main.ts HTTP/1.1\r\nHost: 127.0.0.1:${originPort}\r\n\r\n`,
        "",
        `served /src/main.ts to 127.0.0.1:${originPort}`,
      );
      assert.include(forwarded.head, "200");
      assert.include(forwarded.rest, `served /src/main.ts to 127.0.0.1:${originPort}`);

      // Each host once: the forwarded request to 127.0.0.1 came after its tunnel.
      assert.deepStrictEqual(
        read(log).map(({ kind, host, port, url }: Record<string, unknown>) => [
          kind,
          host,
          port,
          url,
        ]),
        [
          ["tunnel", "127.0.0.1", port, `127.0.0.1:${port}`],
          ["refused", "example.com", 443, "example.com:443"],
          ["refused", "fonts.googleapis.com", null, "http://fonts.googleapis.com/css"],
        ],
      );
    } finally {
      await proxy.close();
      await new Promise<void>((done) => echo.close(() => done()));
      await new Promise<void>((done) => origin.close(() => done()));
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
