// @effect-diagnostics nodeBuiltinImport:off -- the live test runs the real Caddy and nginx when they are installed, on loopback ports it picks, with plain Node servers and clients standing in for the tunnel and the phone.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Console from "effect/Console";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import * as Config from "./config.ts";
import * as Render from "./render.ts";

/**
 * The live proof that traffic through the kit's proxy is never taken for local traffic: a real
 * Caddy replaces a client's own X-Forwarded-For and X-Forwarded-Proto with what the PROXY header
 * says, and a real nginx routes by server name. Skipped where the binaries are absent; it reaches
 * no certificate authority (the ACME issuer is swapped for Caddy's local CA for the run).
 */
const findOnPath = (name: string): string | undefined =>
  (process.env.PATH ?? "")
    .split(NodePath.delimiter)
    .filter((dir) => dir !== "")
    .map((dir) => NodePath.join(dir, name))
    .find((candidate) => NodeFS.existsSync(candidate));
const CADDY = findOnPath("caddy");
const NGINX = findOnPath("nginx");

const HOSTNAME = "studio.relay.example.invalid";
const KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIsvsCG1lfBHUqft8CZaZKdgd+kMxnxyBefPHKfer9ic bdcode-relay-studio fixture";
const RELAY = { host: "relay.example.invalid", domain: "relay.example.invalid" };

const parseOrThrow = (input: unknown): Config.ResolvedConfig => {
  const parsed = Config.parse(JSON.stringify(input));
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.join("\n"));
  return parsed.success;
};

/** The kit for these answers, as the templates on disk render it. */
const renderKit = (input: unknown) =>
  Effect.map(
    Effect.flatMap(Render.loadTemplates(), (templates) =>
      Render.render(parseOrThrow(input), templates),
    ),
    (files) => Object.fromEntries(files.map((file) => [file.path, file.content])),
  );

const freePort = (): Effect.Effect<number, never> =>
  Effect.callback<number, never>((resume) => {
    const server = NodeNet.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resume(Effect.succeed(port)));
    });
    return Effect.void;
  });

interface Seen {
  readonly headers: Record<string, string | string[] | undefined>;
  readonly peer: string | undefined;
}

/** Stands in for the BD Code server: records what reached it and answers with that. */
const startUpstream = (port: number) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const seen: Array<Seen> = [];
      const server = NodeHttp.createServer((request, response) => {
        seen.push({ headers: request.headers, peer: request.socket.remoteAddress });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(seen[seen.length - 1]));
      });
      server.listen(port, "127.0.0.1");
      return { seen, server };
    }),
    ({ server }) =>
      Effect.callback<void, never>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );

/** Stands in for nginx on the relay and the SSH tunnel: prepends a PROXY header, then pipes bytes. */
const startProxyHop = (listenPort: number, targetPort: number, clientAddress: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const server = NodeNet.createServer((client) => {
        const upstream = NodeNet.connect(targetPort, "127.0.0.1");
        upstream.write(`PROXY TCP4 ${clientAddress} 127.0.0.1 40000 ${targetPort}\r\n`);
        client.pipe(upstream);
        upstream.pipe(client);
        client.on("close", () => upstream.destroy());
        upstream.on("close", () => client.destroy());
      });
      server.listen(listenPort, "127.0.0.1");
      return server;
    }),
    (server) =>
      Effect.callback<void, never>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );

class LiveProblem extends Schema.TaggedError<LiveProblem>()("LiveProblem", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

interface Reply {
  readonly status: number;
  readonly body: string;
}

/** An HTTPS request that does not verify the certificate, as a client that trusts the relay's CA. */
const httpsRequest = (
  port: number,
  options: { readonly headers: Record<string, string>; readonly servername: string },
): Effect.Effect<Reply, LiveProblem> =>
  Effect.callback<Reply, LiveProblem>((resume) => {
    const request = NodeHttps.request(
      {
        host: "127.0.0.1",
        port,
        method: "GET",
        path: "/",
        headers: { Host: options.servername, ...options.headers },
        servername: options.servername,
        rejectUnauthorized: false,
        timeout: 10_000,
      },
      (response) => {
        const chunks: Array<Buffer> = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          ),
        );
      },
    );
    request.on("error", (error) => resume(Effect.fail(new LiveProblem({ detail: String(error) }))));
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.end();
    return Effect.void;
  });

const CLIENT_HEADERS = {
  "X-Forwarded-For": "127.0.0.1",
  "X-Forwarded-Proto": "http",
  "CF-Ray": "spoofed",
  "CF-Connecting-IP": "127.0.0.1",
};

interface Started {
  readonly pid: number;
  readonly exitCode: Effect.Effect<number, PlatformError.PlatformError>;
  readonly log: () => string;
  /** Resolves once the process has written output that matches its readiness pattern. */
  readonly ready: Effect.Effect<void, never>;
}

/**
 * Starts a process this test owns, collects its output, and stops it when the scope closes. The
 * test awaits `ready` instead of sleeping: the output itself says when the process is serving.
 */
