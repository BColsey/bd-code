# Cut one machine over from T3 Code to BD Code

The plan is [bd/specs/release-1-cutover.md](../../bd/specs/release-1-cutover.md); this page is how
phases 2, 3 and 4 are run. The scripts live in `bd/cutover/` and run from a checkout of the release
commit that has `vp i` behind it (they need the workspace's `effect`; nothing else):

| Script        | Does                                                                                   |
| ------------- | -------------------------------------------------------------------------------------- |
| `rehearse.ts` | Phase 2: copies the install into a scratch home, starts BD Code there, reports, stops. |
| `cutover.ts`  | Phase 3: the switch. Dry run by default; `--execute` changes the machine.              |
| `rollback.ts` | Undoes the cutover from what it recorded. Dry run by default.                          |

Every unit name, host, port and folder is an argument; nothing about one machine is baked in. The
examples below use dev-r720's values: the old service `t3code.service` on `10.0.0.218:3773` with
data in `~/.t3/userdata`, the timers `hermes-t3-notify.timer` and `hermes-t3-briefing.timer`, and
BD Code's home `~/.bdcode`.

Read the whole page once before the rehearsal. The cutover stops the service that agent threads run
inside, so an agent cannot drive it: run the rehearsal and the cutover from your own SSH shell.

## 1. Build and install the release CLI

Read from the scripts and CI, not run for this page. Do it from a checkout of the release commit
on a Linux x64 machine with the pinned Node (`engines.node` in the root `package.json`).

```sh
vp i
vp run --filter t3 build                        # the web client into apps/server/dist/client
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml
node apps/server/scripts/cli.ts build-exe
node scripts/build-cli-archive.ts --platform linux --arch x64 --version <v> \
  --resource-monitor-dir <a folder laid out like apps/server/dist/resource-monitor>
```

`<v>` is the version `apps/server/package.json` declares: the archive is
`release-cli/t3-<v>-linux-x64.tar.gz`, and `bdcode service install` later looks for a runtime under
exactly that name. The tag the plan names, `v1.0.0-release-1`, and `<v>` must agree, so bump the
version on the release commit before building. The resource monitor is the one input the archive
builder does not place itself; CI builds it with cargo and the desktop artifact script lays it out.

The executable's name is not settled in the fork: `cli.ts build-exe` and CI say
`apps/server/dist-exe/bdcode`, while `vite.config.ts` (`exe.fileName`) writes `t3` and
`scripts/build-cli-archive.ts` requires `dist-exe/t3`. After the build, make sure `dist-exe/t3` is
the file: the archive, the installer, and the service's runtime path all expect the executable named
`t3`, whatever the `bdcode` launcher that runs it is called.

Install it so that the service finds the runtime without downloading. `scripts/install.sh` unpacks
the archive into `$BDCODE_HOME/runtime/versions/<v>/` with a `.install-complete` marker, the layout
`bdcode service install` reuses, and writes the `~/.local/bin/bdcode` launcher. With the archive
published on the fork's GitHub release:

```sh
T3CODE_VERSION=<v> sh scripts/install.sh        # downloads from BColsey/bd-code releases
```

Until a release is published, do by hand what the installer does, from the built archive:

```sh
v=<v>; home="$HOME/.bdcode"; versions="$home/runtime/versions"
mkdir -p "$versions" "$HOME/.local/bin"
staging="$(mktemp -d "$versions/.staging-XXXXXX")"
tar -xzf "release/t3-$v-linux-x64.tar.gz" -C "$staging" --strip-components=1
"$staging/t3" --version || { echo 'the executable does not run'; exit 1; }
printf '%s\n' "$v" > "$staging/.install-complete"
rm -rf "$versions/$v" && mv "$staging" "$versions/$v"
printf '#!/bin/sh\nexec '"'"'%s'"'"' "$@"\n' "$versions/$v/t3" > "$HOME/.local/bin/bdcode"
chmod 755 "$HOME/.local/bin/bdcode"
bdcode --version
```

The plan says `~/.local/share/bdcode`. Install under `~/.bdcode` instead: `bdcode service install
--base-dir ~/.bdcode` looks for the runtime under that home and downloads nothing, while a runtime
under another folder makes it fetch the archive from GitHub. The CLI and the service share only
that `runtime/` folder; the data stays in `~/.bdcode/userdata`. No service yet.

## 2. Rehearse (phase 2)

```sh
node bd/cutover/rehearse.ts \
  --bdcode ~/.local/bin/bdcode \
  --from ~/.t3 \
  --scratch ~/bdcode-rehearsal \
  --with-secrets
```

It checks the free space on the scratch folder's disk before it copies, imports into the scratch
home with the installed CLI, sets `enabled = 0` on every scheduled task in the copy, starts
`bdcode serve` there on a free loopback port, waits for the server's own readiness record, and
stops the process it spawned. It touches nothing under `--from`; the source is opened read-only.
The scratch home must not exist, must not be `~/.bdcode`, `~/.t3` or `~/.m3`, and must not overlap
the source. Without `--keep` the copy is deleted at the end, on failure too. The server it starts
inherits your shell's environment, with `--base-dir` and the loopback host and port fixed by the
script, so run it from a shell without `BDCODE_HOME` or `T3CODE_HOME` set to anything you care about.

The disk check needs room for everything the import copies plus half the database again. That
margin covers the largest pending migration, which builds a trigram search index over the message
text in one transaction: in write-ahead logging its pages sit in the log and then in the file, so
the peak is twice the index, and half the database allows an index of a quarter of it. If the
refusal names numbers that are too strict once you know what the migrations build, pass
`--growth-fraction`. Otherwise free space first.

### Reading the report

The shape of the output, with illustrative numbers (the migration line is from a run against
this build):

```
Disk on /home/ben: 83.0 GB free, 38.5 GB needed (25.7 GB to copy, 12.8 GB for the migrations at 0.5x the 25.6 GB database).
Scheduled tasks in the copy: 29 found, 12 disabled (...); none enabled.
Report
  Time from start to ready, the migrations included: 10m 12s
  Migrations: 61 applied, latest 61_PeerLinks -> 119 applied, latest 143_PushDevices
  Server pid 181068 (the process this script spawned), http://127.0.0.1:38609; stopped.
  Row counts, source (read-only) -> copy:
    projects: 42 -> 42
    ...
```

Look for:

- **Disk**: `needed` below `free`.
- **Scheduled tasks**: every enabled task of the source in the `disabled` list, then `none enabled`.
  A copy that kept one would fire it beside the live service.
- **Migrations**: the left side is the live database's history (`61_PeerLinks` for the preview
  build); the right side is the latest migration of this build after the first start.
