# Identity runtime

Implementation guide: section 3.3 (rename) and 3.6 (done when). The rebrand tool has already
renamed the product and moved the server's default home to `~/.bdcode`. This spec covers the
behaviour a string replacement cannot give.

Values come from `bd/rebrand/identity.ts`. Never hard-code a name this file already defines.

## Rules that must hold

### 1. Home folder

- Precedence, highest first: `--base-dir`, `BDCODE_HOME`, `BDCODE_HOME`, then `~/.bdcode`. The current
  folder never changes it. As upstream does, `vp run dev` keeps a worktree-local home for developing
  BD Code itself, and `bdcode pair` prefers a linked worktree's home.
- `BDCODE_HOME` keeps working so existing scripts do not break. The `--base-dir` help text names
  `BDCODE_HOME` and says `BDCODE_HOME` is accepted.
- Nothing in BD Code writes to `~/.t3` or `~/.m3`. Dev tooling that seeds a worktree database
  (`apps/server/scripts/migrate-dev-db.ts`, `t3-sqlite-state.ts`) reads from BD Code's own home by
  default; an explicit flag may point it at another folder, read-only.
- User docs that state where BD Code keeps its data say `~/.bdcode`.

### 2. Command-line tool

- The command is `bdcode`, and so is the executable. What the user types, what sits on their PATH
  and what the process list and the service unit show is `bdcode`: the single executable
  `apps/server/dist-exe/bdcode` (`bdcode-<platform>-<arch>` when cross-built), the file of that
  name inside every release archive, and `<home>/runtime/versions/<version>/bdcode` (`bdcode.exe`
  on Windows), which is what the launcher `~/.local/bin/bdcode`, the `ExecStart` of
  `bdcode service install` and the desktop app's WSL runtime run. The build, the archive builder,
  both install scripts, `bdcode install`, the npm launcher, the SSH runner and the service
  launcher name that one file; the rebrand tool holds them to it and the guard script checks it.
- `bdcode service install` writes `bdcode.service` under `~/.config/systemd/user/`, the launchd
  label `<app id>.service` and the Windows task `bdcode-<domain>-<user>`, the names the desktop
  app's uninstaller already removes. So BD Code's service sits beside an upstream `t3code.service`
  on one machine instead of overwriting it, and the cutover disables the old unit rather than
  keeping its file aside. The npm package `t3` declares the `bdcode` bin (`bin/t3.mjs` keeps its
  name), which is also how the CLI recognises its own global npm install.
- `apps/server/package.json` declares the `bdcode` bin, and the desktop app installs its bundled
  CLI shim under that name. The shim's marker line is the one `DESKTOP_CLI_SHIM_MARKERS` in
  `apps/server/src/cli/uninstall.ts` already expects, so uninstalling BD Code removes BD Code's
  shim and nobody else's.
- Internal names are not renamed: the package name `t3`, `@t3tools/*`, the `BDCODE_*` variables,
  storage keys, socket and lock file names, and the release archive's file name
  `bdcode-<version>-<platform>-<arch>.tar.gz` (updated from the earlier upstream stem by ADR-0010), shared by the install
  scripts, the SSH runner and the desktop packager. If code starts the CLI by
  its binary name, it uses the new name.
- Command examples in `docs/user` and the README show `bdcode`.

### 3. Import from another install

`bdcode import --from <folder>` copies one data folder into BD Code's home so threads come across.

- It copies. It never moves, renames or deletes anything under `--from`, and never opens the
  source database read-write.
- It copies `userdata/`: the thread database (a consistent copy, including write-ahead log), its
  attachments, settings, themes and keybindings. A database with a log, which a running server
  has, is copied in one step as of one moment, and the copy says when that was and what it did to
  the source's log; a stepped copy would never finish under a server writing between steps. A
  copy that exceeds `--copy-timeout` is abandoned with the numbers, and its partial file removed. It does not copy instance identity or runtime
  state: `environment-id`, `server-runtime.json`, `mtls/`, `logs/`, or caches.
- It refuses, with a reason and the way forward, when the source holds no database, when the
  destination already holds one, or when the destination is the same folder as the source.
- Secrets are copied only with `--with-secrets`, and the help text says what that includes.
- If the source holds only an older `state.sqlite`, it is copied as it is; the existing
  first-launch migration turns it into `statev2.sqlite`.
- The copy shares thread ids, and with them checkpoint refs and worktrees, with the install it
  came from. The import writes `userdata/bd-preserve-imported` before it copies anything, and while
  that file exists storage cleanup deletes no checkpoint ref and no worktree (`apps/server/src/bd/
  checkpointProtection.ts`; rotated logs, browser artifacts and its own leftover records are still
  removed). The import and each cleanup report name the file. Deleting it ends the hold.

### 4. Tests broken by the rename

The rebrand changed identity values. Tests that assert the old values now fail and must assert BD
Code's values instead. Do not weaken, skip or delete an assertion to get green. A test that fails
for a reason unrelated to identity is reported, not changed.

These tests fail on `main` after the rebrand and passed on the untouched base:

- `apps/mobile/app.config.test.ts` (4): the bundle and package identifiers
- `apps/server/src/auth/EnvironmentAuth.test.ts`: cookie sessions only from the app's own origins
- `apps/server/src/cli/app.test.ts` (4): finding the dev and the installed desktop
- `apps/server/src/cli/config.test.ts`: the home named for the refused server
- `apps/server/src/cli/uninstall.test.ts`: the paths `--all --yes` removes
- `packages/client-runtime/src/authorization/remote.test.ts`: managed credentials with DPoP
- `apps/desktop/src/app/DesktopAppIdentity.test.ts`, `DesktopEnvironment.test.ts`,
  `DesktopLifecycle.test.ts`, `DesktopLinuxUrlHandler.test.ts` (4),
  `DesktopPreReadyPlatform.test.ts` (2), `DesktopUninstall.test.ts` (2),
  `apps/desktop/src/window/DesktopWindow.test.ts`
- `apps/web/src/components/mcp/mcpApps.test.ts`: the app link
- `packages/shared/src/paletteSearch.test.ts` (2), `packages/shared/src/t3McpToolPresentation.test.ts`
- `scripts/build-desktop-artifact.test.ts` (3)

Tests that also fail on the untouched base are not in scope: `McpHttpServer.test.ts`,
`CodexTextGeneration.test.ts`, `triagePrompt.test.ts`, and the rest of the 16 listed in the
hand-off.

## Checks

- `vp test run` each file in section 4, plus the tests for every file you change.
- `vp run typecheck` for `bd`, and `effect-tsgo tsrs --noEmit` in each app you change.
- `scripts/check-fork-invariants.sh` exits 0, and `node bd/rebrand/rebrand.ts --check` exits 0
  after your change.
- Help output: `node apps/server/src/bin.ts import --help` names `BDCODE_HOME`.