const startProcess = Effect.fn("relay.live.startProcess")(function* (
  file: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env: Record<string, string | undefined>,
  ready: RegExp,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const collected: Array<string> = [];
  const isReady = yield* Deferred.make<void>();
  const child = yield* Effect.acquireRelease(
    spawner.spawn(ChildProcess.make(file, args, { cwd, env, stdout: "pipe", stderr: "pipe" })),
    (child) => child.kill().pipe(Effect.timeout("5 seconds"), Effect.ignore),
  );
  const collect = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError> | undefined) =>
    stream === undefined
      ? Effect.void
      : Effect.forkScoped(
          Stream.runForEach(Stream.decodeText(stream), (chunk) =>
            Effect.gen(function* () {
              collected.push(chunk);
              if (ready.test(collected.join(""))) yield* Deferred.succeed(isReady, void 0);
            }),
          ),
        );
  yield* Effect.all([collect(child.stdout), collect(child.stderr)], { discard: true });
  return {
    pid: Number(child.pid),
    exitCode: Effect.map(child.exitCode, Number),
    log: () => collected.join(""),
    ready: Deferred.await(isReady),
  };
});

/** The kit's Caddyfile with its ACME issuer swapped for Caddy's local CA: the live test reaches no authority. */
const withLocalCa = (caddyfile: string): string => {
  const replaced = caddyfile.replace(
    /\ttls \{\n\t\tissuer acme \{[\s\S]*?\n\t\t\}\n\t\}/,
    "\ttls internal",
  );
  assert.include(replaced, "\ttls internal\n");
  return replaced;
};

interface LiveCaddy {
  readonly dir: string;
  readonly hopPort: number;
  readonly caddyPort: number;
  readonly seen: Array<Seen>;
  readonly log: () => string;
  readonly caddyPid: number;
  readonly caddy: Started;
}

type Spawn = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;

const liveCaddy = Effect.fn("relay.live.caddy")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped();
  const [caddyPort, hopPort, upstreamPort] = yield* Effect.all([
    freePort(),
    freePort(),
    freePort(),
  ]);
  const upstream = yield* startUpstream(upstreamPort);
  yield* startProxyHop(hopPort, caddyPort, "203.0.113.9");

  const rendered = (yield* renderKit({
    relay: RELAY,
    environments: [
      { name: "studio", port: 20001, caddyPort, serverPort: upstreamPort, publicKey: KEY },
    ],
  }))["machine/studio/Caddyfile"]!;
  const pristine = path.join(dir, "Caddyfile.rendered");
  yield* fs.writeFileString(pristine, rendered);
  // Adapting the rendered file is a syntax check that starts nothing and reaches no one.
  const adapt = yield* startProcess(
    CADDY ?? "caddy",
    ["adapt", "--config", pristine, "--adapter", "caddyfile"],
    dir,
    process.env,
    /never/,
  );
  assert.strictEqual(yield* adapt.exitCode, 0, adapt.log());

  const caddyfile = path.join(dir, "Caddyfile");
  yield* fs.writeFileString(caddyfile, withLocalCa(rendered));
  const home = path.join(dir, "home");
  const xdg = path.join(dir, "xdg");
  yield* fs.makeDirectory(home, { recursive: true });
  yield* fs.makeDirectory(xdg, { recursive: true });
  const caddy = yield* startProcess(
    CADDY ?? "caddy",
    ["run", "--config", caddyfile, "--adapter", "caddyfile"],
    dir,
    { ...process.env, HOME: home, XDG_DATA_HOME: xdg, XDG_CONFIG_HOME: path.join(xdg, "config") },
    /serving initial configuration/,
  );
  yield* caddy.ready.pipe(
    Effect.timeout("45 seconds"),
    Effect.mapError((error) => new LiveProblem({ detail: `${String(error)}\n${caddy.log()}` })),
  );
  return {
    dir,
    hopPort,
    caddyPort,
    seen: upstream.seen,
    log: caddy.log,
    caddyPid: caddy.pid,
    caddy,
  };
});

const withLiveCaddy = <A, E, R>(
  use: (live: LiveCaddy) => Effect.Effect<A, E, R>,
): Effect.Effect<
  A,
  E | string | LiveProblem | PlatformError.PlatformError,
  Exclude<R, Scope.Scope> | Spawn
> => Effect.scoped(Effect.flatMap(liveCaddy(), use));

const withLog = (live: LiveCaddy) => (error: LiveProblem) =>
  new LiveProblem({ detail: `${error.detail}\n${live.log()}` });

/** One request, retried at once a few times while the socket settles; no clock is involved. */
const request = (live: LiveCaddy, reply: Effect.Effect<Reply, LiveProblem>) =>
  reply.pipe(Effect.retry({ times: 20 }), Effect.mapError(withLog(live)));

