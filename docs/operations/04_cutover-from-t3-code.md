# Cut one machine over from T3 Code to BD Code

The plan is [bd/specs/release-1-cutover.md](../../bd/specs/release-1-cutover.md); this page is how
phases 2, 3 and 4 are run. The scripts live in `bd/cutover/` and run from a checkout of the release
commit that has `vp i` behind it (they need the workspace's `effect`; nothing else):

| Script        | Does                                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `rehearse.ts` | Phase 2: copies the install into a scratch home, starts BD Code there in the inert mode, reports, proves nothing left the copy, stops. |
| `cutover.ts`  | Phase 3: the switch. Dry run by default; `--execute` changes the machine.                                                              |
| `rollback.ts` | Undoes the cutover from what it recorded. Dry run by default.                                                                          |

Every unit name, host, port and folder is an argument; nothing about one machine is baked in. The
examples below use dev-r720's values: the old service `t3code.service` on `10.0.0.218:3773` with
data in `~/.t3/userdata`, the timers `hermes-t3-notify.timer` and `hermes-t3-briefing.timer`, and
BD Code's home `~/.bdcode`.

Read the whole page once before the rehearsal. The cutover stops the service that agent threads run
inside, so an agent cannot drive it: run the rehearsal and the cutover from your own SSH shell.

## 1. Build and install the release CLI

Run from a checkout of the release commit on a Linux x64 machine. Every `vp` the build starts
must run the Node named by `engines.node` in the root `package.json`, including the one
`build-exe` starts under `apps/server` (it resolves its own Node there and otherwise picks a newer
one it has installed); `vp env use` pins it for the shell.

```sh
vp i
vp env use "$(node -p "require('./package.json').engines.node")"
vp run --filter t3 build                 # the server bundle, with the web client in apps/server/dist/client
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml
node apps/server/scripts/cli.ts build-exe
node scripts/build-cli-archive.ts --platform linux --arch x64 --version <v> \
  --output-dir apps/server/dist/release-cli
```

`<v>` is the version `apps/server/package.json` declares: the executable prints `bdcode v<v>`, the
archive is `release-cli/t3-<v>-linux-x64.tar.gz` (the npm package's `t3` stem), and
`bdcode service install` later looks for a runtime under `~/.bdcode/runtime/versions/<v>/`. The
tag the plan names, `v1.0.0-release-1`, and `<v>` must agree, so bump the version on the release
commit before building. The executable inside is `bdcode` at every layer: `dist-exe/bdcode`, the
archive's member, `versions/<v>/bdcode`, the launcher and the unit's `ExecStart`
(bd/specs/identity-runtime.md, section 2).

The archive builder takes the one input it cannot make itself, the resource monitor, from
`apps/server/dist/resource-monitor`, which cargo builds; without cargo, pass
`--resource-monitor-dir <a folder laid out like it>`. It also bundles `libatomic.so.1` with
`patchelf`; without patchelf, `T3CODE_CLI_SYSTEM_LIBATOMIC=1` leaves the archive to the host's
`libatomic1`. An archive built with either is a proof build, not a release.

Install it so that the service finds the runtime without downloading. `scripts/install.sh` unpacks
the archive into `$BDCODE_HOME/runtime/versions/<v>/` with a `.install-complete` marker, the layout
`bdcode service install` reuses, and writes the `~/.local/bin/bdcode` launcher. With the archive
published on the fork's GitHub release:

```sh
T3CODE_VERSION=<v> sh scripts/install.sh        # downloads from BColsey/bd-code releases
```

Until a release is published, do by hand what the installer does, from the built archive: once
against a scratch home and bin folder under a temporary folder, to prove the build, then against
`~/.bdcode` and `~/.local/bin`:

```sh
v=<v>; home=<home>; bin=<bin folder>; versions="$home/runtime/versions"
mkdir -p "$versions" "$bin"
staging="$(mktemp -d "$versions/.staging-XXXXXX")"
tar -xzf "release/t3-$v-linux-x64.tar.gz" -C "$staging" --strip-components=1
"$staging/bdcode" --version || { echo 'the executable does not run'; exit 1; }
printf '%s\n' "$v" > "$staging/.install-complete"
rm -rf "$versions/$v" && mv "$staging" "$versions/$v"
printf '#!/bin/sh\nexec '"'"'%s'"'"' "$@"\n' "$versions/$v/bdcode" > "$bin/bdcode"
chmod 755 "$bin/bdcode"
HOME="$home" BDCODE_HOME="$home" "$bin/bdcode" --version
```

With `HOME` and `BDCODE_HOME` pointed at the scratch home, the installed launcher answers
`--version`, `--help`, `import --help`, `trace --help` and `push --help` (`doctor` needs an
existing database and says so), and `"$bin/bdcode" serve --host 127.0.0.1 --port <a free port>
--no-browser` writes its readiness record under `userdata/` within seconds, serves the bundled web
client at `/`, and stops on SIGTERM. Stop only the PID you started, then delete the scratch folder.

The plan says `~/.local/share/bdcode`. Install under `~/.bdcode` instead: `bdcode service install
--base-dir ~/.bdcode` looks for the runtime under that home and downloads nothing, while a runtime
under another folder makes it fetch the archive from GitHub. The CLI and the service share only
that `runtime/` folder; the data stays in `~/.bdcode/userdata`. No service yet.

`bdcode service install` writes `~/.config/systemd/user/bdcode.service`, with
`ExecStart=<home>/runtime/versions/<v>/bdcode __service-launcher`, so it sits beside T3 Code's
`t3code.service` instead of overwriting it.

## 2. Rehearse (phase 2)

```sh
node bd/cutover/rehearse.ts \
  --bdcode ~/.local/bin/bdcode \
  --from ~/.t3 \
  --scratch ~/bdcode-rehearsal \
  --with-secrets
```

It checks the free space on the scratch folder's disk before it copies, imports into the scratch
home with the installed CLI, neutralises the copy (sets `enabled = 0` on every scheduled task,
disarms every armed usage-limit recovery, removes every pull request watch and every peer
link; runs in flight and queued turns are left as they are), writes the inert marker
`bd-inert-home` into the home, and starts `bdcode serve --inert` there on a free loopback port
with a minimal environment: a PATH that holds only the node the script runs on (so no provider
executable is found), a HOME, TMPDIR and cache inside the scratch home, and a network namespace
with loopback only where the machine allows one without privileges (detected; dev-r720's kernel
policy does not). It waits for the server's own readiness record, stops the process it spawned,
and reads the ledger the server wrote. Why every step is there is
[bd/specs/rehearsal-isolation.md](../../bd/specs/rehearsal-isolation.md): a server started on a
copy of a live install would otherwise resume the live server's runs, fire its due tasks and poll
its forges beside the live server.

It touches nothing under `--from`; the source is opened read-only. The scratch home must not
exist, must not be `~/.bdcode`, `~/.t3` or `~/.m3`, and must not overlap the source. Without
`--keep` the copy is deleted at the end, on failure too. Secrets are copied only with
`--with-secrets`, and the risk is printed first: the copy then holds the live server's provider
keys, signing key and peer-link secrets, which the mode refuses to use but which are on disk
until the scratch home goes.

The disk check needs room for everything the import copies plus half the database again. That
margin covers the largest pending migration, which builds a trigram search index over the message
text in one transaction: in write-ahead logging its pages sit in the log and then in the file, so
the peak is twice the index, and half the database allows an index of a quarter of it. If the
refusal names numbers that are too strict once you know what the migrations build, pass
`--growth-fraction`. Otherwise free space first.

The copy costs the live install something too, and the rehearsal says what before it starts.
`bdcode import` copies a database that has a write-ahead log in one step, as of one moment: a
stepped copy never finishes under a server writing many times a second, because SQLite restarts
it from the first page whenever the source changes between steps. One step holds a read snapshot
on the source for the whole copy, and while it does the server's checkpoints cannot recycle its
`-wal`, which grows at the server's write rate until the copy ends (measured with a writer at
10,000 commits a second: 584 MB in the 6 s a 1 GB copy took; the copy itself ran at 150 to
175 MB/s). Afterwards the server's next checkpoint backfills the log and its next log reset
truncates it to the server's `journal_size_limit`, 128 MiB; only the service stopping deletes it.
The `Source log:` line prints the log's size now, the free space on the source's filesystem, the
copy's estimated duration at 100 MB/s (the slowest seen) and the growth a 100 MiB/s writer (the
most seen; `--wal-rate` changes it) would add, and the rehearsal refuses, before creating
anything, when that would leave the source's disk under 4 GB. With no `-wal` beside the source
there is no server to hold and nothing to estimate, and the line says so. After the import the
report prints the log's size again. The real cutover runs the same import with the service
stopped and a closed database, which is a plain file copy.

