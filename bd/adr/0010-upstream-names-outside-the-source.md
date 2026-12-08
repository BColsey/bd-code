# ADR-0010: Remove upstream names outside the source

## Status

Accepted, 2026-12-07. Supersedes the rule in implementation guide section 3.3 on keeping upstream
environment variables and visible integration names.

## Context

Implementation guide section 3.3 originally rebranded visible product text while leaving internal
symbols and `T3CODE_*` environment variables alone to minimize merge conflicts. A scan of release
`1.0.0-release-1` (recorded in [`bd/specs/no-upstream-names.md`](../specs/no-upstream-names.md))
showed that the shipped web client and server executable still exposed upstream names everywhere a
person, an agent, or an integration looked: 123 environment variables (`T3CODE_*`, `T3_*`), 38 MCP
tools (`t3_*`), `x-t3-*` headers, `/.well-known/t3/...` paths, `t3.json`, `t3-thread://v1/`,
`t3-resource-monitor`, `t3code.{admx,adml,mobileconfig}`, `t3code-url-handler.desktop`, two `"T3 Code"`
strings, and `M3Plugin` / `m3-plugins` in the plugin host, alongside upstream prose in docs and
skills.

## Decision

Adopt option C from [`bd/specs/no-upstream-names.md`](../specs/no-upstream-names.md): remove every
upstream name a person, an agent, or an integration can see, or that ships in a release artifact,
while keeping names that live only inside the source.

- **What goes:**
  - Integration and runtime names: `BDCODE_*` / `BD_*` variables, `x-bd-*` headers,
    `/.well-known/bdcode/...` paths, `bd_*` MCP tools, `bdcode.json`, `bd-thread://v1/<threadId>`,
    and the plugin author contract (`window.BDPlugin`, `bd:` messages, `/api/bd-plugins`).
  - Shipped release files and templates: `bdcode-<version>-<platform>-<arch>`,
    `bd-resource-monitor`, `bdcode.admx`, `bdcode.adml`, `bdcode.mobileconfig`, and
    `bdcode-url-handler.desktop`.
  - Agent and human prose: skills (`test-bd-app`, `test-bd-mobile`, `bd-workflows`), `AGENTS.md`,
    `SECURITY.md`, `CONTRIBUTING.md`, user/operations/internals docs, and product prose in `bd/specs/`.
- **What stays:**
  - Source-only identifiers: `@t3tools/*`, `T3*` types and symbols, CSS classes and `data-`
    attributes, storage keys, `application/x-t3code-*` clipboard types, internal file and folder
    names, code comments, `patches/`, `.repos/`, and the third-party licence catalogue.
  - [`bd/rebrand/`](../rebrand/), which holds upstream names in order to replace them.
  - Acknowledgement: [`LICENSE`](../../LICENSE) copyright lines, [`TRADEMARK.md`](../../TRADEMARK.md),
    the single fork statement in [`README.md`](../../README.md), `bd/adr/`,
    [`bd/specs/implementation-guide.md`](../specs/implementation-guide.md),
    [`bd/specs/decisions/inherited-test-failures.md`](../specs/decisions/inherited-test-failures.md),
    and [`bd/origin/`](../origin/).
  - Migration and compatibility until the owner's cutover is finished: `bd/cutover/`,
    [`bd/specs/release-1-cutover.md`](../specs/release-1-cutover.md),
    [`bd/specs/rehearsal-isolation.md`](../specs/rehearsal-isolation.md),
    [`docs/operations/04_cutover-from-t3-code.md`](../../docs/operations/04_cutover-from-t3-code.md),
    the CLI importer (`apps/server/src/cli/import*.ts`), read-only fallbacks for `t3.json` and
    `t3-thread://v1/`, legacy profile checks, version 1 plugin aliases, and recorded test fixtures
    that quote upstream provider payloads.

## Consequences

- **Merge cost:** A weekly upstream merge now conflicts on every line that names one of the renamed
  names — more than before rule 3.1, and far less than renaming the source. Merges are finished by
  re-running `node bd/rebrand/rebrand.ts`; any moved anchor stops the tool and names the file.
- **Guards:** `scripts/check-fork-invariants.sh` fails on any reintroduced name from sections 3.1
  or 3.2 outside the allowed set, and a built-release scan runs after `build-exe` in CI.
- **Follow-up:** Once the owner's cutover from T3 Code is done, remove the T3 Code importer, the
  cutover tooling and docs, and the `t3.json` / `t3-thread://v1/` / legacy-profile / v1-plugin read
  fallbacks.
