import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  isDnsLabel,
  isHostName,
  isIpv4,
  isPath,
  isPort,
  isSshUser,
  parse,
  type ResolvedConfig,
  type ResolvedEnvironment,
} from "./config.ts";

/**
 * Renders the relay kit (bd/specs/relay-and-mobile.md, J11) from validated answers: nginx and sshd
 * for the relay host, each environment's `authorized_keys` line, and a tunnel unit and Caddyfile
 * for each environment host. A template's `{{TOKEN}}` only ever takes a validated scalar or a block
 * joined from them, so a hostile answer is refused before this point and cannot be interpolated here.
 */
export interface RenderedFile {
  readonly path: string;
  readonly content: string;
}

export const TEMPLATE_FILES = {
  nginx: "nginx-stream.conf",
  sshd: "sshd-match.conf",
  tunnel: "tunnel.service",
  caddy: "Caddyfile",
} as const;
export type TemplateName = keyof typeof TEMPLATE_FILES;
export type Templates = Readonly<Record<TemplateName, string>>;

export const unitName = (environment: ResolvedEnvironment): string =>
  `bdcode-relay-${environment.name}.service`;

/** The files the kit writes, in a fixed order, under the output folder. */
export const outputPaths = (config: ResolvedConfig): ReadonlyArray<string> => [
  "relay/nginx-stream.conf",
  "relay/sshd-match.conf",
  ...config.environments.map((environment) => `relay/authorized_keys/${environment.sshUser}`),
  ...config.environments.flatMap((environment) => [
    `machine/${environment.name}/Caddyfile`,
    `machine/${environment.name}/${unitName(environment)}`,
  ]),
];

/** Reads the templates next to this file. */
export const loadTemplates = Effect.fn("relay.loadTemplates")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.dirname(new URL(import.meta.url).pathname);
  const read = (name: TemplateName) =>
    fs.readFileString(path.join(dir, "templates", TEMPLATE_FILES[name]));
  return {
    nginx: yield* read("nginx"),
    sshd: yield* read("sshd"),
    tunnel: yield* read("tunnel"),
    caddy: yield* read("caddy"),
  };
});

const TOKEN = /\{\{([A-Z0-9_]+)\}\}/g;

/** Puts validated values in place of `{{TOKEN}}`; a token without a value stays and is refused. */
const fill = (
  template: string,
  values: Readonly<Record<string, string>>,
): Effect.Effect<string, string> => {
  const out = template.replace(TOKEN, (match, name: string) => values[name] ?? match);
  return out.includes("{{")
    ? Effect.fail(`a template token was not replaced: ${out}`)
    : Effect.succeed(out);
};

/** A scalar that is validated again on its way into a template. */
const checked = <A>(
  value: A,
  valid: (value: A) => boolean,
  what: string,
): Effect.Effect<string, string> =>
  valid(value)
    ? Effect.succeed(String(value))
    : Effect.fail(`${what} is not valid: ${String(value)}`);

const isSshPort = (value: number): boolean =>
  Number.isInteger(value) && value > 0 && value <= 65535;
export const ED25519_PUBLIC_KEY =
  /^ssh-ed25519 (AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43})(?: ([A-Za-z0-9@._+ -]{1,64}))?$/;

/** Every scalar the templates use for one environment, keyed by its token. */
const values = (environment: ResolvedEnvironment, config: ResolvedConfig) =>
  Effect.all({
    NAME: checked(environment.name, isDnsLabel, "environment name"),
    HOSTNAME: checked(environment.hostname, isHostName, "environment hostname"),
    PORT: checked(environment.port, isPort, "tunnel port"),
    CADDY_PORT: checked(environment.caddyPort, isPort, "Caddy port"),
    SERVER_PORT: checked(environment.serverPort, isPort, "server port"),
    SSH_PORT: checked(config.relay.sshPort, isSshPort, "ssh port"),
    SSH_USER: checked(environment.sshUser, isSshUser, "ssh user"),
    PUBLIC_KEY: checked(environment.publicKey, (key) => ED25519_PUBLIC_KEY.test(key), "public key"),
    IDENTITY_FILE: checked(environment.identityFile, isPath, "identity file"),
    KNOWN_HOSTS_FILE: checked(environment.knownHostsFile, isPath, "known hosts file"),
    RELAY_HOST: checked(
      config.relay.host,
      (host) => isHostName(host) || isIpv4(host),
      "relay host",
    ),
    DOMAIN: checked(config.relay.domain, isHostName, "relay domain"),
  });
type Values = ReturnType<typeof values> extends Effect.Effect<infer V, string, never> ? V : never;

const TRIM_TRAILING_BLANKS = (content: string): string => content.replace(/\n+$/, "\n");

const NGINX_MAP_LINE = "\t\t{{HOSTNAME}}  tunnel_{{NAME}};\n";
const NGINX_UPSTREAM = "\tupstream tunnel_{{NAME}} {\n\t\tserver 127.0.0.1:{{PORT}};\n\t}\n";
const SSHD_MATCH = [
  "Match User {{SSH_USER}}",
  "    AllowTcpForwarding remote",
  "    PermitListen 127.0.0.1:{{PORT}}",
  "    PermitOpen none",
  "    PermitTTY no",
  "    X11Forwarding no",
  "    AllowAgentForwarding no",
  "    PermitTunnel no",
  "    ForceCommand /bin/false",
  "    PubkeyAuthentication yes",
  "    PasswordAuthentication no",
  "",
].join("\n");
// `restrict` turns off everything and `port-forwarding` turns forwarding back on; `permitlisten`
// then limits it to the one port, and `command` leaves no shell. authorized_keys cannot refuse a
// local (-L) forward on its own: the sshd block does (docs/user/own-relay.md).
const AUTHORIZED_KEYS =
  'restrict,port-forwarding,permitlisten="127.0.0.1:{{PORT}}",command="/bin/false" {{PUBLIC_KEY}}\n';

