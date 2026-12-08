# Release Runbook

> **BD Code status:** BD Code does not publish an npm package, does not host a web deployment or
> relay, and disables self-update (`bd/adr/0009-no-program-downloads-update-code-stubbed.md`).
> Upstream automated release workflows (`release.yml`, `deploy-relay.yml`, `mobile-android-apk.yml`,
> `desktop-macos-preview.yml`) are not present in `.github/workflows/`. Releases are built locally
> and published on [BColsey/bd-code](https://github.com/BColsey/bd-code/releases).

## Build invariants

- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact
  (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there;
  x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to
  verify forward migrations on packaged builds—never regenerate it on schema changes.

## Building the Linux x64 CLI release locally

**Status (2026-12-04, branch `bd/m1-release-build`, on `bd/release-1` merged):** the build works
end to end with the repository's own scripts, and the archive installs and runs from a scratch
home: server bundle with the web client (36 s), `dist-exe/bdcode` (23 s), archive (26 s, 186 MB).
It was a proof build: this machine has neither `cargo` nor `patchelf`, so the resource monitor was
a stand-in and libatomic was not bundled. Next: a release build on a host with both, then the
rehearsal (`04_cutover-from-t3-code.md`, section 2).

From a checkout of the release commit, with every `vp` on the Node named by `engines.node` in the
root `package.json` (`vp env use` pins it for the shell; the `vp` that `build-exe` starts under
`apps/server` resolves its own):

```sh
vp i
vp env use "$(node -p "require('./package.json').engines.node")"
vp run --filter t3 build                 # apps/server/dist, with the web client in dist/client
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml
node apps/server/scripts/cli.ts build-exe # apps/server/dist-exe/bdcode
node scripts/build-cli-archive.ts --platform linux --arch x64 --version <v> \
  --output-dir apps/server/dist/release-cli
```

`<v>` is `apps/server/package.json`'s version (the internal workspace package name stays `t3`):
the executable prints `bdcode v<v>` and the archive is `bdcode-<v>-linux-x64.tar.gz`. The
executable is `bdcode` at every layer (`bd/specs/identity-runtime.md`, section 2), and
`bdcode service install` writes `bdcode.service`. Without cargo, pass
`--resource-monitor-dir <a folder laid out like dist/resource-monitor>`; without patchelf, set
`BDCODE_CLI_SYSTEM_LIBATOMIC=1`. Either makes the archive a proof build. Install and prove it as
`04_cutover-from-t3-code.md`, section 1, says.

## Mobile releases

- **iOS:** BD Code makes no TestFlight or App Store build and has no EAS project (`apps/mobile/eas.json`
  is gone). Builds are local, from `apps/mobile`, and an iOS device build is signed by the team in
  `BDCODE_IOS_APPLE_TEAM_ID` at build time; see
  [apps/mobile/README.md](../../apps/mobile/README.md#builds-are-local).
- **Android APK:** BD Code publishes no Play Store build and has no Android mirror workflow. Build
  locally from `apps/mobile` (`APP_VARIANT=production`, `./gradlew app:assembleRelease`), then
  attach the universal APK to a GitHub release on `BColsey/bd-code` (`gh release create ...`).
  Raise `android.versionCode` in `apps/mobile/app.config.ts` with every release, or Android refuses
  to install it over the previous one.

## Windows payload topology and update validation

Windows packages the bundled server and its unpacked native modules in `resources/server.asar` (+
`server.asar.unpacked`) and embeds the matching-architecture Linux CLI archive as
`resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package
smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded).
`scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks
at build time.

## Signing and notarization

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`),
  `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for
  `io.github.bcolsey.bdcode` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`,
  `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile;
  regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities.
  See [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`,
`AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and
`AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing
permissions.
