import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/**
 * The answers the relay kit renders from (bd/specs/relay-and-mobile.md, J11). Nothing here has a
 * default for a host or a domain: the kit works for any VPS, and no relay address is baked in.
 *
 * Every value is validated to a character class before it can reach a template, so a hostname with
 * spaces or shell metacharacters, or a port out of range, is refused and never interpolated.
 */
export const RelayKitConfig = Schema.Struct({
  relay: Schema.Struct({
    /** The VPS, as the tunnel's ssh command reaches it: a host name or an IPv4 address. */
    host: Schema.String,
    /** The port sshd listens on, on the VPS. Defaults to 22. */
    sshPort: Schema.optionalKey(Schema.Number),
    /** The domain the environments are named under: `<environment>.<domain>`. */
    domain: Schema.String,
    /** Whether the VPS has IPv6, so nginx also listens on `[::]:443`. */
    ipv6: Schema.optionalKey(Schema.Boolean),
  }),
  environments: Schema.Array(
    Schema.Struct({
      /** The environment's label in `<name>.<domain>`, and the stem of its file and user names. */
      name: Schema.String,
      /** The port the tunnel listens on, on the VPS's loopback. */
      port: Schema.Number,
      /** The BD Code server's HTTP port on the environment host. Defaults to 3773. */
      serverPort: Schema.optionalKey(Schema.Number),
      /** The port Caddy listens on, on the environment host's loopback. Defaults to `port`. */
      caddyPort: Schema.optionalKey(Schema.Number),
      /** The user the tunnel logs in as on the VPS. Defaults to `bdrelay-<name>`. */
      sshUser: Schema.optionalKey(Schema.String),
      /** The environment's `ssh-ed25519` public key, as `ssh-keygen` wrote the `.pub` file. */
      publicKey: Schema.String,
      /**
       * The tunnel's private key, on the environment host. `%h` is the home directory there.
       * Defaults to `%h/.ssh/bdcode-relay-<name>`.
       */
      identityFile: Schema.optionalKey(Schema.String),
      /** Where the VPS's host key must already be. Defaults to `<identityFile>.known_hosts`. */
      knownHostsFile: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type RelayKitConfig = typeof RelayKitConfig.Type;

/** The answers with every default filled in. This is what the templates see. */
export interface ResolvedEnvironment {
  readonly name: string;
  readonly hostname: string;
  readonly port: number;
  readonly serverPort: number;
  readonly caddyPort: number;
  readonly sshUser: string;
  readonly publicKey: string;
  readonly identityFile: string;
  readonly knownHostsFile: string;
}

export interface ResolvedConfig {
  readonly relay: { readonly host: string; readonly sshPort: number; readonly domain: string };
  readonly ipv6: boolean;
  readonly environments: ReadonlyArray<ResolvedEnvironment>;
}

export const DEFAULT_SERVER_PORT = 3773;
const DEFAULT_SSH_PORT = 22;
export const MIN_PORT = 1024;
export const MAX_PORT = 65535;

const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const SSH_USER = /^[a-z_][a-z0-9_-]{0,31}$/;
/** An absolute path, or one under systemd's `%h` (the home directory); no whitespace or meta characters. */
const PATH = /^(%h\/|\/)[A-Za-z0-9._/-]*$/;
/**
 * Every `ssh-ed25519` public key blob is 51 bytes: the length-prefixed type, then the
 * length-prefixed 32-byte key. That is 68 base64 characters with one 25-character prefix. A
 * comment of letters, digits, spaces and `@._+-` may follow; sshd ignores it after the key.
 */
const ED25519_PUBLIC_KEY =
  /^ssh-ed25519 (AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43})(?: ([A-Za-z0-9@._+ -]{1,64}))?$/;

export const isDnsLabel = (value: string): boolean => DNS_LABEL.test(value);
export const isIpv4 = (value: string): boolean => IPV4.test(value);
export const isHostName = (value: string): boolean =>
  value.length <= 253 && value.split(".").every(isDnsLabel);
export const isPort = (value: number): boolean =>
  Number.isInteger(value) && value >= MIN_PORT && value <= MAX_PORT;
export const isSshUser = (value: string): boolean => SSH_USER.test(value) && value !== "root";
export const isPath = (value: string): boolean =>
  PATH.test(value) && !value.includes("/../") && !value.endsWith("/..") && !value.includes("//");
const isSshPort = (value: number): boolean =>
  Number.isInteger(value) && value > 0 && value <= 65535;

const portProblem = (field: string, value: number): string =>
  `${field} must be a whole number from ${MIN_PORT} to ${MAX_PORT}, not ${String(value)}`;

/** The names and numbers the user gave, checked before any template is rendered. Empty when all is well. */
export const problems = (input: RelayKitConfig): ReadonlyArray<string> => {
  const found: Array<string> = [];
  const { relay } = input;
  if (!isHostName(relay.host) && !isIpv4(relay.host))
    found.push(
      `relay.host must be a lower-case host name or an IPv4 address, not ${JSON.stringify(relay.host)}`,
    );
  if (!isHostName(relay.domain))
    found.push(`relay.domain must be a lower-case host name, not ${JSON.stringify(relay.domain)}`);
  if (relay.sshPort !== undefined && !isSshPort(relay.sshPort))
    found.push(
      `relay.sshPort must be a whole number from 1 to 65535, not ${String(relay.sshPort)}`,
    );
  if (input.environments.length === 0)
    found.push("environments must name at least one environment");

  const seen = {
    name: new Set<string>(),
    hostname: new Set<string>(),
    port: new Set<number>(),
    sshUser: new Set<string>(),
  };
  for (const environment of input.environments) {
    const { name } = environment;
    const at = `environment ${JSON.stringify(name)}`;
    if (!isDnsLabel(name)) {
      found.push(
        `an environment name must be a lower-case DNS label (letters, digits and inner hyphens), not ${JSON.stringify(name)}`,
      );
      continue;
    }
    if (seen.name.has(name)) found.push(`environment ${name} is named twice`);
    seen.name.add(name);

    const hostname = `${name}.${relay.domain}`;
    if (!isHostName(hostname)) found.push(`${at}: ${hostname} is too long to be a host name`);
    if (seen.hostname.has(hostname)) found.push(`${at}: ${hostname} is named twice`);
    seen.hostname.add(hostname);

    if (!isPort(environment.port)) found.push(`${at}: ${portProblem("port", environment.port)}`);
    else if (seen.port.has(environment.port))
      found.push(`${at}: tunnel port ${environment.port} is already used by another environment`);
    seen.port.add(environment.port);

    const caddyPort = environment.caddyPort ?? environment.port;
    const serverPort = environment.serverPort ?? DEFAULT_SERVER_PORT;
    if (!isPort(caddyPort)) found.push(`${at}: ${portProblem("caddyPort", caddyPort)}`);
    if (!isPort(serverPort)) found.push(`${at}: ${portProblem("serverPort", serverPort)}`);
    if (caddyPort === serverPort)
      found.push(`${at}: caddyPort and serverPort are both ${serverPort}; they must differ`);

    const sshUser = environment.sshUser ?? `bdrelay-${name}`;
    if (!isSshUser(sshUser))
      found.push(
        `${at}: sshUser must match ${SSH_USER} and not be root, not ${JSON.stringify(sshUser)}`,
      );
    else if (seen.sshUser.has(sshUser))
      found.push(`${at}: sshUser ${sshUser} is already used by another environment`);
    seen.sshUser.add(sshUser);

    if (!ED25519_PUBLIC_KEY.test(environment.publicKey))
      found.push(
        `${at}: publicKey must be the text of an ssh-ed25519 .pub file, not ${JSON.stringify(environment.publicKey)}`,
      );
    for (const field of ["identityFile", "knownHostsFile"] as const) {
      const value = environment[field];
      if (value !== undefined && !isPath(value))
        found.push(
          `${at}: ${field} must be an absolute path (or start with %h) of letters, digits, "/", ".", "_" and "-", not ${JSON.stringify(value)}`,
        );
    }
  }
  return found;
};

/** Fills the defaults. Call it only after `problems` came back empty. */
export const resolve = (input: RelayKitConfig): ResolvedConfig => ({
  relay: {
    host: input.relay.host,
    sshPort: input.relay.sshPort ?? DEFAULT_SSH_PORT,
    domain: input.relay.domain,
  },
  ipv6: input.relay.ipv6 ?? false,
  environments: input.environments.map((environment) => {
    const identityFile = environment.identityFile ?? `%h/.ssh/bdcode-relay-${environment.name}`;
    return {
      name: environment.name,
      hostname: `${environment.name}.${input.relay.domain}`,
      port: environment.port,
      serverPort: environment.serverPort ?? DEFAULT_SERVER_PORT,
      caddyPort: environment.caddyPort ?? environment.port,
      sshUser: environment.sshUser ?? `bdrelay-${environment.name}`,
      publicKey: environment.publicKey,
      identityFile,
      knownHostsFile: environment.knownHostsFile ?? `${identityFile}.known_hosts`,
    };
  }),
});

const decodeJson = Schema.decodeUnknownExit(Schema.fromJsonString(Schema.Unknown));
const decodeShape = Schema.decodeUnknownExit(RelayKitConfig, { onExcessProperty: "error" });

const schemaMessage = (failure: Exit.Failure<unknown, unknown>): string => {
  const error = Cause.squash(failure.cause);
  return Schema.isSchemaError(error) ? error.message.replace(/\s*\n\s*/g, " ") : String(error);
};

/**
 * Reads the answers from JSON text. A file that is not JSON, or not the right shape (an unknown key
 * included), is refused by the schema, and a hostile value by `problems`; either way nothing is
 * rendered.
 */
export const parse = (text: string): Result.Result<ResolvedConfig, ReadonlyArray<string>> => {
  const json = decodeJson(text);
  if (Exit.isFailure(json)) return Result.fail([`relay.json is not JSON: ${schemaMessage(json)}`]);
  const decoded = decodeShape(json.value);
  if (Exit.isFailure(decoded))
    return Result.fail([`relay.json has the wrong shape: ${schemaMessage(decoded)}`]);
  const found = problems(decoded.value);
  return found.length === 0 ? Result.succeed(resolve(decoded.value)) : Result.fail(found);
};
