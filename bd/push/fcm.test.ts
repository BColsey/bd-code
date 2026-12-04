// @effect-diagnostics nodeBuiltinImport:off -- The loopback HTTP fake and the throwaway RSA key pair are plain Node, and nothing here ships.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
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

import * as Fcm from "./fcm.ts";
import { PushSendError, buildPushNotification } from "./payload.ts";
import { captureTelemetry } from "./testing.ts";

const DEVICE_TOKEN = "fcm-device-token-0123456789";
const ACCESS_TOKEN = "ya29.fake-access-token";
const GRANT = '{"access_token":"ya29.fake-access-token","expires_in":3600,"token_type":"Bearer"}';
const TOKEN_PATH = "/token";
const SEND_PATH = "/v1/projects/proj-123/messages:send";

const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
// The base64 body of the PEM, which must never reach a log, an error or a span.
const KEY_BYTES = privateKey.replaceAll("\\n", "\n").split("\n")[1]!;

const credentials: Fcm.FcmCredentials = {
  projectId: "proj-123",
  clientEmail: "sender@proj-123.iam.gserviceaccount.com",
  privateKey: Redacted.make(privateKey),
};
const notification = buildPushNotification({
  environmentId: "env",
  threadId: "thread",
  phase: "completed",
  includeTitles: false,
});

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const isPushSendError = Schema.is(PushSendError);