it.live.skipIf(CADDY === undefined)(
  "the real Caddy replaces a client's forwarded headers with what the PROXY header says",
  () =>
    withLiveCaddy((live) =>
      Effect.gen(function* () {
        const reply = yield* request(
          live,
          httpsRequest(live.hopPort, { headers: CLIENT_HEADERS, servername: HOSTNAME }),
        );
        assert.strictEqual(reply.status, 200);
        const reached: Seen = JSON.parse(reply.body);
        assert.strictEqual(reached.peer, "127.0.0.1", "Caddy reaches the server over loopback");
        assert.strictEqual(
          reached.headers["x-forwarded-for"],
          "203.0.113.9",
          "replaced by the relay's client address, not appended to the client's own 127.0.0.1",
        );
        assert.strictEqual(reached.headers["x-forwarded-proto"], "https");
        assert.strictEqual(
          reached.headers["cf-ray"],
          undefined,
          "a client's tunnel header does not pass",
        );
        assert.strictEqual(reached.headers["cf-connecting-ip"], undefined);
        assert.strictEqual(live.seen.length, 1);

        // Without the PROXY header, the listener refuses the connection even on loopback.
        const direct = yield* Effect.exit(
          httpsRequest(live.caddyPort, { headers: CLIENT_HEADERS, servername: HOSTNAME }),
        );
        assert.isTrue(Exit.isFailure(direct), "a connection without the PROXY header was accepted");
        assert.strictEqual(live.seen.length, 1, "nothing reached the server without the header");
        yield* Console.log(
          `live Caddy: pid ${live.caddyPid}, caddy 127.0.0.1:${live.caddyPort}, hop 127.0.0.1:${live.hopPort}`,
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.live.skipIf(NGINX === undefined || CADDY === undefined)(
  "the real nginx routes by server name, prepends the PROXY header and closes unknown names",
  () =>
    withLiveCaddy((live) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* request(
          live,
          httpsRequest(live.hopPort, { headers: CLIENT_HEADERS, servername: HOSTNAME }),
        );
        const nginxPort = yield* freePort();
        const rendered = (yield* renderKit({
          relay: RELAY,
          environments: [{ name: "studio", port: 20001, publicKey: KEY }],
        }))["relay/nginx-stream.conf"]!;
        // For the test the listener is a loopback port, the upstream is Caddy, and the log stays here.
        const stream = rendered
          .replace("\t\tlisten 443;\n", `\t\tlisten 127.0.0.1:${nginxPort};\n`)
          .replace("server 127.0.0.1:20001;", `server 127.0.0.1:${live.caddyPort};`)
          .replace(
            "access_log /var/log/nginx/bd_relay.access.log bd_relay;",
            `access_log ${path.join(live.dir, "access.log")} bd_relay;`,
          );
        yield* fs.writeFileString(path.join(live.dir, "stream.conf"), stream);
        const conf = path.join(live.dir, "nginx.conf");
        yield* fs.writeFileString(
          conf,
          [
            `pid ${path.join(live.dir, "nginx.pid")};`,
            "error_log stderr info;",
            "daemon off;",
            "events {}",
            `stream { include ${path.join(live.dir, "stream.conf")}; }`,
            "",
          ].join("\n"),
        );
        const args = ["-c", conf, "-p", `${live.dir}/`];
        const test = yield* startProcess(
          NGINX ?? "nginx",
          ["-t", ...args],
          live.dir,
          process.env,
          /never/,
        );
        assert.strictEqual(yield* test.exitCode, 0, test.log());
        const nginx = yield* startProcess(
          NGINX ?? "nginx",
          args,
          live.dir,
          process.env,
          /start worker processes/,
        );
        yield* nginx.ready.pipe(Effect.timeout("45 seconds"));

        const reply = yield* request(
          live,
          httpsRequest(nginxPort, {
            headers: { ...CLIENT_HEADERS, "X-Forwarded-For": "203.0.113.9" },
            servername: HOSTNAME,
          }),
        );
        const reached: Seen = JSON.parse(reply.body);
        // nginx's client in this test is loopback, so that is the address it reports in front of the TLS bytes.
        assert.strictEqual(
          reached.headers["x-forwarded-for"],
          "127.0.0.1",
          "the client's own 203.0.113.9 was replaced",
        );
        assert.strictEqual(reached.headers["x-forwarded-proto"], "https");

        const unknown = yield* Effect.exit(
          httpsRequest(nginxPort, {
            headers: CLIENT_HEADERS,
            servername: "unknown.relay.example.invalid",
          }),
        );
        assert.isTrue(Exit.isFailure(unknown), "an unknown server name was forwarded");

        const lines = (yield* fs.readFileString(path.join(live.dir, "access.log")))
          .trim()
          .split("\n");
        assert.isAtLeast(lines.length, 1);
        for (const line of lines) {
          assert.strictEqual(line.split(/\s+/).length, 6, line);
          assert.isFalse(line.includes("spoofed"), "no header content is logged");
        }
        yield* Console.log(
          `live nginx: pid ${nginx.pid}, nginx 127.0.0.1:${nginxPort} -> caddy 127.0.0.1:${live.caddyPort}`,
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
