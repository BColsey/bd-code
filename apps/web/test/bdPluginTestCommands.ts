// Node-side fixtures for the BD plugin browser tests (bd/specs/plugin-host-v2.md, attack tests).
// An "outside" HTTP host and STUN socket record whatever reaches them over the network, so a test
// sees real egress instead of trusting the page's own report of an error.
import * as NodeDgram from "node:dgram";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Vitest browser commands run in Node.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly origin: string | null;
}

export interface EgressRecord {
  readonly requests: ReadonlyArray<RecordedRequest>;
  /** TCP connections, including ones that never sent a request (preconnect). */
  readonly connections: number;
  /** UDP datagrams to the STUN socket. */
  readonly datagrams: number;
}

interface Recorder {
  readonly http: NodeHttp.Server;
  readonly udp: NodeDgram.Socket;
  requests: RecordedRequest[];
  connections: number;
  datagrams: number;
}

let recorder: Recorder | undefined;

const header = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : (value?.[0] ?? null);

async function startRecorder() {
  await stopRecorder();
  const state: Recorder = {
    http: NodeHttp.createServer((request, response) => {
      state.requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        origin: header(request.headers.origin),
      });
      request.resume();
      response.writeHead(200, {
        "content-type": "text/plain",
        "access-control-allow-origin": "*",
      });
      response.end("outside");
    }),
    udp: NodeDgram.createSocket("udp4"),
    requests: [],
    connections: 0,
    datagrams: 0,
  };
  state.http.on("connection", () => {
    state.connections += 1;
  });
  // A WebSocket handshake reaches `upgrade`, not the request handler.
  state.http.on("upgrade", (request, socket) => {
    state.requests.push({
      method: "UPGRADE",
      url: request.url ?? "",
      origin: header(request.headers.origin),
    });
    socket.destroy();
  });
  state.udp.on("message", () => {
    state.datagrams += 1;
  });
  await new Promise<void>((resolve) => state.http.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => state.udp.bind(0, "127.0.0.1", resolve));
  recorder = state;
  return {
    outsideOrigin: `http://127.0.0.1:${(state.http.address() as NodeNet.AddressInfo).port}`,
    stunPort: state.udp.address().port,
  };
}

function takeRecord(): EgressRecord {
  if (!recorder) throw new Error("The egress recorder is not running.");
  const record = {
    requests: recorder.requests,
    connections: recorder.connections,
    datagrams: recorder.datagrams,
  };
  recorder.requests = [];
  recorder.connections = 0;
  recorder.datagrams = 0;
  return record;
}

async function stopRecorder() {
  const state = recorder;
  recorder = undefined;
  if (!state) return;
  state.http.closeAllConnections();
  await new Promise<void>((resolve) => state.http.close(() => resolve()));
  await new Promise<void>((resolve) => state.udp.close(() => resolve()));
}

export const bdPluginTestCommands = {
  bdEgressStart: async () => startRecorder(),
  bdEgressTake: async () => takeRecord(),
  bdEgressStop: async () => stopRecorder(),
};
