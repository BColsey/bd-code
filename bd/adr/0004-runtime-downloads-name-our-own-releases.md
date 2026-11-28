# ADR-0004: Runtime downloads name BD Code's own releases, until none do

## Status

Accepted, 2026-11-28. Temporary: milestone 1 removes the download paths.

## Context

`packages/shared/src/cliRelease.ts` builds the addresses the app downloads a program from: the CLI
update, `service install`, and the server it copies to SSH machines. It named M3 Code's releases.
This fork reports the same version numbers as M3 Code and T3 Code, so `bdcode update` or
`service install` would have downloaded M3 Code's build of that version and installed it as the
background service, complete with whatever that build does. M3 Code reached the same conclusion
about T3 Code on 2026-11-25.

The guide's end state is that no code path downloads a program at all. Getting there is milestone 1,
because a dozen files import from `cliRelease.ts`.

## Decision

Until milestone 1, the release repository names BD Code's own repository, which publishes nothing,
so a download cannot install another app. The guard script refuses any other project's repository
in that file, and the rebrand tool applies the value as an anchor. No download was exercised end
to end: the file was read, not run.

## Consequences

- Today, `service install` and the SSH runtime fallback cannot fetch a build. The desktop app
  still carries its own bundled server, and `service install` must be made to use it (milestone 1).
- The interim value rests on an open decision (guide 13.1). If the repository is named
  differently, one value changes (ADR-0003).
- Milestone 1 replaces this record with one that removes the download paths and tightens the guard
  to "names no repository".
