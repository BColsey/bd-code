# ADR-0009: BD Code downloads no program; the update code is stubbed

## Status

Accepted, 2026-12-04. Supersedes ADR-0004 and settles implementation guide section 13, item 7.

## Context

ADR-0004 kept every download path and only pointed it at BD Code's own releases, "until milestone
1". Milestone 1 (guide 4.2) and the feature list say the app never downloads a program over
itself. On `bd/release-1` the whole upstream update system was still in place: `electron-updater`
in the desktop app with a GitHub feed written at build time and a check 15 seconds after start-up
and every 4 hours; `bdcode update`, which listed GitHub releases and installed one; `bdcode service
install`, which fetched the archive when the runtime was not already under the home; a server RPC
(`server.updateServer`, scope `environment:maintain`) that any signed-in client could call to make
the server or its hosting desktop app download and switch builds; the SSH runner, which fetched the
archive on the remote host; and the mobile app's release check against GitHub.

Guide 13, item 7 recommended "stub now and delete later". Stubbing keeps the module boundaries the
rest of the app and upstream changes compile against; deleting a hundred files would make every
weekly merge conflict.

## Decision

1. **Nothing downloads BD Code or a replacement for it** on a timer, at start-up, remotely or
   through an agent tool. The update code is stubbed, not deleted: each module keeps its exports and
   answers "BD Code does not update itself. Install the new release by hand."
   - Desktop: no `electron-updater`; the build publishes no update feed; `DesktopUpdates` reports
     updates off, and a server's request through the host channel fails with that reason.
   - Server: `server.updateServer` and the npm release lookup refuse; the environment descriptor
     advertises no self-update capability, so no client offers the action. `bdcode update` stays
     listed and explains how to install a release, exiting non-zero. `bdcode service install` takes
     the runtime from disk: the one already under the home, or a copy of the one this process runs
     from; when neither exists it fails and names what to do.
   - SSH runner: installs only the archive the desktop app uploads, and fails otherwise.
   - Phone: over-the-air updates stay off; the release check reaches no host.
2. **One download remains, and a person starts it:** the install scripts (`scripts/install.sh`,
   `install.ps1`) in a release fetch that release's archive, checked against its `SHA256SUMS`,
   when a person runs them. Nothing in the app, an RPC or an agent tool calls them. The
   repository's npm launcher (`scripts/npm-launcher`) would do the same if BD Code published the
   `t3` package; BD Code publishes none, the `t3` on npm is another product's, and nothing in BD
   Code points a user at `npx t3` (bd/specs/privacy-closeout.md, item 3).
3. **The guard script pins all of it** (`scripts/check-fork-invariants.sh`, "No self-update"): the
   dependency, the feed, the address helpers, the network imports, the remote fetch and the phone's
   over-the-air switch cannot come back through a merge without failing the check.

## Consequences

- Guide 4.7's line "No code path can download BD Code or a replacement for it" is rewritten to
  say exactly what is true: nothing unprompted, remotely or by tool; the install scripts are a
  person's own install step.
- Updating means installing the new build (guide 11.4): the desktop app from its download, a
  server by `scripts/install.sh` with `T3CODE_VERSION`, then `bdcode service install` and
  `bdcode service restart`. `docs/user/updating.md` says so.
- The stubbed modules (`apps/desktop/src/updates/`, `apps/server/src/desktopUpdate/`, the update
  track in contracts and Settings) are dead weight until "delete later". Deleting them is a
  separate task once upstream's churn in those files is known.
- `T3CODE_RELEASE_BASE_URL` still selects a mirror for the install scripts, which a person runs.
  Nothing in the app reads it.
- The cutover plan (bd/specs/release-1-cutover.md) is unaffected: it installs under `~/.bdcode`
  so `bdcode service install` finds the runtime on disk; if a runtime lives under another home,
  the service now copies it instead of fetching it.
- The owner reviews the stubs and the guard before merge (guide 11.1: update code).
