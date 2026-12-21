// @effect-diagnostics nodeBuiltinImport:off -- existsSync decides at collection time whether the systemd-analyze check can run.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as NodeFS from "node:fs";

import * as Config from "./config.ts";
import * as Render from "./render.ts";

const STUDIO_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIsvsCG1lfBHUqft8CZaZKdgd+kMxnxyBefPHKfer9ic bdcode-relay-studio fixture";
const DESK_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBngaD/73K7gK5yjnPmqSzGjGFzg+/dXXs18gqeBVXxJ desk";
const STUDIO_KEY_BLOB = "AAAAC3NzaC1lZDI1NTE5AAAAIIsvsCG1lfBHUqft8CZaZKdgd+kMxnxyBefPHKfer9ic";

/** Two environments under one relay; the second sets every answer the first leaves to its default. */
const fixture = (overrides: Record<string, unknown> = {}): unknown => ({
  relay: { host: "relay.example.invalid", domain: "relay.example.invalid" },
  environments: [
    { name: "studio", port: 20001, publicKey: STUDIO_KEY },
    {
      name: "desk",
      port: 20002,
      serverPort: 4000,
      caddyPort: 20002,
      sshUser: "tunnel-desk",
      identityFile: "%h/.ssh/desk-tunnel",
      knownHostsFile: "%h/.ssh/relay-hosts",
      publicKey: DESK_KEY,
    },
  ],
  ...overrides,
});

const parseFixture = (
  input: unknown = fixture(),
): Result.Result<Config.ResolvedConfig, ReadonlyArray<string>> =>
  Config.parse(JSON.stringify(input));

const parseOrThrow = (input: unknown): Config.ResolvedConfig => {
  const parsed = parseFixture(input);
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.join("\n"));
  return parsed.success;
};

type Files = Record<string, string>;

/** The kit for these answers, as the templates on disk render it. */
const renderFixture = (input: unknown = fixture()) =>
  Effect.gen(function* () {
    const templates = yield* Render.loadTemplates().pipe(Effect.provide(NodeServices.layer));
    const files = yield* Render.render(parseOrThrow(input), templates);
    return Object.fromEntries(files.map((file) => [file.path, file.content]));
  });

const count = (text: string, needle: string): number => text.split(needle).length - 1;

/** The directives of a config, without its comment lines. */
const code = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");

/** A Caddyfile: no statement ends in `;`, and braces balance. */
const bracesBalance = (text: string): boolean => {
  const body = code(text);
  if (body.includes(";")) return false;
  let depth = 0;
  for (const line of body.split("\n")) {
    depth += count(line, "{") - count(line, "}");
    if (depth < 0) return false;
  }
  return depth === 0;
};

/** An nginx-like or sshd-like config: every statement ends in `;`, `{` or `}`, and braces balance. */
const wellFormedBlocks = (text: string): boolean => {
  let depth = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (!/[;{}]$/.test(line)) return false;
    depth += count(line, "{") - count(line, "}");
    if (depth < 0) return false;
  }
  return depth === 0;
};

