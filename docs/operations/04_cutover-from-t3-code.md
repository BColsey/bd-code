# Cut one machine over from T3 Code to BD Code

The plan is [bd/specs/release-1-cutover.md](../../bd/specs/release-1-cutover.md); this page is how
phases 2, 3 and 4 are run. The scripts live in `bd/cutover/` and run from a checkout of the release
commit that has `vp i` behind it (they need the workspace's `effect`; nothing else):

| Script        | Does                                                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rehearse.ts` | Phase 2: copies the install into a scratch home, starts BD Code there in the inert mode, reports, proves nothing left the copy, stops.                                                                  |
| `cutover.ts`  | Phase 3, in three steps: `import` (stop the old service, import, one inert start, the inventory), `release` (your choices, nothing by default), `go-live`. Dry run by default; `--execute` runs a step. |
| `rollback.ts` | Undoes the cutover from what it recorded. Dry run by default.                                                                                                                                           |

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
`patchelf`; without patchelf, `BDCODE_CLI_SYSTEM_LIBATOMIC=1` leaves the archive to the host's
`libatomic1`. An archive built with either is a proof build, not a release.

Install it so that the service finds the runtime without downloading. `scripts/install.sh` unpacks
the archive into `$BDCODE_HOME/runtime/versions/<v>/` with a `.install-complete` marker, the layout
`bdcode service install` reuses, and writes the `~/.local/bin/bdcode` launcher. With the archive
published on the fork's GitHub release:

```sh
BDCODE_VERSION=<v> sh scripts/install.sh        # downloads from BColsey/bd-code releases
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

The shape of the output, with illustrative numbers (the migration lines are from runs against
this build):

```
Disk on /home/ben: 83.0 GB free, 38.5 GB needed (25.7 GB to copy, 12.8 GB for the migrations at 0.5x the 25.6 GB database).
Source log: 4.0 MB in /home/ben/.t3/userdata/statev2.sqlite-wal, so a server has it open. The copy holds one read snapshot on the database for about 257s (25.6 GB at 100 MB/s, the slowest seen), and the server's checkpoints cannot recycle the log meanwhile: it may grow by up to 25.7 GB at 100 MB/s, the most a writer has been seen to put there. Free on the source's disk: 83.0 GB, shared with the copy; after the copy and the growth: 31.6 GB (margin 4.0 GB).
  Copying statev2.sqlite: 6710886 pages (25.6 GB) as of 2026-12-05T07:02:57.120Z, in one step; the source's -wal is 4.0 MB.
  Copied 25.6 GB in 2m 55s. The copy held one read snapshot on the source, so the server's checkpoints could not recycle its -wal meanwhile: 4.0 MB to 1.1 GB. Its next checkpoint recycles the log and its next log reset truncates it to the server's journal_size_limit.
  Counted the copy's rows inside the same snapshot in 1s 400ms; recorded in bd-import-snapshot.json beside the database, for the cutover to compare the copy against.
Copy fidelity: exact. The import counted the source inside the read transaction whose snapshot it copied (as of 2026-12-05T07:02:57.120Z); the copy holds exactly those rows: projects 114, threads 1898, messages 48229, thread items 389108, scheduled tasks 30, sessions 58; messages with attachments 12.
Scheduled tasks in the copy: 30 found, 12 disabled (...); none enabled.
Also neutralised in the copy: 123 armed usage-limit recoveries disarmed (...); ...; 1 peer links removed (...).
Left as they are: 3 runs in flight and 369 queued, as the live server had them; the inert mode recovers none, and the marker keeps this home inert however it is started.
Containment in force: ...
The server starts with --inert, the bd-inert-home marker in its home, and BDCODE_INERT=1 in its environment: three ways on, so a mistake in one cannot leave it live.
Starting '...' serve --base-dir ... --host 127.0.0.1 --port 38609 --inert on 127.0.0.1:38609...
Report
  Time from start to ready, the migrations included: 4m 57s
  Migrations: 61 applied, latest 61_PeerLinks -> 120 applied, latest 143_PushDevices; 60 run by this start.
  Migrations' time: 4m 2s for 60 migrations; slowest: 112_AuthConnectDevices 41s 200ms, 075_ThreadSearchTrigramIndex 30s, 063_DropUnusedV1Projections 22s 900ms. (time to ready above includes them).
  Copy: 25.6 GB in 2m 55s; the live -wal 4.0 MB before, 1.1 GB at its peak during the copy, 1.1 GB after.
  Server pid 181068 (the process this script spawned), http://127.0.0.1:38609; stopped.
  After the first start, against the snapshot the copy was taken as: every counted table as it was.
  Attachment files: 104 in the copy; the source holds 104 now (live, so files may be added after the snapshot).
  Scheduled tasks: copy 30 total, 0 enabled (all disabled before the start); the snapshot held 30 total, 12 enabled.
  Inert mode: guards proven at start by 36 refusals (3 process, 29 filesystem, 4 network); ledger .../userdata/logs/inert-ledger.jsonl.
  Refused while the server ran: nothing. No process, connection or write was attempted beyond what the mode allows.
  Sentinel outside the scratch home: 96 entries unchanged, 2 changed (...).
  Settings: settings.json present (2 provider instances); keybindings.json present
  Secrets: ...
  Sessions: 58 rows (the snapshot held 58); signing key not in the copy.
  ...
  Inert: yes.
```

Look for:

- **Disk**: `needed` below `free`.
- **Source log**: the live server's `-wal` now, and `after the copy and the growth` above the
  margin; a refusal here names the numbers and `--wal-rate`. The import's two lines name the
  moment the copy is as of; the report's `Copy:` line gives the copy's duration with the live
  `-wal` before, at its peak during the copy (sampled every half second while the import runs)
  and after. A large growth is the server's write rate for those minutes, recycled by its next
  checkpoint.
- **Copy fidelity**: `exact`, with the counts. `bdcode import` begins a read transaction on the
  source, counts the tables the cutover reports on inside it, and runs the backup on the same
  connection, which copies that snapshot; so the copy must hold exactly those rows, and any
  difference fails the rehearsal before anything starts. Nothing is counted on the live source
  before or after the copy, which could not tell a row the server wrote meanwhile from a row the
  copy lost.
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
  build); the right side is the latest migration of this build after the first start, and how
  many migrations this start ran.
