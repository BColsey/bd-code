# BD Code

BD Code is a minimal GUI and workspace for coding agents. A Node WebSocket server wraps provider CLIs
and agents (Codex, Claude Code, OpenCode, Cursor, Grok, Antigravity, Kiro, Pi, Muse Code, fx) and
serves web, desktop, and mobile clients.

## Fork rules

- **BD-only code** lives under `bd/` or in a new file. A change to an upstream file stays as small
  as possible, ideally one line that calls into `bd/`.
- **Data folders:** BD Code stores its own data in `~/.bdcode`. Never start a server against, open
  read-write, move, or delete `~/.t3`, `~/.m3`, or `~/.bdcode` user data.
- **Rebrand tool:** After an upstream merge, run `node bd/rebrand/rebrand.ts` instead of renaming
  anything by hand. It fails and names the file when upstream moved something it edits.
- **Fork-owned files:** `AGENTS.md`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `LICENSE`, and
  `TRADEMARK.md` are BD Code's own. When an upstream merge conflicts on them, keep this side.
- **Invariants check:** `scripts/check-fork-invariants.sh` must pass before every push. The fork's
  plan and rules are in [bd/specs/implementation-guide.md](bd/specs/implementation-guide.md), and
  its decisions in [bd/adr/](bd/adr/).

## Surfaces and principles

BD Code has three client surfaces: **web** (served locally through `bdcode`), **desktop**
(Electron wrapping the web client and bundled server), and **mobile** (React Native for iOS and
Android, built locally from `apps/mobile`). There is no hosted web app, hosted relay, or app-store
distribution; see [docs/user/own-relay.md](docs/user/own-relay.md) and
[docs/user/encrypted-remote-control.md](docs/user/encrypted-remote-control.md) for remote access
options (the hosted relay is unavailable in BD Code).

BD Code inherits a set of practical engineering defaults from the codebase it started from: prefer
simple systems over inherited complexity, understand the real constraint first, aim for the
smallest model that makes correct behavior unsurprising, measure twice and cut once, and resist
scope creep. Treat the guidance below as strong defaults that the developer's instructions can
override.

## Terminology

- **you** = the agent reading this file. **maintainers** = the people building BD Code. **user** =
  person driving coding agents in BD Code. **agent** = coding agent running inside BD Code.
- Domain terms (environment, project, thread, turn, provider, checkpoint, etc.):
  [00_glossary.md](docs/internals/00_glossary.md).

## The three ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID you found by matching
   a name, path, or worktree string. Your own agent process has this worktree's path in its argv,
   and this machine runs several other dev servers at once. Kill only a PID you captured at spawn,
   or the owner of your port from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to the live install.** `~/.bdcode/userdata` is the developer's real BD Code database,
   in use while you work (and `~/.t3/userdata` or `~/.m3/userdata` may hold other installs).
   Reading or copying from `~/.bdcode/userdata` is fine when seeding an isolated dev directory. Never
   start a server against it, never open it read-write, and never clean it up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin
   and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into
   the bundle and silently breaks every remote browser.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing
everywhere else. Before calling frontend work done, walk this list and say which entries applied:

- **Entry points.** Chat view, Settings, command palette, and keybindings. Fixing one is not fixing
  the feature.
- **Clients.** Web, desktop (Electron shell/IPC), and mobile (React Native). Shared logic lives in
  `packages/client-runtime`.
- **Providers.** Every provider adapter needs a decision, even if the decision is "not supported here".
- **Agents.** Capabilities a user triggers should be service methods reachable by MCP tools and
  scheduled tasks, not inline handler code.
- **Contracts.** Wire changes go in `packages/contracts` so server, web, mobile, and desktop follow.
- **Reverse states.** Every way in needs a way out and a way to see it (snooze/unsnooze,
  close/reopen). A one-way door is a bug.
- **Connection modes.** Local, SSH, Tailscale, and self-hosted relay
  ([own-relay.md](docs/user/own-relay.md),
  [encrypted-remote-control.md](docs/user/encrypted-remote-control.md)); multi-device and
  multi-environment. The hosted relay is unavailable.
- **Languages.** Translate user-facing copy in `apps/{web,mobile}/src/i18n/translations`
  (`vp run i18n:generate` / `vp run i18n:check`) and `apps/marketing/src/i18n`. See
  [14_i18n.md](docs/internals/14_i18n.md).
