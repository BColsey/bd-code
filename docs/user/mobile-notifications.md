# Mobile notifications

BD Code can tell your phone when an agent needs you: when a thread asks for your approval, asks
for input, finishes, or fails. Tap the notification to open that thread.

There is no relay and no account in this path. The machine that runs your BD Code server sends each
notification straight to Apple (for iPhone) or to Google (for Android), with keys you give it once.
Apple and Google see what is sent; nothing else about your work leaves the machine.

## What you need

- **For iPhone**, an APNs signing key. In your Apple Developer account, under Certificates, Identifiers
  & Profiles → Keys, create a key with **Apple Push Notifications service (APNs)** enabled. Download
  the `.p8` file (it can be downloaded once) and note the key's ID and your team ID, both shown on the
  key's page. Push needs a paid Apple Developer Program membership; a free team cannot use it.
- **For Android**, a Firebase project. In the Firebase console, under Project settings → Service
  accounts, click **Generate new private key** to download a service-account JSON file. The Android
  app itself must be built with the same project's configuration.

## Store the keys on the machine that runs the server

Run these on the machine that runs the BD Code server, as the user it runs as. The commands work
whether or not the server is running; a running server starts using a new key, or stops using a
removed one, at once.

```sh
bdcode push apns set --key-file AuthKey_ABC123DEFG.p8 --key-id ABC123DEFG --team-id A1B2C3D4E5
bdcode push fcm set --service-account-file service-account.json
bdcode push status
```

Keys are read from a file, or from standard input when you pass `-` instead of a path; they are never
taken as an argument, so they stay out of the process list and your shell history. Each key is
checked before it is stored: the `.p8` must be an EC P-256 private key, the ids must be ten
upper-case letters and digits, and the service-account file must decode with an RSA key. A key that
fails is not stored, and the message says what is wrong without printing the key.

Nothing is printed, logged or sent anywhere else, and the files can be deleted afterwards. If the
server runs with another data folder, pass the same `--base-dir` you give it (or set `BDCODE_HOME`).

`status` shows which keys are stored, their ids, and whether **Push notifications** is on:

```
APNs: set (key id ABC123DEFG, team id A1B2C3D4E5)
FCM: set (project my-project, service account sender@my-project.iam.gserviceaccount.com)
Push notifications: off
```

To remove a key, run `bdcode push apns clear` or `bdcode push fcm clear`. Nothing is sent to that
platform afterwards until a key is stored again.

## Turn it on

Two server settings, both under **Settings → Notifications**, both off by default:

- **Push notifications** sends the notifications. Storing a key does not turn it on.
- **Include titles in push notifications** adds the project and thread title to what is sent. Leave
  it off if you would rather Apple and Google saw only that a thread needs you, and which one to
  open.

On the phone, allow notifications for BD Code in the system settings, then turn notifications on in
the app. The phone registers itself with each machine it is paired to, over its existing connection;
turning notifications off in the app, or removing the machine, unregisters it. Revoking the phone
under **Settings → Sharing & access** on the machine stops its alerts too.

## What a notification contains

The title is "BD Code" and the body names the state: **Needs your approval**, **Needs your input**,
**Finished** or **Failed**. Message text is never sent. Tapping opens the thread, so the phone must be
able to reach that machine; see [remote access](./remote-access.md) for the ways it can.

Release 1 sends alerts only: Live Activities, the iOS widget and Android's ongoing activity are not
available.

Android notifications require Android 7.0 or newer with Google Play services. Notification
permission and channels are controlled in the phone's system settings. Force-stopping the Android app
in system settings prevents push delivery until you open it again.
