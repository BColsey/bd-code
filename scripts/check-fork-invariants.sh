#!/usr/bin/env bash
# Checks that what this fork added is still there and what it removed has not come back.
# Run after merging upstream and before every push. Edit the lists below when the fork changes.
set -u
cd "$(git rev-parse --show-toplevel)"
bad=0

# Fork-only paths that must keep existing.
required=(
  MIA_CHANGELOG.md
  bd/package.json
  bd/rebrand/identity.ts
  bd/rebrand/rebrand.ts
  bd/specs/implementation-guide.md
  apps/server/src/cli/import.ts
  bd/specs/trace.md
  bd/trace/records.ts
  bd/hermes/skills/bd-coordinator/SKILL.md
  bd/hermes/skillSnapshot.json
  bd/hermes/setup/main.ts
  bd/cutover/common.ts
  bd/cutover/rehearse.ts
  bd/cutover/cutover.ts
  bd/cutover/rollback.ts
  docs/operations/04_cutover-from-t3-code.md
  apps/server/src/auth/trustedProxy.ts
  packages/bd-otel/package.json
  packages/shared/src/appLinkSchemes.ts
  packages/provider-omp
  packages/provider-noname
  apps/server/src/inference
  apps/server/src/inference/InferenceGateway.ts
  apps/desktop/src/app/DesktopLinkIntake.ts
)
for p in "${required[@]}"; do
  if [ -z "$(git ls-files -- "$p")" ]; then echo "Missing fork path: $p"; bad=1; fi
done

# The product is BD Code. The rename tool fails when upstream's name is back anywhere outside
# the licence and attribution files, or when upstream moved one of the identity values it edits.
if ! node bd/rebrand/rebrand.ts --check > /dev/null 2>&1; then
  echo "Rename pending, or an identity anchor moved. Run: node bd/rebrand/rebrand.ts"; bad=1
fi

# Every icon the build takes is an output of the brand kit in bd/brand. An upstream merge that
# brings its own art back, or a hand edit, leaves a file the generator would not write; it names them.
if ! node bd/brand/generate.mjs --check; then
  echo "Brand assets differ from bd/brand. Run: node bd/brand/generate.mjs"; bad=1
fi

# The server compares a coordinator's installed skill with the copy bundled into its build
# (bd/specs/hermes-coordinator.md). That copy is generated from the reviewed file; a hand edit to
# either leaves them out of step.
if ! node bd/hermes/snapshot.ts --check > /dev/null 2>&1; then
  echo "Skill snapshot out of date with bd/hermes/skills/bd-coordinator/SKILL.md. Run: node bd/hermes/snapshot.ts"; bad=1
fi

# Upstream's name is allowed in factual comments and attribution, never in copy a user reads.
visible=$(git grep -l "T3 Code" -- \
  'apps/web/src/i18n' 'apps/mobile/src/i18n' 'apps/desktop/src/i18n' \
  'apps/desktop/resources' 'apps/web/public' 'apps/web/index.html' \
  'apps/server/src/cli/*.ts' ':!*.test.ts' 2>/dev/null)
if [ -n "$visible" ]; then
  echo "Upstream's name in user-facing files:"; echo "$visible"; bad=1
fi

# The bare name too ("T3 home", "T3 server"), in the catalogs and the CLI's output. The hosted
# features keep upstream's names (T3 Connect, T3 Chat) and stay hidden; cli/connect.ts is theirs.
bare=$(git grep -nE "\bT3\b" -- \
  'apps/web/src/i18n' 'apps/mobile/src/i18n' 'apps/desktop/src/i18n' \
  'apps/server/src/cli/*.ts' ':!*.test.ts' ':!apps/server/src/cli/connect.ts' 2>/dev/null \
  | grep -vE "\bT3[- ]?(Connect|Chat)" | grep -vE "^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)" || true)
if [ -n "$bare" ]; then
  echo "Upstream's bare name in user-facing copy:"; echo "$bare"; bad=1
fi