- **Time to ready**: the migrations plus the rest of startup, which is the outage the cutover
  costs. For the split, the server log has the migration progress lines with timestamps.
- **Server pid**: `the process this script spawned`, then `stopped`.
- **Row counts**: the same number on both sides for every line; no `<- differs` and no `WARNING`.
  The source is live, so a thread or message written during the rehearsal can differ by one.
- **Settings**: the provider instances, with no `WARNING: the server rejected settings.json`.
- **Secrets** (with `--with-secrets`): the source's files came across; the server adds its own.
- **Sessions and signing key**: the rows and `server-signing-key` are what the server needs to
  accept an existing cookie. Whether one does is a browser check after the cutover; the rehearsal
  cannot see a cookie.
- **The unit name**: the last report line names where `bdcode service install` writes its unit
  (`t3code.service`), to pass to the cutover as `--bd-unit`.

The report counts rows; it cannot tell whether a transcript reads well. To look at three long
ones, rehearse with `--keep`, then start the copy again with `bdcode --base-dir <scratch>`: its
tasks are disabled, so nothing fires beside the live service.

## 3. Cut over (phase 3)

First the dry run, which prints every command and check and changes nothing:

```sh
node bd/cutover/cutover.ts \
  --bdcode ~/.local/bin/bdcode \
  --from ~/.t3 --to ~/.bdcode \
  --old-unit t3code.service \
  --dependents hermes-t3-notify.timer,hermes-t3-briefing.timer \
  --bd-unit t3code.service \
  --host 10.0.0.218 --port 3773 \
  --with-secrets
```

