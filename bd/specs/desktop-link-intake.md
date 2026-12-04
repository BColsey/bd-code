# Desktop: one app per data folder, and the links the OS hands it

Status: implemented 2026-12-04 (task K1 of [release 1](./release-1-cutover.md)). Owner review
pending: it sits beside pairing ([guide 11.1](./implementation-guide.md#111-rules-for-every-change)).

## 1. What was wrong

The base fork's commit `e946879c85` removed Clerk and deleted `apps/desktop/src/app/DesktopClerk.ts`.
Besides the sign-in bridge, that file held everything else the desktop main process did for an OS
hand-off, and nothing replaced it:

- The single-instance lock (`app.requestSingleInstanceLock()`), taken after `userData` is set.
- The `open-url` (macOS) and `second-instance` (Windows, Linux) listeners, with a hold queue for
  what arrives before the window exists.
- The scan of the command line that started the process, for a link on Windows and Linux.
- The `open-file` listener (macOS), which upstream used only to open web pages from disk.

On `bd/release-1` at `6dd9555916`: `DesktopWebLinks.receive` has no production caller,
`requestSingleInstanceLock` has none either, and no `open-url`/`second-instance` listener exists.
Every `bdcode://` link the OS hands the app is dropped, and two copies of the app run against one
profile. `docs/user/remote-access.md` already says the desktop app opens a printed `bdcode://pair`
link and asks before pairing; until this task it did not.

Also lost with that file, and **not** restored here: `DesktopUserData.clearStaleGpuCaches` (it
deletes cache folders under `userData`, which waits for the owner's review). Reported, not fixed.

## 2. What the OS can hand the app

| Platform | How a link arrives                                                                                                                                                                                                                                     | How a file arrives                                                          | Second launch                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------- |
| macOS    | `open-url`, for `bdcode`, `bdcode-dev` (`CFBundleURLTypes`), and for `http`/`https`, because the build lists the app as an alternate web-browser handler                                                                                               | `open-file`, for `.html`/`.xhtml` (`CFBundleDocumentTypes`) and a dock drop | From the command line only; Finder reuses the running app |
| Windows  | Nothing is registered today: `installer.nsh` and `buildConfig.win` write no protocol, and the app never calls `setAsDefaultProtocolClient` (upstream is the same). A link reaches the app only when something launches it with the link as an argument | `process.argv`                                                              | `second-instance`, guaranteed after `ready`               |
| Linux    | The deb's `.desktop` entry and the entry `DesktopLinuxUrlHandler` writes (`Exec=<launcher> %U`, `MimeType=x-scheme-handler/<scheme>`) make `xdg-open` launch the executable with the URL as an argument                                                | `process.argv`                                                              | `second-instance`, guaranteed after `ready`               |

Electron delivers `open-url` and `open-file` **before** `ready` on a cold launch and drops them if
no listener is attached yet. So the listeners are attached in the first synchronous turn of the
main process, before any effect can yield to the event loop, and hold what they get until the app
is ready. Upstream did the same, beside its Clerk bridge.

## 3. Rules

### R1. One app per data folder

- `userData` is set from `DesktopUserData.resolveUserDataPath` and the lock is asked for
  immediately after, in the same synchronous turn. Electron keys the lock on `userData`.
- A process that does not get the lock has already handed its arguments to the primary (Electron
  does that inside `requestSingleInstanceLock`). It calls `app.quit()` and stops before the
  application runtime is built: no window, no backend, no listener.
- Dev and packaged builds keep different profiles (`<appData>/bdcode-dev` and `<appData>/bdcode`),
  so they run side by side, as upstream. A separate data folder is a separate `userData`
  (`XDG_CONFIG_HOME` on Linux, `APPDATA` on Windows), and therefore a separate lock, as upstream.
  Nothing here adds a second lock on the server's home (`~/.bdcode`); the server has its own.

### R2. What is accepted

A hand-off is accepted only when **all** of these hold:

- It is a string that does not start with `-` (a command-line switch is never a link).
- It parses as a URL whose protocol `isAppLinkProtocol` answers for (`bdcode:`, `bdcode-dev:`,
  `bdcode-preview:` today, from `packages/shared/src/appLinkSchemes.ts`; no literal here).
- It is a link BD Code acts on: `readPairingAppLink` reads a pairing URL from it, or
  `promptLinkAppPath` reads a new-thread or thread route from it.

Everything else is ignored: another app's scheme (`t3code://`), `http:`/`https:`, `file:`, a bare
path, a switch that contains a link, an app-scheme link of another kind (for example
`bdcode://app/settings/...`, which upstream used to load into the window for provider sign-in).
`open-file` has no listener in BD Code: upstream used it only to open web pages from disk.

Where this was open, the restrictive choice was taken:

- Upstream also passed `http(s)` addresses and HTML files to the renderer, which opens them in
  its preview browser. BD Code does not.
- Upstream also loaded `bdcode://app/...` return URLs into the main window for provider
  sign-in. BD Code does not; that is the sign-in integration the fork removed.
- `bdcode-preview` is accepted because `isAppLinkProtocol` says so and the renderer's readers
  agree. The desktop registers only `bdcode` and `bdcode-dev` with the OS, so it can only arrive
  on a command line. Narrowing it here would mean a second list of schemes.

### R3. A link is data

- The accepted value is passed to `DesktopWebLinks.receive` exactly as it came. Nothing in it is
  executed, read as a path, or loaded into a window. The intake has no `loadURL`, no
  `openExternal`, no file access.
- The renderer decides what a link means, with the same two readers. A prompt link navigates the
  router to `/new?...` or `/<environment>/<thread>?...`: a relative path whose segments cannot
  contain a slash, never an address. A pairing link asks the person to confirm the server's origin
  before the one-time token is spent (`DesktopWebLinkCoordinator.pairFromLink`).
- No length cap is applied here. The OS bounds what it hands over (Electron drops `second-instance`
  messages over 32 MB; `argv` is bounded by the OS) and the renderer bounds what it acts on
  (`PROMPT_LINK_MAX_PROMPT_LENGTH`).
- The intake logs the kind and source of a hand-off, never its value: a pairing link carries a
  one-time credential.

### R4. Held, then delivered once, in order

- `open-url`, `second-instance` and the launch command line all feed one queue, in arrival order.
  The command line is read first: it is older than any event.
- `start` runs once, after `ready`. It drains the queue once and from then on hands over live.
  A `second-instance` with no link brings the running window forward
  (`DesktopWindow.activate`); one with a link opens the link, and `receive` activates the window.
- `DesktopWebLinks.receive` then holds the link until the renderer listens and sends each once
  (its own test covers that half).

## 4. Where the code is

- `apps/desktop/src/app/DesktopLinkIntake.ts`: the lock, the listeners, the hold queue, and
  `readAcceptedAppLink`. A new file; no upstream file carries fork logic.
- `apps/desktop/src/main.ts`: builds the intake layer before the application runtime and
  provides it to the runtime, as upstream did for `DesktopClerk`. It gets the synchronous
  `DesktopPreReadyFileSystem` so resolving `userData` cannot yield.
- `apps/desktop/src/app/DesktopApp.ts`: `startup` calls `linkIntake.start` after `ready`.
- `scripts/check-fork-invariants.sh`: the intake file must exist, `main.ts` must still provide it,
  `DesktopApp.ts` must still start it, and the lock and the two listeners must keep a production
  caller outside `ElectronApp.ts`. Upstream's scheme must not appear in production desktop code.
- `DesktopWebLinks.ts`, `DesktopWebLinkCoordinator.tsx`: unchanged.

## 5. Tests

All in `apps/desktop/src/app/DesktopLinkIntake.test.ts`, in the pattern the deleted
`DesktopClerk.test.ts` used (`@effect/vitest`, a fake `ElectronApp` whose `on` records listeners,
`HostProcess.Arguments` provided per test).

| Id  | Test                                                                                                         | Proves                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | takes the lock and attaches the listeners before startup can yield (macOS, Linux, Windows; packaged and dev) | R1, §2: `setPath`, `requestSingleInstanceLock`, `on:open-url`, `on:second-instance` all happen inside `Effect.runSync` of the layer build, in that order, with the dev and packaged profiles                                                        |
| T2  | quits a second launch before the application runtime starts (macOS, Linux, Windows)                          | R1: lock `false` → `quit`, no listener, layer build interrupted, runtime never built                                                                                                                                                                |
| T3  | delivers what arrived before start once, in arrival order, then live                                         | R4: command-line link first, then held `open-url`/`second-instance`; nothing before `start`; nothing twice                                                                                                                                          |
| T4  | the first instance receives a second launch's link, or brings the window forward when there is none          | R2, R4                                                                                                                                                                                                                                              |
| T5  | accepts only this app's pairing and prompt links                                                             | R2: table of accepted and rejected values. A new-thread route with no prompt is still a route; a percent-encoded host stays opaque under this scheme and is rejected                                                                                |
| T6  | ignores a switch, another scheme, a web address, a file and a path from the OS and the command line          | R2: `open-url` ignored without `preventDefault`, `second-instance` ignored, argv ignored                                                                                                                                                            |
| T7  | a hostile link neither crashes nor moves the window                                                          | R3: broken percent-encoding, control characters, extra slashes, a path that normalizes away, an embedded second URL, a 200 000-character value; only `receive`/`activate` are ever touched, and every route asked of the renderer is inside the app |

## 6. What only a packaged build can prove

Unit tests cannot show Electron's own delivery. On each platform, from an installed build:

- [ ] **macOS**: with the app closed, click a `bdcode://pair?...` link in a browser. The app opens and asks to confirm the server. With the app open, click it again: the running app asks, and no second Dock icon appears.
- [ ] **macOS**: run the binary twice from a terminal with a `bdcode://new?prompt=hi` argument. The second exits at once; the first opens a new thread with the prompt.
- [ ] **macOS**: drag an `.html` file onto the Dock icon and use Open With on it. Nothing opens; the app does not crash.
- [ ] **Windows**: with the app running, run the installed executable with `bdcode://pair?...` as its argument. The second process exits; the first asks to confirm the server. With the app closed, the same command starts it and asks.
- [ ] **Windows**: two copies from the Start menu. One window.
- [ ] **Windows**: no protocol is registered by the installer; `bdcode://` in a browser asks for an app or does nothing. (Unchanged from upstream; a decision for the owner whether to register one.)
- [ ] **Linux** (deb or AppImage with `DesktopLinuxUrlHandler` registered): `xdg-open 'bdcode://pair?...'` with the app closed and with it open. Same results as Windows.
- [ ] **Linux**: a dev build (`bdcode-dev`, `~/.config/bdcode-dev`) and a packaged build run side by side; two of the same build do not.
- [ ] All: the trace log shows one `desktop-link-intake` line per hand-off with a kind and a source, and no link value anywhere.
