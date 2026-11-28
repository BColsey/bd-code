# ADR-0006: CI runs on a GORX-style runner pool with the toolchain in the job image

## Status

Accepted, 2026-11-29.

## Context

Upstream's CI targets Blacksmith runners and treats a job's machine as disposable: the `build`
and `test` jobs install `libsecret-1-dev`, `pkg-config` and `Xvfb` with `sudo` while Vite+
installs, and an action rewrites apt onto Blacksmith's mirrors. BD Code runs on Ben's machines,
where the existing pools (GORX, keyhole) are hardened containers: every capability dropped,
`no-new-privileges`, one home volume per runner, no host mounts, no ports, the official runner
image with what the jobs need baked in. In those containers `sudo` cannot work.

The owner asked for the t340 and r720 and to use the GORX pool. The t340 is a 12-core, 39 GB
machine that already hosts four GORX runners; the r720 is a 40-core, 108 GB development machine
with its own work on it.

## Decision

- **Runners follow the GORX pool's design**, and its files live in `bd/ci-runner/`: `Dockerfile`,
  `entrypoint.sh`, `manage.py`, and one compose file per machine. Each machine keeps a copy in
  `~/.local/share/bdcode-runners/`.
- **The job image carries the toolchain**: Node 26, build tools, `libsecret-1-dev`,
  `pkg-config`, Xvfb, Electron's and Chromium's libraries, ImageMagick, `gh` and Rust. No step
  installs a package. `.github/actions/bd-toolchain` fails a job by name when the image lacks
  something, so a missing tool is a clear failure and not a half-run job.
- **Two runners on the r720** at 4 CPUs and 16 GB each, labelled `r720`, for the heavy jobs:
  upstream's own comments say its typecheck is OOM-killed on small runners. **One on the t340**
  at 4 CPUs and 8 GB, labelled `t340`, for the change detection, lint and the final check.
- **The macOS job runs only for a pull request that touches native mobile sources.** On a push
  to `main` the change detection runs in full mode as a backstop, which sent the job to GitHub's
  hosted macOS at ten times the Linux rate. BD Code has no mobile work until milestone 7.

## Consequences

- CI costs no GitHub minutes for the Linux jobs, and shares two machines with other work. Every
  push to `main` runs the full suite on the r720; if that proves too heavy for a development
  machine, the push trigger can use the same change detection the pull-request trigger uses.
- A new tool a job needs is a change to the image and a rebuild on both machines, not a line in a
  workflow. `docker save | ssh … docker load` moves an image between them in under a minute.
- Registration tokens travel on standard input only, and every run first checks the registered
  name and repository against the environment, so a home volume cannot be reused under another
  identity.
- The `vp run` stop-on-first-failure behaviour that hid most packages from a repo-wide test run
  is unrelated to the runners; per-package runs are the way to get a full list.