describe("the answers", () => {
  it("fills every default and keeps what was given", () => {
    const config = parseOrThrow(fixture());
    assert.strictEqual(config.relay.sshPort, 22);
    assert.strictEqual(config.ipv6, false);
    const [studio, desk] = config.environments;
    assert.deepStrictEqual(studio, {
      name: "studio",
      hostname: "studio.relay.example.invalid",
      port: 20001,
      serverPort: 3773,
      caddyPort: 20001,
      sshUser: "bdrelay-studio",
      publicKey: STUDIO_KEY,
      identityFile: "%h/.ssh/bdcode-relay-studio",
      knownHostsFile: "%h/.ssh/bdcode-relay-studio.known_hosts",
    });
    assert.strictEqual(desk?.serverPort, 4000);
    assert.strictEqual(desk?.sshUser, "tunnel-desk");
    assert.strictEqual(desk?.identityFile, "%h/.ssh/desk-tunnel");
    assert.strictEqual(desk?.knownHostsFile, "%h/.ssh/relay-hosts");
  });

  it("refuses a host or domain that is missing, since no relay address has a default", () => {
    const noHost = parseFixture({ relay: { domain: "relay.example.invalid" }, environments: [] });
    assert.isTrue(Result.isFailure(noHost));
    assert.match(Result.isFailure(noHost) ? noHost.failure.join(" ") : "", /relay\.host|"host"/);
    const noDomain = parseFixture({ relay: { host: "203.0.113.9" }, environments: [] });
    assert.isTrue(Result.isFailure(noDomain));
    assert.match(
      Result.isFailure(noDomain) ? noDomain.failure.join(" ") : "",
      /relay\.domain|"domain"/,
    );
  });

  it("refuses hostile answers before anything is rendered", () => {
    const relay = { host: "relay.example.invalid", domain: "relay.example.invalid" };
    const one = (environment: Record<string, unknown>) => ({
      relay,
      environments: [{ name: "studio", port: 20001, publicKey: STUDIO_KEY, ...environment }],
    });
    const hostile: ReadonlyArray<[string, unknown, RegExp]> = [
      ["a hostname with spaces", one({ name: "stu dio" }), /environment name/],
      ["shell metacharacters in a name", one({ name: "a;rm -rf /" }), /environment name/],
      [
        "command substitution in the relay host",
        fixture({ relay: { host: "$(id).example.invalid", domain: "relay.example.invalid" } }),
        /relay\.host/,
      ],
      [
        "a backtick in the domain",
        fixture({ relay: { host: "relay.example.invalid", domain: "relay.`id`.invalid" } }),
        /relay\.domain/,
      ],
      ["a newline in the ssh user", one({ sshUser: "a\nPermitRootLogin yes" }), /sshUser/],
      ["a port below 1024", one({ port: 443 }), /port must be a whole number/],
      ["a port above 65535", one({ port: 65536 }), /port must be a whole number/],
      ["a fractional port", one({ port: 20001.5 }), /port must be a whole number/],
      ["a port as text", one({ port: "20001" }), /wrong shape/],
      ["root as the ssh user", one({ sshUser: "root" }), /sshUser/],
      ["a path that climbs", one({ identityFile: "%h/.ssh/../../etc/passwd" }), /identityFile/],
      ["a path with a space", one({ knownHostsFile: "/tmp/a b" }), /knownHostsFile/],
      [
        "an authorized_keys option smuggled into the key",
        one({ publicKey: `ssh-ed25519 ${STUDIO_KEY_BLOB},command="sh"` }),
        /publicKey/,
      ],
      ["an rsa key", one({ publicKey: "ssh-rsa AAAAB3NzaC1yc2EAAA fake" }), /publicKey/],
      [
        "a key with an option separator in its comment",
        one({ publicKey: `ssh-ed25519 ${STUDIO_KEY_BLOB} a,command="sh"` }),
        /publicKey/,
      ],
      [
        "a short key blob",
        one({ publicKey: `ssh-ed25519 ${STUDIO_KEY_BLOB.slice(0, 60)}` }),
        /publicKey/,
      ],
      [
        "two environments on one tunnel port",
        {
          relay,
          environments: [
            { name: "studio", port: 20001, publicKey: STUDIO_KEY },
            { name: "desk", port: 20001, publicKey: DESK_KEY },
          ],
        },
        /already used/,
      ],
      [
        "two environments with one name",
        {
          relay,
          environments: [
            { name: "studio", port: 20001, publicKey: STUDIO_KEY },
            { name: "studio", port: 20002, publicKey: DESK_KEY },
          ],
        },
        /named twice/,
      ],
      [
        "two environments with one ssh user",
        {
          relay,
          environments: [
            { name: "studio", port: 20001, publicKey: STUDIO_KEY },
            { name: "desk", port: 20002, sshUser: "bdrelay-studio", publicKey: DESK_KEY },
          ],
        },
        /sshUser bdrelay-studio is already used/,
      ],
      ["caddy and the server on one port", one({ caddyPort: 3773 }), /must differ/],
      ["no environment", { relay, environments: [] }, /at least one/],
      ["an unknown key", fixture({ extra: true }), /wrong shape/],
      ["not JSON", "{", /not JSON/],
    ];
    for (const [what, input, expected] of hostile) {
      const parsed = typeof input === "string" ? Config.parse(input) : parseFixture(input);
      assert.isTrue(Result.isFailure(parsed), `${what} was accepted`);
      if (Result.isFailure(parsed)) assert.match(parsed.failure.join("\n"), expected, what);
    }
  });

  it.effect("renders nothing from a hostile answer even when the guard before it is bypassed", () =>
    Effect.gen(function* () {
      const config = parseOrThrow(fixture());
      const templates = yield* Render.loadTemplates().pipe(Effect.provide(NodeServices.layer));
      const bypassed = [
        ...[
          ["name", "stu dio"],
          ["hostname", "studio.relay.example.invalid; rm -rf /"],
          ["port", 70000],
          ["sshUser", "root"],
          ["publicKey", `ssh-ed25519 ${STUDIO_KEY_BLOB},command="sh"`],
          ["identityFile", "%h/.ssh/a b"],
        ].map(([field, value]) => ({
          ...config,
          environments: [{ ...config.environments[0]!, [field as string]: value }],
        })),
        { ...config, relay: { ...config.relay, host: "relay.example.invalid; rm -rf /" } },
        { ...config, relay: { ...config.relay, domain: "relay.example.invalid\n}" } },
      ];
      for (const bypass of bypassed) {
        const outcome = yield* Effect.exit(
          Render.render(bypass as Config.ResolvedConfig, templates),
        );
        assert.isTrue(
          Exit.isFailure(outcome),
          `${String(bypass.environments[0]?.name ?? bypass.relay.host)} was rendered`,
        );
      }
    }),
  );
});