### Reading the report

The shape of the output, with illustrative numbers (the migration line is from a run against
this build):

```
Disk on /home/ben: 83.0 GB free, 38.5 GB needed (25.7 GB to copy, 12.8 GB for the migrations at 0.5x the 25.6 GB database).
Source log: 4.0 MB in /home/ben/.t3/userdata/statev2.sqlite-wal, so a server has it open. The copy holds one read snapshot on the database for about 257s (25.6 GB at 100 MB/s, the slowest seen), and the server's checkpoints cannot recycle the log meanwhile: it may grow by up to 25.7 GB at 100 MB/s, the most a writer has been seen to put there. Free on the source's disk: 83.0 GB, shared with the copy; after the copy and the growth: 31.6 GB (margin 4.0 GB).
  Copying statev2.sqlite: 6710886 pages (25.6 GB) as of 2026-12-05T07:02:57.120Z, in one step; the source's -wal is 4.0 MB.
  Copied 25.6 GB in 2m 55s. The copy held one read snapshot on the source, so the server's checkpoints could not recycle its -wal meanwhile: 4.0 MB to 1.1 GB. Its next checkpoint recycles the log and its next log reset truncates it to the server's journal_size_limit.
  The source's -wal after the import: 1.1 GB; the copy never wrote to it.
Scheduled tasks in the copy: 29 found, 12 disabled (...); none enabled.
Also neutralised in the copy: 3 armed usage-limit recoveries disarmed (...); 2 threads' pull request watches cleared (...); 1 peer links removed (...).
Left as they are: 4 runs in flight and 2 queued, as the live server had them; the inert mode recovers none, and the marker keeps this home inert however it is started.
Containment in force: PATH .../bin (node's own directory: no provider executable is found); HOME, TMPDIR and XDG_CACHE_HOME inside the scratch home; BDCODE_INERT=1; network the host's (unshare --user --net is not permitted here (...)).
The server starts with --inert, the bd-inert-home marker in its home, and BDCODE_INERT=1 in its environment: three ways on, so a mistake in one cannot leave it live.
Starting '...' serve --base-dir ... --host 127.0.0.1 --port 38609 --inert on 127.0.0.1:38609...
Report
  Time from start to ready, the migrations included: 10m 12s
  Migrations: 61 applied, latest 61_PeerLinks -> 143 applied, latest 143_PushDevices
  Server pid 181068 (the process this script spawned), http://127.0.0.1:38609; stopped.
  Row counts, source (read-only) -> copy:
    projects: 42 -> 42
    ...
  Inert mode: guards proven at start by 36 refusals (3 process, 29 filesystem, 4 network); ledger .../userdata/logs/inert-ledger.jsonl.
  Refused while the server ran: nothing. No process, connection or write was attempted beyond what the mode allows.
  Sentinel outside the scratch home: 96 entries unchanged, 2 changed (...).
  Inert: yes.
```