# BD Code gets its own folder. A server must never default to another install's data folder.
if ! grep -qE 'return join\(yield\* HostProcess\.HomeDirectory, "\.bdcode"\);' apps/server/src/os-jank.ts; then
  echo "apps/server/src/os-jank.ts: the default data folder must be .bdcode"; bad=1
fi

# The fork's code is a workspace package. Without a lockfile entry, installs fail with
# --frozen-lockfile and no tool sees the package.
if ! grep -qE '^  bd:$' pnpm-lock.yaml || ! grep -qE '^  - bd$' pnpm-workspace.yaml; then
  echo "bd is not registered: add it to pnpm-workspace.yaml and run vp i"; bad=1
fi

# Telemetry removed by this fork must not return, in any package. OpenTelemetry SDK packages are
# allowed only in the one package that exports traces to an address the user typed (bd/specs/trace.md).
telemetry='@clerk/|@sentry/|posthog|@effect/opentelemetry'
otel='@opentelemetry/'
manifests=$(git ls-files -- 'package.json' '**/package.json' 'pnpm-workspace.yaml' ':!.repos/**')
hits=$(printf '%s\n' "$manifests" | xargs grep -nE "\"?($telemetry)" 2>/dev/null)
if [ -n "$hits" ]; then echo "Telemetry dependencies present:"; echo "$hits"; bad=1; fi
elsewhere=$(printf '%s\n' "$manifests" | grep -vx 'packages/bd-otel/package.json' \
  | xargs grep -nE "\"?$otel" 2>/dev/null)
if [ -n "$elsewhere" ]; then
  echo "OpenTelemetry dependencies outside packages/bd-otel/package.json:"; echo "$elsewhere"; bad=1
fi
files=$(git ls-files -- 'packages/shared/src/observability.ts' 'packages/shared/src/otelEnvironment.ts' 'packages/shared/src/telemetryId.ts')
if [ -n "$files" ]; then echo "Telemetry modules present:"; echo "$files"; bad=1; fi

# The exporter is a workspace package like bd/: without a lockfile entry, installs fail with
# --frozen-lockfile and no tool sees the package.
if ! grep -qE '^  packages/bd-otel:$' pnpm-lock.yaml; then
  echo "packages/bd-otel is not registered: run vp i"; bad=1
fi

# No self-update (bd/adr/0009; implementation guide 4.2, 4.7, 13 item 7). Nothing in BD Code
# downloads BD Code or a replacement for it: not on a timer, at start-up, remotely or through an
# agent tool. The update code is stubbed (guide 13 item 7: stub now, delete later), so each rule
# pins the stub. The one download left is the install scripts a person runs by hand, which fetch
# that release's archive from BD Code's own releases; BD Code publishes no npm package.
# - No desktop updater dependency, patch or wrapper; the packaged app carries no update feed.
updater='electron-updater'
manifests=$(git ls-files -- 'package.json' '**/package.json' 'pnpm-workspace.yaml' ':!.repos/**')
if printf '%s\n' "$manifests" | xargs grep -nE "\"?$updater" >/dev/null 2>&1; then
  echo "The desktop updater dependency is back; BD Code does not update itself:"; bad=1
fi
if git ls-files -- 'patches/electron-updater*' | grep -q .; then
  echo "patches/: the desktop updater patch is back"; bad=1
fi
if git ls-files -- 'apps/desktop/app-update.yml' 'apps/desktop/resources/app-update.yml' | grep -q .; then
  echo "apps/desktop: an app-update.yml feed is back"; bad=1
fi
if ! git grep -qF 'buildConfig.publish = null;' -- scripts/build-desktop-artifact.ts || \
   git grep -qE 'provider: "github"|resolveGitHubPublishConfig|resolveMockUpdateServerUrl' -- scripts/build-desktop-artifact.ts; then
  echo "scripts/build-desktop-artifact.ts: the desktop build must publish no update feed (buildConfig.publish = null, no provider)"; bad=1
fi
if git ls-files -- scripts/mock-update-server.ts | grep -q .; then
  echo "scripts/mock-update-server.ts: the mock update feed is back"; bad=1