- **Docs.** Check whether the change makes existing guidance inaccurate. Follow
  [Documentation](#documentation).

## Dev servers and test data

See [00_development.md](docs/operations/00_development.md) for setup, ports, seeding
(`vp run migrate-dev-db`), and
[reusable dev auth](docs/operations/00_development.md#reusable-dev-credential). Agent-specific rules:

- **Worktree setup:** Wait while `.t3/setup-running` names a live PID; do not run `vp i`
  concurrently. If no `.t3/setup-*` marker exists, run `vp i` yourself.
- **Process lifecycle:** Start dev servers, Metro, and builds from your own shell so they exit with
  your session—never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked. Stop
  background tasks with your harness's own stop (`vp` does not forward SIGTERM to child Vite/server
  processes).
- **Sharing (`vp run dev --share`):** Wait for `pairingUrl:` and hand the full URL to the user.
  Never wire `tailscale serve` by hand, open the URL yourself, or consume the user's one-time
  pairing link. Mint another with `node apps/server/src/bin.ts pair` if needed.
- **Test data:** Always copy in (never symlink) and refresh `statev2.sqlite`, not `state.sqlite`.
  Bring `secrets` / `settings.json` only if the flow under test needs them.
- **Extra checkouts:** Put `git worktree add` next to this worktree, not in `/tmp`, and remove it
  when done.

## Verifying

- Before you push, run `scripts/check-fork-invariants.sh` and `vp run check:changed`. **Do not run
  repo-wide checks** (`vp check`, `vp run -r test`, `vp run -r typecheck`) unless asked—CI owns the
  full suite.
- Iterate with `vp test run <files>` (add `-t "<name>"` for large files) and `vp run typecheck`
  (`effect-tsgo tsrs --noEmit`). Run `node -e` snippets from the owning package (`effect` does not
  resolve from repo root).
- Follow [15_testing.md](docs/internals/15_testing.md) for what to test, bug-fix proof, draining
  async work (no sleeps/polling), web browser tests (`await using screen = await render(...)`), and
  real-app [Scenarios](docs/internals/15_testing.md#scenarios) (`vp run scenarios:prove`).
- Give user-visible frontend changes one integrated pass in a real client:
  [test-bd-app](.agents/skills/test-bd-app/SKILL.md) for web,
  [test-bd-mobile](.agents/skills/test-bd-mobile/SKILL.md) for mobile (primary agent only; subagents
  do not launch dev servers). Inspect the rendered result and walk the flow as a user using the
  feature—checking layout, visual hierarchy, and ergonomics—and fix anything rough until you are
  satisfied before handing back. Use the free `Replay (dev)` provider unless the change depends on a
  real provider (then pick its cheapest model, e.g. Haiku or Luna). On mobile, run
  `vp run mobile:install <ios|android> [device-id]` before Metro rather than rebuilding from scratch.

## Evals

`evals/` checks how real models behave with BD Code's model-facing text: agent instructions, MCP
tool descriptions and schemas, and generated titles. Before changing that text, read
[evals/README.md](evals/README.md) and run the evals it names. When fixing a model behavior bug, add
a case that fails before the fix.

## Pull requests

- The repository is `BColsey/bd-code` on GitHub (`origin` is GitHub); use `gh` for GitHub
  operations.
- Never make a PR unless the developer explicitly asks you to do so.
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. End with the model and harness that
  did the work.
- UI changes need before/after images; motion or timing needs a short video. Upload PR evidence to
  GitHub—never commit PR-only screenshots or assets.
- One request is one PR. Split only when asked. Outside contributions follow
  [CONTRIBUTING.md](CONTRIBUTING.md#one-problem).
- When babysitting: call `watch_pull_request` and end your turn. Do not poll or sleep. Verify each
  bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay
  quiet when nothing is new; stop when bots are green on the latest commit.

## Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span
  components, and implementation traps that are hard to discover from the source. Before adding a
  paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers
  the question, leave it out.
- Do not document every feature, enumerate fields, methods, constants, timeouts, or migration
  numbers, narrate control flow, maintain file catalogs, or append PR summaries. Anything that can
  drift will drift; types, tests, and code already record the implementation. The glossary defines
  shared vocabulary; it is not a feature index.
- A local reason the code can't show goes in a short nearby code comment. Use an internal doc when
  the reasoning crosses boundaries or needs context the code cannot carry well. Link to the
  relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not
  append another account of the new behavior. A new internal page needs a distinct, durable reason
  to exist.
- `docs/user/` helps users accomplish tasks in the shipped product's voice, without implementation
  details or contributor tooling. Focus on what a feature does, how to start, and anything
  unintuitive—not descriptions of buttons, layouts, or UI tweaks.
- `docs/operations/` holds maintainer setup, release, and debugging runbooks. Keep end-user server
  instructions in `docs/user/`.

## Plans and work artifacts

- Do not commit implementation plans, research notes, or agent scratch files (keep temporary
  material outside the worktree).
- Track active maintainer work in its GitHub issue or project item. A merged PR is the
  implementation record.

## Where code lives

- `bd/` - BD Code's own packages, specs, ADRs, brand assets, rebrand tool, and egress tests.
- `apps/server` - WebSocket, event-sourced orchestration (`Orchestrator` → `EventSink` →
  `EffectWorker`), providers, checkpointing. Read
  [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` - React/Vite UI. `apps/desktop` wraps it; `apps/mobile` is React Native;
  `apps/marketing` is the site.
- `packages/contracts` - Effect/Schema wire contracts plus small derived helpers. No heavy runtime
  logic.
- `packages/shared` - shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` - client connection and domain state shared by web and mobile.
- `.repos/` - vendored read-only references. Never edit or import from them (`vpr sync:repos`
  updates them; if sparse-checked-out, read via `git show origin/main:.repos/<path>`).

### Internal docs by area

Read the matching doc before changing code in that area; code review enforces them.

| Area                                       | Read first                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture & orchestration               | [00_glossary.md](docs/internals/00_glossary.md), [01_architecture.md](docs/internals/01_architecture.md)                                                                                          |
| Server Effect services & errors            | [02_effect-services.md](docs/internals/02_effect-services.md)                                                                                                                                     |
| Providers & ACP                            | [03_providers.md](docs/internals/03_providers.md)                                                                                                                                                 |
| Auth, MCP, guest links, assets, security   | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md)                                                                                                       |
| Remote routes, peer links, previews        | [05_remote.md](docs/internals/05_remote.md)                                                                                                                                                       |
| Relay & Connect architecture (hosted off)  | [06_t3-connect.md](docs/internals/06_t3-connect.md)                                                                                                                                               |
| Server updates & crash recovery            | [07_server-updates.md](docs/internals/07_server-updates.md)                                                                                                                                       |
| Client connection & sync runtime           | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                                                                                                                               |
| Web UI primitives, styles & React Compiler | [10_web-ui.md](docs/internals/10_web-ui.md)                                                                                                                                                       |
| Mobile layout, navigation & dev lifecycle  | [11_mobile-layout.md](docs/internals/11_mobile-layout.md), [12_mobile-navigation.md](docs/internals/12_mobile-navigation.md), [13_mobile-development.md](docs/internals/13_mobile-development.md) |
| Translations & UI copy                     | [14_i18n.md](docs/internals/14_i18n.md)                                                                                                                                                           |
| Writing & reviewing tests                  | [15_testing.md](docs/internals/15_testing.md)                                                                                                                                                     |
| Wire budgets, server metrics & perf        | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)                                                                                                                     |
| Repo & package scripts                     | [17_scripts.md](docs/internals/17_scripts.md)                                                                                                                                                     |

## Taste

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in
  `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative). Keep
  raw RPC clients inside `rpc/`.
- Server features are Effect services using `Effect.fn("Service.operation")` with thin transport
  handlers; see [02_effect-services.md](docs/internals/02_effect-services.md).
- `apps/web/src/components/ui` exports own their look (`shadcn/no-restyle` enforces this); see
  [10_web-ui.md](docs/internals/10_web-ui.md).
- Inferred types over annotations. `any` is the enemy.
- Default to no comment. Write one only for a constraint, external quirk, or invariant the code
  can't show (1–4 lines max; `t3code/no-low-value-comments` enforces this).
- React effects are only for synchronizing with external systems. Derive in render and act in
  handlers; any remaining effect states its reason via
  `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- No continuously repainting animations; they peg the GPU on high-refresh displays.
- Security matters, but do not over-index on dev-mode or maintainer-only features. Read
  [SECURITY.md](SECURITY.md) before auditing or triaging reports.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before
  breaking it.
