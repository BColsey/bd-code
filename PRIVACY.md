# Privacy: what BD Code sends, and where

BD Code sends no product analytics or crash reports anywhere, and no traces anywhere by default.
This page is where every outbound request the app can make belongs, with who triggers it and which
setting stops it.

## Hosts the egress test covers

This section mirrors `bd/egress-test/allow-list.json`, the allow-list of the egress test
(`bd/specs/egress-test.md`), and a test compares the two in both directions. It is the part of the
complete list that the egress test covers today: a scripted session with the app makes no outbound
connection except to loopback and, while **Provider update checks** is on, to these hosts.

| Host                  | Trigger                                                                                                                                      | Setting                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `registry.npmjs.org`  | A provider that is enabled and installed shows its snapshot, or a client watches a provider installation, while Provider update checks is on | Provider update checks |
| `releases.openai.com` | A Codex installation that is enabled and installed shows its snapshot, while Provider update checks is on                                    | Provider update checks |

## Hosts you configure

The one request whose host the egress test cannot list, because you choose it. `allow-list.json`
names it under `userConfigured`, and a test compares the two in both directions. The scripted
session runs with no receiver, so any attempt to a receiver fails it as unlisted.

| Request                                                                    | Trigger                                                                                                                           | Setting                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| The trace export receiver you entered, as OTLP/HTTP traces to `/v1/traces` | Trace export is on: a receiver address is saved under Settings → Diagnostics. Clear it to stop; nothing is sent while it is empty | Trace export receiver (`traceExportReceiver`) |

The trace log itself stays on the machine (`bd/specs/trace.md`): the server writes failed and
slow operations and warnings under `userdata/logs/trace.log`, with credentials removed as each
record is written. The export sends the span records of that log, and nothing else, to the
receiver you typed.

The complete list of outbound requests is a later task (implementation guide 4.6): the traffic a
user's own tools and providers make, and every request a user action can trigger. Until then,
`docs/user/network-calls.md` describes the rest.
