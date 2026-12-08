# Contributing

BD Code accepts issues and pull requests on [BColsey/bd-code](https://github.com/BColsey/bd-code).

Search open issues and PRs before starting work so duplicate reports and duplicate fixes stay in one
place.

<a id="one-problem"></a>

## One problem per PR

Fix one problem per pull request. Include every change that fix needs across contracts, server,
clients, tests, and docs. Unrelated cleanup, refactors, and separate fixes belong in their own pull
requests.

## Pull request format

Follow [the pull request template](.github/pull_request_template.md):

- Use a plain-language conventional commit title, such as `fix(web): new threads no longer spike CPU`.
- Under **Problem**, explain the issue or missing behavior in a sentence or two, with reproduction
  steps or environment details where relevant.
- Under **Change**, explain how the change addresses the problem across the files it touches.
- End the pull request and commit body with the model and harness that did the work.

<a id="verification"></a>

## Verification

Under **Verification**, state how you tested the change and what you observed. "Tests pass" alone is
insufficient; run `scripts/check-fork-invariants.sh` and `vp run check:changed` before pushing.

UI changes need clear before and after screenshots. Changes involving motion, timing, or interaction
transitions need a short recording. Upload screenshots and recordings to the pull request rather than
committing PR-only assets.

## Security

Report security vulnerabilities privately rather than opening a public issue or PR. See
[the security policy](.github/SECURITY.md) and [SECURITY.md](SECURITY.md).

## Forks and branding

The MIT license in [LICENSE](./LICENSE) covers source code only, not BD Code's name, wordmark,
logos, or branding. See [TRADEMARK.md](./TRADEMARK.md).

## Setup

See the [development runbook](docs/operations/00_development.md#first-checkout).
