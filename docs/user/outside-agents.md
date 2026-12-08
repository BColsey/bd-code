# Outside agents

For local coordinator-owned subagents, see [Queue delegated tasks](./delegation-queue.md).
For an agent that plans work and hands it to BD Code, see [Hermes as the coordinator](./hermes-coordinator.md).

Agents that BD Code did not start can work with an environment through its MCP
server. They can read projects and threads, start and message threads, and
check which providers and models are available. This covers Claude Code or
Codex in your own terminal, ChatGPT, and bots that support MCP. Each agent signs
in once, and you choose what it may do.

The environment is its own sign-in server: there is no hosted app and no
account service in between. Everything an agent is shown, the address it signs
in at and the thread links it is given, is the address it reached the
environment by.

## Add BD Code to an assistant app

Open the command palette (`Cmd/Ctrl+K`) and choose **Use BD Code in another
app (MCP)**, or use the button in **Settings → Sharing & access**. Pick the
app and follow the step for that app. Assistants like
Poke and Claude run in the cloud, so they can only reach an environment that
has a public `https` address; see
[Public address or relay](./remote-access.md#public-address-or-relay). To reach
your other machines through the same connection, turn on **Linked
environments** in Labs and [link them](./remote-access.md#link-another-environment).

When the app opens the sign-in page, choose what it may do and approve it. The
wizard asks for the level and gives you a code to paste. A code works once, for
5 minutes, and approves only that level.

For an app that is not listed, choose **Something else…**, add a remote MCP
server with OAuth in that app, and paste the URL. Apps that require their own
client ID cannot connect.

## Get the MCP URL

In **Settings → Environments**, open a saved environment's menu and choose
**Copy MCP URL**. The URL is the environment's address followed by `/mcp`, for
example:

```text
https://<environment-address>/mcp
```

The copied URL is the address this device is connected over, so an agent on the
same device can reach it. For an agent elsewhere, use the environment's public
address, such as `https://machine.example.com/mcp`.

- **An agent on your own computers** can use `localhost` on the host, or any
  `https` address, such as [Tailscale HTTPS](./remote-access.md#tailscale-https)
  or a public address. Signing in sends the agent's credentials to the
  environment, and agents only do that over `https` or to `localhost`. A
  plain-`http` LAN or Tailscale address, like `http://100.x.y.z:3773`, lets an
  agent find the environment but not finish signing in.
- **A hosted agent**, such as ChatGPT or a bot running in the cloud, must reach
  the environment from the internet. Give it the public address of a reverse
  proxy or relay in front of the environment. A Tailscale address only works
  from your own tailnet, and without a public address cloud assistants are not
  supported.
- **Behind a reverse proxy**, the sign-in pages and token endpoints must be
  `https` and name the public host, or the assistant refuses them. The proxy
  sends `X-Forwarded-Proto: https` and the client's address in
  `X-Forwarded-For`, and the server trusts both only from a proxy listed in
  `BDCODE_TRUSTED_PROXIES`; see
  [Behind a reverse proxy](./remote-access.md#behind-a-reverse-proxy).

## Approve a sign-in

The first time an agent connects, it opens a sign-in page on the environment,
at the address the agent reached it by. The page names the agent and where its
access goes:

- For an agent on your computer, approval returns to a `localhost` address on
  the computer that opened the page.
- For a hosted agent, approval goes to that service, such as `chatgpt.com`.
  Anyone who runs that service gets the access.

Only approve a sign-in you just started. On the environment's own page, enter a
code from **Use BD Code in another app (MCP)**, **Settings → Sharing & access**,
or `bdcode auth pairing create` on the host. A browser already signed in to the
environment with permission to manage access can approve without a code. On the
web app, **Use a sign-in code instead** opens the environment's own page.

A code from **Use BD Code in another app (MCP)** already carries the level you
picked there. With another code, choose what the agent may do here: **Auto** is
selected by default, or the closest lower mode allowed by your organization’s
policy. Approving without a code starts at **Read only**:

- **Read only** lets the agent read projects and threads and see
  the available providers and models. It cannot change anything.
- **Supervised** through **Full access** also let it start, message and stop
  threads in every project. A thread it starts or steers cannot run with more
  permissions than the mode you chose. [Workflow runs](workflows.md) choose
  their own modes, so only **Full access** (or the highest mode your
  organization's policy allows) can start, answer, resume or cancel them,
  change what workflows store, or read webhook paths. Lower modes can still
  read runs.

## What outside agents can call

Some tools only work for an agent running inside a BD Code thread, because they act
as that thread: subagents, secret requests, rendered HTML, the browser preview,
devices, and worktree handoff. They still appear in an outside agent's tool
list, but calling one returns an error saying it needs an agent running inside
BD Code.

- To hand off work, start a thread with `bd_thread_launch`, then follow it with
  `bd_thread_wait` or `bd_thread_read`, instead of `create_threads` or
  `delegate_task`.
- Tools that default to the caller's own project or thread need an explicit
  `projectId` or `threadId`.
- To list threads across projects, call `bd_thread_list` with
  `allProjects: true`, or use `bd_thread_search`.

## Claude Code

```sh
claude mcp add --transport http bdcode https://<environment-address>/mcp
claude mcp login bdcode
```

`claude mcp login` opens the sign-in page in your browser. On a machine
without a browser, add `--no-browser`, open the printed URL elsewhere, and
paste the final URL back when asked. `claude mcp list` shows `bdcode` as connected
once you approve.

## Codex

```sh
codex mcp add bdcode --url https://<environment-address>/mcp
codex mcp login bdcode
```

`codex mcp login --no-browser` prints the sign-in URL instead of opening it.
`codex mcp list` shows `bdcode` with OAuth once you approve.

Signing Codex in with ChatGPT from **Settings → Providers** on a remote
environment works from the desktop app and from a browser on the machine's own
address. From a web app opened on another address, the sign-in cannot hand its
result to the desktop app; use the pasted callback the page offers, or run
`codex login` on the host.

## ChatGPT

Add the environment as a custom MCP app in ChatGPT's apps settings:

1. Create a new app or plugin with a custom MCP server.
2. Set the server URL to `https://<environment-address>/mcp`, the environment's
   public address.
3. Choose **OAuth** for authentication. ChatGPT discovers the rest; you do not
   need a client ID or secret.
4. Create the app, then approve the sign-in page that opens.

## Other agents and bots

Any agent that supports remote MCP servers over HTTP with OAuth can connect. Give
it the MCP URL and choose OAuth, and the agent finds the sign-in settings itself.
Agents without OAuth support cannot connect.

A bot that supports MCP Events (`io.modelcontextprotocol/events`) can learn
when something happens without reading threads over and over: a turn ended, an
agent waits on a person, a guest asked something, a watched pull request woke
its thread. [Workflow runs](workflows.md) are events too: a run started, paused,
resumed or ended, or waits on a person. A bot can poll, stream, or receive each
event type by webhook, narrowed to projects and threads or to workflows and
runs; runs another run started are left out unless asked for, as subagent
threads are, and narrowing thread events to a run picks out its agent steps.
The environment keeps its latest 1,000 milestones in memory, so a bot that was
away longer, or reconnects after a restart, is told some may be missing and
should reread what it cares about. Webhooks go only to public `https` addresses,
a subscription lasts at most an hour before the bot must renew it, and signing
the bot out ends its subscriptions. To test with a receiver on your own machine
or network, start the environment with `BDCODE_MCP_WEBHOOK_ALLOWED_HOSTS` set to
its host names, for example `localhost,127.0.0.1`; those hosts may also use
plain `http`.

## Scripts on the host

On the machine that runs the environment, `bdcode thread` uses the same tools
without a sign-in:

```sh
id=$(bdcode thread start . "Find why the tests are slow")
bdcode thread send "$id" "Now fix it" --wait
bdcode thread show "$id"
bdcode thread list
```

`.` means the project that contains the current folder, or a git worktree of
its repository; a project id also works. A new thread uses the project's
default model and permission mode, and runs in the project folder unless you
pass `--worktree <base-branch>`. Its title is the message's first line, or
`--title`; add `--generate-title` to have it named from the message, as threads
started in the app are. `send` never interrupts: a busy thread gets the message
as its next turn. Pass `-` as the message to read it from stdin.

To choose the model, pass `--provider <instance-id> --model <slug>`. Add
`--option id=value` for each model option. For reasoning effort, Codex uses
`--option reasoningEffort=high`, while Claude uses `--option effort=high`.
Option ids and allowed values depend on the provider and model; use those
reported by `orchestrator_capabilities`. `true` and `false` set on/off options.

`--wait` prints the agent's reply. It exits 1 when the run fails or stops, and
2 when the agent waits for an answer you give in the app. Add `--json` for a
result that always includes the thread id.

## Remove an agent

Approved agents appear under **Settings → Sharing & access** like other clients.
Revoke one there to cut off its access immediately. A sign-in lasts 30 days;
after that the agent asks you to approve it again.
