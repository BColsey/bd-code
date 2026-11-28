# BD Code's job image, on the GORX pool's design: the official runner with the toolchain its
# jobs need baked in, because the runners drop every capability and no step can install a package.
FROM node:26.13.1-bookworm-slim AS node
FROM ghcr.io/actions/actions-runner@sha256:e5496277be5d09bc968b3d64911b74e219ac4a3f2edce956a3ecf9271bea1ef4

USER root
COPY --from=node /usr/local/ /usr/local/
COPY --from=node /opt/ /opt/
# libsecret-1-dev and pkg-config build the browser secret helper; Xvfb and Electron's libraries
# run the desktop launch check; ImageMagick converts icons; gh serves the workflows that use it.
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential python3 python3-venv python3-pip pkg-config \
    openssh-client ca-certificates procps rsync ripgrep zip xz-utils \
    libsecret-1-dev imagemagick gh \
    && npm install --prefix /opt/runner-tools --ignore-scripts --no-audit --no-fund playwright-core@1.64.1 \
    && node /opt/runner-tools/node_modules/playwright-core/cli.js install-deps \
    && rm -rf /var/lib/apt/lists/* /root/.npm

# Rust builds the native helpers and the resource monitor. Both homes are writable by the runner.
ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup
ENV PATH=/usr/local/cargo/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable \
    && chmod -R a+rwX /usr/local/cargo /usr/local/rustup

COPY --chmod=755 entrypoint.sh /usr/local/bin/bdcode-runner

ENV HOME=/home/runner \
    RUNNER_TOOL_CACHE=/home/runner/_work/_tool
USER runner
WORKDIR /home/runner
ENTRYPOINT ["/usr/local/bin/bdcode-runner"]
CMD ["run"]