describe("the relay host's files", () => {
  it.effect("writes every file of the kit in a fixed order", () =>
    Effect.map(renderFixture(), (files) => {
      assert.deepStrictEqual(Object.keys(files), Render.outputPaths(parseOrThrow(fixture())));
      assert.deepStrictEqual(Object.keys(files), [
        "relay/nginx-stream.conf",
        "relay/sshd-match.conf",
        "relay/authorized_keys/bdrelay-studio",
        "relay/authorized_keys/tunnel-desk",
        "machine/studio/Caddyfile",
        "machine/studio/bdcode-relay-studio.service",
        "machine/desk/Caddyfile",
        "machine/desk/bdcode-relay-desk.service",
      ]);
    }),
  );

  it.effect("routes by server name and closes names it does not know", () =>
    Effect.map(renderFixture(), (files) => {
      const nginx = files["relay/nginx-stream.conf"]!;
      assert.include(nginx, "map $ssl_preread_server_name $bd_relay_backend {");
      assert.include(nginx, "\t\tdefault                      refuse;\n");
      assert.include(
        nginx,
        "\t\tstudio.relay.example.invalid  tunnel_studio;\n\t\tdesk.relay.example.invalid  tunnel_desk;\n",
      );
      assert.include(nginx, "upstream refuse {\n\t\tserver 127.0.0.1:1 down;\n\t}");
      assert.include(nginx, "\t\tssl_preread on;");
      assert.include(nginx, "\t\tproxy_pass $bd_relay_backend;");
      assert.isFalse(
        nginx.includes("[::]:443"),
        "IPv6 is off unless the answers say the VPS has it",
      );
      assert.isTrue(wellFormedBlocks(nginx), nginx);
    }),
  );

  it.effect("listens on IPv6 only when told to", () =>
    Effect.map(
      renderFixture(
        fixture({
          relay: { host: "relay.example.invalid", domain: "relay.example.invalid", ipv6: true },
        }),
      ),
      (files) => {
        const nginx = files["relay/nginx-stream.conf"]!;
        assert.include(nginx, "\t\tlisten 443;\n\t\tlisten [::]:443;\n\t\tssl_preread on;");
      },
    ),
  );

  it.effect("never terminates TLS: no certificate, no key, no TLS to the upstream", () =>
    Effect.map(renderFixture(), (files) => {
      for (const file of ["relay/nginx-stream.conf", "relay/sshd-match.conf"] as const) {
        assert.notMatch(
          code(files[file]!),
          /ssl_certificate|ssl_certificate_key|ssl_dhparam|ssl_trusted_certificate|proxy_ssl|ssl_verify|\btls\b/i,
        );
      }
      assert.notMatch(
        code(files["machine/studio/Caddyfile"]!),
        /\.pem\b|\.key\b|ssl_certificate|tls.*\/etc/,
      );
    }),
  );

  it.effect("sends the PROXY protocol to each tunnel, which carries the client address", () =>
    Effect.map(renderFixture(), (files) => {
      const nginx = files["relay/nginx-stream.conf"]!;
      assert.strictEqual(count(nginx, "proxy_protocol"), 1);
      assert.include(nginx, "\t\tproxy_protocol on;");
      for (const port of ["20001", "20002"]) assert.include(nginx, `server 127.0.0.1:${port};`);
      assert.strictEqual(count(nginx, "server 127.0.0.1:"), 3, "two tunnels and the closed one");
    }),
  );

  it.effect(
    "keeps WebSockets alive and logs only the time, client address, server name and byte counts",
    () =>
      Effect.map(renderFixture(), (files) => {
        const nginx = files["relay/nginx-stream.conf"]!;
        assert.include(nginx, "\t\tproxy_connect_timeout 5s;");
        assert.include(nginx, "\t\tproxy_timeout 10m;");
        assert.deepStrictEqual(
          nginx.split("\n").filter((line) => line.trim().startsWith("log_format")),
          [
            "\tlog_format bd_relay '$time_iso8601 $remote_addr $ssl_preread_server_name $bytes_received $bytes_sent $session_time';",
          ],
        );
        assert.deepStrictEqual(
          nginx.split("\n").filter((line) => line.trim().startsWith("access_log")),
          ["\t\taccess_log /var/log/nginx/bd_relay.access.log bd_relay;"],
        );
        const variables = [...code(nginx).matchAll(/\$([a-z0-9_]+)/g)].map((match) => match[1]!);
        assert.deepStrictEqual([...new Set(variables)].toSorted(), [
          "bd_relay_backend",
          "bytes_received",
          "bytes_sent",
          "remote_addr",
          "session_time",
          "ssl_preread_server_name",
          "time_iso8601",
        ]);
      }),
  );

  it.effect("allows each tunnel account one remote forward on loopback and nothing else", () =>
    Effect.map(renderFixture(), (files) => {
      const sshd = files["relay/sshd-match.conf"]!;
      assert.strictEqual(count(sshd, "Match User "), 2);
      const studio = sshd.slice(
        sshd.indexOf("Match User bdrelay-studio"),
        sshd.indexOf("Match User tunnel-desk"),
      );
      assert.deepStrictEqual(studio.trim().split("\n"), [
        "Match User bdrelay-studio",
        "    AllowTcpForwarding remote",
        "    PermitListen 127.0.0.1:20001",
        "    PermitOpen none",
        "    PermitTTY no",
        "    X11Forwarding no",
        "    AllowAgentForwarding no",
        "    PermitTunnel no",
        "    ForceCommand /bin/false",
        "    PubkeyAuthentication yes",
        "    PasswordAuthentication no",
      ]);
      assert.strictEqual(count(sshd, "PermitListen"), 2);
      assert.strictEqual(count(sshd, "PermitListen 127.0.0.1:20001"), 1);
      assert.strictEqual(count(sshd, "PermitListen 127.0.0.1:20002"), 1);
      for (const forbidden of [
        "AllowTcpForwarding yes",
        "AllowTcpForwarding all",
        "GatewayPorts yes",
        "PermitTTY yes",
        "AllowAgentForwarding yes",
        "PermitRootLogin",
      ]) {
        assert.strictEqual(count(sshd, forbidden), 0, forbidden);
      }
      assert.isTrue(sshd.endsWith("PasswordAuthentication no\n"), sshd);
    }),
  );

  it.effect("writes the authorized_keys line with the same restrictions on the key itself", () =>
    Effect.map(renderFixture(), (files) => {
      assert.strictEqual(
        files["relay/authorized_keys/bdrelay-studio"],
        `restrict,port-forwarding,permitlisten="127.0.0.1:20001",command="/bin/false" ${STUDIO_KEY}\n`,
      );
      assert.strictEqual(
        files["relay/authorized_keys/tunnel-desk"],
        `restrict,port-forwarding,permitlisten="127.0.0.1:20002",command="/bin/false" ${DESK_KEY}\n`,
      );
    }),
  );
});