- **Migrations' time**: the total and the three slowest, read from the server log's own
  timestamps (each `Upgrading database` line is written as its migration starts). **Time to
  ready** is the outage the cutover costs, migrations included.
- **After the first start**: every counted table as it was, or each table that changed with the
  migrations this start ran that name it; one no migration names is a `WARNING`.
- **Server pid**: `the process this script spawned`, then `stopped`.
- **Settings**: the provider instances, with no `WARNING: the server rejected settings.json`.
- **Secrets** (with `--with-secrets`): the source's files came across; the server adds its own.
- **Sessions and signing key**: the rows and `server-signing-key` are what the server needs to
  accept an existing cookie. Whether one does is a browser check after the cutover; the rehearsal
  cannot see a cookie.
- **The unit name**: the report's last line names where `bdcode service install` writes its unit
  (`bdcode.service`), to pass to the cutover as `--bd-unit`.

The report counts rows; it cannot tell whether a transcript reads well. To look at three long
ones, rehearse with `--keep`, then start the copy again with `bdcode --base-dir <scratch>` and
open the pairing URL it prints. The copy is inert however it is started (the marker), so nothing
fires beside the live service; the app shows a banner saying so, and anything that would start
work is refused. Give the server the same minimal environment the rehearsal did if you can
(`PATH` with only node, `HOME` inside the scratch home); without it the mode still holds, with
one difference: the compile cache then goes to `~/.cache` as on any start.

## 3. Cut over (phase 3)

Three steps, run one after another from your own SSH shell. Each is a dry run until `--execute`,
each records what it did in `~/.bdcode/cutover/state.json`, and `rollback.ts` undoes the cutover
from any of them. Nothing is released by default: after `import` the home is inert however it is
started, and `release` leaves nothing that fires on the first live start unless you say so.

```sh
flags="--bdcode ~/.local/bin/bdcode --from ~/.t3 --to ~/.bdcode --old-unit t3code.service \
  --dependents hermes-t3-notify.timer,hermes-t3-briefing.timer --bd-unit bdcode.service \
  --host 10.0.0.218 --port 3773"
node bd/cutover/cutover.ts import $flags --with-secrets            # prints every command and check
node bd/cutover/cutover.ts import $flags --with-secrets --execute  # the step
```

