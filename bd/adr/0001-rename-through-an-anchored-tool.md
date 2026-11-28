# ADR-0001: Rename through an idempotent, anchored tool and a guard

## Status

Accepted, 2026-11-28.

## Context

BD Code replaces M3 Code's product name and identity. The name appears in about 590 files and the
identity values in about sixty places: app ids, link schemes, the data folder, the CLI binary,
uninstall lists, translation catalogs. T3 Code changes daily and this fork merges M3 Code weekly,
so every hand edit to an upstream file becomes a merge conflict.

Two kinds of edit are needed. Most are the visible product name, which is the same everywhere.
The rest are identity values that need judgement: the uninstall lists name T3 Code's and M3 Code's
profiles beside BD Code's, and after a blind replacement uninstalling BD Code would have removed
the other two apps' data.

## Decision

One tool, `bd/rebrand/rebrand.ts`, makes every rename, and a guard script fails the build when one
is missing.

- The visible product name is swept everywhere except an allow-list of licence and attribution
  files.
- Every identity value is an exact anchor: the text upstream writes, and its replacement. The
  replacement text comes from one file (ADR-0003).
- The tool is idempotent. Applying an anchor needs upstream's exact text, so a real upstream
  change fails the run and names the file. Recognising one that is already applied ignores
  whitespace and commas, because the formatter rewraps what the tool writes.
- `scripts/check-fork-invariants.sh` runs the tool with `--check` and refuses anything pending.

## Consequences

- A merge that conflicts only on a name is resolved by taking upstream's side and running the tool
  again. The weekly sync does this before it opens its pull request.
- A merge that reshapes an anchored block stops the sync with a named file. That is deliberate:
  someone reads what upstream did to the identity logic before it is re-curated.
- The tool has to be proved, not trusted. Its own checks are a run on the untouched base (every
  anchor matches), a run after applying (nothing pending), and a negative control (a reworded
  anchor fails).
- Adding an identity value means adding an anchor, not editing the file by hand. Forgetting this
  is caught only by review.
