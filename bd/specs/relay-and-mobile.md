# Our own relay, push and phone apps

Status: proposed 2026-12-04. This is workstream J0 of [release 1](./release-1-cutover.md) and
covers milestone 7 of the [implementation guide](./implementation-guide.md#10-later-milestones).
Every J task waits for the owner's review ([guide 11.1](./implementation-guide.md#111-rules-for-every-change)).

The marks used below:

- **V**: verified in the code at `51ff30a0dd`, with the file named.
- **A**: assumed, with what would confirm it.

## 1. What exists today

### 1.1 The relay in `infra/relay`

- **V**: It is a Cloudflare Worker deployed with Alchemy. It needs:
  - a Cloudflare account and API token
  - PlanetScale Postgres, reached through Hyperdrive
  - two Cloudflare DNS zones (`RELAY_API_ZONE_NAME`, `RELAY_TUNNEL_ZONE_NAME`)
  - Queues, Durable Objects and a five-minute cron

  It runs with placement `aws:us-west-2` and Workers Logs on (`infra/relay/alchemy.run.ts`,
  `infra/relay/src/Config.ts`).

- **V**: Its secrets (`infra/relay/.env.example`):
  - Clerk (`CLERK_SECRET_KEY`, `CLERK_JWT_AUDIENCE`, ...)
  - APNs (`APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_BUNDLE_ID`, `APNS_PRIVATE_KEY`)
  - FCM (`FCM_SERVICE_ACCOUNT`)
  - `T3CHAT_LINK_SECRET`
- **V**: What it does (`packages/contracts/src/relay.ts`):
  - registers phones and Live Activities
  - fans agent activity out to APNs and FCM
  - registers environments
  - mints DPoP-bound client tokens
  - allocates Cloudflare Tunnels
  - holds webhooks
- **V**: Users sign in to it only with Clerk. The fork made both Clerk checks always fail ("Clerk
  authentication has been removed from this fork", M3 commit `e946879c85`). As it stands, no client
  can use it.

### 1.2 Encryption and what the relay sees

- **V**: The Worker is not in the data path. Clients talk to the environment's tunnel hostname
  ([06_t3-connect.md](../../docs/internals/06_t3-connect.md)).
- **V**: That hostname is a Cloudflare Tunnel, run by `cloudflared` on the host
  (`apps/server/src/cloud/ManagedEndpointRuntime.ts`). Cloudflare terminates TLS and proxies HTTP:
  the server recognises tunnel traffic by the `cf-ray` and `cf-connecting-ip` headers that
  Cloudflare adds (`apps/server/src/auth/transportSecurity.ts`). Cloudflare therefore sees every
  request, token and upload, unless session encryption is on, and uploads are visible even then.
- **V**: Session encryption exists. `e2eeMode` is off, prefer or require, and a client pins the
  host key that comes in the pairing link. Uploads and downloads are not covered
  ([encrypted-remote-control.md](../../docs/user/encrypted-remote-control.md)).
- **V**: The Worker sees two things (`RelayDeviceRegistrationRequest` and `RelayAgentActivityState`
  in `packages/contracts/src/relay.ts`, and
  `infra/relay/src/agentActivity/agentActivityPayloads.ts`):
  - From each phone: its push tokens, label, OS and app version, and bundle id.
  - From each thread: project title, thread title, phase, headline, detail and model. Notifications
    use the thread title as their title and "status: project title" as their body.
- **V**: Phones are never end-to-end encrypted today. The mobile app drops the host key:
  `parsePairingUrl` returns only host and code, and the add screen rebuilds the URL without the key
  (`apps/mobile/src/features/connection/pairing.ts`, `ConnectionsNewRouteScreen.tsx`). Web and
  desktop keep the key.

### 1.3 Push

- **V**: The Worker sends push, not BD Code (`infra/relay/src/agentActivity/ApnsClient.ts` and
  `FcmClient.ts`):
  - APNs at `api.push.apple.com` and `api.sandbox.push.apple.com`, with push types alert and
    liveactivity.
  - FCM through `oauth2.googleapis.com` and `fcm.googleapis.com`.
- **V**: The server publishes agent activity to the relay, signed with the environment key. It does
  so only when the relay URL, the environment credential and the publish flag are all in the secret
  store (`apps/server/src/relay/AgentAwarenessRelay.ts`, `apps/server/src/cloud/config.ts`). The
  fork never sets them.
- **V**: The phone uses its native APNs or FCM token (`getDevicePushTokenAsync`), not an Expo token.
  It registers the token with the relay using a Clerk token
  (`apps/mobile/src/features/agent-awareness/remoteRegistration.ts`,
  `packages/client-runtime/src/relay/managedRelay.ts`). On Android, FCM comes from
  `apps/mobile/modules/t3-agent-notifications`.
- **V**: A notification tap reads `environmentId`, `threadId` and a deep link of the form
  `/threads/<environment>/<thread>` (`apps/mobile/src/features/agent-awareness/notificationPayload.ts`).
- **V**: The user doc says background delivery needs the hosted cloud relay
  ([mobile-notifications.md](../../docs/user/mobile-notifications.md)).

### 1.4 How clients find a relay

- **V**: The server takes `BDCODE_RELAY_URL` at run time, or else the build constant
  `__T3CODE_BUILD_RELAY_URL__`, which is empty in the fork. The URL must be https
  (`apps/server/src/cloud/publicConfig.ts`). The `infra/relay` deploy writes `BDCODE_RELAY_URL`
  into the repo-root `.env` (`infra/relay/src/clientConfig.ts`).
- **V**: On web and mobile, `hasCloudPublicConfig()` returns false, which hides all hosted cloud relay UI.
  The mobile `extra.relay.url` is null (`apps/web/src/cloud/publicConfig.ts`,
  `apps/mobile/src/features/cloud/publicConfig.ts`).
- **V**: Without a relay, clients reach an environment by its routes: LAN, Tailscale, another VPN, a
  public URL or SSH. The first route that answers wins
  ([remote-access.md](../../docs/user/remote-access.md)).
- **V**: A proxy in front of the server works, because `requestUrl` honours
  `X-Forwarded-Proto: https` (`apps/server/src/requestUrl.ts`). The server's own TLS listener only
  accepts mutual TLS (`apps/server/src/auth/MtlsServer.ts`).

### 1.5 Outside agents and cloud assistants

- **V**: Each environment is its own OAuth server for `/mcp`, with dynamic client registration,
  PKCE and scoped sessions (`apps/server/src/auth/McpOAuth.ts`,
  [04_environment-auth.md](../../docs/internals/04_environment-auth.md)). Local agents already use it
  over loopback.
- **V**: The hosted cloud relay plays two parts:
  - The hosted approval redirect goes to `agentApprovalAppUrlConfig`, which defaults to
    `https://app.t3.codes`, or `nightly.app.t3.codes` on nightly. It fires only when CloudLink is
    linked and the issuer host is the tunnel hostname (`apps/server/src/auth/mcpOAuthHttp.ts`,
    `apps/server/src/cloud/publicConfig.ts`).
  - Thread links given to outside agents point at `DEFAULT_HOSTED_APP_URL`
    (`apps/server/src/auth/McpOAuth.ts`, `packages/shared/src/threadLinks.ts`).
- **V**: The user doc sends cloud assistants to the hosted cloud relay for a public https address
  ([outside-agents.md](../../docs/user/outside-agents.md)).

### 1.6 What the fork already turned off

- **V**: Done in M3 commit `e946879c85`:
  - Clerk removed from desktop, web and mobile.
  - The relay's Clerk checks always fail.
  - Expo updates off.
  - The mobile `eas.projectId` and `owner` removed.

  The guard bans `@clerk/` (`scripts/check-fork-invariants.sh`).

- **V**: Connect UI is hidden and the build relay URL is empty (1.4).
- **V**: Not off yet:
  - `DEFAULT_HOSTED_APP_URL = "https://app.t3.codes"` (`packages/shared/src/connectAuth.ts`). Guide
    4.5 counts eleven files that use the address; at `51ff30a0dd` there are sixteen non-test files,
    split across J1 to J3.
  - The consented `cloudflared` download (`packages/shared/src/relayClient.ts`) is still reachable
    if `BDCODE_RELAY_URL` is set at run time.

### 1.7 What on the phone is still upstream's

- **V**: The bundle ids and schemes are ours (`apps/mobile/app.config.ts`,
  `bd/rebrand/identity.ts`):
  - bundle ids `io.github.bcolsey.bdcode`, `.dev` and `.preview`
  - schemes `bdcode`, `bdcode-dev` and `bdcode-preview`
- **V**: `apps/mobile/app.config.ts` still holds upstream values. They are mirrored in
  `apps/web/public/.well-known/` and asserted in `apps/mobile/app.config.test.ts`:
  - associated domains `applinks:clerk.t3.codes`, `webcredentials:clerk.t3.codes` and
    `applinks:app.t3.codes`
  - `relyingParty: "clerk.t3.codes"`
  - an Android `autoVerify` filter for `https://app.t3.codes/threads/`
  - `appleTeamId: "ARK85ZXQ4Z"` (**A**: this is upstream's team, not ours)

  The legal link is `https://t3.codes`
  (`apps/mobile/src/features/settings/lib/legal-document-url.ts`).

- **V**: These still use `t3code://`:
  - the linking prefixes in `apps/mobile/src/App.tsx`
  - the QR check in `apps/mobile/src/features/connection/pairing.ts`
  - widget links in `apps/mobile/src/widgets/`
  - `APP_LINK_PROTOCOL` and `buildPairingAppLink` in `packages/shared/src/remote.ts`
  - `--scheme t3code-dev` in `apps/mobile/package.json`

  `remote-access.md` already says `bdcode://pair`, so the doc and the code disagree.

- **V**: Builds can be local: `expo prebuild`, `expo run:ios` or `expo run:android`, and
  `ios:release` (`apps/mobile/package.json`). `apps/mobile/eas.json` still has EAS cloud profiles.
- **V**: `apps/m3-server` (M3's self-hosted discovery and pairing server) has no push, and no client
  talks to it.

## 2. Target design

No new service stores user data:

- The relay forwards encrypted bytes.
- The BD Code server sends push itself.
- Sign-in stays on each environment.

| Piece                                     | Runs on                                     | Identity                                                                                           | Can see                                |
| ----------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------- |
| BD Code server                            | dev-r720, as today                          | its environment id, signing key and E2EE host key                                                  | everything, as today                   |
| TLS front (Caddy)                         | the environment host, listening on loopback | certificate for `<environment>.<relay domain>`                                                     | everything (same host as the server)   |
| Tunnel (`ssh -N -R`)                      | the environment host, as a systemd unit     | an SSH key that may open one port on the relay and nothing else                                    | encrypted bytes                        |
| Relay (nginx `stream` with `ssl_preread`) | the owner's VPS                             | the owner's domain; no BD Code code and no TLS key                                                 | client IP, SNI hostname, timing, sizes |
| Push sender                               | inside the BD Code server, in `bd/push/`    | APNs key and FCM service account in the server secret store; topic is the bundle id                | what it sends                          |
| Phone app                                 | the owner's phones                          | `io.github.bcolsey.bdcode` (+`.dev`, `.preview`); schemes `bdcode`, `bdcode-dev`, `bdcode-preview` | its own sessions                       |

Units, folders and commands take their names from `bd/rebrand/identity.ts` (`cliBinary`,
`dataDir`, `homeEnv`). Nothing in this spec adds an identifier.

### 2.1 Relay

A request travels this path:

1. The phone connects to `https://<environment>.<relay domain>`.
2. On the VPS, nginx reads the SNI, picks that environment's loopback port and prepends a PROXY
   protocol header.
3. The SSH reverse tunnel carries the connection to Caddy on the environment host.
4. Caddy terminates TLS and proxies to `http://127.0.0.1:3773`. It sets `X-Forwarded-Proto: https`
   and sets `X-Forwarded-For` to the client IP taken from the PROXY header.

Rules:

1. The relay never terminates TLS and holds no key or certificate for an environment hostname. It
   cannot read tokens, pairing codes, OAuth codes, prompts or files.
2. The real client IP reaches the server, and a client's own `X-Forwarded-For` never does. The
   server reads the first `X-Forwarded-For` entry. It counts a loopback peer whose forwarded address
   is also loopback as `loopback` (`transportSecurity.ts`). Every connection out of an SSH tunnel
   comes from 127.0.0.1, so without the PROXY header, public traffic would count as this machine and
   pass **Private transports only**.

   Caddy therefore accepts the PROXY header only from 127.0.0.1 and replaces `X-Forwarded-For`
   rather than appending to it.

3. To the server, relay traffic is `lan-or-proxy`, so **Private transports only** refuses it as it
   refuses any proxy. There is no new trust class for the relay.
4. The tunnel's SSH key may only open its own port, with `permitlisten`, no shell, no TTY and no
   agent or X11 forwarding.
5. Caddy gets certificates from Let's Encrypt by TLS-ALPN-01, through the relay (**A**: works behind
   `ssl_preread`; the first set-up confirms). Hostnames appear in public Certificate Transparency
   logs, so pick one that says nothing.

**Why not `infra/relay`**: it needs Clerk, which the fork removed. Its data path is a Cloudflare
Tunnel, where Cloudflare sees plaintext. It needs Cloudflare and PlanetScale accounts and follows
upstream's schema. The guide says "our own relay from infra/relay"; this design departs from that
and needs the owner's agreement (decision D1).

**Why not `apps/m3-server`**: it has no push, and its sign-in was never reviewed.

**Fallback without a relay**: Tailscale on the phone already gives remote access, and push does not
depend on the relay. The relay adds two things: access from phones without Tailscale, and a public
`/mcp` for cloud assistants.

### 2.2 Pointing clients at the relay

The relay address is a route like any other. Nothing is baked in.

- There is no build constant and no default. `__T3CODE_BUILD_RELAY_URL__` stays empty, and a guard
  rule keeps it so. Hosted cloud relay UI stays hidden.
- To pair a device, the owner makes a link for `https://<environment>.<relay domain>` in
  **Settings → Sharing & access → Create link**; that link carries the host key. To use the relay
  from an already-paired machine, the owner adds the same address with **Add route**.
- **A**: Create link can use an address the host does not find for itself. `AdvertisedEndpointSource`
  includes `user` (`packages/contracts/src/remoteAccess.ts`). J12 confirms this and, if it is
  wrong, adds the smallest way to do it.
- A phone paired through the relay also learns the LAN and Tailscale routes from that session
  ([remote-access.md](../../docs/user/remote-access.md)).

### 2.3 Push

- The BD Code server sends alerts directly to two services:
  - APNs over HTTP/2, with token auth from a `.p8` key.
  - FCM HTTP v1, with OAuth from a service account.

  There is no relay in this path and no account system.

- The phone registers its native token with each environment it is paired to. It does this over its
  existing session, through a new RPC in `packages/contracts`. A registration belongs to that auth
  session: the sender only uses registrations whose session is still active at send time.
  Turning notifications off on the phone unregisters it.
- **Trigger**: `AgentAwarenessRelay` already builds a `RelayAgentActivityState` for each thread.
  A BD sink receives that state, through a hook of a few lines in that upstream file. The rule for
  which phase changes raise an alert is ported from `infra/relay/src/agentActivity/`.
- **Content**: minimal by default, as below. Thread and project titles are included only if the
  owner chooses (D3). Apple and Google can see whatever is sent.
  - title "BD Code"
  - a body that names only the phase ("Needs your input", "Finished", "Failed")
  - data `environmentId`, `threadId` and the deep link
- **Credentials**: a CLI command reads the APNs key file or the FCM service-account file into the
  server secret store. It never prints or logs the values. A status command reports only whether
  each credential is set.
- **Off switch**: a server setting, **Push notifications** (`enablePushNotifications`, off by
  default), stops every push request.
- **Release 1 is alerts only.** The following stay off, and their switches are hidden:
  - Live Activities
  - the widget's push update
  - Android's ongoing activity

  They need one sender that merges several environments (risk R5).

### 2.4 Outside agents and cloud assistants

- **Local agents** keep using `http://127.0.0.1:3773/mcp`.
- **Cloud assistants** use `https://<environment>.<relay domain>/mcp`. The environment is the OAuth
  server, and the approval page and the approval itself stay on the environment. There is no hosted
  relay and no hosted app.
- **Hosted-app defaults go** ([guide 4.5](./implementation-guide.md#45-t3-services)):
  `agentApprovalAppUrlConfig`, `hostedAppUrlConfig` and `DEFAULT_HOSTED_APP_URL` lose their
  defaults. Thread links given to agents use the environment's own address, or are left out when it
  has none.
- **With no relay**, cloud assistants are not supported. Agents on the machine or on the tailnet
  are.

### 2.5 Phone builds

- Builds are local only: `expo prebuild`, then Xcode or Gradle, installed on the owner's devices.
  There is no EAS cloud build, no Expo updates and no store listing.
- The Apple team ID and the Android signing keystore are read at build time from variables with no
  default. Names use the `BDCODE_` prefix from `identity.homeEnv`. `google-services.json` is passed
  by path and never committed.
- Associated domains and Android verified links are removed for release 1, because there is no
  domain of ours to verify against. Links still work through the scheme. Universal links on the
  relay domain are a later choice.

## 3. Outbound requests this adds

### 3.1 From the BD Code server

These are made by the BD Code server process, so the egress test covers them. The rows below go
into `PRIVACY.md` → "Hosts the egress test covers":

| Host                         | Trigger                                                                                                                                    | Setting            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| `api.push.apple.com`         | A thread reaches a phase that alerts while Push notifications is on, APNs credentials are stored and a production iOS build is registered  | Push notifications |
| `api.sandbox.push.apple.com` | A thread reaches a phase that alerts while Push notifications is on, APNs credentials are stored and a development iOS build is registered | Push notifications |
| `oauth2.googleapis.com`      | Before an FCM send when the cached access token is missing or expired, while Push notifications is on and FCM credentials are stored       | Push notifications |
| `fcm.googleapis.com`         | A thread reaches a phase that alerts while Push notifications is on, FCM credentials are stored and an Android phone is registered         | Push notifications |

The matching `bd/egress-test/allow-list.json` entries use the same trigger text, because the test
compares the two:

```json
{
  "host": "api.push.apple.com",
  "purpose": "Deliver a notification to a registered iPhone",
  "trigger": "A thread reaches a phase that alerts while Push notifications is on, APNs credentials are stored and a production iOS build is registered",
  "setting": "enablePushNotifications",
  "source": "bd/push/apns.ts"
}
```

The other three entries follow the same shape:

| Host                         | Purpose                                              | Source            |
| ---------------------------- | ---------------------------------------------------- | ----------------- |
| `api.sandbox.push.apple.com` | Deliver a notification to a development build        | `bd/push/apns.ts` |
| `oauth2.googleapis.com`      | Exchange the FCM service-account key for a token     | `bd/push/fcm.ts`  |
| `fcm.googleapis.com`         | Deliver a notification to a registered Android phone | `bd/push/fcm.ts`  |

### 3.2 Not from the BD Code process

These belong in PRIVACY.md's complete list ([guide 4.6](./implementation-guide.md#46-write-it-down)),
not in the egress allow-list:

| Host                                       | Who calls it, and when                                                                            | How to stop it                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| the owner's relay host, port 22            | the tunnel unit on the environment host, for as long as it runs                                   | stop the unit                               |
| `acme-v02.api.letsencrypt.org`             | Caddy on the environment host, at first start and about every 60 days                             | remove the relay set-up                     |
| APNs and FCM endpoints of Apple and Google | the phone's OS, while the app is allowed to receive notifications                                 | phone notification settings                 |
| Firebase installation endpoints            | the Android app's FCM SDK (**A**: `firebaseinstallations.googleapis.com`, to measure on a device) | turn off notifications, or ship iPhone only |

### 3.3 Removed

After J3, installing the app no longer fetches `.well-known` files from `app.t3.codes` or
`clerk.t3.codes`. iOS fetches them through Apple's CDN and Android fetches them directly, both for
associated-domain and verified-link checks.

## 4. Tasks

Each task gets one worktree, a branch `bd/j<n>-<slug>`, and local commits only. Sizes:

- **S**: under about 200 changed lines.
- **M**: about 200 to 500 changed lines.

These apply to every task:

- The worker rules in [release-1-cutover.md](./release-1-cutover.md#phase-1-finish-and-test-parallel-workers-one-worktree-each).
- `scripts/check-fork-invariants.sh` passes.
- BD code lives under `bd/`, and upstream edits stay as small as possible.
- New user-facing copy goes through i18n.
- A doc the change makes wrong is fixed in the same task.
- When a task removes an upstream address, it adds a guard rule so the address cannot come back.

J1, J3, J5, J6 and J7 need nothing and can start at once. Before J14 the owner is needed only for
decisions:

- D1, before J11 starts.
- D3, before J8 merges, and D4, before J10 merges. Both have a default.

### J1. Server and shared code without the hosted app

- **Goal**: implement guide 4.5 for server and shared code. `DEFAULT_HOSTED_APP_URL` is removed.
  `hostedAppUrlConfig` and `agentApprovalAppUrlConfig` lose their defaults. Thread, prompt and
  provider-auth links use the environment's own address, or are left out. Policy templates and
  triage text stop naming `app.t3.codes`.
- **Files**:
  - `packages/shared/src/` `connectAuth.ts`, `threadLinks.ts`, `promptLinks.ts`,
    `providerAuthReturnUrl.ts`
  - `apps/server/src/cloud/publicConfig.ts`
  - `apps/server/src/auth/` `McpOAuth.ts`, `mcpOAuthHttp.ts`
  - `apps/server/src/policy/policyTemplates.ts`
  - `apps/server/src/triage/` `triagePrompt.ts`, `TriageService.ts`
  - the tests beside each of these
  - `scripts/check-fork-invariants.sh`
- **Rules**:
  - An unset value means the feature is unavailable and says so. It never falls back to another
    host.
  - Outside agents never receive a link to any host but the environment.
  - This touches sign-in, so the owner reviews it.
- **Tests**:
  - Links built with and without a configured address.
  - No MCP tool result contains `t3.codes`.
  - A guard rule bans `app.t3.codes` in `apps/server/src` and `packages/shared/src`.
- **Depends on**: nothing. **Size**: M.

### J2. Client links under our schemes

- **Goal**:
  - Pairing app links, QR checks, mobile linking prefixes and widget deep links use `bdcode`,
    `bdcode-dev` and `bdcode-preview`.
  - The web app's hosted-pairing path stops assuming app.t3.codes.
  - The dev client's `--scheme` is `bdcode-dev`.
- **Files**:
  - `packages/shared/src/remote.ts`
  - `apps/mobile/src/App.tsx`
  - `apps/mobile/src/features/connection/pairing.ts`
  - `apps/mobile/src/widgets/`
  - `apps/mobile/package.json`
  - `apps/web/src/hostedPairing.ts`
  - the tests beside each, including the Android `AgentNotificationsTest.kt`
- **Rules**:
  - The schemes come from `bd/rebrand/identity.ts`, not from string literals.
  - `apps/marketing` and `apps/*/vercel.ts` are upstream's hosted sites, which BD does not deploy.
    They are left alone, and the guard rule excludes them by name.
- **Tests**:
  - Round-trip `buildPairingAppLink` and its parser for each scheme.
  - The QR parser accepts `bdcode:` and refuses `t3code:`.
  - A guard rule bans `t3code://` in `apps/mobile/src`, `packages/shared/src` and
    `apps/web/src`.
- **Depends on**: J1 (both edit the hosted-URL import). **Size**: M.

### J3. Phone app config without upstream domains or team

- **Goal**:
  - Remove `relyingParty`, all associated domains and the Android `autoVerify` filter.
  - Read the Apple team ID from a build variable with no default.
  - Remove our app IDs from the `.well-known` files, or delete the files if nothing else reads them.
  - Change the legal link so it no longer goes to t3.codes: link to the repository's documents.
  - Remove the EAS cloud profiles.
  - Rename `BDCODE_ANDROID_GOOGLE_SERVICES_FILE` with the rebrand tool, if that tool owns the name.
- **Files**:
  - `apps/mobile/app.config.ts` and `app.config.test.ts`
  - `apps/web/public/.well-known/*`
  - `apps/mobile/src/features/settings/lib/legal-document-url.ts` and its test
  - `apps/mobile/eas.json`
  - `scripts/check-fork-invariants.sh`
- **Rules**:
  - Never ship upstream's team ID.
  - An iOS build without the team ID fails with a clear message.
  - Development builds keep working on the simulator without a team.
- **Tests**:
  - Config snapshots for all three variants contain no `t3.codes` and no `ARK85ZXQ4Z`.
  - A guard rule bans `clerk.t3.codes`, `app.t3.codes` and `ARK85ZXQ4Z` under `apps/mobile`.
- **Depends on**: nothing. **Size**: S.

### J4. Phones keep the host key

- **Goal**: mobile pairing keeps the host key from the link and saves it, as web and desktop do.
  A phone that saved a key then encrypts the session or does not connect.
- **Files**:
  - `apps/mobile/src/features/connection/pairing.ts`
  - `ConnectionsNewRouteScreen.tsx`
  - whatever mobile code saves the environment (the shared `serverIdentityKey` path in
    `packages/client-runtime`)
  - the tests beside each
- **Rules**:
  - The phone never falls back to plaintext for a host whose key it saved.
  - Typing a host and code by hand stays allowed, and the route shows that it is not encrypted.
  - This touches sign-in, so the owner reviews it.
- **Tests**:
  - Parsing a link with a key, then rebuilding it, keeps the key.
  - Manual entry has no key.
  - A host that presents a different key is refused.
- **Depends on**: J2 (same parser). **Size**: S.

### J5. Push senders

- **Goal**: `bd/push/` sends to APNs and FCM.
  - APNs: HTTP/2 with an ES256 provider token, renewed every 20 to 60 minutes.
  - FCM: HTTP v1 with a service-account access token, cached until it expires.
  - A pure builder turns a phase and the content option into a payload whose data matches what
    `notificationPayload.ts` reads.
  - A dead token (APNs 410, `BadDeviceToken` or `Unregistered`; FCM `UNREGISTERED` or 404) comes
    back as its own result, so the sender can delete the registration.
- **Files**: `bd/push/apns.ts`, `fcm.ts`, `payload.ts` and their tests. No upstream file.
- **Rules**:
  - Key material never appears in logs, errors or spans.
  - Titles are absent unless the option is set.
  - Use Effect's HTTP client on an undici dispatcher with HTTP/2 allowed. If that cannot reach
    HTTP/2, use `node:http2` with a reason on the line ([ADR-0002](../adr/0002-one-workspace-package-for-fork-code.md)).
- **Tests**: a loopback HTTP/2 fake and a loopback HTTP fake, with no external host, covering:
  - the request shape
  - token reuse and renewal
  - dead-token mapping
  - no secret in any logged field
- **Depends on**: nothing. **Size**: M.

### J6. Phone registrations on the environment

- **Goal**:
  - Contracts RPCs to register, unregister and list this session's push registration. Each
    registration holds platform, token, bundle id, APNs environment and timestamps.
  - Guard them in `CLIENT_GUARDED_RPC_SCOPES`.
  - Store them in a table keyed by auth session id. The migration takes the next free id at merge
    time.
  - A `bd/push` service lists the registrations whose session is active, and deletes the ones whose
    token is dead.
- **Files**:
  - a new contracts file plus one export line
  - a new migration
  - `bd/push/devices.ts`
  - one line each where RPC handlers and layers are registered
  - tests
- **Rules**:
  - A session sees and changes only its own registration.
  - A revoked or expired session's registration is never used, and is pruned.
  - Tokens are never logged.
  - This touches sign-in scopes, so the owner reviews it.
- **Tests**:
  - Register, re-register (replace), unregister and list.
  - Another session cannot read or remove a registration.
  - Revoking a session drops it from the send list.
- **Depends on**: nothing. **Size**: M.

### J7. The egress test learns a second setting

- **Goal**: `bd/egress-test/analyze.ts` knows one setting today, as the literal `SETTING_NAME`
  (`enableProviderUpdateChecks`), and a session runs with that setting on or off. Make it accept a
  short list of settings, each with its label, and run a session with any of them on.
- **Files**:
  - `bd/egress-test/analyze.ts`, `session.ts` and `allow-list.test.ts`
  - `bd/specs/egress-test.md`
- **Rules**:
  - An allow-list entry can only name a setting the analyser knows.
  - A session with every setting off allows loopback only.
- **Tests**:
  - The existing tests pass unchanged.
  - A fixture entry for a second setting is allowed only when that setting is on.
- **Depends on**: nothing. **Size**: S.

### J8. Send on agent activity

- **Goal**:
  - A hook of a few lines in `AgentAwarenessRelay.ts` feeds each thread's
    `RelayAgentActivityState` to a `bd/push` sink. It sits before the relay-credential check, so it
    runs without the hosted cloud relay.
  - Port the alert rule from `infra/relay/src/agentActivity/`: which phase changes alert, one alert
    per change, and how subagents are handled.
  - Add the server setting `enablePushNotifications`, off by default, with its Settings row.
  - Update PRIVACY.md and `allow-list.json` as in section 3.
- **Files**:
  - `apps/server/src/relay/AgentAwarenessRelay.ts` (hook only)
  - `bd/push/sink.ts` and `alertPolicy.ts`
  - `packages/contracts/src/settings.ts` (one field)
  - the Settings row and its translations
  - `PRIVACY.md`, `bd/egress-test/allow-list.json`, and the setting's entry in J7's list
  - tests
- **Rules**:
  - With the setting off, credentials missing or no registration, no request is made.
  - Thread titles are absent unless D3 says otherwise.
  - A failed send never blocks or slows the thread.
- **Tests**:
  - The alert rule, as a table of phase changes.
  - No request when the setting is off.
  - A dead token removes its registration.
  - The egress test passes in both states of the setting.
- **Depends on**: J5, J6, J7. **Size**: M.

### J9. Push credentials from the CLI

- **Goal**:
  - `<cliBinary> push apns set --key-file --key-id --team-id`
  - `<cliBinary> push fcm set --service-account-file`
  - `clear` for each, and `status` (set or not set, nothing more)
  - Rewrite [mobile-notifications.md](../../docs/user/mobile-notifications.md) for our own push.
- **Files**:
  - `apps/server/src/cli/push.ts`, modelled on `theme.ts`, plus one registration line
  - `bd/push/credentials.ts`
  - `docs/user/mobile-notifications.md`
  - tests
- **Rules**:
  - Values move from a file to the secret store, never through arguments, the environment, chat or
    a client.
  - Nothing echoes a value.
  - `clear` really removes it.
- **Tests**:
  - set, status, clear and status again.
  - Output and logs contain none of the fixture's key bytes.
- **Depends on**: J8. **Size**: S.

### J10. The phone registers with its environments

- **Goal**:
  - Replace the Clerk relay registration in `remoteRegistration.ts` with the J6 RPC, sent to each
    saved environment while notifications are on.
  - Unregister when notifications are turned off or the machine is removed.
  - Hide the Live Activity and widget-push switches.
- **Files**:
  - `apps/mobile/src/features/agent-awareness/remoteRegistration.ts` and
    `registrationPayload.ts`
  - the Live Activity preference screen
  - the use of `packages/client-runtime/src/relay/managedRelay.ts`
  - tests
- **Rules**:
  - No call to a relay and no Clerk token remain on the phone.
  - Every way in has a way out: turning it on registers, turning it off unregisters, and removing
    the machine unregisters.
- **Tests**:
  - Registration goes to every environment.
  - Turning it off unregisters.
  - Removing a machine unregisters.
  - A guard rule bans `clerkToken` under `apps/mobile/src`.
- **Depends on**: J6. **Size**: M.

### J11. Relay kit

- **Goal**: `bd/relay/render.ts` reads a small JSON file (relay host, relay domain, and each
  environment's name and port) and writes:
  - the nginx `stream` config: `ssl_preread` map, `proxy_protocol on`, unknown names closed
  - the sshd `Match` block: `PermitListen`, no TTY, no forwarding except remote
  - the environment host's tunnel unit: `ExitOnForwardFailure`, keep-alives, restart
  - the Caddyfile: loopback listener, PROXY header accepted only from 127.0.0.1, `reverse_proxy` to
    the server, `X-Forwarded-For` replaced, `X-Forwarded-Proto: https`

  Also add the user doc `docs/user/own-relay.md` (set-up, check, take-down) and a link to it from
  `remote-access.md`.

- **Files**:
  - `bd/relay/render.ts`, `bd/relay/templates/*` and tests
  - `docs/user/own-relay.md` and one line in `remote-access.md`
- **Rules**: rules 1, 2, 4 and 5 of section 2.1. Examples use `example.invalid`.
- **Tests**:
  - Rendered output for a fixture.
  - Assertions that PROXY protocol is on at both ends.
  - Caddy binds only to loopback.
  - The relay side has no `ssl_certificate`.
  - sshd allows exactly one listen port per key.
- **Depends on**: D1. **Size**: M.

### J12. Pairing and sign-in through a public address

- **Goal**:
  - Confirm that Create link makes a link with the host key for an address the owner types. If it
    cannot, add the smallest fix, for example `--public-url` on `<cliBinary> pair`, probing the
    descriptor as the Tailscale path in `apps/server/src/cli/pair.ts` does.
  - Confirm that OAuth metadata and issuer come out as `https://<host>` behind the proxy.
  - Rewrite the cloud-assistant part of [outside-agents.md](../../docs/user/outside-agents.md)
    without the hosted cloud relay.
- **Files**:
  - `apps/server/src/cli/pair.ts` (only if needed)
  - auth tests
  - `docs/user/outside-agents.md` and `remote-access.md`
- **Rules**:
  - The issuer and links come from the request's host and the forwarded proto, never from a
    configured relay address.
  - This touches sign-in, so the owner reviews it.
- **Tests**:
  - OAuth metadata for `Host: env.example.invalid` with `X-Forwarded-Proto: https`.
  - A link made for a typed address carries the key.
- **Depends on**: J1. **Size**: S.

### J13. Release builds on our own devices

- **Goal**: an operations runbook for local iOS and Android release builds. It covers:
  - team ID, signing, keystore and `google-services.json` from build variables
  - installing on a device
  - renewing development profiles

  Also add the Android release-signing config, through a config plugin under `bd/` or
  `app.config.ts`.

- **Files**:
  - `docs/operations/mobile-release-builds.md`
  - `bd/mobile/withReleaseSigning.ts` (if needed)
  - `apps/mobile/package.json` scripts
- **Rules**:
  - No signing material in the repository.
  - No EAS cloud build.
  - The build fails clearly when a variable is missing.
- **Tests**:
  - Config tests for the signing plugin with and without variables.
  - A guard rule bans `eas build` in scripts.
- **Depends on**: J3. **Size**: S.

### J14. Acceptance on the owner's devices

- **Goal**: run section 6 and record the evidence in this spec.
- **Depends on**: J1 to J13, D1 to D5 and O1 to O10. **Size**: about half a day with the owner.

| Id  | Title                                             | Depends on            | Size       |
| --- | ------------------------------------------------- | --------------------- | ---------- |
| J1  | Server and shared code without the hosted app     | none                  | M          |
| J2  | Client links under our schemes                    | J1                    | M          |
| J3  | Phone app config without upstream domains or team | none                  | S          |
| J4  | Phones keep the host key                          | J2                    | S          |
| J5  | Push senders                                      | none                  | M          |
| J6  | Phone registrations on the environment            | none                  | M          |
| J7  | The egress test learns a second setting           | none                  | S          |
| J8  | Send on agent activity                            | J5, J6, J7            | M          |
| J9  | Push credentials from the CLI                     | J8                    | S          |
| J10 | The phone registers with its environments         | J6                    | M          |
| J11 | Relay kit                                         | D1                    | M          |
| J12 | Pairing and sign-in through a public address      | J1                    | S          |
| J13 | Release builds on our own devices                 | J3                    | S          |
| J14 | Acceptance on the owner's devices                 | J1–J13, D1–D5, O1–O10 | half a day |

## 5. What only the owner can supply

None of these is written into the repository or into chat. Credentials go from a file on the host
straight into the secret store (J9) or into a build variable.

| Id  | Item                                                                                     | Blocks                                 | Latest point                        |
| --- | ---------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------- |
| D1  | Decision: build the relay as in 2.1 instead of reusing `infra/relay`                     | J11                                    | before J11 starts                   |
| D2  | Decision: run a relay in release 1, or Tailscale on the phone only (no cloud assistants) | J14's relay and cloud-assistant checks | before J14                          |
| D3  | Decision: notification content, minimal (default) or with thread and project titles      | J8's payload option                    | before J8 merges                    |
| D4  | Decision: Android in release 1, or iPhone only                                           | J10's Android path, O8, O9, J14        | before J10 merges                   |
| D5  | Decision: set `e2eeMode: require` once every device is re-paired                         | J14 check 3                            | J14                                 |
| O1  | A VPS with a public IPv4 address, its provider account, and SSH access for the owner     | J14 relay checks                       | J14                                 |
| O2  | A domain, with DNS records for `<environment>.<relay domain>` pointing at the VPS        | J14 relay checks                       | J14                                 |
| O3  | Apple Developer Program membership and its team ID (**A**: a free team cannot use push)  | iOS release build, J14                 | J13's device check                  |
| O4  | An APNs auth key (`.p8`) and its key ID                                                  | iPhone push in J14                     | J14 (useful at J9 for a smoke test) |
| O5  | A Mac with Xcode, signed in to that team                                                 | every iOS build                        | J13's device check                  |
| O6  | The owner's iPhone, and an Android phone if D4 says Android                              | J14                                    | J14                                 |
| O7  | A choice of environment hostname that is safe to publish (Certificate Transparency logs) | J14                                    | J14                                 |
| O8  | A Firebase project: `google-services.json` and an FCM service-account key (if Android)   | Android push in J14                    | J14                                 |
| O9  | An Android release keystore and its alias (if Android)                                   | Android release build                  | J13's device check                  |
| O10 | A cloud assistant account that can add a custom MCP connector                            | J14 check 8                            | J14                                 |

A Google Play account is not needed for release 1.

## 6. Acceptance for release 1

All of these run on the owner's phone against the owner's relay, with the phone on mobile data.

1. **Build identity**:
   - The installed app is `io.github.bcolsey.bdcode` and is signed by the owner's team or keystore.
   - Searching the built `.app` or `.apk` for `t3.codes` and `ARK85ZXQ4Z` finds nothing.
2. **Pairing through the relay**:
   - With End-to-end encryption on, a Create link for `https://<environment>.<relay domain>` is
     scanned on the phone.
   - The phone connects.
   - The route shows the relay address in use, encrypted, with the host's fingerprint.
3. **E2EE enforced**: with `e2eeMode: require` (D5), the phone still connects, and a client paired
   without the key is refused.
4. **Relay sees nothing**:
   - On the VPS, capture port 443 while the phone sends a prompt containing a unique marker.
   - The capture does not contain the marker.
   - The nginx log holds only time, client IP, SNI and byte counts.
5. **No false loopback**:
   - With **Private transports only** on, the phone over the relay gets "not allowed".
   - From outside, `curl -H 'X-Forwarded-For: 127.0.0.1'` through the relay is also refused.
   - With the setting off, the phone connects.
6. **Push**:
   - With the phone locked and the app swiped away, start a thread from the web that asks for
     approval. A notification with the agreed content arrives.
   - Tapping it opens that thread.
   - The same happens when a thread finishes.
7. **Ways out**:
   - Turning notifications off in the app removes the registration (`<cliBinary> push status` or
     the host's device list), and no more alerts arrive.
   - Revoking the phone on the host stops alerts, and the phone must pair again.
8. **Cloud assistant**:
   - Add `https://<environment>.<relay domain>/mcp` as a custom connector, sign in, and approve on
     the host.
   - A read tool call works.
   - Revoke the connector in Settings; the next call fails.
9. **Egress**: the egress test passes with push off and on, and PRIVACY.md matches the allow-list.
10. **Resilience**:
    - Restart the VPS, or stop the tunnel unit and start it again. The phone reconnects within a
      minute.
    - With the tunnel stopped, the phone at home falls back to the LAN or Tailscale route.

## 7. Risks and what is not known

| Id  | Risk                                                                                                                                                                                                      | Handled by                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| R1  | APNs needs HTTP/2. Whether Effect's HTTP client on undici can reach it is not known.                                                                                                                      | J5 falls back to `node:http2`           |
| R2  | A misconfigured PROXY header makes public traffic look like this machine.                                                                                                                                 | J11 tests, acceptance 5                 |
| R3  | TLS-ALPN-01 through `ssl_preread` is assumed. The fallbacks are DNS-01, which needs another owner secret (a DNS API token), or HTTP-01 on port 80.                                                        | First set-up                            |
| R4  | Hostnames are published in Certificate Transparency logs.                                                                                                                                                 | O7                                      |
| R5  | A Live Activity fed by several environments needs one sender that merges them, so Live Activities are deferred.                                                                                           | Later milestone                         |
| R6  | Every environment that sends push holds the APNs key, and an APNs key can reach any device of the team's apps. **A**: Apple may allow a key limited to one topic and environment; check when creating it. | O4                                      |
| R7  | **A**: a free Apple team cannot sign the push capability, and development profiles expire.                                                                                                                | O3, J13 runbook                         |
| R8  | The Android FCM SDK may call Google beyond token registration.                                                                                                                                            | Measure in J14                          |
| R9  | Upstream may move the code around the `AgentAwarenessRelay.ts` hook.                                                                                                                                      | Keep it a few lines; the merge shows it |
| R10 | The VPS is a single point of failure away from home. LAN and Tailscale routes still work.                                                                                                                 | Acceptance 10                           |

Not determined, and not guessed at above:

- Whether Effect's HTTP client can do HTTP/2 to APNs (R1).
- Whether Create link accepts an address the owner types (2.2; J12 checks).
- Whether `ARK85ZXQ4Z` is upstream's team. It matches upstream and is not in `identity.ts`.
- Whether the owner already runs a VPS, or Tailscale on the phone.
- How the egress test covers Electron ([egress-test.md](./egress-test.md) leaves it open). This
  design adds no desktop requests.
- Nothing was built, installed or run on a device, and no external service was contacted.