Every step takes the same flags (each checks them against what `state.json` recorded). BD Code's unit has its own name, `bdcode.service`, so the cutover
stops and `disable`s the old `t3code.service` and leaves its file where it is; that is also why
the old service does not come back on a reboot. Only when `--bd-unit` names the old unit as well,
as an install that kept T3 Code's unit name would, does it keep the old unit file aside
(`<to>/cutover/t3code.service.previous`, its drop-ins beside it) before `bdcode service install`
writes its own; the dry run says which. Any other unit that reaches the old service, such as the
survey's `gpu-t3-tunnel.service`, belongs in `--dependents` too: it is stopped with the timers and
started again by the rollback.

### 3.1 `import`: stop the old service, import, look at what waits

With `--execute`:

1. `systemctl --user stop` the old service and the dependents that are active.
2. Keep the old unit file aside (shared name) or `disable` the old unit (other name).
3. `bdcode import --from ~/.t3 --base-dir ~/.bdcode --with-secrets`. Skipped when
   `~/.bdcode/userdata` already holds a database. The import leaves `bd-import-snapshot.json`
   beside the database: the row counts it took inside the snapshot it copied.
4. Writes the marker `bd-inert-home` into `~/.bdcode`: from here until go-live, the home is inert
   however it is started.
5. Starts the home once in the inert mode on a free loopback port (`--inert`, the marker and
   `BDCODE_INERT=1`, three ways on), waits for its readiness record, stops it, and proves from the
   ledger that it was inert. The migrations run here, as the outage's most uncertain part, with a
   report and no side effects.
6. Compares the copy with its snapshot record: any difference fails the step before anything
   starts. Then reads the inventory from the home and prints it.

