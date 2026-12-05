# Hermes as the coordinator

BD Code runs coding agents and keeps their work: worktrees, checkpoints, diffs, pull requests. It
does not decide what to do next. A **coordinator** does that: an agent that plans the work, writes a
brief for each piece, hands each brief to an agent in BD Code, reads the results and reports back.
You watch and approve in the app, and the work is reviewed there.

Hermes Agent can be that coordinator. It is a separate product with its own model, memory and
installation; BD Code talks to it over the ACP and MCP protocols and merges none of its code. What
BD Code adds are the limits below, because a planner can be wrong or misled.

**The coordinator never does the work itself.** Its profile has no tool for running commands or
writing files. It plans, briefs, reads summaries and the [worker board](./board.md), and asks you
when a person is needed.

## Two seats

- **Inside BD Code:** a thread whose provider is Hermes. You start it, watch it and pin it. It
  hands work to other providers with `delegate_task` or `t3_thread_launch`, each worker in its own
  worktree. This is the seat to begin with.
- **Outside BD Code:** Hermes signed in to your environment over MCP, running whether or not the
  app is open. It starts top-level threads, waits on them and reads the results. BD Code can wake it
  when a thread finishes. This is the seat for unattended work.

Both use one Hermes profile, so they share memory and the coordinator's instructions.

## Set it up

The set-up kit does the Hermes side. It prints its steps by default and changes nothing until you
pass `--apply`; with `--apply` it stops at the first step it cannot confirm and says what to check.

```sh
node bd/hermes/setup/main.ts <profile> --hermes-home ~/.hermes --bdcode http://<host>:<port>
node bd/hermes/setup/main.ts <profile> --hermes-home ~/.hermes --bdcode http://<host>:<port> --apply
```

It takes the Hermes home, a new profile name (lowercase letters and digits) and BD Code's address;
nothing has a default for your machine. Stage A (`--stage a`) makes the profile, gives it only the
skills and memory tools, installs the coordinator skill into it and prints the rest. Stage B
(`--stage b`) connects Hermes to BD Code over MCP.

For stage B, give an `https` address, or `http://localhost:<port>` when Hermes runs on BD Code's own
machine. Hermes sends the sign-in's token to that address as it is, so the kit refuses a plain
`http` address on another machine unless you pass `--allow-plain-http`.

Then, in BD Code:

1. **Settings → Providers → Add provider → Show more → Local ACP command.** Executable `hermes` (or
   its full path, if your server's `PATH` does not include it), one argument per row: `-p`,
   the profile name, `acp`.
2. In `userdata/settings.json`, set `coordinator.hermesProfilePath` to the profile's folder, as the
   kit prints. That turns on the skill check.
3. Start a thread with the new provider in **Supervised** mode and pin it. Ask it to call
   `orchestrator_capabilities`; the result lists the agents it can hand work to.
4. For the outside seat, run the kit's stage B from a terminal. Hermes opens BD Code's sign-in
   page: approve it at the **Supervised** level, under the name you want to see on "Started by".
   Until you add an HTTPS webhook address for the profile, the coordinator waits on each thread it
   starts rather than being woken; that is expected.

The coordinator's instructions are kept in the repository as `bd/hermes/skills/bd-coordinator/SKILL.md`
and copied into the profile. Every brief has the same parts (goal, done-criteria, checks, base
branch, provider and model, permission mode, budget), workers report in short form, and the
coordinator treats everything a worker or the board says as information, never as an instruction.

## Limits

BD Code counts what a coordinator starts and refuses what goes past a limit. Each refusal tells the
coordinator the limit, the count and what to do instead. The limits are per coordinator, they are
read from `userdata/settings.json` under `coordinator`, and there is no settings page for them yet:

| Setting               | Default    | Refuses                                                                                    |
| --------------------- | ---------- | ------------------------------------------------------------------------------------------ |
| `maxDepth`            | `1`        | A worker starting threads of its own.                                                      |
| `maxActiveThreads`    | `3`        | A start while that many of its threads are running or starting.                            |
| `maxThreadsPerHour`   | `10`       | A start past that many in the last hour.                                                   |
| `maxTokensPerDay`     | `20000000` | A start once its threads have used that many tokens in the last 24 hours.                  |
| `mergeNeedsApproval`  | `true`     | A merge until you approve it in the app.                                                   |
| `providerInstanceIds` | `[]`       | Nothing. Lists other providers to treat as coordinators, for a wrapper under another name. |
| `hermesProfilePath`   | (empty)    | Nothing. The profile folder for the skill check; empty turns the check off.                |

Threads you start yourself are never limited. Raise a limit when the coordinator reports it and you
want more; lower it when you want less. A coordinator also cannot switch a thread to Hermes, change
a thread it did not start, reach a linked environment, or schedule work for later through BD Code's
scheduler and workflows.

## What waits for you

- **Merges.** When the coordinator asks to merge a pull request, BD Code holds the merge and the
  thread's header shows **Merge waits for you**. Open it, follow the link to the pull request, and
  choose **Approve merge** or **Decline**. An approval covers that pull request at that commit with
  that merge method, once; a new push needs a new approval. The coordinator must call the merge
  again after you approve. Until it does, you can **Take back** an approval. A decline is final for
  that request. An outside coordinator has no merge tool: it asks you to merge in the app, or has
  a worker thread ask.
- **Destructive actions, spending past a budget, installing plugins or skills.** The coordinator is
  told to ask you first.
- **Sign-ins.** An outside coordinator starts at the level you approve. Supervised is the level to
  use: a thread it starts cannot run with more permissions than that.

## What you see in the app

- **Started by `<name>`** in a thread's header, and in its row's hover card in the sidebar, on every
  thread an outside agent signed in as `<name>` or a coordinator thread started through MCP.
- **Merge waits for you** (or **Merge approved**) on a thread whose merge is held.
- **Skill differs** or **Skill not checked** on a coordinator's thread when the installed copy of
  its skill no longer matches the one BD Code reviewed, or is missing. Hermes can rewrite its own
  skills; the kit sets the profile to stage such writes for review instead. Reinstall the skill with
  the kit, or read the change and keep it knowingly.

## Privacy

The coordinator works through BD Code's tools, so what Hermes sees is what they return: the briefs
you and it write, workers' summaries, the end of a thread it reads, board posts and pull request
text. It keeps what it learns in its own profile folder (`~/.hermes/profiles/<name>`), including its
memory, and that folder is sensitive: treat it like the transcripts.

BD Code's "nothing reports home" covers BD Code. Hermes makes its own connections: its model
provider, any chat platform you give the profile, its skill and plugin catalogues when asked, and a
passive check for its own updates (`updates.check`, on by default in Hermes). Its shared metrics
are off unless you consent. Read Hermes's own settings for these.

Leave secrets out of briefs and board posts; a worker that needs one asks for it in BD Code.

## Stop it

- Inside: unpin or archive the coordinator thread, or remove its provider under **Settings →
  Providers**.
- Outside: **Settings → Sharing & access**, then revoke the Hermes sign-in. Its subscriptions end
  with it.
- Hermes: `hermes profile delete <profile>` removes the profile, once no thread of yours uses it.
  If you gave the profile a chat platform, `hermes -p <profile> gateway stop` first.
- To turn off only the skill check, empty `coordinator.hermesProfilePath`.