/** Checks an RS256 JWT against the test key and returns its header and claims. */
function verifiedJwt(jwt: string): { readonly header: unknown; readonly claims: unknown } {
  const [header, claims, signature, extra] = jwt.split(".");
  assert.isUndefined(extra, "a JWT has three parts");
  assert.isTrue(
    NodeCrypto.verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${claims}`),
      { key: publicKey, padding: NodeCrypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(signature!, "base64url"),
    ),
    "the assertion is signed by the test key",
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
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: string;
}
interface Reply {
  readonly status: number;
  readonly body: string;
}
/** `"destroy"` cuts the socket instead of answering, as a transport failure. */
type Scripted = Reply | "destroy";

/** An HTTP/1.1 server on loopback that answers `/token` and the send path from two scripts. */
const startFake = Effect.gen(function* () {
  const requests: Array<FakeRequest> = [];
  const tokenReplies: Array<Scripted> = [];
  const sendReplies: Array<Scripted> = [];
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({
        httpVersionMajor: request.httpVersionMajor ?? 0,
        method: request.method ?? "",
        path: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const isToken = request.url === TOKEN_PATH;
      const reply =
        (isToken ? tokenReplies : sendReplies).shift() ??
        (isToken
          ? { status: 200, body: GRANT }
          : { status: 200, body: '{"name":"projects/proj-123/messages/0:abc"}' });
      if (reply === "destroy") {
        request.socket.destroy();
        return;
      }
      response.writeHead(reply.status, { "content-type": "application/json" });
      response.end(reply.body);
    });
  });
  yield* Effect.callback<void>((resume) => {
    server.listen(0, "127.0.0.1", () => resume(Effect.void));
  });
  // undici keeps connections open, so the server can only close once they are gone.
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      server.closeAllConnections();
      server.close();
    }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") return yield* Effect.die("no address");
  const tokenRequests = () => requests.filter((request) => request.path === TOKEN_PATH);
  const sendRequests = () => requests.filter((request) => request.path === SEND_PATH);
  return { port: address.port, requests, tokenReplies, sendReplies, tokenRequests, sendRequests };
});

/**
 * The sender's HTTP client on undici, as in production, redirected to the fake. `asked` keeps the
 * URLs the sender asked for, which name Google's hosts.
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
  ).pipe(Layer.provide(NodeHttpClient.layerUndiciOptions({ allowH2: true })));

/** Built in the test's scope, so the undici agent lives as long as the test. */
const senderOn = (port: number, asked: Array<string>) =>
  Effect.map(
    Layer.build(
      Layer.effect(Fcm.FcmSender, Fcm.make).pipe(Layer.provide(loopbackClient(port, asked))),
    ),
    (context) => Context.get(context, Fcm.FcmSender),
  );

const send = (sender: Fcm.FcmSender["Service"]) =>
  sender.send({
    credentials,
    deviceToken: DEVICE_TOKEN,
    notification,
    packageName: "io.github.bcolsey.bdcode",
  });

describe("FcmSender", () => {
  it.effect(
    "authorises with a signed assertion, then sends the message with the Expo data shape",
    () =>
      Effect.gen(function* () {
        const fake = yield* startFake;
        const asked: Array<string> = [];
        const sender = yield* senderOn(fake.port, asked);
        assert.deepStrictEqual(yield* send(sender), { _tag: "sent" });
        assert.deepStrictEqual(asked, [
          "https://oauth2.googleapis.com/token",
          `https://fcm.googleapis.com${SEND_PATH}`,
        ]);

        const token = fake.tokenRequests()[0]!;
        assert.strictEqual(token.httpVersionMajor, 1);
        assert.strictEqual(token.method, "POST");
        assert.strictEqual(token.headers["content-type"], "application/x-www-form-urlencoded");
        const form = new URLSearchParams(token.body);
        assert.strictEqual(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
        const assertion = verifiedJwt(form.get("assertion") ?? "");
        assert.deepStrictEqual(assertion.header, { alg: "RS256", typ: "JWT" });
        assert.deepStrictEqual(assertion.claims, {
          iss: "sender@proj-123.iam.gserviceaccount.com",
          scope: "https://www.googleapis.com/auth/firebase.messaging",
          aud: "https://oauth2.googleapis.com/token",
          iat: 0,
          exp: 3600,
        });

        const message = fake.sendRequests()[0]!;
        assert.strictEqual(message.method, "POST");
        assert.strictEqual(message.headers.authorization, `Bearer ${ACCESS_TOKEN}`);
        assert.strictEqual(message.headers["content-type"], "application/json");
        assert.deepStrictEqual(decodeJson(message.body), {
          message: {
            token: DEVICE_TOKEN,
            notification: { title: "BD Code", body: "Finished" },
            data: { environmentId: "env", threadId: "thread", deepLink: "/threads/env/thread" },
            android: {
              priority: "HIGH",
              ttl: "300s",
              // The literal, not the constant: payload.test.ts ties the constant to the app's channel.
              notification: { channel_id: "agent-alerts" },
              restricted_package_name: "io.github.bcolsey.bdcode",
            },
          },
        });
      }),
  );

  it.effect("caches the access token until it expires", () =>
    Effect.gen(function* () {
      const fake = yield* startFake;
      const sender = yield* senderOn(fake.port, []);
      yield* send(sender);
      // An hour's token is dropped a minute early.
      yield* TestClock.adjust("58 minutes");
      yield* send(sender);
      yield* TestClock.adjust("2 minutes");
      yield* send(sender);
      assert.strictEqual(fake.sendRequests().length, 3);
      assert.strictEqual(fake.tokenRequests().length, 2);
      const assertions = fake
        .tokenRequests()
        .map((request) => new URLSearchParams(request.body).get("assertion") ?? "");
      assert.notStrictEqual(assertions[0], assertions[1]);
    }),
  );

  it.effect("drops the cached token after a 401, so the next send authorises again", () =>
    Effect.gen(function* () {
      const fake = yield* startFake;
      const sender = yield* senderOn(fake.port, []);
      yield* send(sender);
      fake.sendReplies.push({
        status: 401,
        body: '{"error":{"code":401,"status":"UNAUTHENTICATED"}}',
      });
      assert.deepStrictEqual(yield* send(sender), {
        _tag: "rejected",
        status: 401,
        reason: "UNAUTHENTICATED",
      });
      assert.deepStrictEqual(yield* send(sender), { _tag: "sent" });
      assert.strictEqual(fake.tokenRequests().length, 2);
    }),
  );

  it.effect("maps a dead token to its own result and leaves other refusals as rejected", () =>
    Effect.gen(function* () {
      const fake = yield* startFake;
      const sender = yield* senderOn(fake.port, []);
      const cases = [
        {
          reply: { status: 404, body: '{"error":{"status":"UNREGISTERED"}}' },
          expected: { _tag: "deadToken", reason: "UNREGISTERED" },
        },
        {
          reply: { status: 404, body: '{"error":{"status":"NOT_FOUND"}}' },
          expected: { _tag: "deadToken", reason: "NOT_FOUND" },
        },
        {
          reply: { status: 404, body: "{}" },
          expected: { _tag: "deadToken", reason: null },
        },
        {
          reply: {
            status: 403,
            body: '{"error":{"status":"SENDER_ID_MISMATCH","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"SENDER_ID_MISMATCH"}]}}',
          },
          expected: { _tag: "rejected", status: 403, reason: "SENDER_ID_MISMATCH" },
        },
        {
          reply: { status: 400, body: '{"error":{"status":"INVALID_ARGUMENT"}}' },
          expected: { _tag: "rejected", status: 400, reason: "INVALID_ARGUMENT" },
        },
        {
          reply: { status: 500, body: "" },
          expected: { _tag: "rejected", status: 500, reason: null },
        },
      ] as const;
      for (const { reply, expected } of cases) {
        fake.sendReplies.push(reply);
        assert.deepStrictEqual(yield* send(sender), expected);
      }
    }),
  );

  it.effect(
    "keeps the key, both tokens, the device token and the body out of errors, logs and spans",
    () => {
      const telemetry = captureTelemetry();
      return Effect.gen(function* () {
        const fake = yield* startFake;
        const sender = yield* senderOn(fake.port, []);
        // Delivered, refused, and then cut off mid-request.
        yield* send(sender);
        fake.sendReplies.push({ status: 403, body: '{"error":{"status":"FORBIDDEN"}}' });
        yield* send(sender);
        fake.sendReplies.push("destroy");
        const failure = yield* Effect.exit(send(sender));
        if (Exit.isSuccess(failure)) return assert.fail("a cut-off request must fail");
        const pretty = Cause.pretty(failure.cause);
        assert.include(pretty, "PushSendError");
        const error = Cause.squash(failure.cause);
        assert.isTrue(isPushSendError(error));
        if (isPushSendError(error)) {
          assert.strictEqual(error.provider, "fcm");
          assert.strictEqual(error.stage, "send");
          assert.strictEqual(error.status, null);
          assert.strictEqual(error.message, "Push request to fcm failed during send.");
        }

        const recorded = telemetry.recorded();
        assert.include(recorded, "bd.push.fcm.send");
        const secrets = [
          KEY_BYTES,
          ACCESS_TOKEN,
          DEVICE_TOKEN,
          "Finished",
          "/threads/env/thread",
          ...fake
            .tokenRequests()
            .map((request) => new URLSearchParams(request.body).get("assertion")!),
        ];
        for (const secret of secrets) assert.notInclude(recorded, secret);
        assert.notInclude(pretty, DEVICE_TOKEN);
      }).pipe(Effect.provide(telemetry.layer));
    },
  );
});
