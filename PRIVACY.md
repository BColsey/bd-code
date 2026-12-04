# Privacy: what BD Code sends, and where

BD Code sends no product analytics, crash reports or traces anywhere. This page is where every
outbound request the app can make belongs, with who triggers it and which setting stops it.

## Hosts the egress test covers

This section mirrors `bd/egress-test/allow-list.json`, the allow-list of the egress test
(`bd/specs/egress-test.md`), and a test compares the two in both directions. It is the part of the
complete list that the egress test covers today: a scripted session with the app makes no outbound
connection except to loopback and, while the setting its row names is on, to these hosts.

| Host                         | Trigger                                                                                                                                      | Setting                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `registry.npmjs.org`         | A provider that is enabled and installed shows its snapshot, or a client watches a provider installation, while Provider update checks is on | Provider update checks |
| `releases.openai.com`        | A Codex installation that is enabled and installed shows its snapshot, while Provider update checks is on                                    | Provider update checks |
| `api.push.apple.com`         | A thread reaches a phase that alerts while Push notifications is on, APNs credentials are stored and a production iOS build is registered    | Push notifications     |
| `api.sandbox.push.apple.com` | A thread reaches a phase that alerts while Push notifications is on, APNs credentials are stored and a development iOS build is registered   | Push notifications     |
| `oauth2.googleapis.com`      | Before an FCM send when the cached access token is missing or expired, while Push notifications is on and FCM credentials are stored         | Push notifications     |
| `fcm.googleapis.com`         | A thread reaches a phase that alerts while Push notifications is on, FCM credentials are stored and an Android phone is registered           | Push notifications     |

The complete list of outbound requests is a later task (implementation guide 4.6): the traffic a
user's own tools and providers make, and every request a user action can trigger. Until then,
`docs/user/network-calls.md` describes the rest.
