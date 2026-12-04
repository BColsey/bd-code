# ADR-0003: Identity values are defined once, with interim values

## Status

Accepted, 2026-11-28. Interim values are marked.

## Context

BD Code needs an app id, a link scheme, a CLI binary name, a data folder, a home variable and
mobile identifiers. Several are open decisions in the implementation guide (section 13): the app
id, the repository, and the CLI name. They appear in dozens of upstream files, and some of them
have to change together, such as the desktop link scheme, the server's list of renderer origins,
and the mobile deep links.

## Decision

`bd/rebrand/identity.ts` is the only place a value is written. Every other file gets it from the
rebrand tool.

| Value        | Chosen                      | Status                                  |
| ------------ | --------------------------- | --------------------------------------- |
| Product name | `BD Code`                   | Decided by the guide                    |
| App id       | `io.github.bcolsey.bdcode`  | Interim, pending the owner (guide 13.3) |
| CLI binary   | `bdcode`                    | Interim, pending the owner (guide 13.2) |
| Data folder  | `~/.bdcode`, `BDCODE_HOME`  | Decided by the guide                    |
| Link scheme  | `bdcode`, `bdcode-dev`      | Follows the CLI name                    |
| Release page | `BColsey/bd-code` on GitHub | Decided by the owner on 2026-11-28      |

The app id is a reverse-DNS name under `bcolsey.github.io`, a subdomain the repository owner
controls, so that it is his to register with Apple and Google later.

## Consequences

- Changing a value is one edit and one run of the tool.
- Mobile signing is the owner's at build time, not a value in the repository. `apps/mobile/app.config.ts`
  reads the Apple team from `BDCODE_IOS_APPLE_TEAM_ID` (the prefix follows `homeEnv`) with no default;
  an iOS device build without it fails, a simulator build needs none, and the app has no associated
  domain of anyone's until BD Code has a domain to verify against (`bd/specs/relay-and-mobile.md`,
  J3).
- Icons and the wordmark are still M3's. That is acceptable for private use and is not acceptable
  for any distribution: `TRADEMARK.md` requires a fork to use its own branding.
