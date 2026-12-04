# Plugin host version 2: server and isolation

Implementation guide: section 5, read it first. This spec fixes what the server half (workstream H1)
builds and what the client half (H2) builds on. Where the guide left a choice, the more restrictive
option was taken; each one is listed under [Choices](#choices-where-the-guide-was-open).

## What was checked

The guide asks for some things to be checked before designing. Findings, at commit `51ff30a`:

- **`authenticateMediaRequest`** (`apps/server/src/auth/http.ts`) calls
  `EnvironmentAuth.authenticateWebSocketUpgrade(request, "media")`. That accepts either a `wsTicket`
  query parameter or, failing that, the ordinary bearer header or session cookie. A `wsTicket` is an
  HMAC-signed token naming a session, valid for 5 minutes, bound to its audience (`media`) but not to
  a proof key, and it carries **all of the session's scopes**. Media tickets are reused across
  several requests by design. A cookie is accepted only when the request has no `Origin`, is
  `sec-fetch-site: same-origin`, or comes from the app's own host; `Origin: null` is refused.
  **Consequence:** a media ticket placed in a frame's URL would be readable by the plugin
  (`location.href`) and would let it call every media route, including plugin install, which runs
  code. So the frame path carries no ticket and its route never calls `authenticateMediaRequest`.
- **Session cookie** (`sessionCookieOptions`): `httpOnly`, `SameSite=Lax`. A frame without
  `allow-same-origin` has an opaque origin, so its requests are cross-site and the cookie is not sent;
  its `fetch` sends `Origin: null`, which the cookie check refuses anyway.
- **The app's own CSP** (`SPA_FRAME_HEADERS` in `apps/server/src/http.ts`) is only
  `frame-ancestors 'none'`. A `srcdoc` frame inherits its parent's policy, so nothing inherited blocks
  a panel's inline script. If the app ever adds `script-src`, `srcdoc` panels break and must be
  rechecked.
- **Precedent for untrusted HTML.** `assetResponseHeaders` already serves agent HTML from the app's
  origin with `Content-Security-Policy: sandbox allow-scripts ...`, which forces an opaque origin even
  when the document is opened at the top level. Signed asset URLs (`AssetSigner`) last one hour.
- **The version 1 static route follows symlinks.** `resolveStaticAsset` checks the path lexically and
  then reads it, so a symlink inside a plugin (a git repository may contain one) serves any file the
  server can read. Version 2 resolves real paths and refuses symlinks at install.
- **`environment:maintain` is narrower than a shell.** It can be granted without `terminal:operate`.
  Version 1 lets a maintain-only session install a sidecar, which runs a program as the server's user.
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
  more than 200 MB, a missing or invalid `plugin.json`.
- **Lock file** at `<data folder>/userdata/plugins/<id>/lock.json`, outside the plugin folder:
  `{ lockVersion: 1, pluginId, install: { kind, source, commit?, installedAt }, files?, consent }`.
  `files` maps each relative path to the SHA-256 of its bytes; a linked install has none.
- **Verification** runs whenever the host lists or loads a plugin. Any added, removed, changed or
  symlinked file refuses the plugin with `changed-on-disk`. Hashes are cached per file against its
  size, modification and change times and inode; a same-user edit that restores all of them is the
  same-OS-user attacker `SECURITY.md` puts out of scope.
- **Review** (`prepare { review: id }`) consents to a plugin's current files in place. It is the way
  out of `changed-on-disk` and `needs-consent`, and the way to adopt a plugin copied in by hand.
- **Update** (`prepare { update: id }`) fetches the recorded source again: a fresh clone for git,
  a fresh copy for a folder. The response shows the new commit. Linked installs are reviewed instead.
- Uninstall also removes `<data folder>/userdata/plugins/<id>/` (lock and storage).
- `POST /api/m3-plugins/install`, the version 1 install with no consent, is refused.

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
  the whole app origin.
- A helper process's page also gets its own folder URL in `connect-src`, which is how it reaches its
  helper.
- The header form adds `sandbox allow-scripts`, so the document has an opaque origin even when it is
  opened outside a frame.

**Delivery.** `delivery` in the list says how H2 loads each panel:

- `srcdoc`: the plugin folder holds only `plugin.json`, the entry and text files (`*.md`, `*.txt`,
  `LICENSE*`). H2 fetches `GET /api/bd-plugins/srcdoc/<id>` and sets the returned text as the frame's
  `srcdoc`. The server puts `<!doctype html>`, the CSP `<meta>` and `<meta name="referrer"
  content="no-referrer">` before the plugin's own text, so the policy is in force before any of it is
  parsed. The compiler's output always takes this path.
- `frame`: H2 mints a frame URL with `POST /api/bd-plugins/frame` and sets it as the frame's `src`.
- `full-trust`: version 1 only; the record's `entryUrl` is the version 1 same-origin URL.
- `null`: the plugin may not load. `state` and `problem` say why. `entryUrl` is `null` for every plugin
  that is not full-trust, so M3 Code's frame host cannot load a version 2 plugin in the app's origin.

**Frame tokens.** 32 random bytes, kept in server memory, each for one plugin. A token lives 5
minutes; H2 renews it every minute while the frame is open and revokes it when the frame closes.
Disabling, removing, updating or reloading a plugin revokes its tokens, and a restart revokes all.
`GET /api/bd-plugin-frames/<id>/<token>/<path>` needs no session and ignores any it is sent. A token
for another plugin, an expired token or an unknown one gets 404. Every response carries the CSP
header with `sandbox`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and
`Cache-Control: no-store`, and nothing from the helper process except its content type and body.
Paths are resolved to real paths and must stay inside the plugin folder.

## Helper processes

`bd/plugin-host/helperProcess.ts`.

- Off by default: `<data folder>/userdata/bd-plugin-host.json`, `{ "helperProcesses": false }`. While
  off, no helper process starts, version 1 sidecars included, and the plugin's `state` is
  `helpers-off`.
- Environment: `PATH`, `HOME`, `LANG`, the temp folder (`TMPDIR`, or `TEMP` and `TMP` on Windows),
  then the plugin's declared `env`, then `PORT`, `M3_PLUGIN_PORT`, `M3_PLUGIN_ID` and
  `M3_PLUGIN_DIR`, which the declared `env` cannot override. Nothing else from the server.
- Started in its own process group. Stopping sends `SIGTERM` to the group, then `SIGKILL` to the
  group after 3 seconds if the leader is still alive. On Windows, `taskkill /T /F`.

## Routes

`/api/bd-plugins` and `/api/bd-plugins/*` are the same handler as `/api/m3-plugins` and
`/api/m3-plugins/*`, with the same authentication (`environment:maintain`). New routes:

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
| `GET /api/bd-plugin-frames/<id>/<token>/<path>` | a frame's files, or its helper's responses; no session         |

The version 1 `static` and `sidecar` routes serve full-trust plugins only.

The `bd` block on each listed plugin:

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

- Frames for version 2 plugins: `sandbox="allow-scripts"`, no `allow-same-origin`,
  `referrerpolicy="no-referrer"`. The compiled runtime copies with `navigator.clipboard`, which an
  opaque frame needs `allow="clipboard-write"` for.
- Identify the sender by `event.source` against the frame map; take permissions from `bd.grant` and
  ask `decideCommand` and `decideEvent`. Storage goes through the storage routes, which check again.
- Renew frame tokens while a frame is open and revoke them when it closes; remount on expiry.
- The consent screen shows `terms` from `prepare` and sends `termsDigest` to `confirm`. A full-trust
  plugin shows the full-trust warning; a helper process shows "This plugin runs a program on this
  machine with your user rights."
- The plugin manager's install button must move to `prepare`/`confirm`; the version 1 install route
  now refuses.

## Tests

Unit (`vp test run bd/plugin-policy bd/plugin-host`):

- Manifest: every version 1 fixture still validates with the same result; version 2 fields pass
  through; unknown permission, bad origin, inconsistent sidecar, command without its permission and
  unknown `apiVersion` are refused; version 2 fields in a version 1 manifest are ignored.
- Permissions: trust level for each runtime and version; command and event decisions for version 2
  and legacy grants, including content stripping; consent needed or not on update.
- CSP: default policy; granted origins only in `connect-src`; folder sources for multi-file and
  helper panels; header form has `sandbox`; no `'self'`; `srcdoc` preamble comes first.
- Environment filter: only the allowed names pass, declared `env` cannot override port variables,
  secrets in the server's environment do not pass.
- Helper process: a helper that starts a child is stopped with its child.
- Lock file: install writes hashes; a changed, added, removed or symlinked file refuses the plugin;
  review restores it; a linked install is not hash-checked.
- Frame tokens: expiry, renewal, revocation, and a token for one plugin refused for another.

Server integration (`apps/server/src/bdPluginRoute.test.ts`): the `/api/bd-plugins` alias needs the
same credentials as `/api/m3-plugins`; the frame route serves without a session and with its
headers; an expired token and another plugin's token get 404; the version 1 install route refuses;
helper and full-trust installs need `terminal:operate`.

Browser attack tests belong to H2; see the H1 report for what they must try.

## Choices where the guide was open

1. Version 2 fields count only with `apiVersion: 2`, so version 1 manifests mean what they meant.
2. Unknown permission names refuse the manifest instead of being dropped.
3. `network` takes exact `https`/`wss` origins only.
4. A sidecar runtime must declare `sidecar`, and a contributed command the permission it uses.
5. `toast:show` and `plugins:list` are legacy-only.
6. Full-trust (version 1) plugins need consent and the full-trust warning before they load, and
   their updates always ask again.
7. Helper processes and full-trust plugins need `terminal:operate`.
8. Frame tokens are random, held in memory, 5 minutes, renewable and revocable, instead of a signed
   URL that can only expire.
9. Multi-file panels get their own folder URL as a source, never `'self'`. Behind a proxy that
   rewrites `Host` without `X-Forwarded-Host`, their files are blocked: they fail closed.
10. `srcdoc` and frame documents send no referrer, so a connected panel does not tell its origins the
    app's address. A connected panel can still read `location.ancestorOrigins` in Chromium and
    Safari; its origins are ones the user granted.
11. Symlinks are refused at install, and served paths are resolved to real paths.
12. The helper setting lives in the plugin host's own file, not in server settings, so no contract
    changes; it is behind the same routes and scopes.
13. Lock files live outside the plugin folder, beside the plugin's storage.

## Not safe yet, or not done here

- A helper process started by a server that is then killed with `SIGKILL` keeps running: it is in
  its own process group so it can be stopped as a whole, and Linux sends no signal when its parent
  dies. A systemd service's stop kills the whole cgroup.
- Helper processes on Windows are untested; a clean environment there may need `SystemRoot`.
- Updating a plugin from a git ref other than the default branch is not supported.
- Clients of the old M3 frame host keep loading full-trust plugins with `allow-same-origin`; that is
  what full trust means, and H2 puts it behind the warning.
