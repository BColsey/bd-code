<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-light.svg" />
    <img src="assets/brand/lockup-dark.svg" width="372" alt="bd code, a tool by nebnet" />
  </picture>
</p>

# BD Code

BD Code is a workspace for coding agents: one app that runs Codex, Claude Code, OpenCode, Cursor, Grok, Antigravity, Pi and other agents, each in its own worktree, where you review their work. BD Code is a tool by Nebnet.

It is an **unofficial fork** of [M3 Code](https://github.com/MiaAI-Lab/m3code), which is itself a fork of [T3 Code](https://github.com/pingdotgg/t3code). BD Code is not affiliated with, endorsed by or maintained by T3 Tools, Inc. or MiaAI-Lab. Their names appear here only to say what this project is derived from; "T3 Code", "T3 Connect" and "T3" are trademarks of T3 Tools, Inc.

BD Code is being built for two people, in milestones. The plan, with what is decided, what is verified and what is still open, is [bd/specs/implementation-guide.md](./bd/specs/implementation-guide.md). Until it says a milestone is done, assume that milestone's features are not there yet.

## What BD Code sets out to add

- **Nothing reports home.** No analytics, no crash reporting and no self-update. A local trace log you can read and export, and an egress test that fails the build if the app talks to a host that is not on a published allow-list.
- **Markdown becomes a plugin.** One markdown file compiles into a panel plugin, with prompts and checklists that drive the app. The same markdown can also be handed to an agent to build a plugin with code.
- **A safer plugin host.** Sandboxed panels, permissions the user grants one by one, and helper processes off by default.
- **A worker message board**, so agents in different threads on different providers can leave each other notes.
- **Hermes Agent as the coordinator**: it plans and hands out work; BD Code runs it in worktrees, where a person reviews it.

## What it starts from

Everything M3 Code and T3 Code do today still works. That includes the providers above, worktree threads, checkpoints, diffs and pull requests, the terminal and preview browser, remote access over your own network, and M3 Code's local-model support. M3 Code's changes are listed in [MIA_CHANGELOG.md](./MIA_CHANGELOG.md), and [T3 Code's README](https://github.com/pingdotgg/t3code#readme) describes the app in detail.

One thing differs from day one:

- The app is called **BD Code**. It installs beside T3 Code and M3 Code and keeps its own data in `~/.bdcode`. It never reads, moves or deletes `~/.t3` or `~/.m3`.

## Develop

You need [Vite+](https://viteplus.dev/guide/) (`vp` provides the pinned Node and pnpm versions). Then, from a fresh clone:

```sh
vp i
vp run dev
```

Read [AGENTS.md](./AGENTS.md) first. It starts with the rules for this fork: new code goes under `bd/`, changes to upstream files stay as small as possible, and `scripts/check-fork-invariants.sh` must pass before every push.

This repository tracks M3 Code, which tracks T3 Code, so that M3 Code resolves the conflicts with T3 Code and this fork resolves only its own. The procedure for the weekly merge is section 11.3 of the implementation guide.

## Credits and licence

T3 Code is built by [T3 Tools](https://github.com/pingdotgg/t3code) and its contributors. M3 Code is built by [MiaAI-Lab](https://github.com/MiaAI-Lab) and its contributors. BD Code builds on both and keeps their copyright notices.

Released under the [MIT License](./LICENSE), the same as upstream. The licence covers the source code only; see [TRADEMARK.md](./TRADEMARK.md). Third-party notices are in [third-party-licenses](./third-party-licenses).
