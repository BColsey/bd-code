# ADR-0007: CI runs only for pushes to `main`, because the repository is public

## Status

Accepted, 2026-12-01. Supersedes ADR-0006's pull-request trigger and its macOS bullet.

## Context

The repository is public from 2026-12-01, so that nebnet.tech can link to it. ADR-0006 put CI
on self-hosted runners on Ben's machines and kept upstream's `pull_request` trigger. On a public
repository anyone can open a pull request from a fork, and that trigger runs the fork's code (its
tests, scripts and workflow edits) on those runners, inside the home network. GitHub recommends
self-hosted runners only for private repositories for this reason. Approving each outside
contributor's run first would leave one click between a stranger and the machines.

## Decision

- **`ci.yml` runs for pushes to `main` only.** No workflow that uses the self-hosted runners
  triggers on `pull_request` or `pull_request_target`, and `scripts/check-fork-invariants.sh`
  fails if an upstream merge brings one back.
- **A pull request gets no CI.** Review its code, then test it locally or after it lands on
  `main`.
- **Outside contributors' runs need approval** in the repository's Actions settings, for any
  workflow that triggers on pull requests in future.

## Consequences

- Nothing is lost today: no pull request has been opened here, and every change has reached
  `main` by a push.
- The macOS job ran only for pull requests, so it no longer runs. BD Code has no mobile work
  until milestone 7, which revisits it.
- Public repositories get GitHub-hosted runners at no charge. Pull-request CI on hosted runners
  is the way back if outside contributions ever matter.
