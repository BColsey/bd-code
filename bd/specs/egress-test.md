# Egress test

Implementation guide: 4.1 (the test comes first), 4.3 (provider update checks), 4.6 (write it down).
The allow-list is a decision the coordinator keeps (guide 11.2).

## What it proves

A scripted session with BD Code makes no outbound connection except to loopback and, while
**Provider update checks** is on, to the hosts on the allow-list. Any other connection fails the
run and prints the host, the process and the code that opened it.

The test is built before anything in milestone 1 is changed, so every later change has something
to prove it.

## How traffic is captured

Measured on Node 26.13.1, the version the repository pins. The evidence is in the coordinator's
report `egress-mechanism.md` (2026-11-28), with the probe scripts.

| Mechanism                                   | `fetch`             | `https.get`         | raw socket          | WebSocket           |
| ------------------------------------------- | ------------------- | ------------------- | ------------------- | ------------------- |
| proxy variables only (`NODE_USE_ENV_PROXY`) | through the proxy   | through the proxy   | **straight out**    | **straight out**    |
| socket hook                                 | refused, with stack | refused, with stack | refused, with stack | refused, with stack |

So:

1. **Every Node process is held by a socket hook**, `bd/egress-test/hook.mjs`. It wraps
   `net.Socket.prototype.connect`. A destination that is not loopback and not on the allow-list is
   refused with `ECONNREFUSED` and recorded with the time, the process, host, port and the stack.
   Name lookups are recorded too, because a lookup happens before a connection. An allow-listed
   host is a permitted attempt, not a connection the test makes: it is recorded and then blocked
   like any other, so the list decides what counts as a failure and nothing leaves the machine.
2. **The hook reaches children through `NODE_OPTIONS=--import=<absolute path>`**. That was
   measured: a child started with only that variable refuses all four client kinds. The server
   starts provider agents such as `Replay (dev)` as Node children, so they are covered.
3. **The browser is held by a recording proxy**, because Chromium has its own network stack. It is
   a local HTTP `CONNECT` proxy that tunnels loopback and answers `502` to everything else,
   recording the host and the first URL.
4. Proxy variables are not used for the Node processes. They give a false sense of coverage: the
   two leaks in the table are exactly the clients a server uses for tunnels and relays.

Two mistakes a naive hook makes, both measured, both of which silently allow external traffic.
The hook's own tests cover each:

- `net.connect()` hands the already-normalised `[options, callback]` list over as its single
  argument, so the options are at `args[0][0]`, while `tls.connect()` passes the options object
  directly.
- The `https` agent passes `path: null` in its options. A Unix socket is a `path` whose type is
  `string`; anything else is a network destination.

Not covered by this cut: the Electron shell. Whether Electron honours `NODE_OPTIONS` for its main
process is unverified, and its renderers need a session proxy. It is recorded as unresolved here
and gets its own task.

## What counts as loopback

`127.0.0.0/8`, `::1`, IPv4-mapped IPv6 loopback, and the names `localhost` and `*.localhost`.
Unix sockets are not network traffic. The proxy's own address is loopback.

## The allow-list

`bd/egress-test/allow-list.json` is the single list. Each entry names a host, its purpose, what
triggers it, the setting that stops it (`enableProviderUpdateChecks`, or none), and the source
line that makes the request.

- **Provider update checks on**: loopback, plus every entry.
- **Provider update checks off**: loopback, plus only entries with no setting.

What the code says today. The test confirms or corrects this; what the test observes is the record.

| Host                  | Purpose                          | Setting                | Source                                                     |
| --------------------- | -------------------------------- | ---------------------- | ---------------------------------------------------------- |
| `registry.npmjs.org`  | latest version of a provider CLI | Provider update checks | `packages/provider-core/src/server/maintenanceResolver.ts` |
| `releases.openai.com` | Codex release channel            | Provider update checks | `apps/server/src/provider/Drivers/CodexDriver.ts`          |

The guide describes two start-up requests, a model catalogue and provider CLI versions. In this
code the catalogue fetch is gone; the settings text "Model catalog updates follow Provider update
checks" refers to catalogues that providers deliver. If the test finds an unconditional external
host at start-up, that is a bug to fix or a request that needs the owner's decision and a row in
`PRIVACY.md` before it gets an entry. A request is never allow-listed to make the test pass.

## Requests whose host the user chooses

The trace export (bd/specs/trace.md) posts to a receiver address the user enters. Its host is
never on the allow-list: the session runs with no receiver set, so any attempt to a receiver
fails the run as unlisted, which is the proof that nothing is exported by default. The request is
listed under `userConfigured` in `allow-list.json`, with its setting, and PRIVACY.md's "Hosts you
configure" table names the same setting and trigger; a test compares them. A proof that runs
without the whole app, under the same hook, is `packages/bd-otel/src/egress.test.ts`.

## The scripted session

It reuses the scenario harness (`scripts/scenarios/start-app.ts` and the `e2e` web driver), with a
throwaway home folder and no database seeding. The app gets only `PATH`, `HOME` and the temp
folder from the environment, plus `NODE_OPTIONS`, the log path, and the browser's proxy setting.

1. Start the server and the web client. Open the app.
2. Create a thread with **Replay (dev)** and send one message. Wait for the reply.
3. Open Settings and wait twenty seconds for anything that runs in the background.
4. Stop everything by the processes the harness started.

The session runs twice, once in each setting.

## Verdict and output

`bd/egress-test/analyze.ts` merges the hook log and the proxy log and compares the hosts with the
allow-list for the run's setting. It fails the run on any attempted connection to another host,
and, with the setting off, on any attempt to a host the setting stops. For each failure it prints
the time, which process (server, provider child or browser), host and port, the URL when the
browser made it, and the first frames of the stack outside Node's own modules.

## Hermetic, so it runs anywhere

Nothing is forwarded: the hook refuses and the proxy answers `502`. The test needs no real network
and makes no real request, so the two hosts are never contacted from CI.

## PRIVACY.md

One test compares the two: every allow-list entry has a row in `PRIVACY.md` with the same host,
trigger and setting, and every `PRIVACY.md` row that names a host has an entry.

## Where the code goes

- `bd/egress-test/`: `hook.mjs`, the proxy, `allow-list.json`, `analyze.ts`, the session.
- One new scenario file under `scripts/scenarios/`. It is the thin runner that joins the session to
  the harness, because only `@t3tools/scripts` declares the `e2e` dependencies.
- One job in `.github/workflows/ci.yml`, on pull requests.

No application code changes to make the test pass.

## Tests

- **Hook, without the app**: each argument shape decides correctly: the normalised list, the
  options object with `path: null`, positional port and host, a Unix socket path, IPv6 loopback,
  a name that is not loopback. A refused connection records host, port and stack.
- **Proxy, without the app**: loopback is tunnelled; an external host gets `502` and is recorded.
- **Analyzer**: a host that is not listed fails with a stack; a setting-gated host with the
  setting off fails; an allow-listed host in the right setting passes.
- **Allow-list and PRIVACY.md** agree, both ways.
- **The session**, in both settings, passes on `main`.

## Acceptance

- [ ] `bd/egress-test` starts the server and web client with outbound traffic recorded and drives
      the scripted session with `Replay (dev)`.
- [ ] With Provider update checks on the allow-list is loopback plus the two hosts; with it off,
      loopback only; any other host fails the run with host and stack.
- [ ] It runs in CI on pull requests, and `PRIVACY.md` matches the allow-list by a test.
- [ ] The unresolved Electron coverage has its own task.
