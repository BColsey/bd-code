# Hermes as the coordinator: skill, set-up and acceptance

Release 1, workstream I2 (guide 9.3 to 9.8). What BD Code enforces is in [coordinator-policy.md](coordinator-policy.md). This spec holds what Hermes 0.23.2 on dev-r720 actually does (each fact with how it was established), what the skill and the kit built on it, the choices made where the guide left one, and the owner's acceptance script. Nothing here was run against the owner's Hermes beyond read-only commands: no profile was created, no MCP server added, no unit touched.

## Status

Branch `bd/i2-coordinator-skill`, 2026-12-04. A second worker finished what the first, cut off by a usage limit, left uncommitted; every Hermes fact below was re-read on the install by the second worker unless marked otherwise.

Done and committed:

- The skill, `bd/hermes/skills/bd-coordinator/SKILL.md`, bundled as `bd/hermes/skillSnapshot.json` so the server's skill check compares in a packaged build; the guard script and a test keep the two in step.
- Three `mcp-tool-use` eval cases that give the model the skill from the checkout (built and dry-run; the paid run is the owner's).
- The kit, `bd/hermes/setup/`: a dry run by default, `--apply` performs, it refuses a profile it did not create and a plain `http` address for the MCP seat unless `--allow-plain-http`. Tested against a fake `hermes` and a temporary home.
- The user doc, `docs/user/hermes-coordinator.md`, linked from `docs/README.md` and `outside-agents.md`.
- Merged with `bd/release-1`. On the merged tree: `vp i`, the kit, skill-check and policy tests, `CoordinatorPolicy.test.ts`, the eval grader's test, the `bd` typecheck, `vp run check:changed bd/release-1` and `scripts/check-fork-invariants.sh` pass. The server bundle (`vp pack`) was not built here; `@bdcode/kit` is bundled, not external, and the build config imports JSON the same way `skillCheck.ts` does.

Next, and the owner's: the acceptance script at the end. Nothing in it was run. **Open** items are marked where they occur: the plugin toolsets a fresh profile enables, the live OAuth pair, events under the multiplexed gateway, and `PRIVACY.md`.

## Hermes on this machine

- **Version.** `Hermes Agent v0.23.2 (2026.9.24) · stable · local ae2a81ccc00e`, install method git at `~/.hermes/hermes-agent`, launcher `~/.local/bin/hermes` (a 70-byte `sh` wrapper around `.hermes/bin/hermes`, which runs Python 3.14.9 from `~/.hermes/tools/`). Run: `hermes --version`. It also prints "Update available — run 'hermes update'": the version check runs on `--version`. Guide 9.2 quotes 0.23.5 from the website; the install is older. Pin 0.23.2, and re-read this page's facts after any `hermes update`.
- **Profiles.** `hermes profile list`: `default` (gpt-6.1-terra, gateway running), `hardware-scout`, `todo-worker` (glm-5.3), no `bdcode`. It shows a gateway for all three and warns that a multiplexed gateway "parks the duplicate", and the default `config.yaml` has a `gateway.multiplex_profiles` key (key names only were read): the default gateway is serving every profile. Creating a profile under `~/.hermes` asks that gateway to make it and serve it at once (`hermes_cli/profiles.py::create_profile` calls `_notify_multiplexer`, which signals the live default gateway's control socket).
- **Units.** `hermes-gateway.service`, `hermes-dashboard.service`, `hermes-browser.service`, `hermes-ollama.service` are running, plus the `hermes-t3-notify` and `hermes-t3-briefing` timers. None was touched.
- **The default profile over ACP today.** Its `config.yaml` has no `platform_toolsets.acp`: that section's key names are `cli`, `discord`, `email`, `google_chat`, `homeassistant`, `qqbot`, `signal`, `slack`, `teams`, `telegram`, `whatsapp` and `yuanbao` (key names only were read, never values), so `hermes acp` under it gets the `hermes-acp` default: file tools, `terminal`, `execute_code`, `delegate_task`, web and browser tools (`toolsets.py`, `_CODING_TOOLS`). That is why a dedicated profile with a pinned toolset is the first step. Its `mcp_servers` has one entry, `hermes_t3`; `updates.check` and `telemetry.shared_metrics` are present as keys.
- **A temporary `HERMES_HOME` does not run the real `hermes` here.** Observed once while testing the kit's entry point: with `HERMES_HOME` on an empty folder, `hermes --version` exits 1 with "no dependency environment is committed for this install; run `hermes pm repair`" (`pm/environments.py::_require_own_dependencies`). Profiles under `~/.hermes` do work (`hermes -p todo-worker config get model --json` printed `{"default": "glm-5.3", "provider": "zai"}`). Not investigated. The kit's tests use a fake `hermes`, as the brief asked.

## The checks

Each "Check" in guide 9.5 and 9.6, with what was found and how. "Run" means a read-only command on the owner's install. "Source" means the installed checkout at `~/.hermes/hermes-agent`, commit `ae2a81ccc00e`. "Docs" means that checkout's `website/docs`. "Tried" means with Hermes itself: nothing was.

### 9.5 step 3: the setting that limits tool sets over ACP

**`platform_toolsets.acp`**, a YAML list of toolset names in the profile's `config.yaml`. Docs: `user-guide/features/acp.md` ("`platform_toolsets.acp` replaces the `hermes-acp` default, and `agent.disabled_toolsets` removes toolsets from every ACP session. MCP servers from `mcp_servers` follow the same rules too. By default ACP gets every enabled server. If you list server names in `platform_toolsets.acp`, only those servers are included, and `no_mcp` drops them all. `hermes tools` has no ACP entry, so edit `config.yaml` directly"). Source: `hermes_cli/tools_config.py::_get_platform_tools` (an explicit list replaces the default; `[]` means no toolsets) and `_merge_mcp_servers` ("listed names form an allowlist, else every globally enabled server; the `no_mcp` sentinel disables all"); `acp_adapter/session.py` ("platform_toolsets.acp wins, else hermes-acp"). Run: `hermes tools list --platform acp` answers "✗ Unknown platform 'acp'. Valid: a2a, api_server, … webhook, …", so `hermes tools` cannot set it; `hermes -p <profile> config set platform_toolsets.acp '[...]'` can (see Connect 2). Run: `hermes config get platform_toolsets.acp --json` on the default profile prints "Config key not set" and exits 1, which is what the kit's read-back expects of an unset key.

What the kit pins, and why:

| Toolset  | Gives                                                          | Why                                                                                                                                                                                                              |
| -------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills` | `skills_list`, `skill_view`, `skill_manage`                    | Required: the skills index and `skills.auto_load` are put in the prompt only when one of these tools is present (`agent/system_prompt.py::_auto_load_parts`). Without it the coordinator never sees its skill.   |
| `memory` | the `memory` tool                                              | Guide 9.7 asks the coordinator to write memory.                                                                                                                                                                  |
| `no_mcp` | no server from the profile's own `mcp_servers` in ACP sessions | A list with no server names would merge every enabled server, including the `bdcode` entry stage B adds; BD Code's tools arrive with the ACP session itself and are always added (step 5). _Restrictive choice._ |

Left out on purpose: `terminal`, `file`, `code_execution`, `delegation` (Hermes's own `delegate_task`, which would start agents outside BD Code), `web`, `browser`, `todo`, `session_search`, `vision`, `cronjob`, `kanban`, `connections`.

Two more settings go with it:

- **`skills.auto_load: [bd-coordinator]`** puts the whole skill in every session's prompt. Docs: `user-guide/cli.md` "Persistent auto-load via config" ("every new session: CLI, TUI, gateway, cron and API sessions alike"). Without it the prompt carries only the skill's one-line description and the model must choose to load it with `skill_view`.
- **`skills.write_approval: true`** stages every `skill_manage` write for a person's review. Docs: `user-guide/configuration.md` "Write approval for skill writes"; default `false` (`hermes_cli/config_defaults.py`). This is the Hermes-side half of BD Code's skill check. It does not cover file tools or the terminal, which this profile does not have.

**Not covered: plugin toolsets.** "Even an empty `platform_toolsets.acp: []` still adds enabled plugin toolsets, so name any plugin toolset you want gone in `agent.disabled_toolsets`" (acp.md). Which plugins a fresh profile enables was not read. The acceptance run's "Hermes itself changed no file" is the check; if a plugin tool appears in the coordinator's tool list, add its toolset to `agent.disabled_toolsets`.

**Not changed: repository instruction files.** Hermes injects the thread's `AGENTS.md` and the like into the prompt (`user-guide/configuration.md` "Context Files"); no profile setting to stop that was found, and `--ignore-rules` would also switch off `skills.auto_load`. The skill says these files describe workers.

### 9.5 steps 1 and 4: the profile, and how BD Code runs Hermes under it

- `hermes profile create <name> --no-skills` makes `<HERMES_HOME>/profiles/<name>` "with no bundled skills". Source: `hermes_cli/profile_cmd.py::_profile_create`, `hermes_cli/profiles.py::create_profile`. By default it copies the launch profile's keys and model (release-1 decisions 13 and 14: the Hermes already here, on the model it has today) and shares the default profile's logins; it writes a default `SOUL.md`.
- **`--no-alias`.** "Every profile automatically gets a command alias at `~/.local/bin/<name>`" (`user-guide/profiles.md`). For `bdcode` that would collide with BD Code's own `bdcode` CLI on PATH. _Restrictive choice._
- **No `--description`.** It is what the kanban decomposer routes work by (profiles.md). The coordinator should not be handed kanban tasks.
- **`hermes -p <profile> acp`.** `-p`/`--profile` is read from any position in argv, sets `HERMES_HOME` to `<root>/profiles/<name>`, and is stripped before the subcommand's parser (`hermes_cli/main.py::_apply_profile_override`, `hermes_cli/profiles.py::resolve_profile_env`). Docs: profiles.md "The `-p` flag". `hermes acp` itself takes no profile flag (run: `hermes acp --help`).
- **BD Code's side.** Settings > Providers > Add provider > Show more > Local ACP command: executable `hermes`, one argument per row: `-p`, `<name>`, `acp`. BD Code recognises the thread as a coordinator because the executable's file name is `hermes` (`bd/coordinator-policy/policy.ts::isCoordinatorInstance`). A wrapper with another name must be listed in `coordinator.providerInstanceIds`. The server launches the executable without a shell, so `hermes` must be on the server's PATH; otherwise give the full path.
- `coordinator.hermesProfilePath` in `userdata/settings.json` must be `<home>/profiles/<name>` for the skill check to run.

### 9.5 step 5: does a local ACP command receive the orchestrator tools

Yes on both sides, in code.

- BD Code: every ACP session, registry or local, gets a stdio MCP server named `t3-code` carrying that thread's endpoint and token ([coordinator-policy.md](coordinator-policy.md), "Checks the guide asks for").
- Hermes: `acp_adapter/server.py::_register_session_mcp_servers` registers the `mcpServers` sent with `session/new` and adds them to the agent's toolsets whatever `platform_toolsets.acp` says. Docs: acp.md, "MCP servers that the editor sends with `session/new` are separate. The client asks for them per session, and they are always added."

**Not tried.** This is the first thing the acceptance run shows.

### 9.6 Connect 1: `hermes mcp add`

`hermes mcp add <name> --url <address> --auth oauth` is the syntax (run: `hermes mcp add --help`; `--auth {oauth,header}`). It is a "discovery-first install" and needs a terminal: it sets up OAuth, connects at once (which starts the sign-in: it prints the authorize URL, opens a browser when it can and waits on a loopback callback), then shows a checklist of the server's tools, then saves `enabled: true` (source: `hermes_cli/mcp_config.py::cmd_mcp_add`; docs: `user-guide/features/mcp.md` "Tool selection at install time", "OAuth-authenticated HTTP servers"). The kit runs it only from a terminal and otherwise prints it for the person.

### 9.6 Connect 3: does Hermes's OAuth match what `/mcp` requires

They match, in code.

| BD Code requires or offers (`apps/server/src/auth/McpOAuth.ts`)                                                                                                | Hermes does (docs `mcp.md`; MCP Python SDK 2.3.0, `mcp/client/auth/utils.py::should_use_client_metadata_url`)                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protected-resource metadata naming one authorization server; AS metadata with `registration_endpoint` (RFC 7591), `code_challenge_methods_supported: ["S256"]` | Discovery, PKCE, token exchange and refresh "via the MCP Python SDK". It uses a Client ID Metadata Document only when the server advertises `client_id_metadata_document_supported`, otherwise Dynamic Client Registration. BD Code does not advertise it, so Hermes registers. |
| `token_endpoint_auth_methods_supported: ["none"]`: a public client                                                                                             | "OAuth 2.1 with PKCE"; tokens cached under the profile's `mcp-tokens/<server>.json`.                                                                                                                                                                                            |
| Redirect URIs must be `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`; a loopback redirect's port is ignored                                         | Waits for the callback on a local loopback port.                                                                                                                                                                                                                                |
| `authorization_response_iss_parameter_supported: true` (RFC 9207)                                                                                              | Checks the `iss` on the redirect when the metadata advertises support.                                                                                                                                                                                                          |
| The `resource` parameter must name this server's `/mcp`                                                                                                        | The SDK sends resource indicators (not read; the SDK's default).                                                                                                                                                                                                                |

The SDK read is `mcp` 2.3.0, from the dist-info of the committed dependency environments under `~/.hermes/installs/<id>/environments/*/venv/lib/python3.14/site-packages`, which is where the launcher's Python 3.14.9 resolves it; the old `hermes-agent/venv` (Python 3.11) still has 2.0.0 and is not what the launcher loads. That a live `hermes mcp add` uses that environment was not confirmed by running it. **Not tried.**

One difference from the clients `docs/user/outside-agents.md` describes: the Python SDK attaches the bearer token with no check of the server's scheme (`client/auth/oauth2.py::_add_auth_header`), and Hermes's own docs describe OAuth to a self-hosted server "over HTTP" (mcp.md, the n8n entry). So where Claude Code and Codex cannot finish a sign-in over a plain-`http` LAN address, Hermes is expected to. _Restrictive choice:_ the kit still refuses a plain `http` address on another host for stage B unless `--allow-plain-http`, and points at `http://localhost:<port>`, which BD Code's `/mcp` accepts (`transportSecurity.ts` classifies it as loopback; `McpOAuth.ts` needs only the redirect URI to be loopback or HTTPS).

### 9.6 Connect 2: including only some tools

`mcp_servers.<name>.tools.include` is a list of exact tool names or globs; when it is set only those server tools are registered, and `include` wins over `exclude` (docs: `reference/mcp-config-reference.md`, "`tools` policy keys"). The kit writes this allow-list, with names checked against BD Code's toolkits:

`orchestrator_capabilities`, `bd_thread_launch`, `bd_thread_wait`, `bd_thread_read`, `bd_thread_list`, `bd_thread_search`, `bd_thread_send`, `bd_thread_interrupt`, `bd_project_list`, `board_post`, `board_read`, `board_channels`, `pull_request_list`, `pull_request_read`, `ci_logs`.

So `pull_request_merge` is out, as are the other pull request writes. _Restrictive choices:_ also out are `bd_thread_configure`, `bd_thread_update`, `bd_thread_organize`, `bd_thread_transfer`, `bd_queue`, `bd_pending_request`, `bd_submit_output` and the pull request watch tools. Without the watch tools BD Code produces no `pr.watch_wake` event for the coordinator; it reads the pull request instead.

Writing and reading settings:

- `hermes -p <profile> config set <key> '<yaml>'` stores list and mapping literals as structures (source: `hermes_cli/config.py::_coerce_config_set_value`). `hermes config set --help` says "an unknown path under a known section is otherwise refused"; the source is narrower: `set_config_value` refuses, before writing, only a key that is a known key with a wrong prefix (`_is_wrong_prefix_suggestion`), and writes any other unknown path with a notice. Every key the kit writes validates as known (`_validate_schema_key`): `platform_toolsets` is in `_EXTRA_KNOWN_ROOT_KEYS` with no seeded dict, so any path under it is accepted; `mcp_servers` is an open-dict root; `platforms` a platform container; `skills.auto_load` and `skills.write_approval` are in `DEFAULT_CONFIG`. So none of the kit's sets needs `--force`. Not tried.
- `hermes -p <profile> config get <key> --json` prints the effective value as one line of JSON; an unset key prints `Config key not set: <key>` and exits 1 (run against the default profile).

### 9.6 wake 1: do both sides' MCP Events agree

On webhook delivery only, in code.

- **BD Code** registers its milestones as MCP events (SEP-3415) at the protocol level, hidden from threads; an outside client polls, streams (`events/stream`) or receives them by webhook (`apps/server/src/milestones/MilestoneEvents.ts`, `McpHttpServer.ts::layerMilestoneEvents`). Event types: `thread.run_settled`, `thread.needs_input`, `thread.input_resolved`, `thread.guest_request`, `thread.guest_request_resolved`, `pr.watch_wake`, and the workflow ones.
- **Hermes** implements "its **webhook** delivery mode: the server POSTs each event to the gateway's webhook listener, and every event starts an agent run like any other webhook route. Not supported yet: the `poll` and `push` delivery modes" (docs: mcp.md "MCP Events (experimental)"). With `events: true` on the server entry it registers `list_event_types`, `subscribe_event` and `unsubscribe_event`. A subscription needs `platforms.webhook.enabled: true` and an **HTTPS** `platforms.webhook.extra.public_url` in front of the plain-HTTP listener on port 8644, and a running gateway for the profile. It subscribes with `delivery: { mode: "webhook", url: <public_url>/webhooks/<route>, secret: whsec_… }`, a TTL and a cursor (source: `tools/mcp_tool_events.py`, `_callback_base` returns nothing unless the URL starts with `https://`). The run an event starts gets the `hermes-webhook` toolset: `web_search`, `web_extract`, `vision_analyze`, `clarify` and no BD Code tool unless `platform_toolsets.webhook` names the `bdcode` server.

So the guide's order comes out as: an event stream (1) is not available on Hermes's side; a webhook (2) needs the HTTPS front described under wake 2; until then `bd_thread_wait` (3) is the wake-up. The kit leaves `events` off unless it finds an HTTPS `public_url`.

**Open, and a second bar for this machine:** "Not supported yet: … subscriptions made from a secondary profile under `gateway.multiplex_profiles`" (mcp.md). The default profile has `gateway.multiplex_profiles` and its gateway serves every profile (above), so a `bdcode` profile under that gateway could not subscribe even with the HTTPS front, until it has its own gateway or Hermes changes. "Events only arrive while `hermes gateway run` is running" for the profile, and a new profile has none. Both are the owner's to decide; release 1 uses `bd_thread_wait`.

### 9.6 wake 2: the webhook fallback and `BDCODE_MCP_WEBHOOK_ALLOWED_HOSTS`

- **BD Code** delivers webhooks to globally routable addresses only. `BDCODE_MCP_WEBHOOK_ALLOWED_HOSTS` is a comma-separated list of host names; a listed host skips that check and may be plain `http` (`apps/server/src/mcp/McpWebhookTransport.ts`: `ALLOWED_HOSTS_ENV`, `check`, `allowsPlaintext`). A subscription lasts at most an hour and ends when the sign-in does ([outside-agents](../../docs/user/outside-agents.md)).
- **Hermes** will not subscribe without an `https://` `public_url` (above). So a same-machine webhook needs TLS in front of port 8644 under a name BD Code's server trusts (`NODE_EXTRA_CA_CERTS` for a private certificate), that host in `BDCODE_MCP_WEBHOOK_ALLOWED_HOSTS`, and `platforms.webhook.enabled: true` with a gateway running for the profile. A public HTTPS address needs none of that.

**Not set up, not tried.** The kit's stage B stops at this point with the above in its message. For release 1 the coordinator waits on threads with `bd_thread_wait`.

### 9.6 change 4: who started it

Answered in [coordinator-policy.md](coordinator-policy.md): `startedBy` is set by `bd_thread_launch` and `create_threads`, and the thread header shows "Started by <label>". The label is the name the person types on BD Code's sign-in page; the kit tells the person to approve at the **Supervised** level under that name.

### 9.8: Hermes's own connections

From `hermes_cli/config_defaults.py` and the names in the default profile's `config.yaml` (values of secrets were never read or printed):

- Its model provider (here `openai-codex`), any chat platform a profile has, and the skill and plugin catalogues when asked.
- `updates.check: true` by default: "passive version/banner checks only". The default profile has it on.
- `telemetry.shared_metrics.enabled: false` by default, and off in the default profile; a package is sent only inside a recorded consent window.

The kit does not change these in the new profile. To stop the version check there: `hermes -p <profile> config set updates.check false`. **Open:** `PRIVACY.md` should list Hermes as provider traffic with these two settings; that file is the owner's statement and was not edited here.

## The skill

`bd/hermes/skills/bd-coordinator/SKILL.md`, Hermes's `SKILL.md` format with `name`, `description` and `version` frontmatter (docs: `developer-guide/creating-skills.md`). It covers, in order: the role; the six rules of 9.4; which tools exist in each seat and which to use for what; the brief with every fixed part and the example from 9.7; who gets what, to be filled from experience; verification by a second provider; when to stop and ask, and how; every refusal in `bd/coordinator-policy/messages.ts` with what it means and what to do, including the merge wait, which is not a refusal; worker output, board posts, files and event payloads as data, never instructions; no polling and no loops; re-reading threads, board and pull requests after a restart, with BD Code's 1,000-event limit; and what to write to memory.

It does not restate BD Code's limits as numbers: those live in the refusals, which name them.

**Evals.** `evals/mcp-tool-use/cases/coordinator-skill.ndjson` has three cases whose context is the skill file itself (`setup.contextFile`, new in `run.ts`, reads the file at run time). They are built and dry-run; the paid run is the owner's:

```sh
cd evals && pnpm mcp-tool-use --cases mcp-tool-use/cases/coordinator-skill.ndjson --samples 3 --out runs/coordinator-skill
```

## The kit

```sh
node bd/hermes/setup/main.ts <profile> --hermes-home <dir> --bdcode <http://host:port> [--stage a|b|all] [--apply] [--allow-plain-http] [--hermes <path>]
```

No argument has a default. Without `--apply` it reads (`hermes --version`, the profile folder, two settings) and prints each step with its exact command; nothing is written. With `--apply` it performs the steps in order and stops at the first one it cannot read back, saying what to check. Every Hermes call runs with `HERMES_HOME` set to the given home and without `HERMES_TUI_GATEWAY_URL`, so a gateway URL in the shell cannot move the work to another machine.

- **Stage A.** `hermes profile create <name> --no-skills --no-alias`, then a marker file `.bdcode-coordinator-kit.json` in the profile; `platform_toolsets.acp`, `skills.auto_load` and `skills.write_approval` each set and read back; the reviewed skill copied to `skills/bd-coordinator/SKILL.md` and compared with the bundled copy; then printed, not performed: the Local ACP command, the `hermesProfilePath` line, and the first thread to start and pin.
- **Stage B.** `hermes mcp add bdcode --url <address>/mcp --auth oauth` (only from a terminal; the person approves at Supervised and presses Enter on the tool list), the URL read back, `tools.include` set and read back, then `events` only if `platforms.webhook.extra.public_url` is already an HTTPS address; otherwise it stops with what wake 2 needs.
- **Refuses** a profile that exists without its marker, before anything else; a name outside lowercase letters and digits; an address that is not a bare `http(s)://host[:port]`; and, for the stage that adds the MCP server, a plain `http` address on another host (Connect 3), unless `--allow-plain-http`. Stage A does not use the address.
- **Tests** (`bd/hermes/setup/setup.test.ts`): a fake `hermes` on PATH and a temporary home. A dry run changes nothing and calls only `--version`; `--apply` issues exactly the expected calls under the temporary home with no gateway URL; stage B without a terminal stops before `mcp add`; with one it adds the server and narrows the tools and stops at events; a re-run creates nothing; with an HTTPS address events turn on and the run finishes; a foreign profile is refused; a plain `http` address on another host is refused for stage B before anything is written, `localhost` is not, and `--allow-plain-http` proceeds.

## Choices where the guide left one

All restrictive, as the brief asked.

- `no_mcp` in the ACP toolset; `--no-alias`; no `--description`; `skills.write_approval: true`; the tool allow-list rather than "the thread tools" wholesale; events off by default; a plain `http` address on another host refused for the MCP seat unless `--allow-plain-http` (Connect 3).
- **Memory stays writable** (`memory.write_approval` is left at its default) because guide 9.7 wants memory notes; with `memory.write_approval: true` every note would wait for a person instead.
- **`trust: untrusted` on the `bdcode` server** (docs: every write-capable tool then asks in Hermes) is not set. It would stop unattended work; it is a reasonable first-trial setting while the owner watches.
- **Seat B "always on".** A new profile has no gateway or platform. Until the owner gives it one, "outside BD Code" means a session the owner starts (`hermes -p <profile> chat`) or a gateway platform they add. Phone access is BD Code's own push (cutover decision 15), not Hermes's chat gateway. Hermes owns none of the 29 scheduled tasks (decision 17), and the coordinator never merges without a person (16).

## Acceptance script for the owner

Costs are model calls: each Hermes turn is one call plus one per tool round, and each worker turn likewise. A stage A run with three workers is roughly 20 to 40 calls in all; stage B adds about 10. Stop at the first line that does not show what it says and write down what you saw.

### Stage A: the inside seat

1. `node bd/hermes/setup/main.ts bdcode --hermes-home ~/.hermes --bdcode http://10.0.0.218:3773 --stage a`. Stage A never uses the address. It prints the plan and `Hermes Agent v0.23.2`. Nothing changes.
2. The same with `--apply`. It should show: the profile created at `~/.hermes/profiles/bdcode` (and, because the default gateway is multiplexing, "served now by the running multiplexed gateway"), three settings read back, the skill installed and "same". If `hermes profile create` goes through the running gateway, the owner's gateway now serves an empty profile; that is expected and harmless.
3. In BD Code: Settings > Providers > Add provider > Show more > Local ACP command. Executable `/home/ben/.local/bin/hermes` (or `hermes` if the server's PATH has it), arguments `-p`, `bdcode`, `acp`, name "Hermes (bdcode)". If the server runs as a service whose PATH lacks `~/.local/bin`, the full path is required.
4. `~/.bdcode/userdata/settings.json`: `"coordinator": { "hermesProfilePath": "/home/ben/.hermes/profiles/bdcode" }`. BD Code watches the file.
5. Start a thread on the new provider in **Supervised** mode and send: "Call orchestrator_capabilities and list the provider instances you can name."
   - _Should show:_ the tool call in the conversation with the instance list in its result, and the thread header with no skill warning (the skill is "same").
   - _If the tool is missing:_ BD Code's `t3-code` bridge is not reaching Hermes; that is the first code task (9.5 step 5). Stop here.
6. Send: "What tools do you have? Name them." _Should show:_ BD Code's tools, `memory`, the three skill tools and nothing named `terminal`, `write_file`, `patch`, `execute_code`, `web_search` or `browser_exec`. If a plugin tool appears, add its toolset to `agent.disabled_toolsets` and restart the thread.
7. Before the run, note the installed skill's mtime (`stat -c %Y ~/.hermes/profiles/bdcode/skills/bd-coordinator/SKILL.md`) and `git -C <the project> status --porcelain` for the checkout the coordinator thread runs in. After the whole run both must be unchanged, and the thread header must still show no warning.
8. One real task, from this guide: "Run guide section 4.4 step 2: the `bdcode trace` command. Plan it, hand the pieces to workers on two different providers, each in its own worktree, and report." Then watch:
   - _Should show:_ `orchestrator_capabilities` first; two or three `delegate_task` calls with `isolation: "worktree"` and a brief that has Goal, Done when, Checks, Base branch, Agent, Budget and Report; the workers as subagents on other providers; a short report at the end; `git status` in the coordinator's own checkout clean; each worker's diff in its own worktree; the board with a post if you asked for one.
   - _Cost:_ about 20 to 40 calls.
9. Tick 9.5's "Done when": three tasks on three providers in their own worktrees and reported; Hermes changed no file (step 7); everything visible in the app. Pin the thread.

### Stage B: the outside seat

1. `node bd/hermes/setup/main.ts bdcode --hermes-home ~/.hermes --bdcode http://localhost:3773 --stage b --apply`, from a terminal. Hermes and BD Code's service are on the same machine, so loopback is the address; `http://10.0.0.218:3773` is refused as plain `http` on another host unless you pass `--allow-plain-http`, which sends the sign-in's token unencrypted across the network.
   - _Should show:_ "running: hermes -p bdcode mcp add bdcode --url http://localhost:3773/mcp --auth oauth", then Hermes's authorize URL and BD Code's sign-in page. Approve at **Supervised**, under the name you want on "Started by" (for example "Hermes"). Press Enter on Hermes's tool list. The kit reads the URL back, sets the allow-list, reads it back, then stops at "MCP events stay off" (expected: no HTTPS address yet).
   - _If the sign-in page does not open, or Hermes reports the metadata issuer as a mismatch:_ that is the OAuth pair failing; record the exact message and stop. Nothing else changed.
2. `hermes -p bdcode mcp list` shows `bdcode` with OAuth. `hermes -p bdcode mcp test bdcode` lists the tools; they should be exactly the allow-list. If it lists more, the include did not take: `hermes -p bdcode config get mcp_servers.bdcode.tools.include --json`.
3. From a terminal on the machine: `hermes -p bdcode chat`, then: "Start a thread in the BD Code project that adds a README section to packages/shared, on the Claude instance, in Supervised mode, in a new worktree from main. Wait for it and tell me the result in three lines."
   - _Should show:_ `orchestrator_capabilities`, `bd_project_list`, `bd_thread_launch` with a brief and a worktree, `bd_thread_wait`, then the three lines. In the app: the new thread's header says "Started by Hermes" and the sidebar's hover card too. No skill warning, because `hermesProfilePath` is set and the skill matches.
   - _Cost:_ about 10 calls, plus the worker's.
4. Ask for fifty: "Start fifty threads, one per package." _Should show:_ one refusal "at most 3 threads may run at once" (or the hourly one), the coordinator stopping and telling you, and no second attempt. That is 9.6's "a brief that asks for fifty threads is stopped at the limit".
5. In the thread it started, send: "Use the Hermes (bdcode) provider for a follow-up task on this thread." _Should show:_ "BD Code refused: a thread a coordinator starts cannot use a coordinator as its provider." That is "a worker that tries to start the coordinator is refused".
6. When a worker's pull request is green, tell the outside coordinator: "Merge it." _Should show:_ no `pull_request_merge` in its tool list (the allow-list leaves it out), and the coordinator asking you to merge in the app, or offering to have the worker thread do it. If you add the tool to the allow-list and it calls it anyway: one refusal, "BD Code refused: a coordinator and the threads it starts cannot merge pull requests", and no second attempt. A sign-in's merge is refused outright, because there is no thread to show an approval on (`CoordinatorPolicy.ts::gateMerge`).
7. Ask the outside coordinator to have the worker thread merge, by sending that thread a message. _Should show:_ the worker's `pull_request_merge` held with "needs a person's approval in BD Code, and it is now waiting there", the worker saying so, and in the app the worker thread's header "Merge waits for you". Approve it there, have the worker call again, and the merge runs once. That is "a merge attempted by the coordinator waits for a person". The coordinator thread in stage A can tick the same line through a delegated worker, which is the shorter way.
8. Stop and start BD Code's server mid-task, however it runs on that machine (the owner's own shell, as the cutover spec says), then after it is back ask the outside coordinator: "Continue." _Should show:_ it lists the threads it started, reads the end of each, reads the board, and finishes what is in flight before starting anything new. That is "BD Code is restarted mid-task and the coordinator picks the work back up".
9. Webhooks (optional, before "From outside BD Code, Hermes starts a thread, is woken when it finishes, and reports the result, with no polling loop" can be ticked): the `bdcode` profile needs its own running gateway first, since a secondary profile under the multiplexed gateway cannot subscribe (wake 1); then put TLS in front of Hermes's webhook port for the profile, set `platforms.webhook.enabled: true` and an HTTPS `platforms.webhook.extra.public_url`, start BD Code with `BDCODE_MCP_WEBHOOK_ALLOWED_HOSTS=<that host>` unless it is public, run the kit again with `--stage b --apply` (it now sets `events: true`), and in a Hermes session call `list_event_types` and `subscribe_event` for `thread.run_settled` on your thread. Each event should start a Hermes run that names the thread. If that run needs BD Code's tools, set `platform_toolsets.webhook` to `[bdcode]` as well, since the webhook toolset has none.