describe("the environment host's files", () => {
  it.effect("binds Caddy to loopback only and requires the PROXY header the tunnel sends", () =>
    Effect.map(renderFixture(), (files) => {
      const caddy = files["machine/studio/Caddyfile"]!;
      assert.include(caddy, "https://studio.relay.example.invalid:20001 {\n\tbind 127.0.0.1\n");
      // No allow list: Caddy treats an allowed address as "header optional" (go-proxyproto USE), so
      // the header is made mandatory for every connection instead. Only loopback can connect at all.
      assert.include(
        code(caddy),
        "proxy_protocol {\n\t\t\t\ttimeout 5s\n\t\t\t\tfallback_policy require\n\t\t\t}",
      );
      assert.deepStrictEqual(
        caddy.split("\n").filter((line) => /^\s*(bind|listen|allow|deny)\b/.test(line)),
        ["\tbind 127.0.0.1"],
      );
      assert.notMatch(
        caddy,
        /0\.0\.0\.0|::\/0|::1|\[::\]|fallback_policy (ignore|use|skip|reject)/,
      );
    }),
  );

  it.effect("replaces the forwarded address rather than appending to it", () =>
    Effect.map(renderFixture(), (files) => {
      const caddy = files["machine/studio/Caddyfile"]!;
      // Caddy appends to X-Forwarded-For only for a trusted proxy; naming none makes it replace the
      // client's own value, and it sets X-Forwarded-Proto to the scheme it served (https).
      assert.notMatch(code(caddy), /trusted_proxies/);
      assert.include(code(caddy), "header_up -CF-Connecting-IP\n\t\theader_up -CF-Ray");
      assert.notMatch(code(caddy), /header_up X-Forwarded-For/);
      assert.notMatch(code(caddy), /header_up X-Forwarded-Proto/);
    }),
  );

  it.effect(
    "obtains the certificate over the tunnel, by TLS-ALPN-01 on its own port, and never by HTTP-01",
    () =>
      Effect.map(renderFixture(), (files) => {
        const caddy = files["machine/studio/Caddyfile"]!;
        assert.include(caddy, "auto_https disable_redirects");
        assert.include(caddy, "admin off");
        assert.include(
          code(caddy),
          "issuer acme {\n\t\t\tdir https://acme-v02.api.letsencrypt.org/directory",
        );
        assert.include(code(caddy), "disable_http_challenge\n\t\t\talt_tlsalpn_port 20001");
        assert.strictEqual(count(caddy, "alt_tlsalpn_port 20001"), 1);
        assert.notMatch(caddy, /tls internal|local_certs|:80\b|http:\/\//);
      }),
  );

  it.effect("forwards to the server on loopback over HTTP and passes WebSockets through", () =>
    Effect.map(renderFixture(), (files) => {
      const caddy = files["machine/studio/Caddyfile"]!;
      const desk = files["machine/desk/Caddyfile"]!;
      assert.include(code(caddy), "reverse_proxy 127.0.0.1:3773 {\n\t\tflush_interval -1");
      assert.include(desk, "https://desk.relay.example.invalid:20002 {\n\tbind 127.0.0.1");
      assert.include(desk, "reverse_proxy 127.0.0.1:4000 {");
      assert.include(desk, "alt_tlsalpn_port 20002");
      assert.notMatch(caddy, /reverse_proxy https:/);
      assert.isTrue(bracesBalance(caddy), caddy);
    }),
  );

  it.effect("bounds the request body and states its timeouts", () =>
    Effect.map(renderFixture(), (files) => {
      const caddy = files["machine/studio/Caddyfile"]!;
      assert.include(code(caddy), "request_body {\n\t\tmax_size 64MiB\n\t}");
      assert.include(
        code(caddy),
        "timeouts {\n\t\t\tread_header 1m\n\t\t\tread_body_idle 1m\n\t\t\twrite_idle 1m\n\t\t\tidle 5m\n\t\t}",
      );
    }),
  );

  it.effect(
    "gives the tunnel unit one forward, keep-alives, strict host-key checking and restarts",
    () =>
      Effect.map(renderFixture(), (files) => {
        const unit = files["machine/studio/bdcode-relay-studio.service"]!;
        assert.deepStrictEqual(
          unit
            .split("\n")
            .filter((line) =>
              /^(ExecStart|Environment|ExecStartPre|ExecStartPost|ExecReload)=/.test(line),
            ),
          [
            "ExecStart=/usr/bin/ssh -NT -F none -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=%h/.ssh/bdcode-relay-studio.known_hosts -o IdentitiesOnly=yes -i %h/.ssh/bdcode-relay-studio -R 127.0.0.1:20001:127.0.0.1:20001 -p 22 bdrelay-studio@relay.example.invalid",
          ],
        );
        assert.include(unit, "Restart=always\nRestartSec=10\n");
        assert.include(unit, "StartLimitIntervalSec=0");
        assert.include(
          unit,
          "NoNewPrivileges=yes\nCapabilityBoundingSet=\nProtectSystem=strict\nProtectHome=read-only",
        );
        assert.include(unit, "[Install]\nWantedBy=default.target");
        const desk = files["machine/desk/bdcode-relay-desk.service"]!;
        assert.include(
          desk,
          "-i %h/.ssh/desk-tunnel -R 127.0.0.1:20002:127.0.0.1:20002 -p 22 tunnel-desk@relay.example.invalid",
        );
        assert.include(desk, "-o UserKnownHostsFile=%h/.ssh/relay-hosts");
      }),
  );

  it.effect(
    "uses the answers for the ssh port and the relay's address, which may be an IPv4 literal",
    () =>
      Effect.map(
        renderFixture(
          fixture({
            relay: { host: "203.0.113.9", domain: "relay.example.invalid", sshPort: 2222 },
          }),
        ),
        (files) => {
          assert.include(
            files["machine/studio/bdcode-relay-studio.service"]!,
            "-p 2222 bdrelay-studio@203.0.113.9",
          );
        },
      ),
  );
});

describe("both ends", () => {
  it.effect("agree on the one port each environment's tunnel uses", () =>
    Effect.map(renderFixture(), (files) => {
      const config = parseOrThrow(fixture());
      for (const environment of config.environments) {
        const { port, sshUser, name } = environment;
        const unit = files[`machine/${name}/${Render.unitName(environment)}`]!;
        assert.include(
          files["relay/nginx-stream.conf"]!,
          `upstream tunnel_${name} {\n\t\tserver 127.0.0.1:${port};`,
        );
        assert.include(
          files["relay/sshd-match.conf"]!,
          `Match User ${sshUser}\n    AllowTcpForwarding remote\n    PermitListen 127.0.0.1:${port}`,
        );
        assert.include(
          files[`relay/authorized_keys/${sshUser}`]!,
          `permitlisten="127.0.0.1:${port}"`,
        );
        assert.include(
          unit,
          `-R 127.0.0.1:${port}:127.0.0.1:${environment.caddyPort} -p ${config.relay.sshPort} ${sshUser}@${config.relay.host}`,
        );
        assert.include(
          files[`machine/${name}/Caddyfile`]!,
          `:${environment.caddyPort} {\n\tbind 127.0.0.1`,
        );
        assert.strictEqual(count(unit, " -R "), 1, "one forward per unit");
      }
    }),
  );

  it.effect("send and accept the PROXY protocol at both ends of the tunnel", () =>
    Effect.map(renderFixture(), (files) => {
      assert.include(files["relay/nginx-stream.conf"]!, "\t\tproxy_protocol on;");
      for (const environment of parseOrThrow(fixture()).environments)
        assert.include(
          files[`machine/${environment.name}/Caddyfile`]!,
          "listener_wrappers {\n\t\t\tproxy_protocol {",
        );
    }),
  );

  it.effect("carry the same key restrictions in the authorized_keys line and the sshd block", () =>
    Effect.map(renderFixture(), (files) => {
      const sshd = files["relay/sshd-match.conf"]!;
      for (const environment of parseOrThrow(fixture()).environments) {
        assert.include(
          files[`relay/authorized_keys/${environment.sshUser}`]!,
          `restrict,port-forwarding,permitlisten="127.0.0.1:${environment.port}",command="/bin/false"`,
        );
        assert.include(sshd, `PermitListen 127.0.0.1:${environment.port}\n    PermitOpen none`);
      }
    }),
  );
});

describe("the kit as a whole", () => {
  it.effect("renders the same bytes twice", () =>
    Effect.gen(function* () {
      const templates = yield* Render.loadTemplates().pipe(Effect.provide(NodeServices.layer));
      const first = yield* Render.render(parseOrThrow(fixture()), templates);
      const second = yield* Render.render(parseOrThrow(fixture()), templates);
      assert.deepStrictEqual(first, second);
    }),
  );

  it.effect("bakes in no relay address: every host name in the output comes from the answers", () =>
    Effect.gen(function* () {
      const files: Files = yield* renderFixture();
      const templates = yield* Render.loadTemplates().pipe(Effect.provide(NodeServices.layer));
      // Every dotted name in the rendered kit: the fixture's own, the files' names, the one ACME
      // directory, loopback, and the user manager's target. A relay address with a default would be a stranger here.
      const allowed = new Set([
        "studio.relay.example.invalid",
        "desk.relay.example.invalid",
        "relay.example.invalid",
        "relay.json",
        "render.ts",
        "own-relay.md",
        "acme-v02.api.letsencrypt.org",
        "127.0.0.1",
        "default.target",
      ]);
      for (const [path, text] of Object.entries(files)) {
        for (const match of text.matchAll(/(?<![\w.-])([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?![/\w.-])/g))
          assert.isTrue(allowed.has(match[1]!), `${path} names ${match[1]}`);
      }
      for (const template of Object.values(templates))
        assert.notMatch(template, /example\.com|\.codes\b/);
    }),
  );

  it.effect("writes the files under an output folder and nothing else", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const templates = yield* Render.loadTemplates().pipe(Effect.provide(NodeServices.layer));
      const dir = yield* fs.makeTempDirectoryScoped();
      const target = path.join(dir, "out");
      const rendered = yield* Render.render(parseOrThrow(fixture()), templates);
      // Written in the kit's fixed order, and nothing else: the list below is outputPaths itself.
      assert.deepStrictEqual(
        yield* Render.writeTo(target, rendered),
        Render.outputPaths(parseOrThrow(fixture())).map((file) => path.join(target, file)),
      );
      const nested = yield* fs.readFileString(`${target}/machine/desk/bdcode-relay-desk.service`);
      assert.include(nested, "Description=BD Code relay tunnel for desk.relay.example.invalid\n");
      const entries = yield* fs.glob(`${target}/**/*`);
      assert.deepStrictEqual(entries.map((entry) => entry.slice(target.length + 1)).toSorted(), [
        "machine",
        "machine/desk",
        "machine/desk/Caddyfile",
        "machine/desk/bdcode-relay-desk.service",
        "machine/studio",
        "machine/studio/Caddyfile",
        "machine/studio/bdcode-relay-studio.service",
        "relay",
        "relay/authorized_keys",
        "relay/authorized_keys/bdrelay-studio",
        "relay/authorized_keys/tunnel-desk",
        "relay/nginx-stream.conf",
        "relay/sshd-match.conf",
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

const SYSTEMD_ANALYZE = [
  "/usr/bin/systemd-analyze",
  "/bin/systemd-analyze",
  "/usr/local/bin/systemd-analyze",
].find((candidate) => NodeFS.existsSync(candidate));

it.effect.skipIf(SYSTEMD_ANALYZE === undefined)(
  "the tunnel unit passes systemd-analyze --user verify",
  () =>
    Effect.gen(function* () {
      const files: Files = yield* renderFixture();
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const file = path.join(dir, "bdcode-relay-studio.service");
      yield* fs.writeFileString(file, files["machine/studio/bdcode-relay-studio.service"]!);
      const child = yield* spawner.spawn(
        ChildProcess.make(SYSTEMD_ANALYZE ?? "systemd-analyze", ["--user", "verify", file], {
          // A headless runner has no login session to create a user runtime directory.
          env: { XDG_RUNTIME_DIR: dir, LC_ALL: "C" },
        }),
      );
      const output = yield* Stream.runCollect(
        Stream.merge(child.stdout, child.stderr).pipe(Stream.decodeText()),
      );
      const diagnostics = Array.from(output).join("");
      assert.strictEqual(Number(yield* child.exitCode), 0, diagnostics);
      // systemd 255 reports the container's absent bus even on success. Unit warnings also exit 0.
      assert.oneOf(diagnostics, [
        "",
        "Failed to connect to system bus: No such file or directory\n",
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