Look for:

- **Disk**: `needed` below `free`.
- **Source log**: the live server's `-wal` now, and `after the copy and the growth` above the
  margin; a refusal here names the numbers and `--wal-rate`. The two lines from the import name
  the moment the copy is as of, how long it took and how much the live `-wal` grew meanwhile; a
  large growth is the server's write rate for those minutes, recycled by its next checkpoint.
- **Scheduled tasks**: every enabled task of the source in the `disabled` list, then `none enabled`.
  A copy that kept one would fire it beside the live service.
- **Also neutralised**: the arms, watches and links the copy carried; each would have sent
  "Continue where you left off.", polled a forge with your credentials, or dialled a linked
  machine on an ordinary start.
- **Containment in force**: which layers this machine gave. Without the network namespace the
  rest still holds; the line says so.
- **Inert mode**: a refusal of each guard kind at start, or the rehearsal failed before reporting.
- **Refused while the server ran**: `nothing`, or a list of what tried. A list means the guards
  held and a worker the hooks did not switch off tried to start a process, connect or write;
  each is worth closing at the source.
- **Sentinel**: what changed outside the scratch home. The live server and its agents write to
  the source home and to project folders while the rehearsal runs, so changes there are expected
  and are not the copy's doing; the ledger is the proof.
- **Inert: yes.** Anything else, the rehearsal exited non-zero with the reasons.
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
  (`bdcode.service`), to pass to the cutover as `--bd-unit`.