fi
if git ls-files -- 'apps/desktop/src/electron/ElectronUpdater.ts' | grep -q . || \
   git grep -qE 'from "electron-updater"|ElectronUpdater\.layer|setFeedURL|\.checkForUpdates\(|\.downloadUpdate\(|\.quitAndInstall\(' -- apps/desktop/src ':!*.test.ts'; then
  echo "apps/desktop/src: the desktop updater is back:"; bad=1
fi
if ! git grep -qF 'BD Code does not check for or download updates' -- apps/desktop/src/updates/DesktopUpdates.ts; then
  echo "apps/desktop/src/updates/DesktopUpdates.ts: the updater stub must say BD Code downloads no update"; bad=1
fi
# - The shared release module names archives, never an address or a repository.
if git grep -qE 'github\.com|api\.github\.com|releases/download|REPOSITORY|REPOSITORY' -- packages/shared/src/cliRelease.ts; then
  echo "packages/shared/src/cliRelease.ts: names a download address or a repository; it must name archives only"; bad=1
fi
if git grep -qE 'cliReleaseIndexPageUrl|CLI_RELEASES_PAGE_URL|cliReleaseAssetUrl|cliReleaseDownloadBaseUrl|CLI_RELEASE_BASE_URL_ENV|updateFeedFileName|npmReleaseDatabaseMigration' -- apps packages scripts ':!.repos' ':!scripts/check-fork-invariants.sh'; then
  echo "A release-address helper from cliRelease.ts is back:"; bad=1
fi
# - The server stages a runtime from disk only; the CLI update and the remote update refuse.
for f in apps/server/src/cloud/pinnedRuntime.ts apps/server/src/cli/update.ts apps/server/src/cloud/npmRelease.ts; do
  if git grep -qE 'effect/http|FetchHttpClient|registry\.npmjs\.org' -- "$f"; then
    echo "$f: reaches the network; a runtime comes from disk and a release lookup answers nothing"; bad=1
  fi
done
if ! git grep -qF 'BD Code does not download itself' -- apps/server/src/cloud/pinnedRuntime.ts; then
  echo "apps/server/src/cloud/pinnedRuntime.ts: the install must say BD Code does not download itself"; bad=1
fi
if ! git grep -qF 'BD Code does not update itself' -- apps/server/src/cli/update.ts apps/server/src/cloud/selfUpdate.ts; then
  echo "the CLI update and the remote self-update must refuse: BD Code does not update itself"; bad=1
fi
if git grep -qE 'ensurePinnedRuntimeInstalled|runStagedServicePreflight|effect/http' -- apps/server/src/cloud/selfUpdate.ts apps/server/src/cli/update.ts; then
  echo "the CLI update or the remote self-update stages a runtime again"; bad=1
fi
if ! git grep -qF 'return null;' -- apps/server/src/cloud/selfUpdate.ts; then
  echo "apps/server/src/cloud/selfUpdate.ts: must advertise no self-update capability"; bad=1
fi
# - The SSH runner installs only the archive the desktop uploads, under BD Code's own home, and
#   never fetches (bd/specs/identity-runtime.md, rule 1: nothing writes under ~/.t3).
if git grep -qE 't3_fetch|curl -fsSL|wget -q|releases/download|BD_RELEASE_BASE_URL' -- packages/ssh/src/tunnel.ts; then
  echo "packages/ssh/src/tunnel.ts: the remote runner fetches again; it installs the uploaded archive only"; bad=1
fi
if git grep -nE '\$HOME/\.t3\b|~/\.t3\b|readlink \.t3\)' -- packages/ssh/src ':!*.test.ts'; then
  echo "packages/ssh: the remote scripts touch ~/.t3; BD Code's home on the remote is ~/.bdcode"; bad=1
fi
# - The phone updates neither itself nor a host over the air.
if ! grep -qE 'enabled: false,' apps/mobile/app.config.ts || ! grep -qE 'checkAutomatically: "NEVER"' apps/mobile/app.config.ts; then
  echo "apps/mobile/app.config.ts: over-the-air updates must stay off"; bad=1
