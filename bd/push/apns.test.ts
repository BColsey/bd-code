// @effect-diagnostics nodeBuiltinImport:off -- The loopback HTTP/2 fake and the throwaway P-256 key pair are plain Node, and nothing here ships.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp2 from "node:http2";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Undici from "@effect/platform-node/Undici";

import * as Apns from "./apns.ts";
import { PushSendError, buildPushNotification } from "./payload.ts";

const isPushSendError = Schema.is(PushSendError);
import { captureTelemetry } from "./testing.ts";

const DEVICE_TOKEN = "00abcdef0123456789fedcba9876543210abcdef0123456789fedcba987654321";
const BUNDLE_ID = "io.github.bcolsey.bdcode";

const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
// The base64 body of the PEM, which must never reach a log, an error or a span.
const KEY_BYTES = privateKey.replaceAll("\\n", "\n").split("\n")[1]!;

const credentials: Apns.ApnsCredentials = {
  teamId: "TEAM123",
  keyId: "KEY456",
  privateKey: Redacted.make(privateKey),
  bundleId: BUNDLE_ID,
  environment: "sandbox",
};
const notification = buildPushNotification({
  environmentId: "env",
  threadId: "thread",
  phase: "waiting_for_input",
  includeTitles: false,
});

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

/** Checks an ES256 JWT against the test key and returns its header and claims. */
function verifiedJwt(jwt: string): { readonly header: unknown; readonly claims: unknown } {
  const [header, claims, signature, extra] = jwt.split(".");
  assert.isUndefined(extra, "a JWT has three parts");
  assert.isTrue(
    NodeCrypto.verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature!, "base64url"),
    ),
    "the provider token is signed by the test key",
  );
  return {
    header: decodeJson(Buffer.from(header!, "base64url").toString("utf8")),
    claims: decodeJson(Buffer.from(claims!, "base64url").toString("utf8")),
  };
}

interface FakeRequest {
  readonly httpVersionMajor: number;
  readonly method: string;
  readonly path: string;
  readonly headers: NodeHttp2.IncomingHttpHeaders;
  readonly body: string;
}
interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}
/** `"destroy"` tears the stream down instead of answering, as a transport failure. */
type Scripted = Reply | "destroy";

/** A cleartext HTTP/2 server on loopback that records requests and answers from a script. */
const startFake = Effect.gen(function* () {
  const requests: Array<FakeRequest> = [];
  const replies: Array<Scripted> = [];
  const sessions = new Set<NodeHttp2.ServerHttp2Session>();
  const server = NodeHttp2.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({
        httpVersionMajor: request.httpVersionMajor,
        method: request.method ?? "",
        path: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const reply = replies.shift() ?? { status: 200, headers: { "apns-id": "fake-apns-id" } };
      if (reply === "destroy") {
        request.stream.destroy();
        return;
      }
      response.writeHead(reply.status, reply.headers ?? {});
      response.end(reply.body ?? "");
    });
  });
  server.on("session", (session) => {
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
  });
  yield* Effect.callback<void>((resume) => {
    server.listen(0, "127.0.0.1", () => resume(Effect.void));
  });
  // undici keeps the session open, so the server can only close once the sessions are gone.
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const session of sessions) session.destroy();
      server.close();
    }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") return yield* Effect.die("no address");
  return { port: address.port, requests, replies };
});

/**
 * The sender's HTTP client on undici, as in production, redirected to the fake. `asked` keeps the
 * URLs the sender asked for, which name Apple's hosts. The dispatcher is undici's cleartext
 * HTTP/2 client, the typed way to reach a plain `node:http2` server without a certificate.
 */
const loopbackClient = (port: number, asked: Array<string>) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (client) =>
      HttpClient.mapRequest(client, (request) => {
        asked.push(request.url);
        return HttpClientRequest.setUrl(
          request,
          `http://127.0.0.1:${port}${new URL(request.url).pathname}`,
        );
      }),
    ),
  ).pipe(
    Layer.provide(NodeHttpClient.layerUndiciNoDispatcher),
    Layer.provide(
      Layer.effect(
        NodeHttpClient.Dispatcher,
        Effect.acquireRelease(
          Effect.sync(() => new Undici.H2CClient(`http://127.0.0.1:${port}`)),
          (dispatcher) => Effect.promise(() => dispatcher.destroy()),
        ),
      ),
    ),
  );

const senderLayer = (port: number, asked: Array<string>) =>
  Layer.effect(Apns.ApnsSender, Apns.make).pipe(Layer.provide(loopbackClient(port, asked)));

/** Built in the test's scope, so the undici agent lives as long as the test. */
const senderOn = (port: number, asked: Array<string>) =>
  Effect.map(Layer.build(senderLayer(port, asked)), (context) =>
    Context.get(context, Apns.ApnsSender),
  );

const send = (sender: Apns.ApnsSender["Service"]) =>
  sender.send({ credentials, deviceToken: DEVICE_TOKEN, notification });

