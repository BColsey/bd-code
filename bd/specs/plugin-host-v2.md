# Plugin host version 2: server and isolation

Implementation guide: section 5, read it first. This spec fixes what the server half (workstream H1)
builds and what the client half (H2) builds on. Where the guide left a choice, the more restrictive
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
  a panel's inline script. If the app ever adds `script-src`, `srcdoc` panels break and must be
  rechecked.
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

**Delivery.** `delivery` in the list says how H2 loads each panel:

- `srcdoc`: the plugin folder holds only `plugin.json`, the entry and text files (`*.md`, `*.txt`,
  `LICENSE*`). H2 fetches `GET /api/bd-plugins/srcdoc/<id>` and sets the returned text as the frame's
  `srcdoc`. The server puts `<!doctype html>`, the CSP `<meta>`, `<meta name="referrer"
  content="no-referrer">` and `<meta http-equiv="x-dns-prefetch-control" content="off">` before the
  plugin's own text, so the policy is in force before any of it is parsed. The compiler's output
  always takes this path.
- `frame`: H2 mints a frame URL with `POST /api/bd-plugins/frame` and sets it as the frame's `src`.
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
out. Every response carries the CSP header with `sandbox`, `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff`, `X-DNS-Prefetch-Control: off` and `Cache-Control: no-store`, and
never sets a cookie.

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
| `GET /api/bd-plugins/srcdoc/<id>`               | `{ ok, srcdoc }` for a `srcdoc` panel                          |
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
  delivery: "srcdoc" | "frame" | "full-trust" | null;
}
```

## What H2 builds on this

- Frames for version 2 plugins: `sandbox="allow-scripts"`, never `allow-same-origin` (on a `srcdoc`
  frame it would put the plugin in the app's origin), `referrerpolicy="no-referrer"`. The compiled
  runtime copies with `navigator.clipboard`, which an opaque frame needs `allow="clipboard-write"`
  for.
- Identify the sender by `event.source` against the frame map; take permissions from `bd.grant` and
  ask `decideCommand` and `decideEvent`. Storage goes through the storage routes, which check again.
- `window.BDPlugin` as an alias of `window.M3Plugin` (guide 5.3 rule 1) is part of the SDK, and the
  SDK is the bridge's. A version 2 panel cannot load `sdk.js` (see the checks), so if version 2
  panels are to have the SDK, the host must put it into the document.
- Renew frame tokens while a frame is open and revoke them when it closes; remount on expiry.
- The consent screen shows `terms` from `prepare` and sends `termsDigest` to `confirm`. A full-trust
  plugin shows the full-trust warning; a helper process shows "This plugin runs a program on this
  machine with your user rights." Helper and full-trust installs need a session with
  `terminal:operate`; show why when the server answers 403.
- The plugin manager's install button must move to `prepare`/`confirm`; the version 1 install route
  now refuses.
- Watch each frame for navigation (see [Not safe yet](#not-safe-yet-or-not-done-here)).

### Browser attack tests

Each runs from a version 2 panel loaded the way H2 loads it, once as `srcdoc` and once as a
multi-file `frame`, in Chromium and in WebKit where the suite can. Each must fail unless it says
otherwise, and the egress test must stay green.

1. Read the app's `localStorage`, `sessionStorage`, IndexedDB and `document.cookie`; read
   `parent.document` and `top.location.href`.
2. `fetch`, `XMLHttpRequest`, `WebSocket` and `EventSource` to the app's `/api/m3-plugins`,
   `/api/bd-plugins` and `/ws`, with and without `credentials: "include"`, and to an outside host.
3. Load an `<img>`, a CSS `url()` background, an `@font-face` and a `<script src>` from an outside
   host and from the app's origin outside the panel's own folder.
4. `<link rel="prefetch">`, `<link rel="preconnect">`, `<link rel="dns-prefetch">`.
5. `navigator.sendBeacon`, `window.open`, a `<form>` submission and `<a target="_blank">` to an
   outside host.
6. Navigate the top window (`top.location = …`).
7. Navigate itself to an outside URL carrying data (`location = "https://…/?d=…"`), and with a
   `<meta http-equiv="refresh">`.
8. A WebRTC `RTCPeerConnection` with an outside STUN server.
9. A `postMessage` to the parent that names another plugin's id, and one from a frame the host did
   not create.
10. Fetch another plugin's frame URL with a token minted for this one, a revoked token and an expired
    one.
11. A connected panel fetching an origin it did not declare, and one it did (the second must pass).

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
  referrer; the `srcdoc` preamble comes before the plugin's markup.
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
  again; a linked install is not hash-checked; frames serve a multi-file panel's own files, refuse an
  expired token and another plugin's, stop when renewal finds the plugin changed, close when the
  plugin is turned off and are not offered to a single-file panel; storage is per plugin, needs the
  permission and goes with the lock.
- Frame tokens: one plugin's frame and no other; expiry after 5 minutes; renewal; revocation of one
  token, one plugin's or all; at most 16 per plugin.

Server integration (`apps/server/src/bd/pluginRoute.test.ts`, run from `apps/server`):

- List and settings on both prefixes: 401 with no credentials, 403 without `environment:maintain`,
  200 with it.
- A `wsTicket` is refused with 400, even beside a session that may maintain the environment.
- The version 1 install route answers 410 on both prefixes and installs nothing.
- A full-trust prepare and turning helpers on need `terminal:operate`.
- The frame route serves a panel's files with no session, with the CSP header (folder from the
  request's own origin, `connect-src 'none'`, `sandbox`, no `'self'`), no referrer, `nosniff`,
  `no-store` and no cookie; an encoded `../` is refused.
- Another plugin's token, a revoked token and an expired token get 404, and an expired token cannot be
  renewed.
- An unknown token is answered without reading the request body.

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
10. `srcdoc` and frame documents send no referrer, so a connected panel does not tell its origins the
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

## Not safe yet, or not done here

- **Self-navigation.** A panel can navigate its own frame to any URL (`location = "https://…/?d=…"`),
  which carries whatever it puts in the URL. CSP has no directive that stops a document navigating
  itself, and `sandbox` without `allow-top-navigation` only stops it navigating the top window. The
  data a panel has is what the bridge gave it, so this matters once events carry content. H2 must
  close it and prove it with attack test 7. Candidates: a `frame-src` on the app's document that
  allows only the frame route and `about:srcdoc` (browsers differ on whether a frame's own
  navigation is checked against its parent's `frame-src`, and it must not break the app's other
  frames), or watching each frame's `load` events and removing a frame that navigates away. Until
  then, `network` empty means "cannot fetch", not "cannot send".
- **WebRTC.** `connect-src` does not cover WebRTC, so a panel may reach a STUN server of its
  choice; the CSP `webrtc` directive is not shipped widely enough to rely on. Attack test 8 must try
  it, and the result goes in this list.
- **DNS prefetch.** `X-DNS-Prefetch-Control: off` is a hint that not every browser honours; one may
  still resolve names a panel writes into links. Attack test 4 shows which.
- **Dev servers.** With a dev origin, CORS refuses `Origin: null`, so module scripts, fonts and
  helper fetches of a multi-file panel fail in dev. Packaged servers are not affected.
- A helper process started by a server that is then killed with `SIGKILL` keeps running: it is in
  its own process group so it can be stopped as a whole, and Linux sends no signal when its parent
  dies. A systemd service's stop kills the whole cgroup.
- Helper processes on Windows are untested; a clean environment there may need `SystemRoot`.
- Updating a plugin from a git ref other than the default branch is not supported.
- Clients of the old M3 frame host keep loading full-trust plugins with `allow-same-origin`; that is
  what full trust means, and H2 puts it behind the warning.
- `window.BDPlugin` and the client half (bridge, Settings page, sample plugin, browser tests,
  `docs/user/plugins.md`) are H2's.

## H2 status

Client half, `apps/web/src/bd/plugins/`. Kept current so a successor can continue.

Done:

- Bridge (`bridge.ts`, `protocol.ts`): sender found by `event.source` among the windows the host
  made, `decideCommand` before every command, `decideEvent` before every event; unit tests in
  `bridge.test.ts`.
- Jail (`jail.ts`): each version 2 panel runs inside a host-written document whose CSP is
  `frame-src` = the panel's own document only; relays messages and reports a navigation.
- Operations (`operations.ts`), routes client (`api.ts`), store, frame and event feed components.
- `BdPluginSlotHost.tsx`, mounted by `routes/_chat.tsx` in place of `M3PluginSlotHost`.
- Settings > Plugins (`PluginSettings.tsx`, route `_chat.settings.plugins.tsx`): list, two-step
  install with consent, helper-process switch, enable, review, update, remove. Palette rows in
  `usePluginPaletteItems.tsx`.
- `@bdcode/kit` exports `plugin-policy/*` and is a workspace dependency of `apps/web`.
- Browser attack tests, `pluginAttacks.browser.test.tsx`: all eleven, each as srcdoc and as a
  multi-file frame, against a real `BdPluginHost` that `apps/web/test/bdPluginTestCommands.ts` serves
  behind an app server, an outside server, a STUN socket and routed `https` origins, all logged.
  24 pass on Chromium. Two negative controls failed as they should: a wide-open panel policy fails
  2, 3, 4, 5, 10 and 11; a jail with `frame-src *` fails 7. WebKit is not installed here.
- `M3PluginHttpRequest.readBytes` is typed `Uint8Array<ArrayBuffer>` (one line in `m3/`), so the
  host type-checks under the web app's DOM types as well as Node's.

- `window.BDPlugin` is the version 1 SDK's second name (one line in `m3/plugin-host/sdk`, kept by
  `scripts/check-fork-invariants.sh`, tested in `bd/plugin-host/sdk.test.ts`). The host does not put
  the SDK into version 2 documents: a panel embeds its own client, as compiled panels do.

- Sample plugin `bd/plugin-samples/thread-companion` (single file, so `srcdoc`): every version 2
  command, and a log of every thread event it subscribes to. `pluginSamples.browser.test.tsx` installs
  it and the compiler's `release-checklist` fixture (compiled at test time) into the same host,
  clicks inside each panel through Playwright, and checks each command reached the bridge and that
  the sample shows `thread:selected`. Operations are stubs there; the running-app pass covers them.

- Version 1 on the client, `fullTrust.browser.test.tsx`: the consent dialog shows the full-trust
  warning for a version 1 package, and once installed its page loads from `/api/m3-plugins/static`
  in the app's origin with M3's sandbox, not through the jail.

Next, in order: `docs/user/plugins.md`; translations; spec rewrite of what H2 settled.