fi
if git grep -qE 'cliRelease|releases\.atom|api\.github\.com' -- apps/mobile/src/features/settings/environment-maintenance.ts; then
  echo "apps/mobile: the phone looks up a release again"; bad=1
fi

# BD Code installs beside the two apps it descends from, so it cannot share their identity.
if git grep -qF 'com.t3tools.t3code' -- scripts/build-desktop-artifact.ts apps/desktop/package.json; then
  echo "The desktop app id is still upstream's"; bad=1
fi

# The executable is bdcode wherever it is a file, and so is the service's unit (bd/specs/identity-runtime.md,
# section 2): the build output, the archive's member, <home>/runtime/versions/<version>/, every launcher
# and pattern that runs it, and what `service install` writes on each manager. Upstream's names split
# the fork once (dist-exe/t3 beside dist-exe/bdcode), so each position is named here by the shape it
# takes in upstream's code; the package name `t3` and the launcher file bin/t3.mjs stay and are not matched.
executable_files=(
  apps/server/vite.config.ts apps/server/scripts/cli.ts scripts/build-cli-archive.ts
  scripts/smoke-cli-archive.ts scripts/install.sh scripts/install.ps1 scripts/npm-launcher/t3.mjs
  apps/server/src/cloud/pinnedRuntime.ts apps/server/src/cloud/serviceLauncherClient.ts
  apps/server/src/serviceLauncher.ts apps/server/src/cli/invocation.ts apps/server/src/cli/update.ts
  packages/ssh/src/tunnel.ts packages/ssh/src/launcherTestHarness.ts
  apps/desktop/src/wsl/DesktopWslEnvironment.ts apps/desktop/src/backend/DesktopBackendConfiguration.ts
  scripts/build-desktop-artifact.ts .github/workflows/ci.yml
)
upstream_executable=(
  'dist-exe/t3([^-/[:alnum:]_]|$)'
  '[?]"t3\.exe"[[:space:]]*:[[:space:]]*"t3"'
  ',[[:space:]]*"t3(\.exe)?"\)'
  '/t3"'
  'versions/[^/]*/t3([-./[:alnum:]_]|$)'
  '\*/t3\)'
  'fileName:[[:space:]]*"t3"'
  '[\\/]t3\)(\?|=|\.)'
  '[\\/]t3<\/string>'
)
for pattern in "${upstream_executable[@]}"; do
  # The npm package's own directory keeps its name; it is the one `/t3"` that is not the executable.
  hits=$(git grep -nE "$pattern" -- "${executable_files[@]}" | grep -v 'node_modules/t3"' || true)
  if [ -n "$hits" ]; then
    echo "Upstream's executable name is back where the build, an installer or the service names the file; it is bdcode:"
    echo "$hits"; bad=1
  fi
done
upstream_unit='BOOT_SERVICE_NAME = "t3code"|t3code\.service|com\.t3tools\.t3code\.service|"t3code",[[:space:]]*BOOT_SERVICE|`t3code-\$\{domain\}'
service_files=(
  apps/server/src/cloud/bootService.ts apps/server/src/serviceLauncher.ts apps/server/src/cli/update.ts
  apps/desktop/src/app/DesktopUninstall.ts
)
if git grep -nE "$upstream_unit" -- "${service_files[@]}" >/dev/null; then
  echo "Upstream's service name is back; the unit is bdcode.service and the label follows the app id:"
  git grep -nE "$upstream_unit" -- "${service_files[@]}"; bad=1
fi

# The repository is public and CI runs on BD Code's own machines (bd/adr/0007). A workflow that
# uses them must never run for a pull request, or anyone's fork could run its code there.
for f in $(git grep -l 'self-hosted' -- .github/workflows); do
  if awk '/^on:/{p=1; print; next} p && /^[^[:space:]#]/{exit} p' "$f" | grep -q 'pull_request'; then
    echo "$f: a pull request would run on the self-hosted runners"; bad=1
  fi
done

