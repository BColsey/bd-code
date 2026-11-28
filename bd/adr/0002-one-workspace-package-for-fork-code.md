# ADR-0002: One workspace package, `bd/`, for the fork's own code

## Status

Accepted, 2026-11-28.

## Context

The implementation guide asks for new code under `bd/` and for changes to upstream files to stay
as small as possible. `bd/` will hold a rebrand tool, the markdown-to-plugin compiler, plugin
policy, an egress test and coordinator policy. Some of it needs npm dependencies; pnpm resolves a
file's dependencies only from the package that contains it, and the repository's convention is
that any directory with dependencies is a workspace package.

## Decision

`bd/` is one private workspace package, `@bdcode/kit`, with one subfolder per concern
(`rebrand/`, `plugin-compiler/`, `plugin-runtime/`, `specs/`, `adr/`). It is listed in
`pnpm-workspace.yaml`, so `pnpm-lock.yaml` carries a `bd:` importer. Its TypeScript is checked by
the repository's checker, which also bans Node builtins in favour of Effect.

## Consequences

- A file under `bd/` can declare what it needs and run from the CLI, the server and tests.
- The checker's rules apply: code that touches the filesystem uses Effect's `FileSystem`, and a
  genuinely standalone script states its reason on the line.
- A pure core is still possible. The compiler's `compile` does no I/O; only `emit` uses Effect.
- Registering the package can be undone by a careless `git checkout` of `pnpm-workspace.yaml`,
  which silently removes it from every tool. The guard script checks for the lockfile entry.
- `MIA_CHANGELOG.md` and the licence are attribution, not fork code, and stay at the root.
