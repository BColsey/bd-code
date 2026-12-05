# Privacy: what BD Code sends, and where

BD Code sends no product analytics or crash reports anywhere, and no traces anywhere by default.
This page is where every outbound request the app can make belongs, with who triggers it and which
setting stops it.

## Hosts the egress test covers

This section mirrors `bd/egress-test/allow-list.json`, the allow-list of the egress test
(`bd/specs/egress-test.md`), and a test compares the two in both directions. It is the part of the
complete list that the egress test covers today: a scripted session with the app makes no outbound
connection except to loopback and, while the setting its row names is on, to these hosts.

Provider update checks are the only requests BD Code makes on its own about another program's
version, and they are quiet: nothing runs at start-up or on a timer. The two hosts in that section
are asked only when a provider that is enabled and installed shows its snapshot, or a client
watches a provider installation, and the setting stops both.

| Host                         | Trigger                                                                                                                                      | Setting                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `registry.npmjs.org`         | A provider that is enabled and installed shows its snapshot, or a client watches a provider installation, while Provider update checks is on | Provider update checks |
| `releases.openai.com`        | A Codex installation that is enabled and installed shows its snapshot, while Provider update checks is on                                    | Provider update checks |
| `api.push.apple.com`         | A thread reaches a phase that alerts while Push notifications is on, APNs credentials are stored and a production iOS build is registered    | Push notifications     |
| `api.sandbox.push.apple.com` | A thread reaches a phase that alerts while Push notifications is on, APNs credentials are stored and a development iOS build is registered   | Push notifications     |
| `oauth2.googleapis.com`      | Before an FCM send when the cached access token is missing or expired, while Push notifications is on and FCM credentials are stored         | Push notifications     |
| `fcm.googleapis.com`         | A thread reaches a phase that alerts while Push notifications is on, FCM credentials are stored and an Android phone is registered           | Push notifications     |

What a push notification carries: which state the thread reached (needs approval, needs input,
finished or failed) and enough to open that thread on the phone. Thread and project titles leave
only with **Include titles in push notifications** on; message text is never sent. The APNs key and
the FCM service account are stored by `bdcode push … set` in this machine's secret store and never
leave it: Apple and Google receive requests signed with them, not the keys. Delivery to a
real device has not been exercised yet (bd/specs/relay-and-mobile.md, J14).

## Hosts you configure

The requests whose host the egress test cannot list, because you choose them. `allow-list.json`
names them under `userConfigured`, and a test compares the two in both directions. The scripted
session runs with no receiver and no tunnel, so any attempt to either fails it as unlisted.

| Request                                                                    | Trigger                                                                                                                                                                   | Setting                                                  |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| The trace export receiver you entered, as OTLP/HTTP traces to `/v1/traces` | Trace export is on: a receiver address is saved under Settings → Diagnostics. Clear it to stop; nothing is sent while it is empty                                         | Trace export receiver (`traceExportReceiver`)            |
| The relay host you entered, as the machine's SSH tunnel to it              | A relay tunnel unit is installed and running on the machine (bdcode-relay-<name>.service; see Your own relay). Stop the unit to stop; nothing is sent while it is stopped | The relay you set up (`relay.host` in the kit's answers) |

The trace log itself stays on the machine (`bd/specs/trace.md`): the server writes failed and
slow operations and warnings under `userdata/logs/trace.log`, with credentials removed as each
record is written. The export sends the span records of that log, and nothing else, to the
receiver you typed.

The relay's set-up makes one request of its own, from Caddy on the machine rather than from BD
Code: it asks Let's Encrypt (`acme-v02.api.letsencrypt.org`, and the staging directory on a
retry) for the machine's certificate at first start and about every two months. Remove the relay
set-up to stop it ([Your own relay](docs/user/own-relay.md)).

## Updates of BD Code itself

There are none (bd/adr/0009). Nothing in the app checks for, downloads or installs BD Code or a
replacement for it: not on a timer, not at start-up, not at another device's request, not through
an agent tool. The desktop app carries no update feed, `bdcode update` only explains, `bdcode
service install` uses the release already on disk, and the SSH runner installs only the archive
the desktop app uploads. The guard script holds each of these.

## Requests a person starts

These happen only because a person started them by hand. None is in the scripted session, and
`bd/egress-test/allow-list.json` lists them under `userActions`, allowed in no run; a test compares
this table with that list in both directions.

| Request                                                                                                    | Trigger                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github.com`: BD Code's own release archive and `SHA256SUMS`, for the npm launcher and the install scripts | A person runs `npx t3` or `npm i -g t3` (the npm launcher installs the version its package names), or `scripts/install.sh` or `install.ps1`; `T3CODE_RELEASE_BASE_URL` selects a mirror                                                                                                                   |
| `github.com`: BD Code's own repository, its source, playbook and issues, for triage                        | A person starts a triage session (`bdcode triage`, or Triage an issue in a client): the server clones BD Code's source at its version; the agent then fetches the playbook, searches issues in BD Code's repository, with the problem's search terms, and files one only after the user approves the text |

## The rest

The complete list of outbound requests is a later task (implementation guide 4.6): the traffic a
user's own tools and providers make, and every request a user action can trigger. Until then,
`docs/user/network-calls.md` describes the rest.
