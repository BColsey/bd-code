# Trace log and trace export

BD Code keeps a diagnostic log of its own activity on the machine that runs the server. It is
always on, it stays on that machine, and nothing in it leaves unless you enter a receiver address.

## What the trace log holds

The log is `userdata/logs/trace.log` in BD Code's data folder (by default `~/.bdcode`). One
record a line, in JSON, rotated at 5 MiB with two older files kept. It records:

- operations that **failed**, with the error and its stack;
- operations that took **250 ms or more**;
- the server's **warnings and errors**.

Routine work that succeeds quickly is not recorded, so the log stays small. Credentials are
removed as each record is written: user names and passwords in addresses, the values of
`token`, `api_key`, `secret`, `password` and similar keys, and bearer credentials.

## `bdcode trace`

In a terminal on the machine that runs the server:

```sh
bdcode trace show            # the latest 200 records
bdcode trace show --lines 50
bdcode trace show --json     # one JSON object a line, for a tool
bdcode trace tail            # the latest records, then new ones as they arrive; Ctrl-C to stop
bdcode trace export          # every record, oldest first, into bdcode-trace-<time>.ndjson
```

`show` prints the current file and the two rotated ones, oldest first. `export` writes them into
one file you can attach to a bug report, with your home folder replaced by `~`; read it first,
since it names your projects, threads and error messages. All three take `--base-dir` when the
data folder is not the default.

## Trace export

To send the same span records to an OpenTelemetry collector or another OTLP/HTTP receiver:

1. Open **Settings → Diagnostics → Trace export**.
2. Enter the receiver's address, for example `https://collector.example:4318`. BD Code posts to
   its `/v1/traces` (to the address itself when it already ends in `/v1/traces`).
3. Press Enter or leave the field. The section shows **Exporting to** the host, and the sidebar
   shows a **Trace export on** badge for as long as a receiver is set.

Only the span records go: failed and slow operations, their timing, attributes and error
messages, under the service name `bdcode` and its version. Log lines and lifecycle records stay
local. Clear the address to stop; the last records leave when you save, and nothing more is sent.
An address that is not `http:` or `https:`, or one with a user name or password, is not saved
and nothing is sent to it.

See [PRIVACY.md](../../PRIVACY.md) for the complete list of what BD Code can send.