/** Joins a block from validated scalars. Every token must have a value. */
const bind = (block: string, v: Values): string =>
  block.replace(TOKEN, (match, name: string) => {
    const value = v[name as keyof Values];
    if (typeof value !== "string") throw new Error(`no value for ${match}`);
    return value;
  });

const nginxStream = Effect.fn("relay.nginxStream")(function* (
  config: ResolvedConfig,
  template: string,
) {
  const all = yield* Effect.forEach(config.environments, (environment) =>
    values(environment, config),
  );
  const map = all.map((v) => bind(NGINX_MAP_LINE, v)).join("");
  const upstreams = all.map((v) => bind(NGINX_UPSTREAM, v)).join("\n");
  return TRIM_TRAILING_BLANKS(
    yield* fill(template, {
      DOMAIN: all[0]!.DOMAIN,
      ENVIRONMENT_MAP: map,
      ENVIRONMENT_UPSTREAMS: upstreams,
      IPV6_LISTEN: config.ipv6 ? "\t\tlisten [::]:443;\n" : "",
    }),
  );
});

const sshdMatch = Effect.fn("relay.sshdMatch")(function* (
  config: ResolvedConfig,
  template: string,
) {
  const all = yield* Effect.forEach(config.environments, (environment) =>
    values(environment, config),
  );
  const blocks = all.map((v) => bind(SSHD_MATCH, v)).join("\n");
  return TRIM_TRAILING_BLANKS(
    yield* fill(template, { DOMAIN: all[0]!.DOMAIN, ENVIRONMENT_MATCHES: blocks }),
  );
});

/** Renders every file of the kit for these answers, in the order `outputPaths` gives. Deterministic. */
export const render = Effect.fn("relay.render")(function* (
  config: ResolvedConfig,
  templates: Templates,
) {
  const perEnvironment = yield* Effect.forEach(config.environments, (environment) =>
    Effect.gen(function* () {
      const v = yield* values(environment, config);
      return {
        environment,
        v,
        authorizedKeys: bind(AUTHORIZED_KEYS, v),
        caddy: TRIM_TRAILING_BLANKS(yield* fill(templates.caddy, v)),
        tunnel: TRIM_TRAILING_BLANKS(yield* fill(templates.tunnel, v)),
      };
    }),
  );
  const files = new Map<string, string>([
    ["relay/nginx-stream.conf", yield* nginxStream(config, templates.nginx)],
    ["relay/sshd-match.conf", yield* sshdMatch(config, templates.sshd)],
  ]);
  for (const { environment, v, authorizedKeys, caddy, tunnel } of perEnvironment) {
    files.set(`relay/authorized_keys/${v.SSH_USER}`, authorizedKeys);
    files.set(`machine/${v.NAME}/Caddyfile`, caddy);
    files.set(`machine/${v.NAME}/${unitName(environment)}`, tunnel);
  }
  return outputPaths(config).map((path) => {
    const content = files.get(path);
    if (content === undefined) throw new Error(`nothing rendered for ${path}`);
    return { path, content };
  });
});

export const writeTo = Effect.fn("relay.writeTo")(function* (
  outDir: string,
  files: ReadonlyArray<RenderedFile>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const written: Array<string> = [];
  for (const file of files) {
    const target = path.join(outDir, file.path);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, file.content);
    written.push(target);
  }
  return written;
});

export class RelayKitProblem extends Schema.TaggedError<RelayKitProblem>()("RelayKitProblem", {
  problems: Schema.Array(Schema.String),
}) {
  override get message(): string {
    return `relay.json is not usable:\n${this.problems.map((problem) => `  - ${problem}`).join("\n")}`;
  }
}

/** Reads the answers, renders and writes them under `outDir`. Prints each file it wrote. */
export const renderFrom = Effect.fn("relay.renderFrom")(function* (
  inputFile: string,
  outDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(inputFile);
  const parsed = parse(text);
  if (Result.isFailure(parsed))
    return yield* new RelayKitProblem({ problems: [...parsed.failure] });
  const templates = yield* loadTemplates();
  const rendered = yield* render(parsed.success, templates).pipe(
    Effect.mapError((error) => new RelayKitProblem({ problems: [error] })),
  );
  const written = yield* writeTo(outDir, rendered);
  for (const file of written) yield* Console.log(file);
  return written;
});

const renderCommand = Command.make(
  "render",
  {
    input: Flag.String("input").pipe(
      Flag.withDescription("The JSON file with the answers. Defaults to relay.json."),
      Flag.withDefault("relay.json"),
    ),
    out: Flag.String("out").pipe(
      Flag.withDescription("The folder to write the kit into. Defaults to relay-kit."),
      Flag.withDefault("relay-kit"),
    ),
  },
  ({ input, out }) => renderFrom(input, out),
).pipe(
  Command.withDescription(
    "Render the BD Code relay kit: nginx and sshd for the relay host, the tunnel unit and Caddyfile for each environment host.",
  ),
);

if (import.meta.main) {
  Command.run(renderCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
