# BD Code: implementation guide

**Status:** draft 2, 28 November 2026. Draft 2 adds Hermes as the coordinator (section 9).
**Base:** M3 Code (`MiaAI-Lab/m3code`), commit `b04a104` (28 Nov 2026), version 1.1.0
**For:** Ben and Dan, and the coding agents doing the work

This guide says how to build BD Code from what we have decided so far. Everything marked **Verified** was read in the M3 Code source at the commit above. Everything marked **Assumed** or **Check** still needs a decision or a look at the code.

## Contents

1. [What we decided](#1-what-we-decided)
2. [What we start from](#2-what-we-start-from)
3. [Milestone 0: repository and identity](#3-milestone-0-repository-and-identity)
4. [Milestone 1: privacy hardening](#4-milestone-1-privacy-hardening)
5. [Milestone 2: plugin host v2](#5-milestone-2-plugin-host-v2)
6. [Milestone 3: markdown to plugin compiler](#6-milestone-3-markdown-to-plugin-compiler)
7. [Milestone 4: agent-built plugins and exports](#7-milestone-4-agent-built-plugins-and-exports)
8. [Milestone 5: features missing from the base](#8-milestone-5-features-missing-from-the-base)
9. [Milestone 6: Hermes as the coordinator](#9-milestone-6-hermes-as-the-coordinator)
10. [Later milestones](#10-later-milestones)
11. [How we work](#11-how-we-work)
12. [Risks](#12-risks)
13. [Open decisions](#13-open-decisions)
14. [Appendix A: file map](#appendix-a-file-map)
15. [Appendix B: what was verified](#appendix-b-what-was-verified)

---

## 1. What we decided

| #   | Decision                                                                                                                                                                       | Status                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| 1   | The product is the agent workspace described in the feature list (`agent-workspace-features.md`).                                                                              | Decided                     |
| 2   | It is called **BD Code**.                                                                                                                                                      | Decided                     |
| 3   | It is built as a fork of **M3 Code** (`MiaAI-Lab/m3code`), which is itself a fork of T3 Code (`pingdotgg/t3code`).                                                             | Decided                     |
| 4   | The privacy section of the feature list is a hard requirement: no analytics, no self-update, local diagnostics, and two provider checks at start-up that one setting can stop. | Decided                     |
| 5   | Plugins build on **M3 Code's plugin host** (`plugin.json`, panel or helper process, four slots, message bridge). We are not building on the upstream panel registry proposal.  | Decided                     |
| 6   | BD Code adds a way to **turn a markdown file into a plugin**.                                                                                                                  | Decided                     |
| 7   | "Markdown" means two things: a markdown file that compiles directly into a panel plugin, and a markdown spec that an agent turns into a plugin with code.                      | **Assumed**, please confirm |
| 8   | Plugins should also be exportable for T3 Code. Upstream T3 has no official plugin format, so this is a best-effort second target.                                              | Decided in principle        |
| 9   | The repository is a private mirror, not a GitHub fork.                                                                                                                         | **Assumed**, please confirm |
| 10  | **Hermes Agent is the brain and coordinator.** It plans the work and hands it out. BD Code runs the work and is where we review it.                                            | Decided                     |
| 11  | Hermes and BD Code are connected over ACP and MCP. We do not merge Hermes's code into BD Code.                                                                                 | Decided                     |

## 2. What we start from

### 2.1 The stack (Verified)

- TypeScript monorepo. Node `26.13.1`, pnpm `12.14.0`, and the `vp` (Vite+) command for install, build, test and lint.
- `apps/server`: the Node WebSocket server (Effect). It owns threads, providers, git, checkpoints and the CLI. The CLI binary is `t3`.
- `apps/web`: React client. `apps/desktop`: Electron shell. `apps/mobile`: Expo / React Native.
- `packages/contracts` (wire types), `packages/client-runtime` (shared client logic), `packages/shared`.
- One package per provider, source-control host and secret provider (`packages/provider-*`, `packages/source-control-*`, `packages/secret-provider-*`).
- `infra/relay`: the relay behind T3 Connect.
- `m3/plugin-host`: M3 Code's plugin host.
- `.repos/`: vendored read-only reference code. Never edit it.

### 2.2 What M3 Code already changed from T3 Code (Verified)

- No `@clerk/`, `@sentry/`, `posthog`, `@opentelemetry/` or `@effect/opentelemetry` dependency in any `package.json` outside `.repos/`.
- `scripts/check-fork-invariants.sh` fails if those packages, or three removed telemetry modules, come back after an upstream merge.
- Mobile over-the-air updates are off (`updates.enabled: false`, `checkAutomatically: "NEVER"` in `apps/mobile/app.config.ts`).
- A local-model stack: `apps/server/src/inference`, plus `provider-noname` and `provider-omp`.
- A plugin host (section 5).
- `.github/workflows/upstream-sync.yml` merges `pingdotgg/t3code` `main` when run by hand.

### 2.3 What M3 Code did not change (Verified)

These matter because our spec needs them changed.

| Area          | What is in the code                                                                                                                                                                                         | Why it matters                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Self-update   | `electron-updater` in `apps/desktop`, a full update system in `apps/desktop/src/updates/`, `apps/server/src/cli/update.ts`, and `packages/shared/src/cliRelease.ts` pointing at `MiaAI-Lab/m3code` releases | Spec says the app never downloads a program over itself                    |
| Identity      | Desktop app ID is still `com.t3tools.t3code`. Mobile slug is `t3-code`, URL schemes are `t3code*`. CLI is `t3`. Packages are `@t3tools/*`.                                                                  | BD Code needs its own identity to install beside T3 Code and M3 Code       |
| Data folder   | Default is `~/.t3` (`resolveBaseDir` in `apps/server/src/os-jank.ts`)                                                                                                                                       | BD Code would share a database with T3 Code or M3 Code on the same machine |
| Product name  | "M3 Code" appears in 588 files. "T3 Code" still appears in 181.                                                                                                                                             | Rename is wide                                                             |
| T3 services   | `DEFAULT_HOSTED_APP_URL = "https://app.t3.codes"` in `packages/shared/src/connectAuth.ts`. Eleven non-test source files reference `app.t3.codes`. Push notifications need T3 Connect.                       | Spec says nothing reports home                                             |
| OpenTelemetry | Removed entirely, and banned by the guard script                                                                                                                                                            | Spec wants optional export to our own receiver                             |
| CI            | Workflows run on `blacksmith-*` runners                                                                                                                                                                     | We need our own runners                                                    |

### 2.4 Feature list against the base

Checked by searching the source for each feature. "Present" means the code or its user doc exists. It does not mean we tested it.

| Feature area                                                                      | In M3 Code?                                     | Work for BD Code                                                                        |
| --------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------- |
| Providers: Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Pi, Muse, ACP | Present                                         | Rename only. Decide provider sign-in policy (section 12).                               |
| Hermes Agent as a provider                                                        | Present. The ACP adapter recognises it by name. | Milestone 6                                                                             |
| Accounts, load balancing, fallback models, permission modes                       | Present                                         | None                                                                                    |
| Orchestrator, subagents (`delegate_task`), MCP server for outside agents          | Present                                         | Cloud assistants currently sign in through T3 Connect. Rework that path in milestone 7. |
| **Worker message board** (`board_post`, `board_read`, `board_channels`)           | **Not found**                                   | Build (section 8)                                                                       |
| **Board page, Services page**                                                     | **Not found**                                   | Build (section 8)                                                                       |
| Worktree threads, checkpoints, thread forks, settle, snooze, pin                  | Present                                         | None                                                                                    |
| Checklist tab                                                                     | Not found by name                               | Check, then build if missing                                                            |
| Composer, question attachments, voice input, HTML replies, activity log           | Present                                         | None                                                                                    |
| Diff viewer, pull requests, merge, five source-control hosts, 1Password           | Present                                         | None                                                                                    |
| Terminal, preview browser, headless browser, device panel, SnapShot               | Present                                         | None                                                                                    |
| Pairing, Tailscale HTTPS, linked environments, guest links, background service    | Present                                         | Review each for T3 Connect dependence                                                   |
| Hosted relay, mobile push and live activities                                     | Present, on T3's infrastructure                 | Run our own (milestone 7)                                                               |
| Themes, keybindings, usage view, scheduled tasks                                  | Present                                         | None                                                                                    |
| Diagnostics: resource monitor, `triage`                                           | Present                                         | None                                                                                    |
| Diagnostics: local trace log, `trace` command, OpenTelemetry export               | **Not found**                                   | Build (section 4.4)                                                                     |
| CLI verbs in the feature list                                                     | All present except `trace`                      | Rename binary                                                                           |
| Privacy section                                                                   | Partly                                          | Milestone 1                                                                             |
| Planned: multi-thread view, goal loop                                             | Not built                                       | Milestone 8                                                                             |
| **Markdown to plugin**                                                            | Not built. Plugin host exists.                  | Milestones 2 to 4                                                                       |

---

## 3. Milestone 0: repository and identity

**Goal:** a BD Code build that installs and runs beside T3 Code and M3 Code, with its own name, data folder and repository.

### 3.1 Create the repository

GitHub's Fork button makes a public repository when the parent is public. For a private repository, mirror it.

```bash
git clone --bare https://github.com/MiaAI-Lab/m3code.git
cd m3code.git
git push --mirror git@github.com:<owner>/bd-code.git
cd .. && rm -rf m3code.git

git clone git@github.com:<owner>/bd-code.git && cd bd-code
git remote add mia https://github.com/MiaAI-Lab/m3code.git
git remote add t3  https://github.com/pingdotgg/t3code.git
git config rerere.enabled true
```

Branches:

- `main`: BD Code.
- `mia-main`: an untouched copy of `mia/main`. Only fast-forwarded.
- `sync/<date>`: one branch per upstream merge (section 11.3).

The repository does not use Git LFS.

### 3.2 Turn off what we do not run

1. In `.github/workflows/`, disable everything except `ci.yml` and `windows-tests.yml`. The release, relay, mobile EAS, AUR and PR-bot workflows all point at T3's or Mia's infrastructure.
2. Change `runs-on: blacksmith-*` to runners we have.
3. Keep `upstream-sync.yml` but change `UPSTREAM_REPO` to Mia's repository. We sync from Mia, not from T3 directly (section 11.3).

### 3.3 Rename to BD Code

> **Note:** The rule below on keeping upstream environment variables and visible integration names was superseded by [ADR-0010](../adr/0010-upstream-names-outside-the-source.md).

The rule: **change identity and visible text, leave internal names alone.** Do not rename `@t3tools/*` packages, internal types, or the 136 `T3CODE_*` environment variables. Renaming them would make every upstream merge conflict.

| What                | Where (Verified)                                                                                                                    | Change to                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Product name        | `apps/desktop/package.json` (`productName`), `apps/web/src/branding.ts` (`APP_BASE_NAME`), and 588 files with the literal "M3 Code" | "BD Code"                                                                                                                  |
| Desktop app ID      | `scripts/build-desktop-artifact.ts` (`DESKTOP_APP_ID`)                                                                              | Our own reverse-domain ID                                                                                                  |
| Mobile identity     | `apps/mobile/app.config.ts` (slug, schemes, bundle IDs, Android package)                                                            | Our own                                                                                                                    |
| CLI binary          | `apps/server/package.json` (`bin.t3`)                                                                                               | `bdcode` (see section 13, item 2)                                                                                          |
| Data folder         | `apps/server/src/os-jank.ts` (`resolveBaseDir`), `packages/shared/src/devHome.ts`, `apps/server/src/cli/browser.ts`                 | `~/.bdcode`                                                                                                                |
| Home variable       | `apps/server/src/cli/config.ts` (`T3CODE_HOME`)                                                                                     | Add `BDCODE_HOME`, read it first, keep `T3CODE_HOME` as a fallback                                                         |
| Download links      | `apps/web/src/branding.ts` (`DESKTOP_DOWNLOAD_URL`, `MOBILE_APP_URL`)                                                               | Our release page, or remove                                                                                                |
| Icons and wordmarks | `assets/`, `apps/mobile/assets`, `m3-code*.png`, `pics/`                                                                            | Our own art                                                                                                                |
| Licence             | `LICENSE`                                                                                                                           | Keep both existing copyright lines, add ours                                                                               |
| Trademark note      | `TRADEMARK.md`, `README.md`                                                                                                         | Rewrite README. State plainly that BD Code is an unofficial fork of M3 Code and T3 Code and is not affiliated with either. |

How to do the wide text rename without fighting every merge:

1. Write `bd/rebrand/rebrand.ts`: a script with a fixed replacement map ("M3 Code" to "BD Code", remaining "T3 Code" in user-visible strings to "BD Code") and an allow-list of files it must not touch (`LICENSE`, `TRADEMARK.md`, `MIA_CHANGELOG.md`, `.repos/`, attribution text, third-party licence notices).
2. Make it safe to run twice. Running it on already-renamed code changes nothing.
3. Run it once now and commit the result as one commit.
4. After every upstream merge, run it again (section 11.3). A file that conflicts only because of the name is resolved by taking the upstream side and re-running the script.

The existing data-folder migration matters: a user who ran M3 Code has data in `~/.t3`. BD Code starts with an empty `~/.bdcode`. Add an explicit one-time import command (`bdcode import --from ~/.t3`) that copies, never moves. This is also where the feature list's "migration of threads from the older database" lives. M3 Code already documents thread migration in `docs/user/thread-migration.md`.

### 3.4 Update the guard script

`scripts/check-fork-invariants.sh` currently requires Mia's paths and requires `CLI_RELEASE_REPOSITORY` to be `MiaAI-Lab/m3code`. Change it to check BD Code's rules. Add to it in every milestone. Starting list:

- `bd/` exists, with the paths we add.
- The literal "M3 Code" appears nowhere outside the allow-list.
- The default data folder is `.bdcode`.
- The telemetry package bans stay, with one exception added in section 4.4.

### 3.5 Agent instructions

`AGENTS.md` still describes T3 Code. Do not rewrite it, because it changes upstream often. Add a short block at the very top, between marker comments, that says:

- This is BD Code, a fork. Section 11 of this guide lists the fork's rules.
- New BD-only code goes under `bd/`.
- Changes to upstream files should be as small as possible, ideally one line that calls into `bd/`.
- Never touch `~/.t3`, `~/.m3` or `~/.bdcode` user data.

### 3.6 Done when

- [ ] `vp i` and `vp run dev` work from a fresh clone.
- [ ] A packaged desktop build installs beside T3 Code and M3 Code and uses `~/.bdcode`.
- [ ] No visible "M3 Code" or "T3 Code" in the app, apart from attribution.
- [ ] `scripts/check-fork-invariants.sh` passes.
- [ ] Both of us use BD Code for our own agent work from this point.

---

## 4. Milestone 1: privacy hardening

**Goal:** the privacy section of the feature list is true and a test proves it.

### 4.1 The egress test comes first

Build the test before changing anything, so each later change has something to prove it.

1. `bd/egress-test/`: start the server and web client with all outbound traffic routed through a proxy that records every host and refuses anything not on an allow-list.
2. Drive a scripted session with the free `Replay (dev)` provider that `AGENTS.md` mentions, so no real provider is needed.
3. Allow-list: loopback, plus the two start-up checks in section 4.3.
4. Second run with **Provider update checks** off: the allow-list is loopback only.
5. Fail on any other host. Print the host and the stack that opened the connection.

Run it in CI on every pull request and after every upstream merge.

### 4.2 Remove self-update

The update system is large. About 100 non-test source files across desktop, server, web, mobile
and contracts refer to it. Deleting all of it would make upstream merges painful, so it is
**stubbed, not deleted** (ADR-0009): every module keeps its exports and answers "BD Code does not
update itself. Install the new release by hand." Deleting the stubs is a later task, once we know
how often upstream changes those files.

What is true on release 1, and what the guard script holds:

1. **Desktop.** No `electron-updater` dependency or patch. The build publishes no update feed
   (`buildConfig.publish = null`), so the packaged app carries no `app-update.yml`.
   `DesktopUpdates` reports updates off, sets no feed and starts no poller; a server's request
   through the host channel fails with the reason.
2. **Release addresses.** `packages/shared/src/cliRelease.ts` names archives and no address or
   repository. `bdcode update` stays listed, explains how to install a release and exits non-zero.
3. **`bdcode service install`** takes the runtime from disk: the one under
   `<home>/runtime/versions/<version>/`, or a copy of the one the command runs from. When neither
   is there it fails and names what to do. It downloads nothing.
4. **Remote update.** `server.updateServer` and the npm release lookup refuse, and the environment
   descriptor advertises no self-update capability, so web, desktop and phone show no update
   action and no update track. No agent tool reaches either.
5. **SSH runner.** It installs only the archive the desktop app uploads, under `~/.bdcode` on the
   host, and fails with the reason otherwise.
6. **Phone.** Over-the-air updates stay off, and the release check reaches no host.
7. **The one download left is a person's own install step:** the install scripts in a release,
   which fetch that release's archive, checked against its `SHA256SUMS`. Nothing in the app calls
   them. BD Code publishes no npm package; `npx t3` names another product, and nothing here
   points at it.

Each of these is a rule in `scripts/check-fork-invariants.sh`, so an upstream merge cannot bring a
dependency, a feed, an address helper, a network import in the runtime installer, a fetch in the
SSH runner or the phone's over-the-air switch back without failing the check. To update, a person
installs the new build (section 11.4, `docs/user/updating.md`).

Keep one thing: updating a _provider's_ CLI on the user's request. That runs the provider's own
package manager and does not replace BD Code.

### 4.3 Provider update checks

Decided 2026-12-04 (release-1-cutover.md): keep M3 Code's quieter behaviour. There is no start-up
fetch of a model catalogue and no timer. Two hosts are reached, both behind the one setting
**Provider update checks** (`enableProviderUpdateChecks`, default on), and only when a provider
that is enabled and installed shows its snapshot, or a client watches a provider installation:
`registry.npmjs.org` for the latest version of a provider CLI
(`packages/provider-core/src/server/maintenanceResolver.ts`) and `releases.openai.com` for the
Codex channel (`apps/server/src/provider/Drivers/CodexDriver.ts`). `PRIVACY.md` lists both, the
egress allow-list names them, and the egress session runs with the setting on and off.

### 4.4 Diagnostics

The spec: local trace log, resource monitor, optional OpenTelemetry export to our own receiver, `trace` and `triage` commands. The resource monitor and `triage` exist. The rest does not.

1. **Local trace log.** A rotating file under `~/.bdcode/userdata/logs/`. Build on `packages/shared/src/logging.ts`.
2. **`bdcode trace` command.** Show, tail and export the local trace. Follow the pattern of the other files in `apps/server/src/cli/`.
3. **Optional export.** Put the exporter in one new package, `packages/bd-otel`. It has no default endpoint. It does nothing until the user enters a receiver address. Show a visible indicator while it is on.
4. **Guard script.** Allow `@opentelemetry/*` in `packages/bd-otel/package.json` only. Keep the ban everywhere else.
5. **Test.** With no receiver set, the egress test sees no export traffic.

For reference, the modules Mia removed can be read from T3 Code: `git show t3/main:packages/shared/src/observability.ts`. Take the structure, not the default endpoints.

### 4.5 T3 services

1. Remove the default in `packages/shared/src/connectAuth.ts` (`DEFAULT_HOSTED_APP_URL`). With no hosted app configured, T3 Connect features are unavailable and say so.
2. Go through the eleven source files that reference `app.t3.codes`. Each reference becomes a setting with no default, or is removed.
3. Remote access in this milestone is LAN, Tailscale HTTPS and SSH only.
4. Mobile push stays off until milestone 7.

### 4.6 Write it down

`PRIVACY.md` at the repository root lists every outbound request BD Code can ever make, who triggers it, and which setting stops it. Replace `docs/user/network-calls.md` with the same content. The egress test's allow-list and this file must match. Add a test that compares them.

### 4.7 Done when

- [x] Egress test passes in both setting states. Evidence: `node bd/egress-test/session.ts` on
      `bd/release-1` with this milestone's changes, 2026-12-05: every setting off, Provider update
      checks on and Push notifications on each PASS with 0 attempts off loopback.
- [x] Nothing in BD Code downloads BD Code or a replacement for it on a timer, at start-up,
      remotely or through an agent tool; the install scripts are a person's own install step
      (ADR-0009). Evidence: the tests beside each stub (`pinnedRuntime`,
      `selfUpdate`, `npmRelease`, `cli/update`, `DesktopUpdates`, `DesktopRemoteUpdates`,
      `ssh/tunnel`) and the guard script's "No self-update" rules, 2026-12-04.
- [x] `PRIVACY.md` matches the egress allow-list. Evidence: `bd/egress-test/allow-list.test.ts`
      compares the hosts, triggers and settings both ways, and the "Requests a person starts"
      table with `userActions`, both ways (18 tests, 2026-12-05).
- [x] Guard script covers every rule above. Evidence: `scripts/check-fork-invariants.sh` exits 0
      on 2026-12-05; its "No self-update" block holds 4.2, the provider-check host rule holds 4.3,
      the telemetry bans hold 4.4, the hosted-app and baked-address rules hold 4.5, and the
      allow-list tests it is run beside hold 4.6. `vp run check:changed bd/release-1` passed.

---

## 5. Milestone 2: plugin host v2

**Goal:** M3 Code's plugin host, finished and made safe enough to install plugins we did not write by hand.

### 5.1 What exists (Verified)

**Files**

- `m3/plugin-host/manifest.ts`: manifest type and validation
- `m3/plugin-host/bridgeProtocol.ts`: message types
- `m3/plugin-host/sdk/m3-plugin-sdk.ts`: browser SDK, served at `/api/m3-plugins/sdk.js`
- `m3/plugin-host/server/PluginHostManager.ts`: discovery, install, helper processes
- `m3/plugin-host/server/httpHandler.ts`: HTTP routes
- `apps/server/src/m3PluginRoute.ts`: connects the host to the server, imported once in `apps/server/src/server.ts`
- `apps/web/src/components/M3PluginSlotHost.tsx`: renders plugin frames and the plugin manager, mounted once in `apps/web/src/routes/_chat.tsx`

**A plugin** is a folder in `<data folder>/plugins/<id>/` with a `plugin.json`:

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "0.1.0",
  "description": "Optional",
  "author": "Optional",
  "icon": "Optional",
  "runtime": { "type": "static", "entry": "index.html" },
  "slots": ["right-panel"],
  "subscriptions": ["thread:selected"]
}
```

- `runtime` is `static` (an HTML file, default `index.html`) or `sidecar` (`command`, `args`, optional `env` and `healthPath`). A sidecar is a helper process the host starts on a free loopback port and proxies to.
- `slots`: `sidebar-tab`, `right-panel`, `thread-toolbar`, `modal`. Default `right-panel`.
- State is kept in `<data folder>/userdata/plugins-state.json`.

**Install** takes a git source (`github:owner/repo`, an `https` or `ssh` URL) or a local path. Git sources are cloned at depth 1. Local paths are copied, or linked when `link` is true. All plugin routes need the maintain scope.

**Routes** under `/api/m3-plugins`: list, `sdk.js`, `install`, `uninstall`, `toggle`, `reload`, `event`, `static/<id>/<path>`, `sidecar/<id>/<path>`.

**Bridge**, version 1, over `postMessage`:

- Commands from a plugin: `plugin:ready`, `thread:create`, `prompt:inject`, `file:open`, `toast:show`, `plugins:list`
- Events to a plugin (declared): `thread:updated`, `thread:selected`, `agent:spawned`, `agent:status`, `message:sent`, `workspace:changed`, `plugins:reloaded`
- SDK: `window.M3Plugin` with `on`, `command`, `toast`, `createThread`, `injectPrompt`, `openFile`, `ready`

### 5.2 What is missing or unsafe (Verified)

| #   | Finding                                                                                                                                                                    | Effect                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | `thread:create`, `prompt:inject` and `file:open` are re-sent as browser events named `m3-plugin:<command>` and acknowledged. Nothing in the apps listens for those events. | The three useful commands do nothing yet                                                               |
| 2   | Only `plugins:reloaded` is ever sent to plugins. No thread, agent, message or workspace event is emitted.                                                                  | Plugins cannot react to the app                                                                        |
| 3   | Plugin frames use `sandbox="allow-scripts allow-forms allow-same-origin"` and are served from the app's own origin.                                                        | A plugin page can reach the app's storage and signed-in API. Version 1 plugins are fully trusted code. |
| 4   | The message handler does not check which frame a message came from. The plugin ID is whatever the message says.                                                            | One plugin can act as another                                                                          |
| 5   | A sidecar gets the server's whole environment, including any provider keys in it, and runs with the user's rights.                                                         | A sidecar can read secrets                                                                             |
| 6   | No permissions, no consent screen, no pinned commit, no integrity record.                                                                                                  | Install is all-or-nothing trust                                                                        |
| 7   | Not mentioned in M3 Code's docs or changelog.                                                                                                                              | Treat as experimental. It may change under us.                                                         |
| 8   | The plugin manager is part of the frame host component, not a Settings page.                                                                                               | Hard to find, hard to extend                                                                           |

Findings 3, 4 and 5 are security fixes that M3 Code would want too. Offer them to Mia as pull requests. If they are merged, our diff gets smaller.

### 5.3 Design rules

1. **Stay compatible with version 1.** A valid M3 Code manifest stays valid. New fields are optional. The wire prefix `m3:` and `window.M3Plugin` stay. Add `window.BDPlugin` as an alias.
2. **Put new code in `bd/`.** Edit Mia's files only where a hook is needed.
3. **Three trust levels**, shown to the user at install:
   - **Panel:** static, sandboxed, no network. The default, and the only level the markdown compiler produces.
   - **Connected panel:** static, with a declared list of network origins.
   - **Helper process:** a sidecar. Runs a program on the machine. Needs explicit consent each time it is installed or updated.
4. **Plugins follow the privacy rules.** A panel cannot make a network request unless the user granted that origin.

### 5.4 Manifest version 2

All additions are optional.

```json
{
  "apiVersion": 2,
  "permissions": ["prompt:inject", "threads:create", "files:open", "events:thread"],
  "network": [],
  "contributes": {
    "commands": [{ "id": "draft-notes", "title": "Draft release notes", "prompt": "..." }]
  },
  "generatedBy": {
    "tool": "bdcode-plugin-compiler",
    "version": "0.1.0",
    "sourceSha256": "..."
  }
}
```

- `permissions`: what the plugin may ask the host to do. No entry means the command is refused. A version 1 manifest with no `apiVersion` gets a legacy grant of the version 1 commands after the user accepts a "full trust" warning.
- `network`: origins a connected panel may reach. Empty means none.
- `contributes.commands`: entries that appear in the command palette. Each inserts a prompt or starts a thread.
- `generatedBy`: written by the compiler, used to rebuild and to show where a plugin came from.

Permission names for version 2:

| Permission       | Allows                                                       |
| ---------------- | ------------------------------------------------------------ |
| `prompt:inject`  | Insert text into the composer                                |
| `threads:create` | Start a thread                                               |
| `threads:send`   | Send a message to an existing thread                         |
| `files:open`     | Open a file in the app                                       |
| `events:thread`  | Receive thread and agent status events, without message text |
| `events:content` | Receive message text                                         |
| `storage`        | Per-plugin key-value storage                                 |
| `sidecar`        | Run a helper process                                         |

Implement in `m3/plugin-host/manifest.ts` (accept and pass through the new fields) and `bd/plugin-policy/` (decide what is granted).

### 5.5 Bridge version 2

1. **Make the three commands real.** Remove the `m3-plugin:*` browser events. Call the same operations the command palette uses. Start in `packages/client-runtime/src/operations/commands.ts`. `AGENTS.md` says user-triggered capabilities should be service methods, so no new inline handler logic.
2. **Identify the sender by frame.** Keep a map from each frame's window to its plugin ID. Ignore the ID in the message. Drop messages from unknown windows.
3. **Check permission on every command.** Refuse with a clear error.
4. **Emit the events.** Derive them in the web client from the same state the sidebar uses. Send IDs, titles and status. Send message text only with `events:content`.
5. **Handshake.** `plugin:ready` returns `{ apiVersion, permissions, theme, context }`, where `context` holds the current project and thread IDs.
6. **New commands:** `threads:send`, `context:get`, `storage:get`, `storage:set`, `theme:get`. Storage lives in `<data folder>/userdata/plugins/<id>/storage.json`, capped in size.

### 5.6 Isolation

**Panels**

1. Drop `allow-same-origin`. The frame gets an opaque origin and cannot read the app's storage or use its session.
2. A panel that is a single self-contained HTML file is loaded with `srcdoc`. The host fetches the file itself and passes the text in. This is the path the markdown compiler uses.
3. A multi-file panel needs its assets fetched from an opaque origin, which carries no session. Serve them under a short-lived, per-plugin signed path. **Check** how `authenticateMediaRequest` works before designing this.
4. The host adds a content security policy to every panel document: no network by default, inline script and style allowed, images from `data:` and `blob:` only. Origins in `network` are added to `connect-src`.
5. Messages to an opaque-origin frame must use a wildcard target, so rule 2 in section 5.5 is what keeps this safe.

**Helper processes**

1. Start with a clean environment: `PATH`, `HOME`, `LANG`, temp folder, the plugin's declared `env`, and the port variables. Nothing else from the server.
2. Consent screen at install and at every update: "This plugin runs a program on this machine with your user rights."
3. Off by default in settings (section 13, item 10).
4. Kill the process group on stop, not only the parent.

**Install**

1. Record the commit hash of a git install. Updating is an explicit action that shows the new hash and re-asks for consent if permissions changed.
2. Write a lock file per plugin with the hash of every file. Refuse to load a plugin whose files changed outside the host, unless it was installed with `link` for development.

### 5.7 User interface

1. New Settings page `apps/web/src/routes/_chat.settings.plugins.tsx`, following the other settings routes. Move the manager out of `M3PluginSlotHost.tsx`.
2. For each plugin: name, version, trust level, permissions, source, enable switch, remove.
3. Install dialog: source, then a consent screen listing trust level, permissions and network origins.
4. Command palette entries: "Open plugins", plus each plugin's contributed commands.
5. Desktop and web in this milestone. Mobile later.

### 5.8 Routes and naming

Add `/api/bd-plugins` as an alias for the same handler. Keep `/api/m3-plugins` working so version 1 plugins and Mia's future changes still apply.

### 5.9 Tests

- Unit: manifest version 1 and version 2 validation, permission decisions, CSP builder, environment filter.
- Browser: a test plugin tries to read the app's storage, call the app's API, and send a message as another plugin. All three must fail.
- Integration: a sample plugin inserts a prompt, starts a thread, opens a file, and receives a `thread:selected` event.
- Egress: an installed panel that tries a network request is blocked and the egress test stays green.

### 5.10 Done when

- [ ] A hand-written sample plugin uses every version 2 command and receives events.
- [ ] The three attack tests fail safely.
- [ ] A version 1 plugin from M3 Code still loads, behind the full-trust warning.
- [ ] `docs/user/plugins.md` documents the manifest, the bridge and the trust levels.

---

## 6. Milestone 3: markdown to plugin compiler

**Goal:** write one markdown file, get an installed panel plugin. No code, no build tools, same output every time.

### 6.1 The authoring format

One `.md` file. A header block sets the manifest. The body becomes the panel.

````markdown
---
id: release-checklist
name: Release checklist
version: 0.1.0
description: Steps and prompts for cutting a release
slot: right-panel
icon: rocket
---

# Release checklist

Work through these in order.

## Before you start

- [ ] Main is green
- [ ] Changelog is up to date

## Draft the notes

```prompt title="Draft release notes"
Read the commits since the last tag and draft release notes
grouped by feature, fix and internal change.
```

## Run the checks

```thread title="Run release checks" mode="plan"
Run the full check suite and summarise any failures.
Do not fix anything yet.
```

## Reference

```file
docs/RELEASING.md
```
````

**Header fields**

| Field                           | Required | Meaning                                                                                 |
| ------------------------------- | -------- | --------------------------------------------------------------------------------------- |
| `id`                            | Yes      | Lower-case letters, digits, `.`, `_`, `-`. Same rule as `sanitizePluginId` in the host. |
| `name`                          | Yes      | Shown in the app                                                                        |
| `version`                       | No       | Default `0.1.0`                                                                         |
| `description`, `author`, `icon` | No       | Copied to the manifest                                                                  |
| `slot`                          | No       | One of the four slots. Default `right-panel`.                                           |
| `kind`                          | No       | `panel` (default, compiled) or `spec` (handed to an agent, section 7)                   |
| `commands`                      | No       | `true` to also list every prompt and thread block in the command palette                |

**Body rules**

| Markdown                                      | Becomes                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| Headings                                      | Sections. Second-level headings can collapse.                                         |
| Paragraphs, lists, tables, links, inline code | The same, as sanitised HTML                                                           |
| Task list items (`- [ ]`)                     | Checkboxes that remember their state                                                  |
| Code block tagged `prompt`                    | The text, with a button that inserts it into the composer                             |
| Code block tagged `thread`                    | The text, with a button that starts a thread with it. Optional `provider` and `mode`. |
| Code block tagged `file`                      | One link per line. Each opens that file in the app.                                   |
| Any other code block                          | A normal code block with a copy button                                                |
| Images                                        | Inlined as data, with a size cap. Remote images are refused.                          |
| Raw HTML                                      | Removed. No override in version 1.                                                    |

Permissions are worked out from the body. A `prompt` block adds `prompt:inject`, a `thread` block adds `threads:create`, a `file` block adds `files:open`, and checkboxes add `storage`. The author never writes a permission list.

### 6.2 What the compiler writes

```
release-checklist/
  plugin.json     manifest, version 2, with generatedBy
  index.html      one self-contained file: content, styles, runtime
  source.md       the original file, for rebuilds
```

- `index.html` makes no network request of any kind. Styles and script are inline. The bridge client is embedded, so it does not fetch `sdk.js`.
- The runtime is one small script, `bd/plugin-runtime/runtime.js`, that wires buttons to bridge commands, loads and saves checkbox state, and follows the app's theme.
- The same input always gives byte-identical output. No timestamps in the files.

### 6.3 Compatibility mode

`--compat m3-v1` writes a plugin that runs on unmodified M3 Code: no `apiVersion`, no `permissions`, plugin ID read from the `m3_plugin_id` query parameter, checkbox state in browser storage. This is the honest version of "works elsewhere too": it works today on the host that actually exists.

### 6.4 Where the code goes

```
bd/plugin-compiler/
  parse.ts        header and markdown to a syntax tree
  validate.ts     header rules, block rules, size limits
  render.ts       syntax tree to sanitised HTML
  emit.ts         writes the three files
  index.ts        compile(source, options) -> files
  fixtures/       input .md files and expected output folders
bd/plugin-runtime/
  runtime.js      embedded in every compiled panel
```

No new dependencies are needed. `packages/shared` already depends on `unified`, `remark-parse`, `remark-gfm`, `remark-rehype`, `rehype-sanitize`, `mdast-util-directive` and `yaml`. **Verified.**

Keep the compiler free of Effect and free of server imports, like Mia's plugin host. Then the CLI, the server and tests can all call it.

### 6.5 Four ways to reach it

`AGENTS.md` says a capability should be a service that the UI, the CLI, MCP tools and scheduled tasks can all call. So one service, four entry points.

1. **Server service.** `compile` and `compileAndInstall`. Install goes through the same consent screen as any plugin.
2. **CLI**, in `apps/server/src/cli/plugin.ts`, following the other command files:
   - `bdcode plugin build <file.md> [-o <dir>] [--compat m3-v1]`
   - `bdcode plugin dev <file.md>`: rebuild on save and reload the panel, using the host's linked install and reload route
   - `bdcode plugin install <file.md | dir | git source>`
   - `bdcode plugin list`, `enable`, `disable`, `remove`
3. **App.** In Settings → Plugins, "New from markdown": pick or paste a file, see a live preview, install.
4. **MCP tools**, in a new `apps/server/src/mcp/toolkits/plugin/` with `tools.ts` and `handlers.ts` like the other toolkits: `plugin_build_from_markdown` and `plugin_list`. An agent can build a plugin. Installing still needs the user's approval.

### 6.6 Tests

- Golden files: every fixture compiles to exactly its expected folder.
- Property test: any input either compiles or fails with a line number. It never throws and never writes partial output.
- Sanitiser: a fixture full of script tags, event handlers, remote images and `javascript:` links compiles to inert output.
- End to end: compile the example above, install it, click each button, confirm the composer text, the new thread and the opened file.
- Compatibility: the `--compat m3-v1` output loads in a stock M3 Code build.

### 6.7 Done when

- [ ] The example file in 6.1 becomes a working panel with one command.
- [ ] All four entry points work.
- [ ] `docs/user/plugins-from-markdown.md` documents the format.
- [ ] Both of us have each written one real plugin this way and used it for a week.

---

## 7. Milestone 4: agent-built plugins and exports

### 7.1 Agent-built plugins

For plugins that need logic a panel cannot express.

1. The author writes a markdown file with `kind: spec` in the header and a plain-language description in the body.
2. "Build plugin from spec" starts a thread with that file and a skill attached.
3. The skill is `skills/bd-plugins/SKILL.md`, modelled on the existing `skills/t3-workflows/SKILL.md`. It teaches an agent the manifest, the bridge, the trust levels and the rules: no network unless declared, one file where possible, no helper process unless the spec asks for one.
4. The agent writes a plugin folder in a scratch directory. It never writes into the plugins folder.
5. The host validates the folder, shows the files and the consent screen, and installs only on approval.
6. Add cases to `evals/` so we can tell whether a change to the skill made agents better or worse at this.

### 7.2 Export for T3 Code

What we know:

- Upstream T3 Code has no official plugin format. An extension SDK was proposed there and closed.
- The nearest target is an unofficial host, `ZiHao256/t3code-extensions`. It is Mac only, patches a copy of the T3 Code app, uses its own `plugin.json`, and ships a new release for each T3 Code version.

So this is a spike before it is a feature:

1. Read that project's writing and publishing docs. Its manifest fields are not on its front page and we have not read them.
2. Decide whether a compiled panel can map onto it: content as a panel, buttons mapped to its agent calls.
3. If yes, add `bdcode plugin export --target t3x`, mark it experimental, and pin the host API version it was tested against.
4. If no, stop. Record why in this guide.

Do not let this block anything else.

---

## 8. Milestone 5: features missing from the base

### 8.1 Worker message board

From the feature list:

- Tools `board_post`, `board_read` (newest first, or paged forward from a message, filterable by channel) and `board_channels`.
- The server records the author from the thread's credential. An agent cannot set it.
- Channel names follow a fixed rule and default to `general`. A message is 1 to 4,000 characters.

Build:

1. Storage and projections in the server's event store, like other thread data.
2. A toolkit in `apps/server/src/mcp/toolkits/board/`. `board_post` ignores any author in its input and takes it from the connection's thread credential.
3. Validate channel names and message length on the server.
4. Treat board text as untrusted. Render it as plain text. It is a path for one agent to inject instructions into another.
5. The Hermes coordinator (section 9) reads and posts here too. A post from an outside agent is recorded under its sign-in, never under a name it supplies.

Before starting, search `t3/main` for these tool names. If T3 Code has built them since M3 Code's last merge, take them from there instead.

### 8.2 Board page and Services page

- **Board page:** statistics, two-week bars, channel and worker tables, a live feed. A worker row opens that worker's thread.
- **Services page:** one row each for Board, Usage, Pull Requests and Scheduled Tasks. Command palette actions open it, or the board directly.

Both are new routes in `apps/web/src/routes/`, next to `_chat.usage.tsx` and `_chat.pull-requests.tsx`.

### 8.3 Checklist tab

The feature list wants a right-panel tab showing a thread's outlined steps. We did not find one by that name. Check how to-do lists are shown today, then add a right-panel view. Right-panel views are defined in `apps/web/src/rightPanelStore.ts` and rendered in `apps/web/src/components/chat/RightPanelSurfaceContent.tsx`.

### 8.4 Done when

- [ ] Three worker threads on different providers post to the board and read each other's messages.
- [ ] An agent that tries to post as another worker is recorded under its own name.
- [ ] Both pages and the tab exist on web and desktop.

---

## 9. Milestone 6: Hermes as the coordinator

**Goal:** Hermes Agent plans the work and hands it out. BD Code runs the work in worktrees and is where we review it. The two are connected over ACP and MCP. No code is merged between them.

Stage A needs no new code and can start as soon as milestone 0 is done.

### 9.1 Who does what

| Job                                                    | Hermes                        | BD Code                                                   |
| ------------------------------------------------------ | ----------------------------- | --------------------------------------------------------- |
| Decide what to do next, split the work, pick the agent | Yes                           | No                                                        |
| Remember across sessions and projects                  | Yes, in its memory and skills | Thread history only                                       |
| Run coding agents                                      | No. It asks BD Code.          | Yes. Codex, Claude Code and the rest, each in a worktree. |
| Checkpoints, diffs, pull requests, permission modes    | No                            | Yes                                                       |
| Always on, schedules, chat apps                        | Yes                           | Scheduled tasks for fixed prompts                         |
| Approval and review by a person                        | Asks for them                 | Where they happen                                         |

### 9.2 What exists

**In BD Code (Verified in the M3 Code source)**

- The ACP adapter knows Hermes. `isHermes` in `packages/provider-acp-registry/src/server/adapter.ts` matches the agent name `hermes-agent` and handles replies that arrive after its background work ends. `scripts/scenarios/hermes-wrapper-keeps-background-reply.e2e.ts` tests this.
- Any ACP agent can be added as a local command: Settings → Providers → Add provider → Show more → Local ACP command (`docs/user/providers-acp.md`).
- The same doc says ACP agents in a thread can schedule work and use the app's MCP tools. The orchestrator tools are in `apps/server/src/mcp/toolkits/orchestrator/`: `orchestrator_capabilities`, `delegate_task`, `create_threads`, `task_status`, `task_cancel`, `schedule_task`, `list_scheduled_tasks`, `delete_scheduled_task`, `request_secret`.
- ACP agents read files, edit and run commands themselves, under their own sandbox. BD Code answers their approval requests by the thread's permission mode. It shows their commands but does not run or stop them. Checkpoint rollback still restores files.
- Outside agents connect to `<environment address>/mcp` and sign in with OAuth (`docs/user/outside-agents.md`):
  - Access levels run from **Read only** to **Full access**. A thread an outside agent starts cannot run with more permissions than its level.
  - From outside, the tools are `t3_thread_launch`, `t3_thread_wait`, `t3_thread_read`, `t3_thread_list` and `t3_thread_search`. `delegate_task` and `create_threads` only work from inside a thread.
  - Events: a turn ended, an agent waits on a person, a watched pull request woke its thread. An agent can poll, stream, or receive them by webhook.
  - Webhooks go to public `https` addresses only, unless `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS` names local hosts. A subscription lasts at most an hour.
  - A sign-in lasts 30 days and can be revoked in Settings → Sharing & access.
- On the host, the CLI does the same without a sign-in: `thread start`, `thread send --wait`, `thread show`, `thread list`, with `--provider`, `--model` and `--worktree`.
- Pull request tools exist, including `pull_request_create`, `pull_request_review`, `pull_request_merge` and `ci_logs`.
- No general limit on delegation depth or fan-out was found by searching. **Check** before building one.

**In Hermes (from its documentation on 28 November 2026, version 0.23.5; not installed or run)**

- `hermes acp` serves Hermes over ACP on standard input and output.
- `hermes mcp add <name> --url <address> --auth oauth` adds a remote MCP server with OAuth. Servers are listed under `mcp_servers` in `~/.hermes/config.yaml`. Each entry can include or exclude tools. The OAuth callback listens on the machine Hermes runs on.
- Skills are folders with a `SKILL.md`, under `~/.hermes/skills/`. Hermes can edit or delete its own skills.
- A profile is a separate Hermes under `~/.hermes/profiles/<name>/`, with its own configuration, keys, memory, sessions, skills and schedules. `hermes profile create <name> --no-skills` makes an empty one.
- Out of the box, bundled skills let Hermes drive the Claude Code and Codex command-line tools itself.
- A gateway connects it to chat platforms, and it has its own scheduler.

### 9.3 Two seats, one brain

**Seat A, inside BD Code.** A pinned coordinator thread whose provider is Hermes. It gets the orchestrator tools, so it can hand tasks to other providers in their own worktrees. We watch and approve in the app.

**Seat B, outside BD Code.** Hermes running all the time, connected to BD Code's MCP address. It starts threads, waits on them and reads the results. BD Code wakes it when something happens. This seat gives schedules, unattended work and, if we choose, control from a chat app.

Both seats use the same Hermes profile, so they share memory and skills. Build seat A first.

### 9.4 Rules for the coordinator

1. **Delegate only through BD Code.** The coordinator never runs a coding command-line tool itself. Work done that way skips worktrees, checkpoints and review.
2. **The coordinator does not edit the repository.** It plans, briefs, reads results and reports.
3. **Every brief has the same parts:** goal, done-criteria, checks to run, base branch, provider and model, permission mode, and a budget.
4. **Workers report in short form.** The coordinator reads summaries and the message board, not whole transcripts.
5. **A person approves:** merges, anything destructive, spending past the budget, and plugin installs.
6. **No loops.** A thread the coordinator started cannot use the coordinator as its provider.

Rules 1 and 2 are enforced in Hermes's profile. Rules 5 and 6 are enforced in BD Code, because the brain can be wrong or misled.

### 9.5 Stage A: the inside seat

No BD Code code changes. The limits in section 9.6 do not exist yet, so stay with it while it runs.

1. Install Hermes on the development machine. Create a profile for this job with no skills, for example `hermes profile create bdcode --no-skills`.
2. Choose the model the brain runs on (section 13, item 13).
3. In that profile, turn off the tool sets that let Hermes run commands and write files when it is used over ACP. **Check** the setting name in Hermes's configuration reference. Its ACP adapter reads a per-platform tool set list.
4. Add Hermes to BD Code as a local ACP command that runs `hermes acp` under that profile.
5. Start a thread with it and ask it to call `orchestrator_capabilities`. **Check** that a local ACP command receives the orchestrator tools. If it does not, that is the first code task.
6. Install the coordinator skill (section 9.7) into the profile.
7. Run one real task from this guide through it: plan, two or three workers on different providers, results, pull request. Write down what went wrong.
8. Pin the thread. Keep its permission mode at Supervised.

**Done when**

- [ ] The coordinator thread hands three tasks to three different providers, each in its own worktree, and reports the results.
- [ ] Hermes itself changed no file in the repository.
- [ ] Everything it did is visible in the app.

### 9.6 Stage B: the outside seat, and limits

**Connect**

1. `hermes mcp add bdcode --url http://localhost:<port>/mcp --auth oauth`, then approve the sign-in page at the **Supervised** level.
2. In the server entry, include only the thread tools, the read-only pull request tools and events. Exclude `pull_request_merge`.
3. **Check** that the sign-in works. BD Code requires OAuth, and Hermes documents OAuth for remote servers, but we have not tried the pair.

**Wake the brain**

Try these in order and stop at the first that works:

1. An event stream. Both products document MCP Events. **Check** that they agree.
2. A webhook to Hermes on the same machine, with the local hosts allowed in BD Code.
3. `t3_thread_wait` on each thread it started.

After a restart or a long gap, the coordinator re-reads the threads it cares about. BD Code keeps only its latest 1,000 events in memory.

**Changes in BD Code**

| #   | Change                                                                                                                                                                              | Where                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Limits.** Per coordinator: how deep delegation can go, how many threads at once, how many per hour, and a daily spend cap. Past a limit, refuse with a clear error.               | New `bd/coordinator-policy/`, called from `apps/server/src/mcp/toolkits/orchestrator/handlers.ts` and from the outside-agent thread launch |
| 2   | **Loop guard.** Rule 6 in section 9.4.                                                                                                                                              | The same policy module                                                                                                                     |
| 3   | **Merge gate.** A setting, on by default: a coordinator or outside agent cannot merge a pull request until a person approves in the app.                                            | The pull request toolkit                                                                                                                   |
| 4   | **Who started it.** Each thread records which sign-in or parent thread started it. Show "Started by Hermes" in the sidebar and the thread header. **Check** what is recorded today. | Contracts, server, web                                                                                                                     |
| 5   | **Skill check.** When the coordinator starts, compare its installed skill with the copy in our repository and warn if they differ. Hermes can rewrite its own skills.               | `bd/hermes/`                                                                                                                               |
| 6   | **User doc.**                                                                                                                                                                       | `docs/user/hermes-coordinator.md`                                                                                                          |

**Optional**

- A chat platform on Hermes's gateway, so we can message the brain from a phone. This sends content to that platform (section 13, item 15).
- A coordinator panel, built as a BD Code plugin once milestones 2 and 3 are done: the plan, the workers, their status and the board.

**Done when**

- [ ] From outside BD Code, Hermes starts a thread, is woken when it finishes, and reports the result, with no polling loop.
- [ ] A brief that asks for fifty threads is stopped at the limit.
- [ ] A worker that tries to start the coordinator is refused.
- [ ] A merge attempted by the coordinator waits for a person.
- [ ] BD Code is restarted mid-task and the coordinator picks the work back up.

### 9.7 The coordinator skill

The skill is kept in our repository at `bd/hermes/skills/bd-coordinator/SKILL.md` and copied into the Hermes profile. It is plain markdown, so it is reviewed like code.

It covers:

- The role and the six rules in section 9.4.
- The tools for each seat and when to use which.
- The brief format. An example:

  ```
  Goal: Add the `trace` command (guide section 4.4, step 2).
  Done when: `bdcode trace tail` prints new log lines; tests pass.
  Checks: vp test run apps/server/src/cli/trace.test.ts; vp run typecheck
  Base branch: main, in a new worktree
  Agent: <provider>, <model>, permission mode Auto-accept edits
  Budget: 40 turns
  Report: what changed, what was not done, anything surprising
  ```

- Which agent gets which kind of job. We fill this table in from experience.
- Verification: an agent on a different provider reviews the work before a person does.
- When to stop and ask a person.
- What to write to memory: decisions, conventions and what failed. Never secrets, never code.

Add cases to `evals/` for the skill, as for other text that models read.

### 9.8 Privacy and security

- BD Code's "nothing reports home" covers BD Code. Hermes makes its own connections: its model provider, chat platforms, and its skill and plugin catalogues. List Hermes in `PRIVACY.md` as provider traffic, and read its own settings for updates and reporting. **Check.**
- Hermes's memory holds what it learns about our projects, on disk in its profile folder. Treat that folder as sensitive.
- Worker output and board messages are untrusted input to the brain. The limits and the merge gate exist because a misled brain can start threads.
- The sign-in level caps what its threads can do. Start at Supervised.

---

## 10. Later milestones

**Milestone 7: remote access and mobile under our own identity.** Our own relay from `infra/relay`, end-to-end encrypted. Our own push sender. Mobile apps under our own store listings. Outside-agent sign-in without T3 Connect. This is the largest single piece of work and the first to cut if time is short. If Hermes's chat gateway carries phone access and notifications (section 13, item 15), most of this can wait.

**Milestone 8: the two planned features.**

- **Multi-thread view.** Several threads on one screen, each with its own selection, draft, stream and scroll state.
- **Goal loop.** A standing objective with a success test and a bound, kept outside the conversation. With Hermes as the coordinator, the loop lives there: Hermes holds the objective and the schedule. BD Code supplies the success test (a command and its exit code) and enforces the bounds (turns, spend, time) through the limits in section 9.6. Look at Workflows (`docs/user/workflows.md`) first. It already provides durable multi-step runs.

### Rough order and size

| Milestone                               | Size for two people with agents               | Depends on                                     |
| --------------------------------------- | --------------------------------------------- | ---------------------------------------------- |
| 0. Repository and identity              | 1 to 2 weeks                                  | Nothing                                        |
| 1. Privacy hardening                    | 2 to 3 weeks                                  | 0                                              |
| 2. Plugin host v2                       | 2 to 4 weeks                                  | 0                                              |
| 3. Markdown compiler                    | 2 to 3 weeks                                  | 2                                              |
| 4. Agent-built plugins, T3 export spike | 2 to 3 weeks                                  | 3                                              |
| 5. Missing features                     | 3 to 6 weeks                                  | 0                                              |
| 6. Hermes as the coordinator            | Stage A: under a week. Stage B: 1 to 3 weeks. | 0 for stage A. The board from 5 helps stage B. |
| 7. Remote and mobile                    | 6 to 10 weeks                                 | 1                                              |
| 8. Planned features                     | 6 to 10 weeks                                 | 5, 6                                           |

These are planning ranges, not commitments. Milestones 1 and 2 can run in parallel, one person each. So can 3 and 5. Stage A of milestone 6 can start as soon as milestone 0 is done.

---

## 11. How we work

### 11.1 Rules for every change

1. New code goes in `bd/` or in a new file. A change to an upstream file should be one line that calls into ours. Mia does the same: `m3PluginRoute.ts` exists so `server.ts` needs one import.
2. Before pushing, run `vp run check:changed`. Iterate with `vp test run <files>` and `vp run typecheck`. Do not run repository-wide checks locally. CI does that.
3. Every rule we care about goes in `scripts/check-fork-invariants.sh`, so an upstream merge cannot quietly undo it.
4. Anything touching sign-in, plugin isolation, the egress allow-list, update code or deletion of user files gets a human review. Everything else can be reviewed by an agent on a different provider from the one that wrote it.

### 11.2 Using agents

- Write a spec per piece of work in `bd/specs/<name>.md`: the interface, the rules that must hold, and the list of tests. Agents implement against the spec. We own the specs.
- One task per thread, each in its own worktree, sized so the diff reads in under half an hour.
- Good agent tasks: the compiler stages against fixtures, the CLI commands, Settings pages, the board toolkit, tests.
- Keep for ourselves: the isolation design, the permission model, the egress allow-list, and every product decision in section 13.
- Once stage A of milestone 6 works, the Hermes coordinator thread hands out the tasks in this guide. We write the specs and review the results.
- A suggested split: one of us takes the server side (privacy, plugin policy, board), the other the client side (rename, Settings, compiler, pages).

### 11.3 Staying in sync with upstream

We track Mia, and Mia tracks T3 Code. That way Mia resolves the conflicts with T3 Code, and we only resolve conflicts with Mia.

Weekly:

```bash
git fetch mia
git checkout mia-main && git merge --ff-only mia/main
git checkout -b sync/$(date +%F) main
git merge mia-main
# resolve conflicts; for a file that conflicts only on the product name:
#   git checkout --theirs <file>
node bd/rebrand/rebrand.ts
scripts/check-fork-invariants.sh
vp run check:changed
# run the egress test
```

Then open a pull request from the sync branch into `main`.

Keep the `t3` remote. If M3 Code stops being maintained, we switch `mia-main` to follow T3 Code and carry Mia's changes ourselves.

### 11.4 Releases without self-update

- Desktop: build with `vp run dist:desktop:dmg`, `dist:desktop:linux`, `dist:desktop:win`. Publish as plain downloads.
- The app never checks for a new version. Release notes live on the release page.
- The client and server protocol is versioned. When they differ, the app says which side is older.

---

## 12. Risks

| Risk                                                                                             | What we do                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **M3 Code is three weeks old and small.**                                                        | Keep the `t3` remote and the weekly sync. Our own code lives in `bd/`, so moving base is possible.                                                                                                                 |
| **Merge load.** T3 Code changes daily.                                                           | Small diffs to upstream files, the rename script, the guard script, `rerere`.                                                                                                                                      |
| **The plugin host is undocumented.** Mia may change or remove it.                                | Version 1 compatibility is a rule. Offer our fixes upstream. Our additions sit beside it, not inside it.                                                                                                           |
| **Plugin security.**                                                                             | Panels only by default. Helper processes off by default. The three attack tests in section 5.9.                                                                                                                    |
| **Rename breadth.** A missed "T3" mark is a trademark problem if we ever publish.                | Guard script checks the names. Read `TRADEMARK.md` again before any public release.                                                                                                                                |
| **Provider terms.** Some providers restrict using a subscription sign-in from a third-party app. | Private use first. Before sharing BD Code with anyone else, re-read each provider's terms and prefer API keys where the terms are unclear. Load balancing across accounts must never rotate subscription accounts. |
| **The brain is a third-party agent that changes fast.** Hermes ships a new release most weeks.   | Pin the Hermes version we tested. Keep the coordinator skill in our repository. BD Code's own orchestrator still works without Hermes.                                                                             |
| **A runaway or misled coordinator.**                                                             | Limits, loop guard and merge gate in BD Code (section 9.6). Start at the Supervised level.                                                                                                                         |
| **Work that bypasses BD Code.**                                                                  | The coordinator's Hermes profile has no coding skills and no command or file tools. Every trial checks that Hermes changed no file.                                                                                |
| **Two people.**                                                                                  | Milestone 7 is the first to cut. The T3 export spike is the second.                                                                                                                                                |

---

## 13. Open decisions

1. **Repository.** Decided 2026-12-01: public, at `BColsey/bd-code`. CI runs only for pushes to `main` (`bd/adr/0007`).
2. **CLI name.** This guide uses `bdcode`. The shorter `bd` is already the command of the Beads issue tracker, which is popular with people who use coding agents, so check before taking it.
3. **App identity.** Desktop app ID, mobile bundle IDs, URL scheme.
4. **Markdown meaning.** Confirm item 7 in section 1.
5. **Local models.** Decided 2026-11-29: BD Code does whatever M3 Code does. Keep its prominence of local providers, its "local models only" mode and its local-first rule for background writing. Evidence: `bd/specs/decisions/local-text-generation-fallback.md`.
6. **Provider update checks.** Decided 2026-12-04: keep M3 Code's quieter behaviour (section 4.3).
7. **Self-update code.** Decided 2026-12-04: stub now and delete later (ADR-0009). The stubs are
   guarded; deleting them is a later task.
8. **Remote access before milestone 7.** LAN, Tailscale and SSH only (recommended), or bring our own relay forward.
9. **Mobile.** In scope for the first usable version, or after?
10. **Helper-process plugins.** Allowed behind a setting (recommended), or not at all for now.
11. **Upstream fixes.** Offer the plugin security fixes to M3 Code as pull requests?
12. **T3 export.** Worth the spike in milestone 4, or drop it?
13. **Brain model.** Which provider and model Hermes runs on. A stronger model coordinates better and costs more. A local model keeps the plan on our own machines.
14. **One brain or two.** One Hermes shared by both of us, or one each. Hermes profiles do not share memory.
15. **Phone access.** Use Hermes's chat gateway for phone control and notifications for now, in place of our own relay and push. It sends content to the chat platform we pick.
16. **Merges.** Can the coordinator ever merge without a person? Recommended: no.
17. **Schedules.** Recommended: Hermes owns schedules that need judgement, and BD Code's scheduled tasks keep fixed prompts.

---

## Appendix A: file map

Paths in M3 Code at commit `b04a104`.

**Plugin host**

| Path                                           | Purpose                              |
| ---------------------------------------------- | ------------------------------------ |
| `m3/plugin-host/manifest.ts`                   | Manifest type and validation         |
| `m3/plugin-host/bridgeProtocol.ts`             | Bridge message types, version 1      |
| `m3/plugin-host/sdk/m3-plugin-sdk.ts`          | Browser SDK source                   |
| `m3/plugin-host/server/PluginHostManager.ts`   | Discovery, install, helper processes |
| `m3/plugin-host/server/httpHandler.ts`         | HTTP routes                          |
| `m3/plugin-host/PluginHostManager.test.ts`     | Tests                                |
| `apps/server/src/m3PluginRoute.ts`             | Server hookup                        |
| `apps/web/src/components/M3PluginSlotHost.tsx` | Frames and manager UI                |
| `apps/web/src/routes/_chat.tsx`                | Where the frame host is mounted      |

**Identity**

| Path                                                | Holds                                             |
| --------------------------------------------------- | ------------------------------------------------- |
| `apps/desktop/package.json`                         | `productName`                                     |
| `scripts/build-desktop-artifact.ts`                 | `DESKTOP_APP_ID`                                  |
| `apps/mobile/app.config.ts`                         | Mobile slug, schemes, bundle IDs, update settings |
| `apps/server/package.json`                          | CLI binary name                                   |
| `apps/web/src/branding.ts`                          | App name, download links                          |
| `apps/server/src/os-jank.ts`                        | Default data folder                               |
| `apps/server/src/cli/config.ts`                     | Home variable                                     |
| `packages/shared/src/devHome.ts`                    | Data folder inside worktrees                      |
| `LICENSE`, `TRADEMARK.md`, `README.md`, `AGENTS.md` | Legal and agent text                              |

**Update code**

| Path                                                               | Holds                                     |
| ------------------------------------------------------------------ | ----------------------------------------- |
| `apps/desktop/src/updates/`                                        | Desktop update system                     |
| `apps/desktop/src/electron/ElectronUpdater.ts`                     | Updater wrapper                           |
| `patches/electron-updater@6.8.9.patch`                             | Patch to the updater dependency           |
| `apps/server/src/cli/update.ts`, `updateProgress.ts`, `install.ts` | CLI update and install                    |
| `apps/server/src/desktopUpdate/`                                   | Server side of desktop updates            |
| `packages/shared/src/cliRelease.ts`                                | Release repository and download addresses |
| `docs/user/updating.md`                                            | User doc                                  |

**Privacy**

| Path                                 | Holds                           |
| ------------------------------------ | ------------------------------- |
| `scripts/check-fork-invariants.sh`   | The guard script                |
| `packages/shared/src/connectAuth.ts` | Default hosted app address      |
| `packages/contracts/src/settings.ts` | `enableProviderUpdateChecks`    |
| `packages/shared/src/logging.ts`     | Logging, base for the trace log |
| `docs/user/network-calls.md`         | Current network statement       |

**Hermes and coordination**

| Path                                                             | Holds                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------ |
| `packages/provider-acp-registry/src/server/adapter.ts`           | Hermes detection (`isHermes`)                          |
| `scripts/scenarios/hermes-wrapper-keeps-background-reply.e2e.ts` | Hermes scenario test                                   |
| `docs/user/providers-acp.md`                                     | Adding a local ACP command, and what ACP agents can do |
| `docs/user/outside-agents.md`                                    | MCP address, sign-in, access levels, events, host CLI  |
| `apps/server/src/mcp/toolkits/orchestrator/`                     | Orchestrator tools                                     |
| `apps/server/src/mcp/toolkits/pullRequests/`                     | Pull request tools                                     |
| `apps/server/src/cli/thread.ts`                                  | The `thread` CLI commands                              |

**Patterns to copy**

| Path                                                                                           | Use as a model for        |
| ---------------------------------------------------------------------------------------------- | ------------------------- |
| `apps/server/src/cli/theme.ts` and neighbours                                                  | New CLI commands          |
| `apps/server/src/mcp/toolkits/workflow/`                                                       | New MCP toolkits          |
| `apps/web/src/routes/_chat.settings.*.tsx`                                                     | New Settings pages        |
| `skills/t3-workflows/SKILL.md`                                                                 | The plugin-building skill |
| `apps/web/src/rightPanelStore.ts`, `apps/web/src/components/chat/RightPanelSurfaceContent.tsx` | New right-panel views     |

## Appendix B: what was verified

Read directly in the source at commit `b04a104`:

- Everything in sections 2.1 to 2.3, 5.1 and 5.2, and every path in Appendix A.
- The feature table in 2.4, by searching for names. A feature marked "Present" was found in code or user docs. It was not run.
- The dependency list in 6.4.
- The BD Code half of section 9.2.

Not verified:

- That the app builds and runs. Nothing was executed.
- What `enableProviderUpdateChecks` gates today.
- How plugin routes are authenticated in detail.
- Whether `service install` downloads anything.
- Whether T3 Code has added the message board since M3 Code's last merge.
- The manifest format of the unofficial T3 extension host.
- Anything about Hermes beyond its documentation. Hermes was not installed or run.
- That a local ACP command receives the orchestrator tools.
- That Hermes's MCP sign-in and events work with BD Code's.
- Whether BD Code already limits delegation depth or fan-out.
- Time estimates. They are judgement, not measurement.

This guide is not legal advice. Read `TRADEMARK.md` and each provider's terms before sharing BD Code outside the two of us.