Read what it prints. On this machine both units share the name `t3code.service`, so it keeps the
old unit file aside (`<to>/cutover/t3code.service.previous`, its drop-ins beside it) before
`bdcode service install` writes its own; that is also why the old service does not come back on a
reboot. Under different names it stops and `disable`s the old unit instead, and says so. Any other
unit that reaches the old service, such as the survey's `gpu-t3-tunnel.service`, belongs in
`--dependents` too: it is stopped with the timers and started again by the rollback.

Then, from your own SSH shell, the same with `--execute`. The steps:

1. `systemctl --user stop` the old service and the dependents that are active.
2. Keep the old unit file aside (shared name) or `disable` the old unit (other name).
3. `bdcode import --from ~/.t3 --base-dir ~/.bdcode --with-secrets`. Skipped when `~/.bdcode/userdata`
   already holds a database.
4. `T3CODE_HOST` and `T3CODE_PORT` in `~/.bdcode/service.env`, which the service reads.
5. `bdcode service install --base-dir ~/.bdcode`, which enables and starts the unit.
6. Checks: the unit is active, a server answers on the host and port (its readiness record, then a
   connection), the scheduled tasks came across with their count against the source.

Each step detects that it already ran, so a rerun after a failure continues. What ran is recorded
in `~/.bdcode/cutover/state.json`. On a failure after step 1 the script prints the exact rollback
commands and exits non-zero; it runs them itself only with `--rollback-on-failure`. The import
copies and never changes the source, so until phase 4 the old service can come back as it was;
work done in BD Code after the cutover does not go back.

When it prints `Cut over.`, the manual steps it lists remain:

- Repoint `t3_bridge.py`, `send_t3_project_digest.sh` and the `t3_boot_guard.py` drop-in at
  `~/.bdcode` and `bdcode`.
- Re-pair browsers, mobile and the X570 peer link. The import does not carry `environment-id`, so
  BD Code is a new environment and the old pairing links do not reach it.
- Start the dependents again: `systemctl --user start hermes-t3-notify.timer hermes-t3-briefing.timer`,
  once they point at BD Code.

### Rolling back (until phase 4)

```sh
node bd/cutover/rollback.ts --to ~/.bdcode            # prints, changes nothing
node bd/cutover/rollback.ts --to ~/.bdcode --execute
```

It reads the record and stops BD Code's unit, puts the old unit file back where it was (and
reloads systemd), re-enables the old unit if the cutover disabled it, and starts the old units
again. Without a record, pass `--bd-unit`, `--old-unit` and `--dependents`.

## 4. Remove the old service (phase 4, after a one-week soak)

A person does these, in order; nothing here is scripted.

1. Disable and delete `t3code.service` and its drop-ins. On this machine that unit file is BD
   Code's now, so what is left of the old one is only the kept copy
   `~/.bdcode/cutover/t3code.service.previous` and its `.d` folder: delete them once no rollback is
   wanted. `gpu-t3-tunnel.service` and the boot guard go with them.
2. Remove `~/.local/share/t3code*`, `~/.local/bin/t3` and `~/.local/bin/t3-pair`.
3. Archive `~/.t3/userdata` off this disk. Deleting it needs your explicit go-ahead at that time.
4. Keep `~/.t3/projects` and `~/.t3/worktrees`: threads and projects reference them by absolute
   path, and BD Code's storage cleanup manages worktrees there.
5. Delete `~/.bdcode/userdata/bd-preserve-imported`. The import writes it, and while it exists
   BD Code's storage cleanup removes no worktree and no checkpoint ref, for new threads as well as
   imported ones. The disk is near full, so watch free space during the soak.

## What the scripts cannot check

- Whether a copied session still signs in: the cookie lives in the browser.
- That a transcript reads well; the report compares counts.
- What `bdcode service install` does on the machine (linger, the user bus, the pinned runtime)
  until it runs there. It downloads nothing when the runtime is installed as in section 1.
- The real size of the migrations' growth: the margin is an estimate (section 2).