# Plugin host v2 (bd/specs/plugin-host-v2.md) reaches the M3 host through these hooks. Losing one
# in a merge brings back installs without consent, or helpers with the server's environment.
for hook in \
  'apps/server/src/server.ts|from "./bd/pluginRoute.ts"' \
  'apps/web/src/routes/_chat.tsx|from "../bd/plugins/BdPluginSlotHost"' \
  'm3/plugin-host/manifest.ts|parseManifestV2Fields(rec, runtime)' \
  'm3/plugin-host/sdk/m3-plugin-sdk.ts|BD_PLUGIN_SDK_SOURCE as M3_PLUGIN_SDK_SOURCE' \
  'm3/plugin-host/server/PluginHostManager.ts|await this.sidecarGate?.(manifest, rootDir)' \
  'm3/plugin-host/server/PluginHostManager.ts|spawnHelperProcess(manifest.id' \
  'm3/plugin-host/server/PluginHostManager.ts|await stopHelperProcess(running.child)'; do
  if ! grep -qF "${hook#*|}" "${hook%%|*}"; then
    echo "${hook%%|*}: plugin host v2 hook missing: ${hook#*|}"; bad=1
  fi
done

# Reports of a BD Code vulnerability go to BD Code, not to T3 Code's security team.
if git grep -qF 'security@t3.codes' -- SECURITY.md .github/SECURITY.md; then
  echo "SECURITY.md sends reports to T3 Code's team; BD Code's policy is .github/SECURITY.md"; bad=1
fi

# Nothing a user can follow names another product's installer, repository, site or npm package
# (bd/specs/privacy-closeout.md, item 3): no hosted installer exists, so a hint names the release
# archive. Attribution, upstream licences and dev references to another project's pull requests
# stay; tests that forbid a name write it in their own assertion and are not matched. The CI
# dependency action's "is this the upstream repository" test and the marketing site (T3's, not
# deployed by BD Code) are the two deliberate exclusions, each reported to the owner.
other='t3\.codes|pingdotgg|t3code\.com'
# Each exclusion is its own pathspec: the test fixtures and the two dev scripts name sample
# repositories as data, not as something a user follows.
excludes=(
  ':!.repos/**' ':!*.test.*' ':!apps/web/deps/README.md' ':!apps/mobile/deps/README.md'
  ':!apps/marketing/**' ':!docs/operations/03_release.md'
  ':!.github/actions/setup-ci-deps/action.yml' ':!.github/SECURITY.md' ':!README.md' ':!AGENTS.md'
  ':!CONTRIBUTING.md' ':!.agents/**' ':!apps/server/scripts/acp-mock-agent.ts'
  ':!apps/server/src/orchestration-v2/testkit/**' ':!apps/web/vercel.ts'
  # The GNOME extension's D-Bus name and the project-file schema URL are identifiers T3 hosts;
  # both are reported to the owner rather than renamed.
  ':!apps/desktop/gnome-extension' ':!apps/server/src/cli/uninstall.ts'
  ':!packages/contracts/src/t3ProjectFile.ts'
  # Benchmark and scenario scripts name sample repositories and a bench e-mail as data; the ARM64
  # workaround cites the upstream pull request it came from.
  ':!scripts/scenarios/*.e2e.ts' ':!docs/operations/scenarios.md' ':!scripts/server-metrics*.ts'
  ':!scripts/lib/linux-arm64-sea.ts' ':!scripts/check-fork-invariants.sh'
)
hits=$(git grep -nE "$other" -- apps packages scripts docs .github "${excludes[@]}" 2>/dev/null)
if [ -n "$hits" ]; then
  echo "A user can follow these to another product's installer, repository or site:"; echo "$hits"; bad=1
fi