The inventory: runs in flight (by status), queued turns (how many already held for a person),
armed usage-limit recoveries (how many past their reset), enabled scheduled tasks (how many
overdue, with each task's next run), pull request watches, peer links and the outbox effects the
first start would re-run. The first few of each come with the thread's title and project; the whole
of it is in `~/.bdcode/cutover/inventory.json`. The step ends with the commands for the next one.

Roll back from here: `node bd/cutover/rollback.ts --to ~/.bdcode --execute` puts the old unit file
back, re-enables the old unit and starts the old units again. The home stays inert.

### 3.2 `release`: your choices, nothing released by default

```sh
node bd/cutover/cutover.ts release $flags                          # prints what each default would do
node bd/cutover/cutover.ts release $flags --recoveries keep --execute
```

One flag per category, each defaulting to the safe option:

| Flag           | Choices                               | Default        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------- | ------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--recoveries` | `disarm` \| `keep`                    | `disarm`       | `disarm` sets each armed usage-limit recovery's `autoResume` to false, the row the neutraliser writes, so no thread is sent "Continue where you left off."; the arms are recorded so you can continue those threads by hand. `keep` lets the first start send it to every thread whose reset has passed.                                                                                                                                                        |
| `--queued`     | `hold` \| `keep`                      | `hold`         | `hold` sets the product's own queue hold (`queueHeld`) on each queued turn not held yet. `keep` leaves them to the first start, whose recovery holds every queued turn for a person anyway, as after any restart. Neither choice dispatches a queued turn by itself.                                                                                                                                                                                            |
| `--runs`       | `interrupt` \| `recover`              | `interrupt`    | `interrupt` starts the home once more in the inert mode with `BDCODE_INERT_INTERRUPT=1` and stops it: its own shutdown reconciliation marks each run in flight as "Server shut down" (cancelled) or holds it, and no restart continuation is written; pending `provider-runtime.continue` effects are cancelled. `recover` leaves the runs to the first start, which resumes or cancels each as a restart does, by the project's continue-after-update setting. |
| `--tasks`      | `skip-overdue` \| `disable` \| `keep` | `skip-overdue` | `skip-overdue` moves each overdue task's next run to its next slot by the product's own schedule calculation (never a date worked out here), marked as a run the server missed, as the scheduler marks one after a downtime. `disable` disables every enabled task. `keep` lets the first start fire each overdue task within its first ticks.                                                                                                                  |
| `--peer-links` | `remove` \| `keep`                    | `remove`       | `remove` deletes the `peer_environment_links` rows, recorded; they cannot authenticate the new environment until re-paired. `keep` leaves them.                                                                                                                                                                                                                                                                                                                 |

With `--runs interrupt`, the shutdown reconciliation holds the queued turns as any shutdown does,
so `--queued keep` changes nothing then. Every change is made to `~/.bdcode` only, through the
rows production writes, and recorded in `~/.bdcode/cutover/release.json` with each row as it was;
nothing is deleted that you might want back.

With the defaults, what is left for you to do by hand after the cutover:

- **Threads whose recovery was disarmed**: open each and send a message when you want it
  continued. The list is in `release.json`.
- **Queued turns and interrupted runs**: each waits for a person. Resume the queue, or send a
  message, in each thread. An interrupted run carries a "Server shut down" notice in its transcript.
- **One-time tasks whose time passed**: they have no next slot and will not run; run one by hand
  if you still want it. Overdue interval and fixed-time tasks are at their next slot.
- **Peer links**: re-pair the other machine (the import carries a new environment identity).

Roll back from here as above; the release's changes stay in `~/.bdcode`, which the old service
does not read.

### 3.3 `go-live`: the marker off, the service on

```sh
node bd/cutover/cutover.ts go-live $flags --remove-inert-marker            # prints, changes nothing
node bd/cutover/cutover.ts go-live $flags --remove-inert-marker --execute
```

It refuses until `import` and `release` are recorded, and without `--remove-inert-marker`, which
says you have seen the inventory. Then it removes `bd-inert-home`, writes `BDCODE_HOST` and
`BDCODE_PORT` into `~/.bdcode/service.env`, runs `bdcode service install --base-dir ~/.bdcode`
(which enables and starts the unit), and checks: the unit is active, a server answers on the host
and port (its readiness record, then a connection), the scheduled tasks are as many as the import
copied. What ran is in `state.json`; a rerun after a failure continues.

When it prints `Live.`, the manual steps it lists remain:

- Repoint `t3_bridge.py`, `send_t3_project_digest.sh` and the `t3_boot_guard.py` drop-in at
  `~/.bdcode` and `bdcode`.
- Re-pair browsers, mobile and the X570 peer link. The import does not carry `environment-id`, so
  BD Code is a new environment and the old pairing links do not reach it.
- Start the dependents again: `systemctl --user start hermes-t3-notify.timer hermes-t3-briefing.timer`,
  once they point at BD Code.

The first live start still does what the product does on any restart, whatever you released: pull
request watches are read within five minutes, delegated child results are delivered to their
parents, half-finished checkpoint captures are retried. A run that was waiting on a question is
cancelled by an interrupt, not resumed; a new message asks again.

### Rolling back (until phase 4)

```sh
node bd/cutover/rollback.ts --to ~/.bdcode            # prints, changes nothing
node bd/cutover/rollback.ts --to ~/.bdcode --execute
```

From any point of the cutover. It reads the record and stops BD Code's unit (only if it is
active; before go-live it never was), puts the old unit file back where it was (and reloads
systemd), re-enables the old unit if the cutover disabled it, and starts the old units again.
Without a record, pass `--bd-unit`, `--old-unit` and `--dependents`. The import copies and never
changes the source, so until phase 4 the old service can come back as it was; work done in BD Code
after the cutover does not go back, and `~/.bdcode` stays inert if it is started by hand.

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

## What the scripts cannot check

- What the first live start does with work you chose to keep: that is the product's own restart
  behaviour, described above.

- Whether a copied session still signs in: the cookie lives in the browser.
- That a transcript reads well; the report compares counts.
- What `bdcode service install` does on the machine (linger, the user bus, the pinned runtime)
  until it runs there. It downloads nothing when the runtime is installed as in section 1.
- The real size of the migrations' growth: the margin is an estimate (section 2).
- That a start in the mode writes nothing outside its home through `node:sqlite` or the compile
  cache: both are outside the file guard and write inside the home on this build; the sentinel
  is the only check.
