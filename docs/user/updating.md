# Updating BD Code

BD Code does not update itself, check for updates, or download a new build. Nothing runs on a
timer or at start-up, and no update can be started from another device or by an agent. To update,
install the new release by hand. Release notes live on the releases page:
`https://github.com/BColsey/bd-code/releases`.

## Desktop app

Download the new build from the releases page and install it over the old one. Your threads,
settings and data stay: they live in BD Code's data folder, not in the app.

## A server you run by hand, or with `npx`

Stop the server, install the release, then start it again with your usual options such as `--host`
or `--tailscale-serve`.

- **npm:** `npx t3@<version>` runs one version; `npm i -g t3@<version>` installs the `bdcode`
  command at that version.
- **Install script:** `T3CODE_VERSION=<version> sh scripts/install.sh` unpacks the release archive
  under `~/.bdcode/runtime/versions/<version>` and writes the `~/.local/bin/bdcode` launcher.
  `T3CODE_RELEASE_BASE_URL` selects a mirror.

## A background service

```sh
T3CODE_VERSION=<version> sh scripts/install.sh
bdcode service install
bdcode service restart
```

`bdcode service install` uses the release already on disk: the one under the home's
`runtime/versions/<version>`, or a copy of the `bdcode` it was started from. It downloads nothing.
If it cannot find one, it says where to put the release. `bdcode update` and `bdcode service
update` explain this instead of updating. `bdcode service status` shows which version runs.

## Before you restart a server

A restart closes the connection and can interrupt active agents and terminal commands. Saved
threads, settings, and project files remain.

**Settings → Maintenance → Continue threads after restarts** is on by default. It resumes
supported active threads after a restart, crash, or machine reboot. Terminal commands may still be
interrupted, and threads without saved provider resume state need a new message. A thread is not
resumed while it waits for your approval, answer, or secret, or while it is archived, snoozed, or
settled.

Updates from much older versions preserve conversation transcripts but cannot carry every kind of
runtime history forward. Read [Threads from older BD Code versions](./thread-migration.md) before
continuing an important older thread.

## When versions don't match

A client and server must speak the same orchestration protocol. If they do not, the connection is
refused rather than running half-upgraded, with a notice naming the side that is older. Update that
side by hand as above, then reconnect.

Only one server can use a BD Code home directory at a time. If startup reports that another server
owns it, stop that server before retrying, or use a separate home directory and pair with the
running server.

## Update providers

**Settings → Providers** shows provider updates for the selected environment. **Update all**
updates every outdated provider on every connected environment at once. A provider is left out when
any of its enabled, outdated instances offers only a manual update command, or when its instances
use different update commands. Update those by hand, or point every instance of the provider at the
same CLI. This runs the provider's own package manager; it never replaces BD Code.

After a successful provider CLI update, BD Code refreshes model discovery for every enabled
instance of that provider using its own configuration. Provider update checks must be on to
download the latest BD Code model catalog; the setting is in **Settings → Maintenance**.

Provider updates do not restart running chats. An existing session can keep using the previous CLI
until it ends. If discovery fails, check the provider status and refresh it again.

## Mobile app

Install App Store or Google Play releases as usual. The app downloads no update itself. To update
a server from your phone, use the commands above on that machine.