describe("ApnsSender", () => {
  it.effect(
    "sends an alert over HTTP/2 to Apple's host, with a signed provider token and the Expo data shape",
    () =>
      Effect.gen(function* () {
        const fake = yield* startFake;
        const asked: Array<string> = [];
        const sender = yield* senderOn(fake.port, asked);

        const results = yield* Effect.forEach(["sandbox", "production"] as const, (environment) =>
          sender.send({
            credentials: { ...credentials, environment },
            deviceToken: DEVICE_TOKEN,
            notification,
          }),
        );
        assert.deepStrictEqual(results, [{ _tag: "sent" }, { _tag: "sent" }]);
        assert.deepStrictEqual(asked, [
          `https://api.sandbox.push.apple.com/3/device/${DEVICE_TOKEN}`,
          `https://api.push.apple.com/3/device/${DEVICE_TOKEN}`,
        ]);

        const request = fake.requests[0]!;
        assert.strictEqual(request.httpVersionMajor, 2);
        assert.strictEqual(request.method, "POST");
        assert.strictEqual(request.path, `/3/device/${DEVICE_TOKEN}`);
        assert.strictEqual(request.headers["apns-topic"], BUNDLE_ID);
        assert.strictEqual(request.headers["apns-push-type"], "alert");
        assert.strictEqual(request.headers["apns-priority"], "10");
        assert.strictEqual(request.headers["content-type"], "application/json");
        assert.deepStrictEqual(decodeJson(request.body), {
          aps: {
            alert: { title: "BD Code", body: "Needs your input" },
            sound: "default",
            "thread-id": "env/thread",
          },
          body: { environmentId: "env", threadId: "thread", deepLink: "/threads/env/thread" },
        });

        const authorization = request.headers.authorization ?? "";
        assert.isTrue(authorization.startsWith("bearer "));
        const jwt = verifiedJwt(authorization.slice("bearer ".length));
        assert.deepStrictEqual(jwt.header, { alg: "ES256", kid: "KEY456" });
        // The test clock starts at the epoch, so `iat` is 0.
        assert.deepStrictEqual(jwt.claims, { iss: "TEAM123", iat: 0 });
      }),
  );

  it.effect("reuses the provider token for 45 minutes, then renews it", () =>
    Effect.gen(function* () {
      const fake = yield* startFake;
      const sender = yield* senderOn(fake.port, []);
      yield* send(sender);
      yield* TestClock.adjust("44 minutes");
      yield* send(sender);
      yield* TestClock.adjust("2 minutes");
      yield* send(sender);

      const tokens = fake.requests.map((request) => request.headers.authorization);
      assert.strictEqual(tokens.length, 3);
      assert.strictEqual(tokens[1], tokens[0]);
      assert.notStrictEqual(tokens[2], tokens[0]);
      assert.deepStrictEqual(verifiedJwt(tokens[2]!.replace("bearer ", "")).claims, {
        iss: "TEAM123",
        iat: 46 * 60,
      });
    }),
  );

  it.effect("maps a dead token to its own result and leaves other refusals as rejected", () =>
    Effect.gen(function* () {
      const fake = yield* startFake;
      const sender = yield* senderOn(fake.port, []);
      const cases = [
        {
          reply: { status: 410, body: '{"reason":"Unregistered"}' },
          expected: { _tag: "deadToken", reason: "Unregistered" },
        },
        {
          reply: { status: 400, body: '{"reason":"BadDeviceToken"}' },
          expected: { _tag: "deadToken", reason: "BadDeviceToken" },
        },
        {
          reply: { status: 400, body: '{"reason":"BadTopic"}' },
          expected: { _tag: "rejected", status: 400, reason: "BadTopic" },
        },
        {
          reply: { status: 429, body: '{"reason":"TooManyRequests"}' },
          expected: { _tag: "rejected", status: 429, reason: "TooManyRequests" },
        },
        {
          reply: { status: 503, body: "" },
          expected: { _tag: "rejected", status: 503, reason: null },
        },
      ] as const;
      for (const { reply, expected } of cases) {
        fake.replies.push(reply);
        assert.deepStrictEqual(yield* send(sender), expected);
      }
    }),
  );

  it.effect(
    "keeps the key, the provider token, the device token and the body out of errors, logs and spans",
    () => {
      const telemetry = captureTelemetry();
      return Effect.gen(function* () {
        const fake = yield* startFake;
        const sender = yield* senderOn(fake.port, []);
        // Delivered, refused, and then cut off mid-request.
        yield* send(sender);
        fake.replies.push({ status: 400, body: '{"reason":"BadDeviceToken"}' });
        yield* send(sender);
        fake.replies.push("destroy");
        const failure = yield* Effect.exit(send(sender));
        if (Exit.isSuccess(failure)) return assert.fail("a cut-off request must fail");
        const pretty = Cause.pretty(failure.cause);
        assert.include(pretty, "PushSendError");
        const error = Cause.squash(failure.cause);
        assert.isTrue(isPushSendError(error));
        if (isPushSendError(error)) {
          assert.strictEqual(error.provider, "apns");
          assert.strictEqual(error.stage, "send");
          assert.strictEqual(error.status, null);
          assert.strictEqual(error.message, "Push request to apns failed during send.");
        }

        const recorded = telemetry.recorded();
        assert.include(recorded, "bd.push.apns.send");
        const secrets = [
          KEY_BYTES,
          DEVICE_TOKEN,
          "Needs your input",
          "/threads/env/thread",
          ...fake.requests.map((request) => request.headers.authorization!),
        ];
        for (const secret of secrets) assert.notInclude(recorded, secret);
        assert.notInclude(pretty, DEVICE_TOKEN);
      }).pipe(Effect.provide(telemetry.layer));
    },
  );
});
