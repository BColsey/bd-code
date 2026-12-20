# Install BD Code

BD Code runs coding agents on your computer and lets you control them from its
desktop, web, or mobile app. Set up the machine where the agents will work first.

## Requirements

You need an installed, authenticated provider before starting a thread. You can
launch BD Code and configure providers afterwards.

## Command line

BD Code has no hosted installer and is not on npm. Download the release archive for your platform from
[GitHub Releases](https://github.com/BColsey/bd-code/releases), then either run the install
script it carries, or unpack it by hand.

```bash
BDCODE_VERSION=<version> sh scripts/install.sh
```

On Windows, in PowerShell, from the unpacked archive:

```powershell
$env:BDCODE_VERSION = "<version>"; .\scripts\install.ps1
```

This installs the `bdcode` command to `~/.local/bin` and the release under
`~/.bdcode/runtime/versions/<version>`. If that folder is not on your `PATH` yet, the
installer says so and prints the line to add. `BDCODE_RELEASE_BASE_URL` selects a mirror for the
archive. To unpack by hand instead, see
[Cut one machine over](../operations/04_cutover-from-t3-code.md#1-build-and-install-the-release-cli).

To try a release once without installing it, unpack the archive anywhere and run its `bdcode`
directly: `./bdcode --version` prints the version you unpacked.

### Intel Macs

There is no `bdcode` executable for Intel Macs (the desktop app is available). To
run a server there, build it from source with `vp`, which provides the Node version it needs
([Install vp](../operations/00_development.md#first-checkout)):

```bash
git clone https://github.com/BColsey/bd-code
cd bdcode && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

The background service does not apply to a server run this way; update it with
`git pull` and a rebuild. BD Code has no self-update.

## Desktop app

Download the desktop build for your platform from
[GitHub Releases](https://github.com/BColsey/bd-code/releases). There is no package-manager
or store distribution.

### Linux

AppImage and `.deb` builds are available for x86_64 and ARM64. Check your architecture with
`uname -m`: for `x86_64`, choose a file ending in `x86_64.AppImage` or `amd64.deb`; for
`aarch64`, choose `arm64.AppImage` or `arm64.deb`.

To launch an AppImage, open a terminal in its download folder. Replace `BD-Code.AppImage`
below with the exact filename you downloaded:

```bash
chmod +x ./BD-Code.AppImage
./BD-Code.AppImage
```

The `.deb` asks for your password to install. To update either build, download the new one and
install it the same way; BD Code has no in-app updater.

### The `bdcode` command

The desktop app includes the `bdcode` command-line tool. A new install sets it up
on first launch; after an update, or any time, choose **Install** next to
**bdcode command** in **Settings → About**. On macOS and Linux it adds a `bdcode` link
in `~/.local/bin` (or `~/bin`); on Windows it adds the app's command folder to
your `PATH`. Open a new terminal afterwards. If the folder is not on your
`PATH`, **Add to PATH** on the Welcome page or in **Settings → About** adds one
line to your shell's startup file. **Remove** takes it off, and the app does not
add it again. If you already have another `bdcode`, it stays as it is.

### Windows Subsystem for Linux

Choose a WSL distro in **Settings → Sharing & access** to run agents and projects
there. Install the provider CLIs inside that distro. BD Code installs its own
server runtime there automatically; the first launch after an app update can
take longer.

### Open a project from a terminal

With the desktop app already running on the same machine:

```bash
bdcode app
```

This opens a new thread for the current directory, adding the project if needed.
Pass a path, such as `bdcode app ../my-project`, to open another directory. It requires
the desktop app, so a standalone server or an SSH session is not enough. If the
command cannot reach the app, start or update the desktop app and try again.

### Drop a folder on the sidebar

Drag one or more folders from Finder, Explorer, or your file manager onto the
sidebar. Each one opens as a project on this computer, the same as `bdcode app`.
Files dropped on a thread still attach to that thread. Browsers do not share
folder paths, so in the web app use **Add project** instead.

## Mobile app

The BD Code app for iOS and Android is built from this repository under BD Code's own
identifiers; there is no store listing yet. It connects to a server on another machine. Follow
[remote access](./remote-access.md) to pair it with a pairing link.

If the app crashes during launch, open Settings → Diagnostics on the next launch that succeeds.
It lists startup crashes from the last 7 days with the error and component stack that store
crash reports leave out. Copy the report and paste it into a GitHub issue. Error messages can
quote values from the app, so read it over before sharing.

## Providers

Open **Settings → Providers** in the web or desktop app, select the environment,
and enable the provider you want. Installation, login, and configuration belong
to that environment's machine, even when you connect from a phone or another
computer.

| Provider            | Install and authenticate                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local model         | Point Pi, OpenCode, Claude, or Codex at your inference server, then mark the instance as local. See [Local models](./local-models.md).                    |
| Codex               | [Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. |
| Claude              | Install [Claude Code](https://claude.com/product/claude-code), then run `claude auth login`.                                                              |
| Cursor              | Install [Cursor CLI](https://cursor.com/cli), then run `agent login`.                                                                                     |
| Grok Build          | Install [Grok Build CLI](https://x.ai/cli), then run `grok login`.                                                                                        |
| Kiro                | Install [Kiro CLI](https://kiro.dev/docs/cli/), then run `kiro-cli login`.                                                                                |
| OpenCode            | Install [OpenCode](https://opencode.ai), then run `opencode auth login`.                                                                                  |
| Antigravity         | Install and sign in with Google from BD Code's provider settings.                                                                                         |
| Pi                  | Install [Pi](./providers-pi.md#set-up-pi) with Node.js 22.19 or newer, then run `pi` and `/login`.                                                        |
| Muse Code           | Install [Muse Code](https://dev.meta.ai/docs/muse-code) on the server, run `muse login`, then enable it in Settings → Providers.                          |
| fx                  | Install [fx](https://fx.sh) with `curl -fsSL https://fx.sh/setup.sh \| bash`, then run `fx login`.                                                        |
| FreeHand            | Install [FreeHand](https://github.com/microsoft/FreeHand) on the server, run `freehand login`, then add a [local command](./providers-acp.md#freehand).   |
| ACP Registry agents | Add GitHub Copilot and other [ACP agents](./providers-acp.md#add-an-agent) from **Settings → Providers → Add provider → Show more**.                      |

Provider CLIs must be on the server's `PATH`. If BD Code cannot find one, set its
**Binary path** in provider settings, especially when using a version manager.
Cursor's executable is `cursor-agent`, although its login command is
`agent login`. Codex connected through ChatGPT and Antigravity can use their
managed runtimes without a `PATH` entry.

BD Code warns when a provider version has known compatibility problems with your
release. Check **Settings → Providers** on that environment for the recommended
version or range. When its package manager supports installing a specific version,
you can install the recommendation there. Otherwise use the provider's installer
on the environment's machine. An unlisted version is unverified.

When a provider CLI is behind its latest release, its provider card shows the
available version. **Update now** runs the installer that owns the CLI
(Homebrew, mise, or a global npm, pnpm, Yarn, Bun, Volta, or Vite+ install), or
the CLI's own update command when BD Code cannot tell. Claude, Codex, and
OpenCode installs BD Code cannot identify stay manual: update them through the
installer you used. BD Code runs `mise upgrade`
only for a tool your mise config requests as `latest` when the provider's binary
path is a mise shim or under the tool's `installs/<tool>/latest` link; update a
pinned version, or a path into one version's directory, through mise yourself.
Update a CLI installed with Nix through Nix.
Cursor and Antigravity update with BD Code. Homebrew and Chocolatey installs
compare against the version their package manager offers, which can trail the
npm release; update Claude installed with Chocolatey through Chocolatey.

The managed runtimes for Antigravity and for Codex connected through ChatGPT
first install the release BD Code tested. When BD Code finds a newer compatible
release, their setup in **Settings → Providers** offers an update.

Add another provider instance for a separate account or configuration. Each
instance can have its own environment variables, such as API keys or a custom
base URL. Mark secret values as sensitive; after saving, BD Code does not display
their original values.

For provider-specific setup and accounts, see [Local models](./local-models.md), [Codex](./providers-codex.md),
[Claude](./providers-claude.md), [OpenCode](./providers-opencode.md),
[Antigravity](./providers-antigravity.md), [Kiro](./providers-kiro.md),
[Pi](./providers-pi.md), [Muse Code](./providers-muse.md), [fx](./providers-fx.md), and
[NoName](./providers-noname.md), and [ACP Registry agents](./providers-acp.md).

### Provider check timeouts

If a provider works in its CLI but BD Code reports a timeout while checking it,
allow more time in the BD Code server's environment. For example, give Codex and
Claude readiness checks 60 seconds:

```bash
BDCODE_CODEX_PROBE_TIMEOUT_MS=60000 BDCODE_CLAUDE_PROBE_TIMEOUT_MS=60000 bdcode serve
```

For a remote environment, set these on the machine running the BD Code server.
Keep them in your launcher or service configuration to retain them across
updates, then restart the server. For systemd, add
`Environment=BDCODE_CODEX_PROBE_TIMEOUT_MS=60000` under `[Service]` in a service
override, reload systemd, and restart the service. Provider instances can also
set their own overrides in Settings → Providers.

Each variable extends that provider's readiness-probe deadlines; a phase whose
default is already longer keeps its default. Providers with several phases can
take longer than one deadline in total. Values must be whole milliseconds no
greater than 2147483647; unset or invalid values keep the defaults.

| Provider            | Environment variable                   |
| ------------------- | -------------------------------------- |
| Codex               | `BDCODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude              | `BDCODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Cursor              | `BDCODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity         | `BDCODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Grok                | `BDCODE_GROK_PROBE_TIMEOUT_MS`         |
| Kiro                | `BDCODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx                  | `BDCODE_FX_PROBE_TIMEOUT_MS`           |
| Pi                  | `BDCODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code           | `BDCODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode            | `BDCODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry agents | `BDCODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

Longer deadlines also take longer to report a stalled check. These overrides
cover readiness and discovery, including OpenCode server startup. Usage and
config enrichment retain their own shorter limits. Turn execution, package
installation, update checks, and shutdown limits keep their existing behavior.

## Next steps

- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): choose when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Running in the background](./background-service.md): keep a host available.
- [Updating BD Code](./updating.md): update the app and connected servers.
- [Managed policy](./managed-policy.md): configure BD Code for everyone on a machine.