# Provider update checks (implementation guide 4.3) reach exactly two hosts, from three files,
# behind Provider update checks: the npm registry for a provider CLI's latest version, during the
# snapshot advisory and the Codex installation, and OpenAI's release channel for Codex. A fourth
# file naming either is a new request that needs an owner's decision and a PRIVACY.md row first.
provider_check_hosts=$(git grep -lnE 'registry\.npmjs\.org|releases\.openai\.com' -- apps/server/src packages/provider-core/src packages/provider-*/src ':!*.test.*' ':!apps/server/src/orchestration-v2/testkit/**' 2>/dev/null | grep -vE '^(packages/provider-core/src/server/maintenanceResolver\.ts|apps/server/src/provider/Drivers/CodexDriver\.ts|apps/server/src/provider/CodexInstallation\.ts)$')
if [ -n "$provider_check_hosts" ]; then
  echo "A provider update check reaches a new file; add it to PRIVACY.md and the allow-list or remove it:"; echo "$provider_check_hosts"; bad=1
fi

# Triage looks at BD Code's own repository, never another project's (bd/specs/privacy-closeout.md,
# item 2): the source the server clones, the playbook the agent fetches, the issues it searches
# and the tracker it files into. The playbook and its embedded copy stay byte-identical.
# Tests that forbid the name write it in their own assertion, so they are not matched.
if git grep -n 'pingdotgg' -- apps/server/src/triage .github/triage ':!*.test.ts'; then
  echo "Triage names another project's repository; it is BD Code's own (identity.repository):"; bad=1
fi

# BD Code has no hosted app (bd/specs/relay-and-mobile.md, J1). Links name the environment's own
# address or no host, so upstream's must not come back where links are built, and the constant that
# carried its default must not come back anywhere.
if git grep -qF 'app.t3.codes' -- apps/server/src packages/shared/src apps/web/src; then
  echo "Upstream's hosted app address is back where links are built:"
  git grep -nF 'app.t3.codes' -- apps/server/src packages/shared/src apps/web/src; bad=1
fi
hosted_default=$(git grep -n 'DEFAULT_HOSTED_APP_URL' -- '*.ts' '*.tsx' ':!.repos' 2>/dev/null)
if [ -n "$hosted_default" ]; then
  echo "A default hosted app address is back; a link names its address or is left out:"
  echo "$hosted_default"; bad=1
fi

# Client links use BD Code's schemes (relay-and-mobile.md, J2). The schemes come from
# bd/rebrand/identity.ts through packages/shared/src/appLinkSchemes.ts, which the rename tool
# generates; upstream's scheme must not come back where a client builds or accepts a link. That
# includes a literal split around a template boundary (`"t3code"}://`) and a protocol comparison
# that stops at the colon (`"t3code:"`). The latter is checked in production code only: a test may
# name "t3code:" as a provider's MCP tool-name prefix, which is not a scheme. Tests that forbid
# the scheme write it in two parts.
scheme_link='t3code(-dev)?["'"'"'`})]*://'
scheme_protocol='["'"'"'`]t3code(-dev)?:["'"'"'`]'
if git grep -qE "$scheme_link" -- apps/mobile/src packages/shared/src apps/web/src; then
  echo "Upstream's link scheme is back in client code:"
  git grep -nE "$scheme_link" -- apps/mobile/src packages/shared/src apps/web/src; bad=1
fi
if git grep -qE "$scheme_protocol" -- apps/mobile/src packages/shared/src apps/web/src ':!*.test.ts' ':!*.test.tsx'; then
  echo "Upstream's link scheme is compared as a protocol in client code:"
  git grep -nE "$scheme_protocol" -- apps/mobile/src packages/shared/src apps/web/src ':!*.test.ts' ':!*.test.tsx'; bad=1
fi

# One desktop app per data folder, and the OS's links reach the renderer (bd/specs/desktop-link-intake.md).
# The base fork lost both when it removed its sign-in bridge (M3 commit e946879c85): upstream keeps
# them in that file. The lock and the two OS listeners must keep a production caller, main.ts must still
# build the intake before the runtime, startup must still start it, and the intake must not name
# upstream's scheme. Tests name what they forbid.
if ! git grep -qF 'DesktopLinkIntake.layer' -- apps/desktop/src/main.ts; then
  echo "apps/desktop/src/main.ts: no longer builds DesktopLinkIntake before the application runtime"; bad=1
