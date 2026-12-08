# FAQ

## Is BD Code a harness?

No. A harness is what turns an LLM into an agent: it gives the model tools, a way to call them, runs them, and hands the results back. Claude Code is kind of a harness. It is an interface (the TUI, the Code tab in the desktop app) plus a harness underneath (the Anthropic Agent SDK). Codex is the same split: the app plus the Codex App Server. BD Code uses those harnesses. It is not a harness, and it does not work without one.

Chef = LLM. Kitchen = harness. BD Code = the restaurant that lets you bring whatever kitchen you want. BD Code's MCP server is a cookbook handed to the kitchen, though the agent only opens it when asked.

Bring your own: Claude Code, Codex, Cursor, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, or fx. [Provider setup](./install.md#providers)

## Why use BD Code instead of Claude Code or the Codex app?

What you get:

- Bring your own sub. Claude, Codex, and whatever else you already have installed.
- Remote access. Run `bdcode up` on any machine and connect from your desktop, browser, or phone.
- Mobile companion app built from the repository.
- MIT-licensed source code you can inspect, self-host, or fork under your own branding.

Every harness works behind the same interface, so you can focus on building. [Install](./install.md)

## Can I use BD Code with my Claude Code subscription?

Yes.

## How much does BD Code cost?

Nothing. BD Code is free and open source (MIT); you bring your own provider subscription or API keys. [Install](./install.md)

## Why is my Claude 5-hour limit draining so fast?

It shouldn't anymore. BD Code drives Claude through Anthropic's Agent SDK, and Anthropic's 5h meter used to charge Agent SDK usage about 1.7x more than using Claude Code directly. Weekly limits were never affected. Since v0.1.7, Claude in BD Code drains your 5h limit at the same rate as Claude Code. Still seeing it? [Update BD Code](./updating.md) on the machine that runs your agents.

## How do I use BD Code remotely?

Your agents run wherever BD Code runs: your desktop, a server, or a VPS, and you connect from anywhere. Run `bdcode up` on that machine and pair over the local network or Tailscale, or put a public address of your own in front of it. [Remote access](./remote-access.md)

## How do I use BD Code on my phone?

Get the app from BD Code's [releases](https://github.com/BColsey/bd-code/releases), then pair it with your computer. The phone is a remote. Your computer does the work and needs to stay on. [Mobile setup](./install.md#mobile-app) · [Remote access](./remote-access.md)

## Will I get banned for using my subscription?

BD Code invokes each provider through its official CLI, SDK, or ACP binding (Claude Code via Anthropic's Agent SDK, Codex, Google Antigravity, Grok Build, Cursor, OpenCode, and ACP) using your own local authentication and configured endpoints.

## Can I add a bunch of accounts for one provider?

BD Code does not include an automatic multi-account switcher. A separate work account works through a second provider instance: [Codex](./providers-codex.md#use-multiple-accounts) · [Claude](./providers-claude.md#separate-accounts-or-configurations). For a larger pool, manage accounts outside BD Code with a self-hosted proxy such as [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI); BD Code can then show its pooled limits under Usage. [Connect a hub](./usage.md#connect-a-cliproxyapi-hub)

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another provider instance in Settings and give it its own keys and endpoint. Claude has a full OpenRouter recipe. Your subscription setup stays untouched. [OpenRouter](./providers-claude.md#openrouter) · [Provider instances](./install.md#providers)

## Does BD Code support local models?

Yes, and this build puts them first. Point Pi, OpenCode, Claude, or Codex at Ollama, LM Studio, llama.cpp, vLLM, SGLang, or any OpenAI- or Anthropic-compatible server, then mark the instance as running local models. Local instances lead the model picker and write your thread titles and commit messages, and background writing never falls back to the cloud on its own. [Local models](./local-models.md)

## Does BD Code send my code anywhere else?

No. Your code and prompts go from your machine directly to the provider you configured (Anthropic, OpenAI, a local inference server, and so on). BD Code sends no product analytics, crash reports, or update checks. The network-calls page lists every outbound request BD Code can make and which setting controls it. [Network calls](./network-calls.md)

## Worktrees are eating my disk. How do I clean them up?

Open **Settings → Worktrees → Cleanup** and turn on automatic worktree cleanup. You can also run it now from there. Worktrees add up fast. One user cleared 500 GB. [Storage cleanup](./project-settings.md#storage-cleanup)

## Is there voice input?

Yes. On iPhone and Android, dictation uses on-device speech by default, with the option to use a paired environment. On macOS 26 or later, desktop users can choose Apple Speech directly under **On this Mac** or choose an environment. Web and other desktop users can enable dictation by choosing an environment. The transcript goes into your draft for review. See [Voice input](./voice-input.md).

## Does it work on Windows, Mac, and Linux?

Yes, all three. Desktop app, CLI, the works. One catch: there is no `bdcode` binary for Intel Macs, so use the desktop app there. Windows folks can also run agents inside WSL. [Install](./install.md)

## Why is my provider not showing up?

Almost always, the CLI is not installed or not on the `PATH` of the machine that runs the server. (Not your phone. The computer.) Log in on that machine first, like `codex login` or `claude auth login`. Still missing? Point **Binary path** at it in provider settings. Version managers love to cause this one. [Provider setup](./install.md#providers)

## Can I fork or redistribute BD Code?

Yes, for the source code. The [MIT License](../../LICENSE) applies to the source code. See [TRADEMARK.md](../../TRADEMARK.md) and [origin notes](../../bd/origin/README.md) regarding branding and trademark terms.
