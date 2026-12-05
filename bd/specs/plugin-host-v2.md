# Plugin host version 2

Implementation guide: section 5, read it first. This spec fixes what the server half (workstream H1)
and the client half (H2) build. Where the guide left a choice, the more restrictive
option was taken; each one is listed under [Choices](#choices-where-the-guide-was-open).

## What was checked

The guide asks for one check, how `authenticateMediaRequest` works, before the asset path for
multi-file panels is designed. That finding comes first; the rest are what the design also rests on.
All of them at commit `51ff30a`.

- **`authenticateMediaRequest`** (`apps/server/src/auth/http.ts`) calls
  `EnvironmentAuth.authenticateWebSocketUpgrade(request, "media")`. That accepts either a `wsTicket`
  query parameter or, failing that, the ordinary bearer header or session cookie. A `wsTicket` is an
  HMAC-signed token naming a session, valid for 5 minutes, bound to its audience (`media`) but not to
  a proof key, and it carries **all of the session's scopes**. Media tickets are reused across
  several requests by design. A cookie is accepted only when the request has no `Origin`, is
  `sec-fetch-site: same-origin`, or comes from the app's own host; `Origin: null` is refused.
  **Consequence:** a media ticket placed in a frame's URL would be readable by the plugin
  (`location.href`) and would let it call every media route, including plugin install, which runs
  code. So the frame path carries no ticket, its route never calls `authenticateMediaRequest`, and
  the plugin routes refuse any request that carries a `wsTicket`.
- **Session cookie** (`sessionCookieOptions`): `httpOnly`, `SameSite=Lax`. A frame without
  `allow-same-origin` has an opaque origin, so its requests are cross-site and the cookie is not sent;
  its `fetch` sends `Origin: null`, which the cookie check refuses anyway.
- **The app's own CSP** (`SPA_FRAME_HEADERS` in `apps/server/src/http.ts`) is only
  `frame-ancestors 'none'`. A `srcdoc` frame inherits its parent's policy, so nothing inherited blocks
  the jail's inline script. If the app ever adds `script-src`, the jail breaks and must be rechecked.
- **CORS.** `layerBrowserApiCors` (`apps/server/src/http.ts`) gives every route of a packaged server
  `Access-Control-Allow-Origin: *` without credentials, the frame route included. That is what lets
  an opaque-origin panel load module scripts and fonts and lets a helper panel `fetch` its helper. It
  opens nothing: a frame path is useless without its token. A dev server started with a dev origin
  sends no CORS headers for `Origin: null`, so in dev those loads fail; classic scripts, styles and
  images do not use CORS and still load.
- **The request's origin.** `requestUrl` (`apps/server/src/requestUrl.ts`) builds it from `Host`,
  switching to `https` on `X-Forwarded-Proto: https`. It does not read `X-Forwarded-Host`.
- **No service worker.** The web app registers none, so nothing in the app's origin sees frame
  requests.
- **Precedent for untrusted HTML.** `assetResponseHeaders` already serves agent HTML from the app's
  origin with `Content-Security-Policy: sandbox allow-scripts ...`, which forces an opaque origin even
  when the document is opened at the top level. Signed asset URLs (`AssetSigner`) last one hour.
- **The version 1 static route follows symlinks.** `resolveStaticAsset` checks the path lexically and
  then reads it, so a symlink inside a plugin (a git repository may contain one) serves any file the
  server can read. Version 2 resolves real paths and refuses symlinks at install.
- **`environment:maintain` is narrower than a shell.** It can be granted without `terminal:operate`.
  Version 1 lets a maintain-only session install a sidecar, which runs a program as the server's user.
- **The SDK.** `/api/m3-plugins/sdk.js` needs a session and is not in a version 2 panel's
  `script-src`, so a version 2 panel cannot load it. The compiler's runtime (`bd/plugin-runtime`)
  does not need it: it uses `window.BDPlugin`, then `window.M3Plugin`, and otherwise posts to
  `parent`.
- **WebRTC.** Probed in Chrome Headless Shell 156.0.8078.4, the browser the tests run, and
  158.0.8127.18, already on this machine for another Playwright version, from a version 2 panel
  against UDP and TCP listeners. The probe is not kept in the tree.
  - The CSP `webrtc 'block'` directive, as a header or as a `<meta>` in a `srcdoc` document: not
    enforced in 156; Chromium reports it as an unknown directive and the STUN datagram still arrived.
  - `Connection-Allowlist` with `webrtc=block` (shipped in Chromium 152) on the panel's response.
    In 156: STUN, TURN over UDP and TURN over TCP send nothing, and ICE reports `failed` at once. But
    ICE checks to a remote candidate the page writes into an SDP answer still go out: 241 datagrams
    to a loopback listener, as many as with no header, and the same to the machine's LAN and docker
    bridge addresses. A `srcdoc` child that uses `RTCPeerConnection` kills the renderer and sends
    nothing to a listener outside the test run. In 158 none of these send anything and nothing
    crashes. Chromium changed this in "Enforce WebRTC blocking in binders via no-op impls"
    (crrev.com/c/8485457, main@{#1714691}, between the 156 and 157 branch points), so 157 is the
    first release with it.
  - The header comes only with a response. A `srcdoc` document inherits its parent's policy
    container, so a `srcdoc` panel in its jail gets the app's, which has no allowlist.
  - Removing `RTCPeerConnection` with script holds only in that document. An `about:blank` child is
    cross-origin to the opaque-origin panel and throws `SecurityError`. A blob worker is refused by
    `worker-src`, and workers have no `RTCPeerConnection` anyway. A `srcdoc` child runs its own script
    with its own constructors, from inline script or from the panel's folder.
  - The desktop app's Electron 44 runs Chromium 152. It was not tested: there is no packaged app or
    display here.
- **The compiler** (`bd/plugin-compiler`) writes `plugin.json` (version 2), one self-contained
  `index.html` that already carries a strict CSP `<meta>`, and `source.md`. Its runtime sends
  `plugin:ready`, `prompt:inject`, `thread:create`, `file:open`, `storage:get`, `storage:set`,
  `theme:get` and `context:get`, and copies with `navigator.clipboard`.

## Manifest version 2

`bd/plugin-policy/manifest.ts`, called from `m3/plugin-host/manifest.ts`.

- A manifest with no `apiVersion`, or `apiVersion: 1`, is version 1. Every version 2 field in it is
  ignored, so every manifest M3 Code accepts is still accepted, and means the same.
- `apiVersion: 2` turns on the fields below, all optional. Any other `apiVersion` is refused.
- `permissions`: names from the table in guide 5.4. An unknown name refuses the manifest; it is
  never dropped silently. Duplicates are removed.
- `network`: at most 16 exact origins, each `https://host[:port]` or `wss://host[:port]`. No
  wildcard, path, query, user name or other scheme. Written back in normal form.
- `contributes.commands`: at most 32 entries `{ id, title, prompt, thread?, provider?, mode? }`. A
  prompt command needs `prompt:inject` declared, a thread command `threads:create`.
- `generatedBy`: `{ tool, version, sourceSha256 }`, shown to the user, never trusted.
- `runtime.type: "sidecar"` needs `sidecar` in `permissions`, and `sidecar` needs a sidecar runtime.
- `runtime.env` keys must look like environment variable names, at most 64 of them.

## Trust levels and permissions

`bd/plugin-policy/permissions.ts`. Pure; the web app can import it.

| Trust level       | When                                   | Runs where                                       |
| ----------------- | -------------------------------------- | ------------------------------------------------ |
| `panel`           | version 2, static, `network` empty     | sandboxed frame, opaque origin, no network       |
| `connected-panel` | version 2, static, `network` not empty | same, plus the listed origins in `connect-src`   |
| `helper-process`  | `runtime.type: "sidecar"`              | a program on the machine, with the user's rights |
| `full-trust`      | version 1 (no `apiVersion`)            | the app's own origin, as M3 Code loads it        |

A version 1 sidecar is `full-trust` and is also a helper process: it needs the helper setting on.

**Grant.** A version 2 plugin gets exactly the permissions it declares. A version 1 plugin gets the
legacy grant: the version 1 commands and every event. `generatedBy` never changes the grant.

**Commands** (`decideCommand`). The sender is identified by frame, never by the message (guide 5.5).

| Command                                    | Needs             |
| ------------------------------------------ | ----------------- |
| `plugin:ready`, `context:get`, `theme:get` | nothing           |
| `prompt:inject`                            | `prompt:inject`   |
| `thread:create`                            | `threads:create`  |
| `threads:send`                             | `threads:send`    |
| `file:open`                                | `files:open`      |
| `storage:get`, `storage:set`               | `storage`         |
| `toast:show`, `plugins:list`               | legacy grant only |
| anything else                              | refused           |

`toast:show` and `plugins:list` have no version 2 permission, and the guide says a command without
an entry is refused. `plugins:list` would hand a plugin every other plugin's folder path.

**Events** (`decideEvent`). `thread:updated`, `thread:selected`, `agent:spawned`, `agent:status` and
`workspace:changed` need `events:thread`. `message:sent` needs `events:thread` and carries its text
only with `events:content`. `plugins:reloaded` goes to every plugin. A non-empty `subscriptions` list
narrows delivery further, as in version 1.

**Contributed commands** (`offeredCommands`): only those whose permission is granted.

## Consent

Every install records a consent in the plugin's lock file. The server, not the client, decides
whether a plugin may load, and it loads only when the recorded consent covers its current manifest.

- **Terms** are what the user agrees to: trust level, permissions, network origins, the helper's
  command, arguments and environment variable names, and the full-trust flag. `termsDigest` is the
  SHA-256 of their canonical JSON.
- Consent is asked at every install. On an update or review it is asked again when the trust level
  changed, a permission or origin was added, or the runtime changed, and always for helper processes
  and full-trust plugins.
- Install is two steps. `prepare` stages the plugin beside the plugins folder, validates it and
  returns its terms. `confirm` must send back the same `termsDigest`; only then is the plugin moved
  into place, locked and enabled. A staged install expires after 10 minutes and is single use.
- Installing, updating, reviewing or enabling a helper process or a full-trust plugin, and turning
  the helper setting on, need `terminal:operate` as well as `environment:maintain`. Each of them runs
  code as the server's user or in the app's origin, which is what `terminal:operate` already allows.

## Install and lock file

`bd/plugin-host/install.ts` and `lockFile.ts`.

- **Sources.** `github:owner/repo`, `https://…`, `ssh://…`, `git@host:path` are git; anything else is
  a local folder. Plain `http://` is refused. Git runs as
  `git -c protocol.allow=never -c protocol.https.allow=always -c protocol.ssh.allow=always clone
  --depth 1 --no-recurse-submodules -- <url> <dir>` with `GIT_TERMINAL_PROMPT=0`. The commit is read
  with `git rev-parse HEAD` and recorded; the `.git` folder is then removed.
- **Local folders** are copied without `.git`, or linked with `link: true` for development.
- **Refused at install:** symlinks anywhere inside a copied or cloned plugin, more than 10 000 files,
  more than 200 MB, a missing or invalid `plugin.json`, an id that is not a plain folder name.
- **Lock file** at `<data folder>/userdata/plugins/<id>/lock.json`, outside the plugin folder:

  ```ts
  interface PluginLock {
    lockVersion: 1;
    pluginId: string;
    folder: string; // the folder under the plugins folder; a lock covers that folder only
    install: {
      kind: "git" | "copy" | "link";
      source: string;
      commit?: string; // git installs
      linkTarget?: string; // real path a linked install points at
      installedAt: string;
    };
    files?: Record<string, string>; // relative path → SHA-256 of its bytes; absent when linked
    consent: { terms: PluginTerms; termsDigest: string; at: string };
  }
  ```

- **Verification** runs whenever the host lists or loads a plugin. Any added, removed, changed or
  symlinked file refuses the plugin with `changed-on-disk`. Hashes are cached per file against its
  size, modification and change times, device and inode; a same-user edit that restores all of them
  is the same-OS-user attacker `SECURITY.md` puts out of scope. A file is served only when its real
  path is the expected one inside the plugin folder, it is in the lock, and its bytes still match.
- **Review** (`prepare { review: id }`) consents to a plugin's current files in place. It is the way
  out of `changed-on-disk` and `needs-consent`, and the way to adopt a plugin copied in by hand.
- **Update** (`prepare { update: id }`) fetches the recorded source again: a fresh clone for git,
  a fresh copy for a folder. The response shows the new commit. Linked installs are reviewed instead.
- Uninstall also removes `<data folder>/userdata/plugins/<id>/` (lock and storage).
- The version 1 install (`POST /api/m3-plugins/install`, and the same under `/api/bd-plugins`) has
  no consent and answers 410.

## Panel isolation

`bd/plugin-policy/csp.ts` and `bd/plugin-host/frameTokens.ts`.

**Content security policy** for every version 2 panel document:

```
default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:;
connect-src 'none'; form-action 'none'; base-uri 'none'
```

- `connect-src` lists the granted `network` origins instead of `'none'` when there are any.
- For a multi-file panel, its own folder URL (`<origin>/api/bd-plugin-frames/<id>/<token>/`) is added
  to `script-src`, `style-src`, `img-src`, `font-src` and `media-src`. Never `'self'`: that would be
  the whole app origin. `<origin>` is the request's own, from `requestUrl`; when there is none, the
  folder is left out and the panel's files are blocked.
- A helper process's page also gets its own folder URL in `connect-src`, which is how it reaches its
  helper.
- The header form adds `sandbox allow-scripts`, so the document has an opaque origin even when it is
  opened outside a frame.

**WebRTC** (see [What was checked](#what-was-checked)). Two layers, on every panel:

- `Connection-Allowlist: ("<folder>*" "<granted origin>/*" ...); webrtc=block`
  (`buildConnectionAllowlist`) on every frame response. Chromium 157 and later (158 tested) refuse
  WebRTC from the document and every frame it makes, and hold every other connection to the listed
  patterns on top of CSP. In 152 to 156 the allowlist is only partly enforced: the page's own ICE
  checks still go out (see [Not safe yet](#not-safe-yet-or-not-done-here)). With no folder the list is
  empty. Other browsers ignore it.
- Every HTML file a panel frame serves gets
  `<script>delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection</script>` as its
  first script (`withoutWebRtc`): right after a doctype that only whitespace comes before, and
  otherwise at the very start. Comments are not skipped, because the browser and a pattern could
  disagree about where one ends. The file goes out as UTF-8 without a byte-order mark, so the
  response's `charset=utf-8` decides the encoding and a UTF-16 file cannot hide the script. This is
  for Chromium 152 to 156, where the allowlist lets a page's own ICE checks out. Helper-process pages
  do not get it: a helper runs on the machine and can reach anything itself.

**Delivery.** `delivery` in the list says how H2 loads each panel:

- `frame`: every version 2 panel, a single HTML file included. H2 mints a frame URL with
  `POST /api/bd-plugins/frame` and sets it as the frame's `src`. Only a response can carry the
  allowlist; a `srcdoc` document would inherit the app's policy instead.
- `full-trust`: version 1 only; the record's `entryUrl` is the version 1 same-origin URL.
- `null`: the plugin may not load. `state` and `problem` say why. `entryUrl` is `null` for every plugin
  that is not full-trust, so M3 Code's frame host cannot load a version 2 plugin in the app's origin.

**Frame tokens.** 32 random bytes, kept in server memory, each for one plugin, at most 16 per plugin
(the oldest goes first). A token lives 5 minutes; H2 renews it every minute while the frame is open
and revokes it when the frame closes. Disabling, removing, updating or reloading a plugin revokes its
tokens, renewal refuses a token whose plugin is no longer ready, and a restart revokes all.

**Frame route.** `/api/bd-plugin-frames/<id>/<token>/<path>` needs no session and ignores any it is
sent. A token for another plugin, an expired, revoked or unknown token, and, for a panel, a path
that is not one of its locked files get 404; the request body is not read before the token checks
out. Every response carries the CSP header with `sandbox`, `Connection-Allowlist`,
`Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-DNS-Prefetch-Control: off` and
`Cache-Control: no-store`, and never sets a cookie.

For a helper process the route forwards to `127.0.0.1:<port>/<path>` the method, query,
`Content-Type`, `Accept` and body, and nothing else from the browser. It sends back the helper's
status, content type and body only: no other header, so no `Set-Cookie` and no redirect `Location`.
A helper has 15 seconds to answer; 503 when it is not running, 502 when it does not answer.

## Helper processes

`bd/plugin-host/helperProcess.ts`.

- Off by default: `<data folder>/userdata/bd-plugin-host.json`, `{ "helperProcesses": false }`. While
  off, no helper process starts, version 1 sidecars included, and the plugin's `state` is
  `helpers-off`. Turning it off stops every running helper.
- Environment: `PATH`, `HOME`, `LANG`, the temp folder (`TMPDIR`, or `TEMP` and `TMP` on Windows),
  then the plugin's declared `env`, then `PORT`, `M3_PLUGIN_PORT`, `M3_PLUGIN_ID` and
  `M3_PLUGIN_DIR`, which the declared `env` cannot override. Nothing else from the server.
- Started in its own process group. Stopping sends `SIGTERM` to the group, then `SIGKILL` to the
  group after 3 seconds if the leader is still alive. On Windows, `taskkill /T /F`.
- The M3 host checks the gate only when it starts a helper. A running helper whose plugin stops being
  ready (files changed, consent no longer covers it) is stopped the next time the host lists plugins,
  and the list shows `sidecarPort: null` for every helper that is not ready.

## Routes

`apps/server/src/bd/pluginRoute.ts` mounts the routes; `server.ts` imports it instead of
`m3PluginRoute.ts` (one line). `m3PluginRoute.ts` stays identical to upstream and unmounted, so an
upstream change to it must be ported by hand. `scripts/check-fork-invariants.sh` fails when this
import or one of the M3 host hooks (`manifest.ts`, `PluginHostManager.ts`) is lost in a merge.

`/api/bd-plugins` and `/api/bd-plugins/*` are the same handler as `/api/m3-plugins` and
`/api/m3-plugins/*`, with the same authentication (`environment:maintain`, by bearer header or
session cookie). Any request on them that carries `wsTicket` gets 400. Request bodies are read only
when a handler needs them and are capped at 1 MB. New routes:

| Route                                           | Does                                                           |
| ----------------------------------------------- | -------------------------------------------------------------- |
| `GET /api/bd-plugins`                           | the version 1 list, each record with a `bd` block (below)      |
| `GET`, `POST /api/bd-plugins/settings`          | `{ helperProcesses }`                                          |
| `POST /api/bd-plugins/install/prepare`          | `{ source, id?, link? }`, `{ update: id }` or `{ review: id }` |
| `POST /api/bd-plugins/install/confirm`          | `{ stagingId, termsDigest }`                                   |
| `POST /api/bd-plugins/install/cancel`           | `{ stagingId }`                                                |
| `POST /api/bd-plugins/frame`                    | `{ pluginId }` → `{ ok, url, token, expiresAt }`               |
| `POST /api/bd-plugins/frame/renew`              | `{ token }` → `{ ok, expiresAt }`                              |
| `POST /api/bd-plugins/frame/revoke`             | `{ token }`                                                    |
| `GET /api/bd-plugins/storage/<id>?key=k`        | `{ ok, value }`; needs the plugin's `storage` permission       |
| `POST /api/bd-plugins/storage/<id>`             | `{ key, value }`; `value: null` deletes; 256 KB per plugin     |
| any `/api/bd-plugin-frames/<id>/<token>/<path>` | a frame's files, or its helper's responses; no session         |

`prepare` answers `{ ok: true, ...PrepareResult }` (`BdPluginHost.ts`): the staging id, the plugin,
its trust level, terms and their digest, whether consent is required and why, and the source and
commit. The version 1 `static` and `sidecar` routes serve full-trust plugins only; `sdk.js`, `event`,
`uninstall`, `toggle` and `reload` are unchanged in shape.

The `bd` block on each listed plugin (`bd/plugin-host/BdPluginHost.ts`):

```ts
interface BdPluginInfo {
  apiVersion: 1 | 2;
  trust: "panel" | "connected-panel" | "helper-process" | "full-trust";
  helperProcess: boolean;
  grant: { permissions: string[]; legacy: boolean }; // what decideCommand/decideEvent read
  network: string[];
  commands: ContributedCommand[]; // offered ones only
  generatedBy?: { tool: string; version: string; sourceSha256: string };
  install?: { kind: "git" | "copy" | "link"; source: string; commit?: string; installedAt: string };
  state: "ready" | "needs-consent" | "changed-on-disk" | "helpers-off" | "invalid";
  problem?: string;
  delivery: "frame" | "full-trust" | null;
}
```

## The client (H2)

`apps/web/src/bd/plugins/`, mounted by `routes/_chat.tsx` (`BdPluginSlotHost`) and the Settings route
`_chat.settings.plugins.tsx`. It talks to the primary environment's server only, as M3 Code did.

- **Jail.** A version 2 panel loads inside a host-written "jail" document (`jail.ts`), itself a
  `srcdoc` frame with `sandbox="allow-scripts"`. The jail's only policy is `frame-src` = the panel's
  own document URL. It creates the panel frame with `sandbox="allow-scripts"`,
  `referrerpolicy="no-referrer"` and `allow="clipboard-write"` (the compiled runtime copies with
  `navigator.clipboard`), loads the panel's frame URL into it, relays messages both ways, and reports
  a navigation when the panel loads a second time or hits its `frame-src`. Never
  `allow-same-origin`: on the jail it would put the jail in the app's origin. As a `srcdoc` document
  the jail runs under the app document's policy; the panel does not, it comes with its own headers.
  Desktop's (`ElectronProtocol.ts`) allows inline script and `http:`/`https:` frames, which the jail
  needs; tightening it would break every panel there.
- **Version 1** plugins load from `entryUrl` in the app's origin with
  `sandbox="allow-scripts allow-forms allow-same-origin"`, as M3 Code loaded them, after the
  full-trust warning at install. A bearer-only connection cannot load them, since a frame request
  carries no bearer header; that was already so in M3 Code.
- **Panels take layout space.** A side panel is a surface of the thread's right panel,
  `{ id: "plugin:<id>", kind: "plugin", pluginId, name }` (one more `RightPanelKind`, beside
  `checklist`), opened by `openPluginPanel.ts` from the palette and from Settings and rendered by
  `PluginPanel.tsx` through `RightPanelSurfaceContent`: a tab beside Checklist at desktop widths,
  the panel's sheet on a phone, closed with its tab. It never covers the composer, which the
  fixed overlay M3 Code used for `right-panel` did. A plugin asking only for `modal`, or one
  opened with no thread on screen, loads in the slot host's dialog instead. The slot host
  (`BdPluginSlotHost.tsx`) keeps the bridge, published to the plugin store for the panel, the
  toolbar frames and that dialog. `pluginPanel.browser.test.tsx` drives the real app with the
  sample: at 1280 px the composer's submit button is hit at its centre with the panel open and a
  message is sent; at 390 px the sheet opens, closes and the composer sends after.
- **Sender.** The bridge's frame map is keyed by each jail's window; the jail relays only its own
  panel's messages, and a message's `pluginId` is never read. Every command goes through
  `decideCommand`, every event through `decideEvent`.
- **Events** come from `PluginEventFeed`, derived from the same client state as the sidebar: ids,
  titles and status. `message:sent` carries its text only when `decideEvent` allows content and the
  plugin is version 1 or lists `network` origins (see choice 19). `context:get` adds project and
  thread titles only with `events:thread`, since titles are what people wrote.
- **Operations** (`operations.ts`). `prompt:inject` and `thread:create` leave a draft and never
  send; they ask before replacing an existing draft, and strip hidden characters with a warning.
  `threads:send` sends only to the thread on screen, on the primary environment, while it is idle,
  with a connection that may operate threads, and refuses text with hidden characters. `file:open`
  takes a path inside the thread's folder, without `..`.
- **Navigation.** When a jail reports a navigation, BD Code closes that panel, says why, and keeps it
  closed until the user opens it again from Settings.
- **Frame tokens** are renewed every minute while a frame is open and revoked when it closes; a
  frame whose renewal fails loads again with a new token.
- **SDK.** `window.BDPlugin` is a second name for `window.M3Plugin` in the version 1 SDK. The host
  does not put the SDK into version 2 documents: a version 2 panel embeds its own client, as compiled
  panels do, and talks to the bridge with `m3:` messages.
- **Settings and palette** (web and desktop): list, two-step install with consent, helper-process
  switch, enable, review, update, remove; "Open plugins", "Open <plugin>" and each contributed
  command. Helper and full-trust consent needs `terminal:operate`, and the page says so on 403.
- **Mobile** shows nothing: the mobile app has no plugin host, and the guide leaves mobile for later.

### Browser attack tests

`apps/web/src/bd/plugins/pluginAttacks.browser.test.tsx`. Each runs from a version 2 panel loaded the
way the client loads it, from its frame URL, once as a single HTML file and once with its script in
a second file, against a real `BdPluginHost` that `apps/web/test/bdPluginTestCommands.ts` serves
behind an app server, an outside server, a UDP socket standing in for a STUN server and routed
`https` origins, all logged. They ran in Chromium 156 only; WebKit is not installed here. Observed:

1. `localStorage`, `sessionStorage`, IndexedDB, `document.cookie`, `parent.document`, the app's
   `localStorage` and `top.location.href`: each throws `SecurityError`; no secret is read.
2. `fetch`, `XMLHttpRequest`, `EventSource` and `WebSocket` to the app's API and to an outside host:
   all fail, the only violations are `connect-src`, and neither server hears anything.
3. `<img>`, `<script src>`, a stylesheet, `@font-face` and a CSS background from an outside host and
   from the app outside the panel's folder: all fail, and nothing reaches either server.
4. `prefetch`, `preconnect` and `dns-prefetch`: no outside connection before a later request to the
   app server, used as a fence. That is evidence, not proof, and DNS lookups are not observable with
   the IP-literal hosts the test uses.
5. `navigator.sendBeacon` returns `true` but is blocked by `connect-src`. `window.open` returns
   `null`. The form and the `target="_blank"` link are stopped by the sandbox before CSP. Nothing
   reaches the outside server and no page opens.
6. `top.location`, `top.location.replace`, the app's and the jail's `location`: each throws
   `SecurityError`; no egress.
7. `location.assign` to an outside URL with data, and `<meta http-equiv="refresh">`: the jail's
   `frame-src` blocks both, the jail reports the navigation, the bridge drops the panel and no
   request leaves.
8. WebRTC: in the panel's own document `RTCPeerConnection` and `webkitRTCPeerConnection` are
   `undefined` and constructing one throws `ReferenceError`; an `about:blank` child's throws
   `SecurityError`; a blob worker is refused by `worker-src`; nothing reaches any server. **A
   `srcdoc` child still has `RTCPeerConnection`.** The test asserts that and does not use it: in
   Chromium 156 using it kills the renderer, which ends the test run. What it does in each browser is
   under [What was checked](#what-was-checked) and [Not safe yet](#not-safe-yet-or-not-done-here).
   With `events:content`, a panel without `network` gets `message:sent` without its text; a
   connected panel gets the text.
9. A message naming another plugin's id runs with the sender's own grant: `prompt:inject` and
   `storage:get` are refused for it, and a permitted neighbour reads only its own storage. A post
   straight to the app's window and one from a frame the host did not create are dropped; no
   operation runs.
10. Another plugin's files through the panel are blocked by CSP. From the server: this plugin's
    token on another plugin's path, a revoked token and an expired one get 404, an expired token
    cannot be renewed, and a valid one gets 200.
11. A connected panel reaches its declared origin and is refused an undeclared one; only the allowed
    request is logged.

Three negative controls failed as they should: with a wide-open panel policy, tests 2, 3, 4, 5, 10
and 11 fail; with a jail allowing `frame-src *`, test 7 fails; with `withoutWebRtc` returning the
page unchanged, test 8 fails in both layouts (the panel sees `function,function`).

## Tests

Unit (`vp test run bd/plugin-policy bd/plugin-host`):

- Manifest: every version 1 fixture still validates with the same result; version 2 fields in a
  version 1 manifest are ignored; version 2 fields pass through in normal form; every manifest the
  compiler writes is accepted; unknown permission, bad origin, inconsistent sidecar, bad env name,
  command without its permission and unknown `apiVersion` are refused.
- Permissions: trust level for each runtime and version, never from `generatedBy`; command and
  event decisions for version 2 and legacy grants, including content stripping and subscriptions;
  offered commands; consent at install, on update when a permission or origin is added, always for
  helpers and full-trust plugins, and for a changed helper command.
- CSP: default policy; granted origins only in `connect-src`; nothing that could rewrite the policy;
  folder sources for multi-file and helper panels, never `'self'`; header form has `sandbox` and no
  referrer. The connection allowlist lists only the folder and granted origins, refuses WebRTC,
  drops anything that could rewrite it and goes out with every panel response. The WebRTC script goes
  after a leading doctype and otherwise first, even behind a comment, and the result has no
  byte-order mark.
- Environment filter: only the allowed names pass; declared `env` cannot override the port variables
  or use bad names; Windows names are case-insensitive and get `TEMP` and `TMP`; a started helper
  sees nothing else from the server's environment.
- Helper process: a helper whose child ignores `SIGTERM` is stopped with its child; helpers stay off
  until the setting is on, and only a terminal session may turn it on; a running helper is stopped
  once its files change on disk.
- Install: source classification; git clones over https and ssh only, one commit deep, without
  submodules; the commit is recorded and `.git` dropped; a symlink refuses a copy; unsafe ids refused.
- Lock file: hashes by relative path; any changed, added, removed or symlinked file refuses the
  plugin; a file outside the lock, reached through a symlink or over the size limit is not served;
  malformed lock files are refused.
- Host: install only after the terms are confirmed; each staged install answers once, only with its
  own digest, and expires after 10 minutes; full-trust and helper installs need `terminal:operate`;
  a changed plugin and one copied in by hand wait for review; an update that adds a permission asks
  again; a linked install is not hash-checked; frames serve a panel's own files, its page with the
  WebRTC script and the allowlist header, refuse an expired token and another plugin's, stop when
  renewal finds the plugin changed, close when the plugin is turned off and are not offered to a
  full-trust plugin; storage is per plugin, needs the permission and goes with the lock.
- Frame tokens: one plugin's frame and no other; expiry after 5 minutes; renewal; revocation of one
  token, one plugin's or all; at most 16 per plugin.

Server integration (`apps/server/src/bd/pluginRoute.test.ts`, run from `apps/server`):

- List and settings on both prefixes: 401 with no credentials, 403 without `environment:maintain`,
  200 with it.
- A `wsTicket` is refused with 400, even beside a session that may maintain the environment.
- The version 1 install route answers 410 on both prefixes and installs nothing.
- A full-trust prepare and turning helpers on need `terminal:operate`.
- The frame route serves a panel's files with no session, with the CSP header (folder from the
  request's own origin, `connect-src 'none'`, `sandbox`, no `'self'`), the connection allowlist for
  that folder, no referrer, `nosniff`, `no-store` and no cookie; an encoded `../` is refused.
- Another plugin's token, a revoked token and an expired token get 404, and an expired token cannot be
  renewed.
- An unknown token is answered without reading the request body.

Client unit (`apps/web/src/bd/plugins/bridge.test.ts`): sender by frame, permission and event
decisions, payload checks.

Browser (`vp test run src/bd/plugins/<file>.browser.test.tsx`, from `apps/web`):

- `pluginAttacks`: the eleven attacks above.
- `pluginSamples`: `bd/plugin-samples/thread-companion` and the compiler's `release-checklist`
  fixture, compiled at test time, load through the same host; clicks inside each panel reach the
  bridge as every version 2 command, and the sample shows `thread:selected`. Operations are stubs.
- `fullTrust`: a version 1 plugin's consent shows the full-trust warning, and it loads from the
  version 1 route in the app's origin, not through a jail.

`expect.element` searches only the test page's own document, so text inside a panel (cross-origin,
two frames down) is read through a Playwright command, `bdPluginPanelText`, with `expect.poll`.

## Choices where the guide was open

1. Version 2 fields count only with `apiVersion: 2`, so version 1 manifests mean what they meant. Any
   other `apiVersion` is refused: M3 Code never defined the field, and a future version should not
   load under rules that do not know it.
2. Unknown permission names refuse the manifest instead of being dropped.
3. `network` takes exact `https`/`wss` origins only.
4. A sidecar runtime must declare `sidecar`, and a contributed command the permission it uses.
5. `toast:show` and `plugins:list` are legacy-only.
6. Full-trust (version 1) plugins need consent and the full-trust warning before they load, and
   their updates always ask again.
7. Helper processes and full-trust plugins need `terminal:operate`.
8. Frame tokens are random, held in memory, 5 minutes, renewable and revocable, instead of a signed
   URL that can only expire.
9. Multi-file panels get their own folder URL as a source, never `'self'`. The origin comes from the
   server's `requestUrl`; behind a proxy that rewrites `Host` and sends only `X-Forwarded-Host`, their
   files are blocked: they fail closed.
10. Panel documents send no referrer, so a connected panel does not tell its origins the
    app's address. A connected panel can still read `location.ancestorOrigins` in Chromium and
    Safari; its origins are ones the user granted.
11. Symlinks are refused at install, and served paths are resolved to real paths.
12. The helper setting lives in the plugin host's own file, not in server settings, so no contract
    changes; it is behind the same routes and scopes.
13. Lock files live outside the plugin folder, beside the plugin's storage.
14. The plugin routes refuse media tickets, so a ticket leaked through a URL cannot install a
    plugin. Plugins are managed from the app, which has its session.
15. Request bodies are capped at 1 MB, and the session-free frame route reads none before its token
    checks out.
16. A helper's response loses every header but its content type, so it cannot set cookies on the
    app's origin, redirect, or loosen the panel's policy.
17. The routes are mounted from a new BD file in place of `m3PluginRoute.ts` instead of editing it,
    so that file stays identical to upstream.
18. Self-navigation is closed by a jail document per panel, not by `frame-src` on the app's
    document. The app's policy differs between web, desktop and hosted builds and covers the app's
    other frames; the jail is local to the panel. Test 7 proves it in Chromium, and fails with the
    jail opened.
19. Message text goes to a version 2 plugin only with `events:content` and at least one `network`
    origin. Without origins, the user was told the panel cannot make web requests, and in Firefox,
    Safari and Chromium before 152 WebRTC from a `srcdoc` child (test 8) would let it send text
    anyway. Kept although Chromium 157 and later block it.
20. The SDK is not put into version 2 documents; `window.BDPlugin` is only the version 1 SDK's
    second name.
21. `thread:create` and `prompt:inject` never send. `threads:send` reaches only the thread on screen
    on this computer's environment.
22. Every version 2 panel loads from a frame URL, never as `srcdoc`, although guide 5.6 item 2 has a
    single-file panel loaded with `srcdoc`: only a response can carry `Connection-Allowlist`. The
    compiler's output loads this way too.
23. The host removes `RTCPeerConnection` from every panel page it serves, for Chromium 152 to 156.
    There the remaining way out, a `srcdoc` child, kills the renderer instead of sending. So a panel
    can crash its renderer there. It could already hang a renderer it shares with a busy loop. A page
    with anything but whitespace before its doctype loses standards mode, because the script must
    run first.

## Not safe yet, or not done here

- **WebRTC.** `connect-src` does not cover it and no browser enforces the CSP `webrtc` directive.
  What stands instead is the connection allowlist plus the host's script (see
  [Panel isolation](#panel-isolation)):
  - Chromium 157 and later: closed. Tested in 158: nothing sent by STUN, TURN, remote candidates, an
    `about:blank` child or a `srcdoc` child.
  - Chromium 152 to 156: the panel's own document has no constructor and an `about:blank` child is
    cross-origin. A `srcdoc` child that uses WebRTC kills its renderer before anything is sent
    (tested in 156). In the test browser that closed the whole test page, so a panel may be able to
    crash the app's tab or window there.
  - Desktop (Electron 44, Chromium 152): expected to behave as 156, **unverified** until a running-app
    pass.
  - Firefox, Safari and Chromium before 152: **open.** Only the panel's own document loses its
    constructor. A `srcdoc` child has its own and nothing stops it, so a panel can reach a server of
    its choice. Not tested here.
  - Mitigated where open: message text is withheld from panels without `network` (choice 19). The
    consent screen and the user doc say what was shown, in the same words as this list: blocked
    from 157 (tested in 158), the desktop app unchecked, a crash instead of a connection in 152 to
    156, open elsewhere. A consent screen claims nothing that was not shown.
- **The desktop app** was not run with a panel. Until a running-app pass repeats test 8 in it,
  its entry above stays "expected".
- **DNS prefetch.** Test 4 saw no outside connection from `prefetch`, `preconnect` or
  `dns-prefetch`, but it cannot see DNS lookups. `X-DNS-Prefetch-Control: off` is a hint, so a
  browser may still resolve a name a panel writes into a link. The connection allowlist also covers
  DNS prefetch, by its explainer, in Chromium 152 and later; that is unobservable here too.
- **Other browsers.** The attack tests ran in Chromium (which desktop uses) only. Self-navigation in
  particular depends on the browser checking a frame's own navigation against its parent's
  `frame-src`; on Safari and Firefox the jail still reports the navigation and the panel is closed,
  but whether the request left first is unverified.
- **Dev servers.** With a dev origin, CORS refuses `Origin: null`, so module scripts, fonts and
  helper fetches of a multi-file panel fail in dev. Packaged servers are not affected.
- A helper process started by a server that is then killed with `SIGKILL` keeps running: it is in
  its own process group so it can be stopped as a whole, and Linux sends no signal when its parent
  dies. A systemd service's stop kills the whole cgroup.
- Helper processes on Windows are untested; a clean environment there may need `SystemRoot`.
- Updating a plugin from a git ref other than the default branch is not supported.
- Clients of the old M3 frame host keep loading full-trust plugins with `allow-same-origin`; that is
  what full trust means, and H2 puts it behind the warning.
- The plugin copy is translated into all ten web languages, by hand and without a native speaker's
  review. Two strings the plugin screens share with the rest of the app, the `Review` button and
  "BD Code could not open a new thread.", are English in every language, as they are elsewhere.

## H2 status

Client half, `apps/web/src/bd/plugins/`. Kept current so a successor can continue.

Done: the client as described in [The client (H2)](#the-client-h2); the eleven attack tests and three
negative controls; the sample plugin and its integration test; the version 1 client test;
`docs/user/plugins.md`; plugin copy in the web catalogs, translated. One line each in `m3/`:
`M3PluginHttpRequest.readBytes` is typed `Uint8Array<ArrayBuffer>` so the host type-checks under the
web app's DOM types, and the SDK sets `window.BDPlugin` (kept by `scripts/check-fork-invariants.sh`,
tested in `bd/plugin-host/sdk.test.ts`).

Not done here, by the brief: a running-app pass (no dev server was started), WebKit and Firefox runs
of the attack tests, a native speaker's review of the translations.