fi
if ! git grep -qE 'yield\* linkIntake\.start;' -- apps/desktop/src/app/DesktopApp.ts; then
  echo "apps/desktop/src/app/DesktopApp.ts: startup no longer calls linkIntake.start"; bad=1
fi
lock_callers=$(git grep -l 'requestSingleInstanceLock' -- apps/desktop/src ':!*.test.ts' | grep -vx 'apps/desktop/src/electron/ElectronApp.ts')
if [ -z "$lock_callers" ]; then
  echo "requestSingleInstanceLock has no production caller under apps/desktop/src: two desktop apps can share a profile"; bad=1
fi
for event in open-url second-instance; do
  if ! git grep -qE "\\.on\\(\"$event\"" -- apps/desktop/src ':!*.test.ts'; then
    echo "No production listener for $event under apps/desktop/src: the OS's link hand-offs are dropped"; bad=1
  fi
done
if ! git grep -qE '\breceive\(' -- apps/desktop/src/app ':!*.test.ts' ':!apps/desktop/src/app/DesktopWebLinks.ts'; then
  echo "DesktopWebLinks.receive has no production caller: OS links never reach the renderer"; bad=1
fi
if git grep -qE "$scheme_link|$scheme_protocol" -- apps/desktop/src/app/DesktopLinkIntake.ts; then
  echo "apps/desktop/src/app/DesktopLinkIntake.ts: the link intake must not name upstream's scheme"; bad=1
fi

# The privacy policy is the repository's PRIVACY.md, on every surface (relay-and-mobile.md, J3 and
# J12); the rename tool writes the repository in, so upstream's site must not come back.
if git grep -qF 't3.codes/privacy-policy' -- apps packages ':!.repos'; then
  echo "A legal link still goes to upstream's site:"
  git grep -nF 't3.codes/privacy-policy' -- apps packages ':!.repos'; bad=1
fi
if ! git grep -qF "/blob/main/PRIVACY.md" -- apps/web/src/legalLinks.ts; then
  echo "apps/web/src/legalLinks.ts: the privacy policy link must be the repository's PRIVACY.md"; bad=1
fi

# Forwarded headers are a configured proxy's word only (relay-and-mobile.md, J12). An upstream merge
# must not read X-Forwarded-For anywhere but the trusted-proxy module, nor classify a request or
# build a URL without consulting it; otherwise traffic a tunnel delivers from 127.0.0.1 passes as
# this machine again.
forwarded_readers=$(git grep -ln '"x-forwarded-for"' -- 'apps/server/src/*.ts' ':!*.test.ts' \
  ':!apps/server/src/auth/trustedProxy.ts' 2>/dev/null)
if [ -n "$forwarded_readers" ]; then
  echo "X-Forwarded-For is read outside auth/trustedProxy.ts:"; echo "$forwarded_readers"; bad=1
fi
for f in apps/server/src/auth/transportSecurity.ts apps/server/src/requestUrl.ts apps/server/src/auth/EnvironmentAuth.ts; do
  if ! git grep -qE 'from "\./(auth/)?trustedProxy\.ts"' -- "$f"; then
    echo "$f no longer consults auth/trustedProxy.ts before trusting a forwarded header"; bad=1
  fi
done
# X-Forwarded-Host, which lets a cookie request or socket upgrade pass as the app's own origin,
# is read only where the peer is first judged (bd/specs/privacy-closeout.md, item 5).
forwarded_host_readers=$(git grep -ln '"x-forwarded-host"' -- 'apps/server/src/*.ts' ':!*.test.ts' \
  ':!apps/server/src/auth/EnvironmentAuth.ts' 2>/dev/null)
if [ -n "$forwarded_host_readers" ]; then
  echo "X-Forwarded-Host is read outside auth/EnvironmentAuth.ts:"; echo "$forwarded_host_readers"; bad=1
fi
if ! git grep -qF 'forwardedHostTrusted && originHost === firstHeaderValue(request.headers["x-forwarded-host"])' -- apps/server/src/auth/EnvironmentAuth.ts; then
  echo "apps/server/src/auth/EnvironmentAuth.ts: X-Forwarded-Host must count from a trusted proxy only"; bad=1
