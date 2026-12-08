# Architecture decision records for BD Code

Decisions that shape this fork, newest last. Each record is short on purpose: the context that
forced a decision, the decision, and what it costs. A decision is changed by writing a new record
that supersedes it, never by editing the old one.

Status: `Accepted` unless the record says otherwise. `Proposed` means it is being tried.

| ADR                                                           | Title                                                                   | Status             |
| ------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------ |
| [0001](0001-rename-through-an-anchored-tool.md)               | Rename through an idempotent, anchored tool and a guard                 | Accepted           |
| [0002](0002-one-workspace-package-for-fork-code.md)           | One workspace package, `bd/`, for the fork's own code                   | Accepted           |
| [0003](0003-identity-defined-once.md)                         | Identity values are defined once, with interim values                   | Accepted           |
| [0004](0004-runtime-downloads-name-our-own-releases.md)       | Runtime downloads name BD Code's own releases, until none do            | Superseded by 0009 |
| [0005](0005-translation-catalogs-are-rekeyed.md)              | Translation catalogs are rekeyed, never retranslated                    | Accepted           |
| [0006](0006-ci-runs-on-a-gorx-style-runner-pool.md)           | CI runs on a GORX-style runner pool with the toolchain in the job image | Accepted, amended  |
| [0007](0007-ci-runs-only-for-pushes-to-main.md)               | CI runs only for pushes to `main`, because the repository is public     | Accepted           |
| [0008](0008-queue-local-delegation-with-durable-admission.md) | Queue local delegation with durable admission                           | Accepted           |
| [0009](0009-no-program-downloads-update-code-stubbed.md)      | BD Code downloads no program; the update code is stubbed                | Accepted           |
| [0010](0010-upstream-names-outside-the-source.md)             | Remove upstream names outside the source                                | Accepted           |

The plan these decisions serve is [bd/specs/implementation-guide.md](../specs/implementation-guide.md).
