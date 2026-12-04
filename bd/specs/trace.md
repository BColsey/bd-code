# Trace log, `bdcode trace`, optional export

Status: implemented on `bd/trace` (release 1, workstream E). Implementation guide: 4.4 and 4.6.
Nothing here sends anything off the machine unless the user typed a receiver address.

## Interface

- **Setting.** `traceExportReceiver` in `ServerSettings` (`packages/contracts/src/settings.ts`), a
  trimmed string, default empty. Empty is off. A value is an `http:` or `https:` URL of an
  OTLP/HTTP traces receiver; BD Code posts to `<receiver>/v1/traces` (to the value itself when it
  already ends in `/v1/traces`). Anything else is treated as off, and Settings says so.
- **Local trace log.** `logs/trace.log` under the server's state folder (`userdata`, or `dev` for
  a dev server), resolved through `deriveServerPaths`, never a hard-coded home. One JSON record per
  line, rotated by `makeAsyncRotatingFileSink` (`packages/shared/src/logging.ts`): 5 MiB a file,
  three files. Code: `bd/trace/` in `@bdcode/kit` (`records`, `TraceLog`, `read`).
- **Records.** Two kinds, both written by the server process:
  - `span`: an Effect span that ended in a failure, or took 250 ms or more. An interrupted span
    counts only when it is slow. Fields: `name`, `traceId`, `spanId`, `parentSpanId`, `kind`,
    `durationMs`, `exit`, `cause`, `attributes`, `events`.
  - `log`: a server log line at Warning or above. Fields: `level`, `message`, `cause`,
    `attributes`, and the span it was written in (`span`, `spanId`, `traceId`).
  - `lifecycle`: the log opened, the export turned on or off, the server stopped.
- **Command.** `bdcode trace` (`apps/server/src/cli/trace.ts`), registered beside `triage`:
  - `show [--lines N] [--json]`: the last N records (default 200) of the current and rotated
    files, oldest first; rendered by default, raw JSON with `--json`.
  - `tail [--lines N]`: the last N records, then new records as they are written, through a
    rotation, until Ctrl-C.
  - `export --out FILE`: every record of every rotated file, oldest first, into one file the user
    can share. Default name `bdcode-trace-<timestamp>.ndjson` in the working directory.
    All three take `--base-dir` like the other commands.
- **Export.** `packages/bd-otel` (`@bdcode/otel`): `parseReceiver`, `toOtlpTraces`,
  `makeTraceExport`, which batches span records and posts OTLP/JSON through Effect's `HttpClient`
  and `OtlpExporter` (five-second interval, 256 spans a batch, flush on close), and
  `followReceiver`, which builds an export exactly while the setting is an http(s) URL and
  flushes and releases it when the setting is cleared or changed. It has no endpoint, no header
  and no environment variable of its own: the caller passes the receiver or builds nothing. The
  server wires it in `apps/server/src/bd/trace.ts`: `layerTrace()` is provided to the server's
  layers by one line in `server.ts`, and follows `ServerSettingsService` while the server runs.
  Log lines and lifecycle records stay local; only span records leave.
- **Indicator.** While a receiver is set, the sidebar header of the web and desktop app shows a
  badge, **Trace export on**, with the receiver's host in its tooltip and a link to the setting.
- **Setting UI.** Settings → Diagnostics, section **Trace export**: the local log's path, the
  `bdcode trace` hint, the receiver field, and the state (off, or exporting to a host).

## Rules that must hold

1. **Off by default, and off when blank or invalid.** With `traceExportReceiver` empty or not an
   http(s) URL, no exporter is built, nothing is registered, and the process opens no connection
   for traces. The egress hook proves it (below).
2. **The export carries what the local log carries.** The exporter receives the same span records
   the file receives, through the same redaction. Log lines and lifecycle records stay local.
3. **Nothing leaves the machine except to the receiver the user typed.** No default endpoint, no
   telemetry vendor, no header, no resource attribute that names the user: the resource is
   `service.name=bdcode`, `service.version`, and the Node runtime name and version.
4. **Records carry no credentials.** Before a record is written: URL userinfo, `Bearer` and
   `Basic` credentials, and the values of `token`, `access_token`, `api_key`, `apikey`, `key`,
   `secret`, `password`, `signature` and `sig` assignments (in a query string or in free text)
   become `<redacted>`; values under keys matching authorization, token, secret, password, api
   key, cookie, session or credential become `<redacted>`; strings are cut at 1024 characters
   (causes at 8192); attribute objects stop at depth 4, 64 keys and 32 items.
5. **Bounded volume.** Fast successful spans and Info logs are not recorded. A failed write drops
   the batch and the server keeps running; the trace log never fails the server.
6. **The trace log follows the server's paths.** `--base-dir`, `BDCODE_HOME` and the dev folder
   resolve exactly as `triage` and `doctor` resolve them.
7. **The guard script** (`scripts/check-fork-invariants.sh`) fails when `@opentelemetry/` appears
   in any `package.json` but `packages/bd-otel/package.json`, keeps `@clerk/`, `@sentry/`,
   `posthog` and `@effect/opentelemetry` banned everywhere, requires the package to exist, and
   requires its lockfile entry. No `@opentelemetry/*` package is needed today: Effect's own OTLP
   exporter speaks the same protocol with the `HttpClient` the egress hook already covers.
8. **PRIVACY.md and the allow-list agree.** `PRIVACY.md` names the receiver under "Hosts you
   configure": the one request the egress test cannot list because the user chooses the host. The
   allow-list's `userConfigured` entries and that table match in both directions, by test. The
   scripted egress session runs with no receiver, so any attempt to a receiver fails it as
   unlisted.

## Tests

- `bd/trace/records.test.ts`: redaction of each kind; the attribute limits; the span filter (slow
  kept, failure kept, fast success dropped, fast interruption dropped, slow interruption kept);
  NDJSON round trip.
- `bd/trace/TraceLog.test.ts`: writes past the size limit rotate to `.1` and the oldest is pruned
  at three files; a Warning log is written and an Info log is not; a consumer registered later
  receives later batches; closing flushes; a failing write does not fail the program.
- `bd/trace/read.test.ts`: rotated files read oldest first; a torn last line is skipped.
- `packages/bd-otel/src/TraceExport.test.ts`: `parseReceiver` accepts http(s), appends
  `/v1/traces`, keeps it when present, rejects other schemes and junk; the posted body is OTLP/JSON
  with the span, the resource attributes and the status; a flush on close posts what was buffered.
- `packages/bd-otel/src/egress.test.ts`: under the egress hook, a server-like program that logs and
  fails a span with no receiver opens no connection and resolves no name; with a receiver it
  attempts exactly one connection, to that host, which the hook refuses.
- `apps/server/src/cli/trace.test.ts`: `show`, `show --json`, `export` and `tail` against a fixture
  home with a current and a rotated file; `tail` prints records written after it started.
- `bd/egress-test/allow-list.test.ts`: `userConfigured` entries and the PRIVACY.md table agree.
- `packages/contracts`: the setting decodes with its default and round-trips through the patch.