fi
# A pairing link from the CLI carries the host key, and can name an address the host does not find
# for itself, as a relay in front of it (relay-and-mobile.md, J12).
if ! git grep -qF 'public-url' -- apps/server/src/cli/pair.ts || \
   ! git grep -qF 'ServerE2eeIdentity' -- apps/server/src/cli/pair.ts; then
  echo "apps/server/src/cli/pair.ts: --public-url or the host key in the link is gone"; bad=1
fi

# No address is baked in: the relay and hosted app are configured at run time or build time, never
# by a file the repository carries.
baked=$(git grep -nE '^(BDCODE_RELAY_URL|BDCODE_HOSTED_APP_URL|VITE_HOSTED_APP_URL|VITE_T3CODE_RELAY_URL)=.+' \
  -- '.env*' '**/.env*' ':!.repos' 2>/dev/null)
if [ -n "$baked" ]; then
  echo "A tracked env file bakes in a relay or hosted app address:"; echo "$baked"; bad=1
fi

# The phone app carries nothing of T3 Code's (bd/specs/relay-and-mobile.md, J3). Its Apple team is
# the owner's at build time and has no default; no domain of theirs is associated, verified as an
# app link or served from apps/web/public; and there is no EAS build. Tests name what they forbid.
if git ls-files -- 'apps/web/public/.well-known/*' | grep -q .; then
  echo "apps/web/public/.well-known: the app has no associated domain or verified link to vouch for"; bad=1
fi
if git ls-files -- apps/mobile/eas.json | grep -q .; then
  echo "apps/mobile/eas.json: builds are local; there is no EAS build"; bad=1
fi
if git grep -qE 'associatedDomains|autoVerify|relyingParty' -- apps/mobile/app.config.ts; then
  echo "apps/mobile/app.config.ts: no associated domain, verified link or Clerk relying party"; bad=1
fi
if ! git grep -qF './plugins/withIosSigningTeam.cjs' -- apps/mobile/app.config.ts; then
  echo "apps/mobile/app.config.ts: must register plugins/withIosSigningTeam.cjs (the team check)"; bad=1
fi
if git grep -qF 'ARK85ZXQ4Z' -- . ':!bd' ':!.repos' ':!*.test.*' ':!scripts/check-fork-invariants.sh'; then
  echo "T3 Code's Apple team ID is in the repository:"; git grep -F 'ARK85ZXQ4Z' -- . ':!bd' ':!.repos' ':!*.test.*' ':!scripts/check-fork-invariants.sh'; bad=1
fi
# The phone registers for push with each environment over its own session, with no relay in that
# path (bd/specs/relay-and-mobile.md, J10). No relay client is imported where notifications are
# routed or registered, and no Clerk token remains outside the Connect client code the fork hid
# (features/cloud and the relay capability in connection/platform.ts), whose removal is its own task.
if git grep -qE 'contracts/relay|client-runtime/relay' -- 'apps/mobile/src/features/agent-awareness/*' ':!*.test.*'; then
  echo "The phone's notification code imports a relay client:"
  git grep -nE 'contracts/relay|client-runtime/relay' -- 'apps/mobile/src/features/agent-awareness/*' ':!*.test.*'; bad=1
fi
clerk_token=$(git grep -l 'clerkToken' -- 'apps/mobile/src' ':!apps/mobile/src/features/cloud/*' ':!apps/mobile/src/connection/platform.ts')
if [ -n "$clerk_token" ]; then
  echo "A Clerk token is named outside the Connect client code the fork hid:"; echo "$clerk_token"; bad=1
fi

# The composer's native modules once treated app.t3.codes thread links as chips (J2 dropped that),
# so nothing under apps/mobile names a t3.codes host, the composer included.
t3_hosts=$(git grep -lE 't3\.codes' -- apps/mobile ':!*.test.*')
for f in $t3_hosts; do echo "$f names a t3.codes host"; bad=1; done

exit $bad
