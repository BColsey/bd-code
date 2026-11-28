# CI runners

BD Code's CI runs on self-hosted Docker runners, after the GORX pool's design. This folder is the
source of truth; each machine keeps a copy in `~/.local/share/bdcode-runners/` with the compose
file for that machine named `compose.json`.

| Machine             | Runners                            | Labels | Limits each   |
| ------------------- | ---------------------------------- | ------ | ------------- |
| r720 (dev-r720)     | `bdcode-r720-01`, `bdcode-r720-02` | `r720` | 4 CPUs, 16 GB |
| t340 (gorx-t340-ci) | `bdcode-t340-01`                   | `t340` | 4 CPUs, 8 GB  |

Every runner carries `bdcode`. The workflows pick heavy jobs with `r720` and light ones with
`t340`.

## The job image

`Dockerfile` is the official actions-runner image with the toolchain the jobs need baked in:
Node 26 (the version the repository pins), build tools, `libsecret-1-dev`, `pkg-config`, Xvfb,
Electron's and Chromium's runtime libraries, ImageMagick, `gh` and Rust. The runners drop every
capability and run with `no-new-privileges`, so no workflow step can install a package;
`.github/actions/bd-toolchain` fails a job by name when the image lacks something.

## Operating a pool

On the machine, in `~/.local/share/bdcode-runners/`:

```sh
docker build -t local/bdcode-actions-runner:<runner version>-node<node version>-<date> .
python3 manage.py register   # the registration token on standard input, never argv or a log
python3 manage.py start      # up, then verify: identity, limits, isolation, Listening for Jobs
python3 manage.py verify | stop | status
```

A registration token comes from
`gh api -X POST repos/BColsey/bd-code/actions/runners/registration-token --jq .token`; it lasts an
hour. To register on another machine, pipe the token through ssh:

```sh
gh api -X POST repos/BColsey/bd-code/actions/runners/registration-token --jq .token \
  | ssh <machine> python3 ~/.local/share/bdcode-runners/manage.py register
```

`entrypoint.sh` is the runner's entry point: `register` reads the token from standard input, and
every `run` first checks the registered name and repository against the environment, so a home
volume can never be reused under another identity. Move an image between machines with
`docker save | ssh <machine> docker load`.