- **Inert**: the ledger's self-test counts, the refusals while running, the sentinel and the
  verdict, in that order; see above.

The report counts rows; it cannot tell whether a transcript reads well. To look at three long
ones, rehearse with `--keep`, then start the copy again with `bdcode --base-dir <scratch>` and
open the pairing URL it prints. The copy is inert however it is started (the marker), so nothing
fires beside the live service; the app shows a banner saying so, and anything that would start
work is refused. Give the server the same minimal environment the rehearsal did if you can
(`PATH` with only node, `HOME` inside the scratch home); without it the mode still holds, with
one difference: the compile cache then goes to `~/.cache` as on any start.

## 3. Cut over (phase 3)

First the dry run, which prints every command and check and changes nothing:

```sh
node bd/cutover/cutover.ts \
  --bdcode ~/.local/bin/bdcode \
  --from ~/.t3 --to ~/.bdcode \
  --old-unit t3code.service \
  --dependents hermes-t3-notify.timer,hermes-t3-briefing.timer \
  --bd-unit bdcode.service \
  --host 10.0.0.218 --port 3773 \
  --with-secrets
```

Read what it prints. BD Code's unit has its own name, `bdcode.service`, so the cutover stops and
`disable`s the old `t3code.service` and leaves its file where it is; that is also why the old
service does not come back on a reboot. Only when `--bd-unit` names the old unit as well, as an
install that kept T3 Code's unit name would, does it keep the old unit file aside
(`<to>/cutover/t3code.service.previous`, its drop-ins beside it) before `bdcode service install`
writes its own; the dry run says which. Any other unit that reaches the old service, such as the
survey's `gpu-t3-tunnel.service`, belongs in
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

1. Disable and delete `t3code.service` and its drop-ins: the cutover disabled it and left its file
   in place. `bdcode.service` is BD Code's and stays. If the cutover kept a copy under
   `~/.bdcode/cutover/t3code.service.previous`, delete it and its `.d` folder once no rollback is
   wanted. `gpu-t3-tunnel.service` and the boot guard go with them.
2. Remove `~/.local/share/t3code*`, `~/.local/bin/t3` and `~/.local/bin/t3-pair`.
3. Archive `~/.t3/userdata` off this disk. Deleting it needs your explicit go-ahead at that time.
4. Keep `~/.t3/projects` and `~/.t3/worktrees`: threads and projects reference them by absolute
   path, and BD Code's storage cleanup manages worktrees there.
5. Delete `~/.bdcode/userdata/bd-preserve-imported`. The import writes it, and while it exists
   BD Code's storage cleanup removes no worktree and no checkpoint ref, for new threads as well as
   imported ones. The disk is near full, so watch free space during the soak.

## The first start on the real data

The rehearsal's copy is inert; `~/.bdcode` will not be. When the service first starts on the
imported data, the same recoveries that the mode skips run for real: every run the old service
had in flight is resumed (with `continueThreadsAfterServerUpdate` on for its project) or
cancelled, every scheduled task whose time passed during the cutover fires within five seconds
of the first start, every armed usage-limit recovery whose reset passed sends "Continue where you
left off.", and pull request watches resume within five minutes. Which of these a person wants,
and what the cutover script could offer (a start in the inert mode to inspect before going live,
skipping what fell due), is in [bd/specs/rehearsal-isolation.md, section 5](../../bd/specs/rehearsal-isolation.md).
If you want that inspection, after the import and before `bdcode service install`:

```sh
bdcode serve --inert --base-dir ~/.bdcode --host 127.0.0.1 --port 38610   # read the report, then Ctrl-C
rm ~/.bdcode/bd-inert-home   # only once you have looked: while it exists, the home is inert however it starts
```

## What the scripts cannot check

- Whether a copied session still signs in: the cookie lives in the browser.
- That a transcript reads well; the report compares counts.
- What `bdcode service install` does on the machine (linger, the user bus, the pinned runtime)
  until it runs there. It downloads nothing when the runtime is installed as in section 1.
- The real size of the migrations' growth: the margin is an estimate (section 2).
- That a start in the mode writes nothing outside its home through `node:sqlite` or the compile
  cache: both are outside the file guard and write inside the home on this build; the sentinel
  is the only check.
